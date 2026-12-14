import AVFoundation
import UIKit

/// Puts a version's cover in front of its video as a short still, so the saved
/// clip opens on the cover and apps that post it pick that frame by default.
enum CoverMerger {
    static let coverSeconds = 0.5

    enum MergeError: LocalizedError {
        case unreadable
        var errorDescription: String? { "封面或视频读不出来" }
    }

    /// The cover whole on black at the video's size: a 3:4 cover on a 9:16
    /// video keeps its title.
    private static func letterboxed(_ image: CGImage, in size: CGSize) -> CGImage? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            UIColor.black.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
            let source = CGSize(width: image.width, height: image.height)
            let scale = min(size.width / source.width, size.height / source.height)
            let fit = CGSize(width: source.width * scale, height: source.height * scale)
            UIImage(cgImage: image).draw(in: CGRect(
                x: (size.width - fit.width) / 2, y: (size.height - fit.height) / 2, width: fit.width, height: fit.height
            ))
        }.cgImage
    }

    /// Both files are local; returns a new mp4 in a temp folder.
    static func merge(video: URL, cover: URL) async throws -> URL {
        guard let image = UIImage(contentsOfFile: cover.path)?.cgImage else { throw MergeError.unreadable }
        let asset = AVURLAsset(url: video)
        guard let source = try await asset.loadTracks(withMediaType: .video).first else { throw MergeError.unreadable }
        let duration = try await asset.load(.duration)
        let (naturalSize, transform, frameRate) = try await source.load(.naturalSize, .preferredTransform, .nominalFrameRate)
        let lead = CMTime(seconds: coverSeconds, preferredTimescale: 600)

        // The video's first frame stretched over the cover's moment, then
        // the whole video; its sound starts after the cover.
        let composition = AVMutableComposition()
        guard let track = composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            throw MergeError.unreadable
        }
        let firstFrame = CMTime(value: 1, timescale: CMTimeScale(frameRate > 0 ? frameRate.rounded() : 30))
        try track.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: source, at: .zero)
        try track.insertTimeRange(CMTimeRange(start: .zero, duration: firstFrame), of: source, at: .zero)
        track.scaleTimeRange(CMTimeRange(start: .zero, duration: firstFrame), toDuration: lead)
        track.preferredTransform = transform
        for audio in try await asset.loadTracks(withMediaType: .audio) {
            let copy = composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
            try copy?.insertTimeRange(CMTimeRange(start: .zero, duration: duration), of: audio, at: lead)
        }

        // Those stretched frames are drawn as the cover instead.
        let rect = CGRect(origin: .zero, size: naturalSize).applying(transform)
        let size = CGSize(width: abs(rect.width), height: abs(rect.height))
        guard let letterboxed = letterboxed(image, in: size) else { throw MergeError.unreadable }
        nonisolated(unsafe) let cover = CIImage(cgImage: letterboxed)
        let videoComposition = try await AVMutableVideoComposition.videoComposition(with: composition) { request in
            if request.compositionTime < lead {
                request.finish(with: cover, context: nil)
            } else {
                request.finish(with: request.sourceImage, context: nil)
            }
        }

        guard let export = AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetHighestQuality) else {
            throw MergeError.unreadable
        }
        export.videoComposition = videoComposition
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("cover-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(video.deletingPathExtension().lastPathComponent + "_cover.mp4")
        if #available(iOS 18.0, *) {
            try await export.export(to: target, as: .mp4)
        } else {
            export.outputURL = target
            export.outputFileType = .mp4
            await export.export()
            if let error = export.error { throw error }
        }
        return target
    }
}
