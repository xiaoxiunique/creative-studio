import AVKit
import SwiftUI

/// Pick materials to quote, like choosing photos in WeChat: tap a tile to
/// preview it, tap its circle to select (numbered in order).
struct MaterialPickerSheet: View {
    let name: String
    let versions: [CreationVersion]
    let version: String
    @State var kind: QuoteKind
    @Bindable var model: ComposerModel

    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var selected: [MaterialRef] = []
    @State private var preview: URL?

    private static let kinds: [QuoteKind] = [.segment, .output, .image, .doc]

    private var current: CreationVersion? {
        versions.first { $0.version == version } ?? versions.first
    }

    private var refs: [MaterialRef] {
        guard let v = current else { return [] }
        switch kind {
        case .segment: return MaterialRef.segments(of: v)
        case .output, .frame: return MaterialRef.outputs(of: v)
        case .image: return MaterialRef.images(of: v)
        case .doc: return MaterialRef.docs(of: v)
        }
    }

    private func title(_ k: QuoteKind) -> String {
        switch k {
        case .segment: "片段"
        case .output, .frame: "成片"
        case .image: "图片"
        case .doc: "文案"
        }
    }

    private func media(_ path: String) -> URL? { creation.client?.mediaURL(name, path: path) }

    var body: some View {
        NavigationStack {
            VStack(spacing: 10) {
                StudioTabs(selection: $kind, choices: Self.kinds.map { ($0, title($0)) })

                if kind == .segment, let v = current {
                    SegmentTimeline(
                        segments: v.segments,
                        highlighted: Set(selected.compactMap { $0.segment?.id })
                    ) { s in
                        if let ref = refs.first(where: { $0.segment?.id == s.id }) { toggle(ref) }
                    }
                }

                ScrollView {
                    if refs.isEmpty {
                        ContentUnavailableView("这一版没有\(title(kind))", systemImage: "tray")
                    }
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: typeSize.isAccessibilitySize ? 2 : 3), spacing: 6) {
                        ForEach(refs) { ref in tile(ref) }
                    }
                }

                Button(action: confirm) {
                    Text(selected.isEmpty ? "选好了" : "引用 \(selected.count) 个\(title(kind))")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(CreationTheme.onAccent)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(CreationTheme.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
            }
            .padding(12)
            .navigationTitle("选择\(title(kind)) · \(current.map { CreationFormat.versionTitle($0.version) } ?? "")")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        }
        .onAppear(perform: loadSelection)
        .onChange(of: kind) { _, _ in loadSelection() }
        .fullScreenCover(item: Binding(get: { preview.map(PreviewItem.init) }, set: { preview = $0?.url })) { item in
            FullScreenPlayer(url: item.url)
        }
    }

    private struct PreviewItem: Identifiable { let url: URL; var id: URL { url } }

    private func tile(_ ref: MaterialRef) -> some View {
        let index = selected.firstIndex(of: ref)
        return VStack(alignment: .leading, spacing: 0) {
            ZStack(alignment: .topTrailing) {
                Group {
                    switch ref.kind {
                    case .image: CreationThumbnail(url: media(ref.path), name: ref.path)
                    case .doc:
                        ZStack {
                            CreationTheme.mediaBackground
                            Image(systemName: "doc.text").font(.title2).foregroundStyle(.secondary)
                        }
                    case .segment:
                        VideoThumbnail(url: media(ref.path), name: ref.path, at: 0,
                                       fallback: current?.outputs.first.flatMap(media), offset: ref.segment?.previewTime ?? 0)
                    default: VideoThumbnail(url: media(ref.path), name: ref.path, at: 0)
                    }
                }
                .frame(height: 104)
                .clipped()
                .contentShape(Rectangle())
                .onTapGesture {
                    if ref.kind == .segment || ref.kind == .output, let u = media(ref.path) { preview = u } else { toggle(ref) }
                }

                Button { toggle(ref) } label: {
                    ZStack {
                        Circle().fill(index != nil ? CreationTheme.accent : Color.black.opacity(0.25))
                        Circle().stroke(Color.white, lineWidth: 1.5)
                        if let index { Text("\(index + 1)").font(.caption.weight(.bold)).foregroundStyle(CreationTheme.onAccent) }
                    }
                    .frame(width: 22, height: 22)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(index != nil ? "取消选择 \(ref.displayName(in: current))" : "选择 \(ref.displayName(in: current))")
            }
            Text([ref.displayName(in: current), CreationFormat.durationText(ref.segment?.dur)].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.caption)
                .lineLimit(2)
                .padding(.horizontal, 5).padding(.vertical, 4)
        }
        .background(CreationTheme.background)
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(index != nil ? CreationTheme.accent : .clear, lineWidth: 2))
    }

    private func toggle(_ ref: MaterialRef) {
        if let i = selected.firstIndex(of: ref) { selected.remove(at: i) } else { selected.append(ref) }
    }

