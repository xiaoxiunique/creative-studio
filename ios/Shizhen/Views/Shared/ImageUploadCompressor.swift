import ImageIO
import UIKit

enum ImageUploadCompressor {
    private static let maxPixelSize = 1600
    private static let targetBytes = 1_100_000
    private static let qualities: [CGFloat] = [0.78, 0.7, 0.62, 0.54, 0.46, 0.38]

    static func compressedJPEGData(from data: Data) -> Data? {
        guard let image = downsampledImage(from: data) else { return nil }

        var smallest: Data?
        for quality in qualities {
            guard let jpeg = image.jpegData(compressionQuality: quality) else { continue }
            smallest = jpeg
            if jpeg.count <= targetBytes {
                return jpeg
            }
        }

        return smallest
    }

    private static func downsampledImage(from data: Data) -> UIImage? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options) else {
            return UIImage(data: data)
        }

        let thumbnailOptions = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ] as CFDictionary

        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions) else {
            return UIImage(data: data)
        }

        return UIImage(cgImage: cgImage)
    }
}
