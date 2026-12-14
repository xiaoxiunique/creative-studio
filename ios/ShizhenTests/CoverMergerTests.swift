import AVFoundation
import UIKit
import XCTest
@testable import Shizhen

final class CoverMergerTests: XCTestCase {
    func testCoverOpensTheVideoThenTheVideoPlays() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let video = try await Self.solidVideo(.blue, seconds: 1, size: CGSize(width: 180, height: 320), to: dir.appendingPathComponent("v.mp4"))
        let cover = dir.appendingPathComponent("cover.png")
        try Self.solidImage(.red, size: CGSize(width: 180, height: 320)).pngData()!.write(to: cover)

        let merged = try await CoverMerger.merge(video: video, cover: cover)

        let asset = AVURLAsset(url: merged)
        let duration = try await asset.load(.duration).seconds
        XCTAssertEqual(duration, 1 + CoverMerger.coverSeconds, accuracy: 0.1)
        let start = try await Self.color(of: asset, at: 0.1)
        let later = try await Self.color(of: asset, at: 1.2)
        XCTAssertGreaterThan(start.red, 0.8); XCTAssertLessThan(start.blue, 0.2)
        XCTAssertGreaterThan(later.blue, 0.8); XCTAssertLessThan(later.red, 0.2)
    }

    // MARK: Fixtures

    private static func solidImage(_ color: UIColor, size: CGSize) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { ctx in
            color.setFill()
            ctx.fill(CGRect(origin: .zero, size: size))
        }
    }

    private static func solidVideo(_ color: UIColor, seconds: Int, size: CGSize, to url: URL) async throws -> URL {
        let writer = try AVAssetWriter(outputURL: url, fileType: .mp4)
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: size.width, AVVideoHeightKey: size.height,
        ])
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey as String: size.width, kCVPixelBufferHeightKey as String: size.height,
        ])
        writer.add(input)
        writer.startWriting()
        writer.startSession(atSourceTime: .zero)
        let cg = solidImage(color, size: size).cgImage!
        for frame in 0..<(seconds * 30) {
            while !input.isReadyForMoreMediaData { try await Task.sleep(for: .milliseconds(5)) }
            var buffer: CVPixelBuffer?
            CVPixelBufferCreate(nil, Int(size.width), Int(size.height), kCVPixelFormatType_32BGRA, nil, &buffer)
            CVPixelBufferLockBaseAddress(buffer!, [])
            let ctx = CGContext(
                data: CVPixelBufferGetBaseAddress(buffer!), width: Int(size.width), height: Int(size.height),
                bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer!), space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
            )!
            ctx.draw(cg, in: CGRect(origin: .zero, size: size))
            CVPixelBufferUnlockBaseAddress(buffer!, [])
            adaptor.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30))
        }
        input.markAsFinished()
        await writer.finishWriting()
        return url
    }

    private static func color(of asset: AVAsset, at seconds: Double) async throws -> (red: CGFloat, blue: CGFloat) {
        let generator = AVAssetImageGenerator(asset: asset)
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        let cg = try await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600)).image
        var pixel = [UInt8](repeating: 0, count: 4)
        let ctx = CGContext(
            data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: 1, height: 1))
        return (CGFloat(pixel[0]) / 255, CGFloat(pixel[2]) / 255)
    }
}

final class VersionCoverTests: XCTestCase {
    func testCoversAreTheImagesNamedCoverWithShortLabels() {
        let v = CreationVersion(
            version: "v005", created: "", note: "", duration: nil, outputs: ["b/x.mp4"],
            images: ["b/cover_a_3x4.png", "b/still.png", "b/cover_9x16.png"], docs: [], segments: [], final: false
        )
        XCTAssertEqual(VersionCover.paths(of: v), ["b/cover_a_3x4.png", "b/cover_9x16.png"])
        XCTAssertEqual(VersionCover.label("b/cover_a_3x4.png"), "封面 A")
        XCTAssertEqual(VersionCover.label("b/cover_9x16.png"), "封面")
    }
}
