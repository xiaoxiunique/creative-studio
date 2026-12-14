import SwiftUI

/// ⬇ on a result: a video into Photos as it is, or with the version's cover
/// merged in as its opening frame.
struct VersionDownloadMenu: View {
    let version: CreationVersion
    let mediaURL: (String) -> URL?

    @State private var saving = false
    @State private var saved = false
    @State private var failure: String?

    var body: some View {
        Menu {
            let outputs = MaterialRef.outputs(of: version)
            ForEach(outputs) { ref in
                let suffix = outputs.count > 1 ? " · \(ref.label)" : ""
                Button("存视频" + suffix, systemImage: "square.and.arrow.down") {
                    save([ref.path]) { try await PhotoSaver.save(videoAt: $0[0]) }
                }
                let covers = VersionCover.paths(of: version)
                if covers.count == 1 {
                    Button("带封面" + suffix, systemImage: "photo.badge.plus") { saveWithCover(ref.path, covers[0]) }
                } else if covers.count > 1 {
                    Menu("带封面" + suffix, systemImage: "photo.badge.plus") {
                        ForEach(covers, id: \.self) { cover in
                            Button(VersionCover.label(cover)) { saveWithCover(ref.path, cover) }
                        }
                    }
                }
            }
            if outputs.isEmpty, !version.images.isEmpty {
                Button("图片存到相册", systemImage: "square.and.arrow.down") {
                    save(version.images) { urls in
                        for url in urls { try await PhotoSaver.save(imageAt: url) }
                    }
                }
            }
        } label: {
            Group {
                if saving {
                    ProgressView().tint(.white)
                } else {
                    Image(systemName: saved ? "checkmark" : "arrow.down.to.line")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(.white)
                }
            }
            .frame(width: 34, height: 34)
            .background(.black.opacity(0.45), in: Circle())
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .disabled(saving)
        .accessibilityLabel("下载")
        .alert("没存成功", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
    }

    private func saveWithCover(_ video: String, _ cover: String) {
        save([video, cover]) { try await VersionCover.save(video: $0[0], cover: $0[1]) }
    }

    private func save(_ paths: [String], _ work: @escaping ([URL]) async throws -> Void) {
        let urls = paths.compactMap(mediaURL)
        guard urls.count == paths.count else {
            failure = "还没连上 Mac"
            return
        }
        saving = true
        Task {
            do {
                try await work(urls)
                saving = false
                saved = true
                try? await Task.sleep(for: .seconds(1.5))
                saved = false
            } catch {
                saving = false
                failure = error.localizedDescription
            }
        }
    }
}

/// A version's cover, and saving a video with it merged in.
enum VersionCover {
    /// The images named like covers: `cover_9x16.png`, `cover_a_3x4.png`, …
    static func paths(of version: CreationVersion) -> [String] {
        version.images.filter { ($0 as NSString).lastPathComponent.lowercased().hasPrefix("cover") }
    }

    /// "封面 A" for `cover_a_3x4.png`, "封面" for `cover_9x16.png`.
    static func label(_ path: String) -> String {
        let stem = ((path as NSString).lastPathComponent as NSString).deletingPathExtension.lowercased()
        let name = stem.split(separator: "_").dropFirst().filter { $0.range(of: #"^\d+x\d+$"#, options: .regularExpression) == nil }
        return name.isEmpty ? "封面" : "封面 " + name.joined(separator: " ").uppercased()
    }

    static func save(video: URL, cover: URL) async throws {
        let localVideo = try await MediaCache.shared.download(video)
        let localCover = try await MediaCache.shared.download(cover)
        let merged = try await CoverMerger.merge(video: localVideo, cover: localCover)
        try await PhotoSaver.save(videoAt: merged)
    }
}
