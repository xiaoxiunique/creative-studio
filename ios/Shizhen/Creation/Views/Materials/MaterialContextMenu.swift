import AVFoundation
import SwiftUI

extension View {
    /// Long-press on any material: quote it into the chat, comment on it right
    /// away, save it to Photos, or share it.
    func materialContextMenu(
        _ ref: MaterialRef,
        url: URL?,
        onQuote: @escaping (CreationQuote, _ focus: Bool) -> Void,
        onSaved: @escaping (String) -> Void
    ) -> some View {
        contextMenu {
            Button("引用到对话", systemImage: "quote.opening") { onQuote(ref.quote(), false) }
            Button("在此刻提意见", systemImage: "mappin.and.ellipse") { onQuote(ref.quote(), true) }
            if let url, ref.kind != .doc {
                Button("保存到相册", systemImage: "square.and.arrow.down") {
                    Task {
                        do {
                            if ref.kind == .image {
                                try await PhotoSaver.save(imageAt: url)
                            } else {
                                try await PhotoSaver.save(videoAt: url)
                            }
                            onSaved("已存到相册")
                        } catch {
                            onSaved(error.localizedDescription)
                        }
                    }
                }
            }
            if let url {
                ShareLink(item: SharedMedia(remote: url), preview: SharePreview(ref.fileName)) {
                    Label("分享", systemImage: "square.and.arrow.up")
                }
            }
        } preview: {
            MaterialPreview(ref: ref, url: url)
        }
    }
}

/// What a long-press lifts: the clip playing, or the image.
private struct MaterialPreview: View {
    let ref: MaterialRef
    let url: URL?

    var body: some View {
        Group {
            if let url, ref.kind == .image {
                CreationThumbnail(url: url, name: ref.path).scaledToFit()
            } else if let url, ref.kind == .segment || ref.kind == .output {
                CreationPlayerView(url: url, gravity: .resizeAspect)
            } else {
                Text(ref.label).padding()
            }
        }
        .frame(width: 260, height: 360)
        .background(Color.black)
    }
}

extension CreationSegment {
    /// Skip a fade-in when using the full movie in place of a missing clip.
    var previewTime: Double { t0 + min(0.8, dur / 2) }
}

/// A still from a remote clip (the player fetches by range, so this is cheap).
struct VideoThumbnail: View {
    let url: URL?
    let name: String
    var at: Double = 0.5
    var fallback: URL?
    var offset: Double = 0
    @State private var loaded: (url: URL, image: UIImage)?

    private var image: UIImage? {
        guard let url else { return nil }
        if let loaded, loaded.url == url { return loaded.image }
        return MediaCache.shared.memoryStill(url, at: at) ?? fallback.flatMap { MediaCache.shared.memoryStill($0, at: offset) }
    }

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                CreationTheme.mediaBackground.overlay { Image(systemName: "film").foregroundStyle(.secondary) }
            }
        }
        .clipped()
        .task(id: url) {
            guard let url, image == nil else { return }
            if let still = await MediaCache.shared.still(url, at: at) {
                loaded = (url, still)
            } else if !Task.isCancelled, let fallback, let frame = await MediaCache.shared.still(fallback, at: offset) {
                loaded = (url, frame)
            }
        }
    }
}
