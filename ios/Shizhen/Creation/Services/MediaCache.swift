import AVFoundation
import CryptoKit
import ImageIO
import UIKit

/// Project files from the Mac, kept on the phone. Build outputs live under
/// `builds/vNNN/` and uploads get unique names, so a file never changes once
/// written: whatever was fetched once is good for good. Images and video
/// stills are held in memory and on disk; videos once saved or merged.
final class MediaCache: @unchecked Sendable {
    static let shared = MediaCache()

    private let folder: URL
    private let session: URLSession
    private let memory = NSCache<NSString, UIImage>()
    private let downloads = Downloads()

    init(
        folder: URL = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("creation-media"),
        session: URLSession = .shared
    ) {
        self.folder = folder
        self.session = session
        memory.totalCostLimit = 150 * 1024 * 1024
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// The Mac and the path; the token in the query doesn't change the file.
    func key(_ url: URL) -> String {
        "\(url.host ?? ""):\(url.port ?? 0)\(url.path)"
    }

    private func file(_ key: String, ext: String) -> URL {
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return folder.appendingPathComponent(hash).appendingPathExtension(ext)
    }

    // MARK: Images

    /// Already decoded: lets a view draw it in its first frame.
    func memoryImage(_ url: URL) -> UIImage? {
        memory.object(forKey: key(url) as NSString)
    }

    func image(_ url: URL) async -> UIImage? {
        if let image = memoryImage(url) { return image }
        guard let local = try? await download(url), let image = await Self.decode(local) else { return nil }
        remember(image, as: key(url))
        return image
    }

    /// Longest side of a list or bubble picture, in pixels (250 pt at 3×).
    static let thumbnailPixels: CGFloat = 750

    func memoryThumbnail(_ url: URL) -> UIImage? {
        memory.object(forKey: thumbnailKey(url) as NSString)
    }

    /// The image shrunk while decoding: a full-size cover is ~6 MB in memory,
    /// and a list shows a dozen of them.
    func thumbnail(_ url: URL) async -> UIImage? {
        let key = thumbnailKey(url)
        if let image = memory.object(forKey: key as NSString) { return image }
        guard let local = try? await download(url), let image = await Self.decode(local, maxPixels: Self.thumbnailPixels) else { return nil }
        remember(image, as: key)
        return image
    }

    private func thumbnailKey(_ url: URL) -> String {
        key(url) + "@thumb"
    }

    // MARK: Video stills

    func memoryStill(_ url: URL, at seconds: Double) -> UIImage? {
        memory.object(forKey: stillKey(url, seconds) as NSString)
    }

    /// A frame of a clip, from the clip on disk when it has been played.
    func still(_ url: URL, at seconds: Double) async -> UIImage? {
        let key = stillKey(url, seconds)
        if let image = memory.object(forKey: key as NSString) { return image }
        let target = file(key, ext: "jpg")
        if let image = await Self.decode(target) {
            remember(image, as: key)
            return image
        }
        let generator = AVAssetImageGenerator(asset: AVURLAsset(url: cachedFile(url) ?? url))
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 480, height: 480)
        // The asked-for moment, not the nearest keyframe (often the first).
        generator.requestedTimeToleranceBefore = .zero
        generator.requestedTimeToleranceAfter = .zero
        guard let cg = try? await generator.image(at: CMTime(seconds: seconds, preferredTimescale: 600)).image else { return nil }
        let image = UIImage(cgImage: cg)
        try? image.jpegData(compressionQuality: 0.85)?.write(to: target, options: .atomic)
        remember(image, as: key)
        return image
    }

    private func stillKey(_ url: URL, _ seconds: Double) -> String {
        key(url) + "@\(seconds)"
    }

    private func remember(_ image: UIImage, as key: String) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        memory.setObject(image, forKey: key as NSString, cost: cost)
    }

    private static func decode(_ file: URL) async -> UIImage? {
        await Task.detached(priority: .userInitiated) {
            guard let data = try? Data(contentsOf: file) else { return nil }
            return UIImage(data: data)?.preparingForDisplay()
        }.value
    }

    private static func decode(_ file: URL, maxPixels: CGFloat) async -> UIImage? {
        await Task.detached(priority: .userInitiated) {
            guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            ]
            guard let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
            return UIImage(cgImage: cg)
        }.value
    }

    // MARK: Files

    /// The whole file on disk, if it has been fetched.
    func cachedFile(_ url: URL) -> URL? {
        if url.isFileURL { return url }
        let local = file(key(url), ext: url.pathExtension)
        return FileManager.default.fileExists(atPath: local.path) ? local : nil
    }

    /// What a player should open: the file on disk, else the Mac, streamed.
    /// Nothing is fetched alongside: a second copy of a long video coming
    /// down at the same time stalls playback. Files land on disk when
    /// something needs all of them (saving, cover merge).
    func playable(_ url: URL) -> URL {
        cachedFile(url) ?? url
    }

    /// Fetches once, however many ask at the same time.
    func download(_ url: URL) async throws -> URL {
        if let local = cachedFile(url) { return local }
        let target = file(key(url), ext: url.pathExtension)
        let session = session
        return try await downloads.run(key(url)) {
            if FileManager.default.fileExists(atPath: target.path) { return target }
            let (temp, response) = try await session.download(from: url)
            if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
                throw URLError(.badServerResponse)
            }
            try? FileManager.default.removeItem(at: target)
            try FileManager.default.moveItem(at: temp, to: target)
            return target
        }
    }

    /// Keeps the folder under `limit` bytes, dropping the least recently
    /// written files first.
    func trim(limit: Int = 1024 * 1024 * 1024) {
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let files = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: keys) else { return }
        let entries = files.compactMap { url -> (url: URL, size: Int, date: Date)? in
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
        }.sorted { $0.date > $1.date }
        var total = 0
        for entry in entries {
            total += entry.size
            if total > limit { try? FileManager.default.removeItem(at: entry.url) }
        }
    }
}

/// One fetch per file at a time; later askers wait for the first.
private actor Downloads {
    private var running: [String: Task<URL, Error>] = [:]

    func run(_ key: String, _ work: @escaping @Sendable () async throws -> URL) async throws -> URL {
        if let task = running[key] { return try await task.value }
        let task = Task { try await work() }
        running[key] = task
        defer { running[key] = nil }
        return try await task.value
    }
}