    /// Start from what's already quoted for this kind and version.
    private func loadSelection() {
        selected = refs.filter { model.isQuoted($0.quote()) }
    }

    private func confirm() {
        for ref in refs where !selected.contains(ref) { model.remove(ref.quote()) }
        for ref in selected { model.add(ref.quote()) }
        dismiss()
    }
}

/// 📍: play the output, pause where it matters, quote that frame.
struct FrameQuoteView: View {
    let url: URL
    let path: String
    let version: String
    var changes: [CreationSegment] = []
    let onQuote: (CreationQuote) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var player = AVPlayer()
    @State private var grabbing = false
    @State private var position = 0.0
    @State private var onlyChanges = true
    @State private var reachedEnd = false
    @State private var seekID: UUID?

    var body: some View {
        VStack(spacing: 8) {
            VideoPlayer(player: player)
            if !changes.isEmpty {
                HStack(spacing: 14) {
                    Text("\(CreationFormat.versionTitle(version)) · \(changes.count) 处改动").font(.footnote.monospacedDigit())
                    Spacer()
                    Toggle("只看改动", isOn: $onlyChanges)
                        .font(.subheadline.weight(.medium)).fixedSize().tint(.green)
                        .onChange(of: onlyChanges) { _, on in
                            if on { playChange(at: changes[0].t0) }
                        }
                }
                .padding(.horizontal, 20)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack {
                        ForEach(changes) { change in
                            Button { playChange(at: change.t0) } label: {
                                Text("\(CreationFormat.timecode(change.t0)) – \(CreationFormat.timecode(change.t0 + change.dur))")
                                    .monospacedDigit().font(.caption.weight(.medium))
                                    .padding(.horizontal, 12).frame(minHeight: 44)
                                    .background(.white.opacity(position >= change.t0 && position < change.t0 + change.dur ? 0.3 : 0.12), in: Capsule())
                            }
                        }
                    }.padding(.horizontal, 20)
                }
            }
            HStack(spacing: 18) {
                stepButton(-1)
                Text(CreationFormat.timecode(position, tenths: true)).monospacedDigit()
                stepButton(1)
            }
            HStack {
                Button("取消") { dismiss() }.frame(minHeight: 44)
                Spacer()
                Button(action: grab) {
                    Text(grabbing ? "截取中…" : "引用 \(CreationFormat.timecode(position, tenths: true))")
                        .font(.subheadline.weight(.semibold)).monospacedDigit()
                        .foregroundStyle(.black)
                        .padding(.horizontal, 16).frame(minHeight: 44)
                        .background(.white, in: Capsule())
                }
                .disabled(grabbing)
            }
            .padding(.horizontal, 20)
        }
        .tint(.white)
        .foregroundStyle(.white)
        .background(Color.black.ignoresSafeArea())
        .task {
            while !Task.isCancelled {
                let time = player.currentTime().seconds
                if time.isFinite {
                    position = max(0, time)
                    if onlyChanges, !changes.isEmpty, player.rate > 0, seekID == nil,
                       let duration = player.currentItem?.duration.seconds, duration.isFinite {
                        if let next = CreationVersion.changePosition(in: changes, at: time, duration: duration) {
                            reachedEnd = false
                            if next > time { playChange(at: next) }
                        } else if reachedEnd {
                            playChange(at: changes[0].t0)
                        } else {
                            player.pause()
                            reachedEnd = true
                        }
                    }
                }
                try? await Task.sleep(for: .milliseconds(changes.isEmpty ? 100 : 50))
            }
        }
        .onAppear {
            MediaAudio.activate()
            player.replaceCurrentItem(with: AVPlayerItem(url: MediaCache.shared.playable(url)))
            if let first = changes.first { playChange(at: first.t0) }
            else { player.play() }
        }
        .onDisappear { player.pause() }
    }

    private func playChange(at time: Double) {
        reachedEnd = false
        let id = UUID()
        seekID = id
        player.seek(to: CMTime(seconds: time, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero) { _ in
            Task { @MainActor in
                if seekID == id { seekID = nil }
            }
        }
        player.play()
    }

    private func stepButton(_ frames: Int) -> some View {
        Button {
            player.pause()
            player.currentItem?.step(byCount: frames)
        } label: {
            Image(systemName: frames < 0 ? "backward.frame" : "forward.frame")
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(frames < 0 ? "上一帧" : "下一帧")
    }

    private func grab() {
        player.pause()
        grabbing = true
        let at = max(0, player.currentTime().seconds.isFinite ? player.currentTime().seconds : 0)
        Task {
            let image = await FrameGrab.image(from: url, at: at)
            var quote = MaterialRef(kind: .output, version: version, path: path, segment: nil, label: "成片").quote(at: at)
            quote.image = image.flatMap(FrameGrab.dataURL)
            onQuote(quote)
            grabbing = false
            dismiss()
        }
    }
}
