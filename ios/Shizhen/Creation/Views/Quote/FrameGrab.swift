import AVFoundation
import UIKit

/// One frame of an output, as the JPEG data URL a frame quote carries.
enum FrameGrab {
    static func scaled(_ image: UIImage, longestSide: CGFloat) -> UIImage {
        let longest = max(image.size.width, image.size.height)
        guard longest > longestSide else { return image }
        let factor = longestSide / longest
        let size = CGSize(width: image.size.width * factor, height: image.size.height * factor)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }

    static func dataURL(from image: UIImage) -> String? {
        scaled(image, longestSide: 1080).jpegData(compressionQuality: 0.7)
            .map { "data:image/jpeg;base64," + $0.base64EncodedString() }
    }

    static func image(from url: URL, at seconds: Double) async -> UIImage? {
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: MediaCache.shared.cachedFile(url) ?? url))
        generator.appliesPreferredTrackTransform = true
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        guard let cg = try? await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600)).image else { return nil }
        return UIImage(cgImage: cg)
    }
}
