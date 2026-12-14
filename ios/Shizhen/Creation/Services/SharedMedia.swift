import CoreTransferable
import Foundation
import UniformTypeIdentifiers

/// A project file shared as a file, never as a URL: media URLs carry the amux
/// token, which must not leave the phone.
struct SharedMedia: Transferable {
    let remote: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .data) { item in
            SentTransferredFile(try await download(item.remote))
        }
    }

    /// Fetches into a fresh temp folder, keeping the file's own name.
    static func download(_ url: URL) async throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("share-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(url.lastPathComponent)
        if url.isFileURL {
            try FileManager.default.copyItem(at: URL(fileURLWithPath: url.path), to: target)
        } else {
            let (downloaded, _) = try await URLSession.shared.download(from: url)
            try FileManager.default.moveItem(at: downloaded, to: target)
        }
        return target
    }
}
