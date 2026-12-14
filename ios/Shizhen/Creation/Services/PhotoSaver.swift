import Foundation
import Photos

/// Saves a project file from the Mac into the photo library.
enum PhotoSaver {
    enum SaveError: LocalizedError {
        case denied
        var errorDescription: String? { "没有相册权限，去设置里允许「添加照片」" }
    }

    static func save(videoAt url: URL) async throws {
        try await save(url, ext: "mp4") { PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: $0) }
    }

    static func save(imageAt url: URL) async throws {
        try await save(url, ext: url.pathExtension.isEmpty ? "png" : url.pathExtension) {
            PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: $0)
        }
    }

    private static func save(_ url: URL, ext: String, request: @escaping @Sendable (URL) -> PHAssetChangeRequest?) async throws {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else { throw SaveError.denied }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + "." + ext)
        if let local = MediaCache.shared.cachedFile(url) {
            try FileManager.default.copyItem(at: local, to: file)
        } else {
            let (downloaded, _) = try await URLSession.shared.download(from: url)
            try FileManager.default.moveItem(at: downloaded, to: file)
        }
        defer { try? FileManager.default.removeItem(at: file) }
        try await PHPhotoLibrary.shared().performChanges { _ = request(file) }
    }
}
