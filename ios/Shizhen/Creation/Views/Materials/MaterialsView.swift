import SwiftUI

/// 🎞 from the chat: one version's outputs, segments, stills and copy, plus
/// the version list and side-by-side compare.
struct MaterialsView: View {
    let name: String

    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var detail: CreationProjectDetail?
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var loadFailed = false
    @State private var failure: String?
    @State private var selectedVersion: String?
    @State private var tab: Tab = .output
    @State private var output: String?
    @State private var playing: PlayingItem?
    @State private var viewingImage: String?
    @State private var compare: ComparePair?
    @State private var toast: String?
    @State private var editingTags = false
    @State private var tagsDraft = ""

    enum Tab: String, CaseIterable, Identifiable {
        case output = "成片", segments = "片段", images = "图片", docs = "文案", versions = "版本"
        var id: String { rawValue }
    }

    private struct PlayingItem: Identifiable { let url: URL; var id: URL { url } }
    private struct ComparePair: Identifiable { let a: CreationVersion; let b: CreationVersion; var id: String { a.version + b.version } }

    private var version: CreationVersion? {
        guard let detail else { return nil }
        return detail.versionList.first { $0.version == selectedVersion } ?? detail.versionList.first
    }

    private func url(_ path: String) -> URL? { creation.client?.mediaURL(name, path: path) }

    var body: some View {
        VStack(spacing: 0) {
            StudioTabs(selection: $tab, choices: Tab.allCases.map { ($0, $0.rawValue) })
                .padding(.horizontal, 12)
                .padding(.vertical, 8)

            ScrollView {
                if let version {
                    content(version).padding(12)
                } else if loadFailed {
                    LoadFailure(title: "没读到素材", retry: load)
                } else if detail == nil {
                    ProgressView().padding(40)
                } else {
                    ContentUnavailableView("还没有版本", systemImage: "film")
                }
            }
        }
        .background(CreationTheme.background.ignoresSafeArea())
        .navigationTitle("项目素材")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItemGroup(placement: .topBarTrailing) {
                Button {
                    tagsDraft = (detail?.project.tags ?? []).joined(separator: "、")
                    editingTags = true
                } label: {
                    Image(systemName: "tag")
                }
                .accessibilityLabel("编辑项目标签")
                versionMenu
            }
        }
        .alert("项目标签", isPresented: $editingTags) {
            TextField("用顿号或逗号分隔", text: $tagsDraft)
            Button("取消", role: .cancel) {}
            Button("保存") {
                let parsed = tagsDraft
                    .split { "、,，".contains($0) || $0.isWhitespace }
                    .map(String.init)
                Task {
                    do {
                        try await creation.setTags(name, tags: parsed)
                        detail?.project.tags = parsed
                        show("标签已更新")
                    } catch {
                        failure = "没能保存，请稍后再试"
                    }
                }
            }
        } message: {
            Text("用于归类和快速搜索这个创作项目。")
        }
        .overlay(alignment: .bottom) { toastView }
        .alert("操作没成功", isPresented: Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
        .task { await load() }
        .fullScreenCover(item: $playing) { FullScreenPlayer(url: $0.url) }
        .fullScreenCover(item: Binding(get: { viewingImage.map { ImageItem(path: $0) } }, set: { viewingImage = $0?.path })) { item in
            ImageViewer(url: url(item.path))
        }
        .sheet(item: $compare) { pair in
            VersionCompareView(name: name, a: pair.a, b: pair.b)
        }
    }

    private struct ImageItem: Identifiable { let path: String; var id: String { path } }

    private var versionMenu: some View {
        Menu {
            ForEach(detail?.versionList ?? []) { v in
                Button {
                    selectedVersion = v.version
                    output = nil
                } label: {
                    let suffix = (v.final ? " · 已定稿" : "") + (v.draft == true ? " · 草稿" : "")
                    Text(CreationFormat.versionTitle(v.version) + suffix)
                }
            }
        } label: {
            HStack(spacing: 2) {
                Text(version.map { CreationFormat.versionTitle($0.version) } ?? "")
                Image(systemName: "chevron.down").font(.caption.weight(.semibold))
            }
            .font(.footnote)
        }
        .accessibilityLabel("选择版本")
    }

    @ViewBuilder
    private func content(_ v: CreationVersion) -> some View {
        switch tab {
        case .output: outputTab(v)
        case .segments: segmentsTab(v)
        case .images: imagesTab(v)
        case .docs: docsTab(v)
        case .versions: versionsTab()
        }
    }

    // MARK: Tabs

    @ViewBuilder
    private func outputTab(_ v: CreationVersion) -> some View {
        let outputs = MaterialRef.outputs(of: v)
        if outputs.isEmpty {
            ContentUnavailableView("这一版没有视频", systemImage: "photo.on.rectangle", description: Text("看看「图片」"))
        } else {
            let current = outputs.first { $0.path == output } ?? outputs[0]
            VStack(alignment: .leading, spacing: 10) {
                if outputs.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(outputs) { ref in
                                Button(ref.label) { output = ref.path }
                                    .font(.caption.weight(.medium))
                                    .padding(.horizontal, 12).frame(minHeight: 44)
                                    .foregroundStyle(ref == current ? CreationTheme.onAccent : Color.primary)
                                    .background(ref == current ? CreationTheme.accent : CreationTheme.card, in: Capsule())
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
                if let u = url(current.path) {
                    InlineVideoPlayer(url: u)
                        .frame(height: 420)
                        .background(Color.black)
                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .materialContextMenu(current, url: u, onQuote: quote, onSaved: show)
                    Text([CreationFormat.versionTitle(v.version), CreationFormat.durationText(v.duration)].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary)
                    HStack(spacing: 10) {
                        Button { quote(current.quote(), false) } label: {
                            Label("引用", systemImage: "quote.opening").frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12))
                        Menu {
                            saveButton(current, u)
                            let covers = VersionCover.paths(of: v)
                            if !covers.isEmpty {
                                Menu("带封面存到相册", systemImage: "photo.badge.plus") {
                                    ForEach(covers, id: \.self) { cover in
                                        Button(VersionCover.label(cover)) { saveWithCover(u, cover) }
                                    }
                                }
                            }
                            ShareLink(item: SharedMedia(remote: u), preview: SharePreview(current.fileName)) {
                                Label("分享", systemImage: "square.and.arrow.up")
                            }
                        } label: {
                            Label("保存与分享", systemImage: "square.and.arrow.up")
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12))
                        }
                    }
                    .font(.subheadline.weight(.medium))
                    PublicationList(
                        publications: ((creation.details[name] ?? detail)?.publications ?? []).filter { $0.version == v.version }
                    )
                }
                if !v.note.isEmpty {
                    VersionNote(text: v.note)
                }
            }
        }
    }

    @ViewBuilder
    private func segmentsTab(_ v: CreationVersion) -> some View {
        let refs = MaterialRef.segments(of: v)
        if refs.isEmpty {
            ContentUnavailableView("这一版没有分段", systemImage: "square.split.2x1")
        } else {
            VStack(alignment: .leading, spacing: 10) {
                SegmentTimeline(segments: v.segments) { s in
                    if let path = s.file, let u = url(path) { playing = PlayingItem(url: u) }
                }
                SegmentLegend()
                LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 260 : 150), spacing: 8)], spacing: 8) {
                    ForEach(refs) { ref in
                        let u = url(ref.path)
                        VStack(alignment: .leading, spacing: 0) {
                            VideoThumbnail(url: u, name: ref.path, at: 0, fallback: v.outputs.first.flatMap(url), offset: ref.segment?.previewTime ?? 0)
                                .frame(height: 150).clipped()
                                .contentShape(Rectangle())
                                .onTapGesture { if let u { playing = PlayingItem(url: u) } }
                                .overlay(alignment: .topLeading) {
                                    if let change = ref.segment?.change, change != "same" {
                                        Circle().fill(SegmentTimeline.color(for: change)).frame(width: 9, height: 9).padding(7)
                                    }
                                }
                            HStack {
                                Text(ref.displayName(in: v)).font(.caption.weight(.medium))
                                Spacer(minLength: 4)
                                Text(CreationFormat.durationText(ref.segment?.dur)).font(.caption).foregroundStyle(.secondary)
                                if let u { saveButton(ref, u).labelStyle(.iconOnly).frame(minWidth: 44, minHeight: 44) }
                            }
                            .padding(.horizontal, 8).padding(.vertical, 6)
                        }
                        .background(CreationTheme.card)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                        .materialContextMenu(ref, url: u, onQuote: quote, onSaved: show)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func imagesTab(_ v: CreationVersion) -> some View {
        let refs = MaterialRef.images(of: v)
        if refs.isEmpty {
            ContentUnavailableView("这一版没有图片", systemImage: "photo")
        } else {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: typeSize.isAccessibilitySize ? 260 : 150), spacing: 8)], spacing: 8) {
                ForEach(refs) { ref in
                    CreationThumbnail(url: url(ref.path), name: ref.path)
                        .frame(height: 200)
                        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .contentShape(Rectangle())
                        .onTapGesture { viewingImage = ref.path }
                        .materialContextMenu(ref, url: url(ref.path), onQuote: quote, onSaved: show)
                }
            }
        }
    }

    @ViewBuilder
    private func docsTab(_ v: CreationVersion) -> some View {
        let refs = MaterialRef.docs(of: v)
        if refs.isEmpty {
            ContentUnavailableView("这一版没有文案", systemImage: "doc.text")
        } else {
            VStack(spacing: 10) {
                ForEach(refs) { ref in
                    DocCard(title: ref.displayName(in: v), load: { try await creation.client?.text(name, path: ref.path) ?? "" }, onCopied: { show("已复制") })
                        .materialContextMenu(ref, url: url(ref.path), onQuote: quote, onSaved: show)
                }
            }
        }
    }

    private func versionsTab() -> some View {
        let versions = detail?.versionList ?? []
        return VStack(spacing: 0) {
            ForEach(versions) { v in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Button {
                            selectedVersion = v.version
                            output = nil
                            tab = .output
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(CreationFormat.versionTitle(v.version)).font(.subheadline.weight(.semibold))
                                    if v.final {
                                        Text("已定稿").font(.caption.weight(.medium)).foregroundStyle(CreationTheme.accent)
                                    }
                                    if v.draft == true {
                                        Text("草稿").font(.caption.weight(.medium)).foregroundStyle(.warning)
                                    }
                                }
                                Text([CreationFormat.dateText(v.created), CreationFormat.durationText(v.duration)].filter { !$0.isEmpty }.joined(separator: " · "))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        if !v.note.isEmpty {
                            VersionNote(text: v.note)
                        }
                    }
                    Spacer()
                    Menu {
                        ForEach(versions.filter { $0.version != v.version }) { other in
                            Button(CreationFormat.versionTitle(other.version)) { compare = ComparePair(a: v, b: other) }
                        }
                    } label: {
                        Text("对比").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .font(.footnote)
                    .disabled(versions.count < 2)
                }
                .padding(12)
                Divider().padding(.leading, 12)
            }
        }
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    // MARK: Actions

    private func saveButton(_ ref: MaterialRef, _ u: URL) -> some View {
        Button("保存到相册", systemImage: "square.and.arrow.down") {
            Task {
                do {
                    if ref.kind == .image { try await PhotoSaver.save(imageAt: u) } else { try await PhotoSaver.save(videoAt: u) }
                    show("已存到相册")
                } catch {
                    failure = "没能保存，请稍后再试"
                }
            }
        }
    }

    private func saveWithCover(_ video: URL, _ cover: String) {
        guard let coverURL = url(cover) else { return }
        show("正在合成封面…")
        Task {
            do {
                try await VersionCover.save(video: video, cover: coverURL)
                show("已带封面存到相册")
            } catch {
                failure = "没能保存，请稍后再试"
            }
        }
    }

    /// Hands the quote to this project's chat and goes back to it.
    private func quote(_ q: CreationQuote, _ focus: Bool) {
        creation.pendingQuotes[name, default: []].append(q)
        dismiss()
    }

    private func show(_ text: String) {
        withAnimation { toast = text }
        Task {
            try? await Task.sleep(for: .seconds(2))
            withAnimation { toast = nil }
        }
    }

    @ViewBuilder
    private var toastView: some View {
        if let toast {
            Text(toast)
                .font(.footnote)
                .foregroundStyle(.white)
                .padding(.horizontal, 14).padding(.vertical, 8)
                .background(Color.black.opacity(0.75), in: Capsule())
                .padding(.bottom, 24)
                .transition(.opacity)
        }
    }

    private func load() async {
        loadFailed = false
        guard let client = creation.client, let d = try? await client.project(name) else {
            if !Task.isCancelled { loadFailed = true }
            return
        }
        detail = d
        if selectedVersion == nil { selectedVersion = d.versionList.first?.version }
        if d.project.kind == .image, tab == .output { tab = .images }
        // Opened from a quote under a sent message: go to it.
        if let q = creation.materialsFocus.removeValue(forKey: name) {
            if d.versionList.contains(where: { $0.version == q.version }) { selectedVersion = q.version }
            switch q.kind {
            case .segment:
                tab = .segments
                if let file = version?.segments.first(where: { $0.id == q.segment })?.file, let u = url(file) {
                    playing = PlayingItem(url: u)
                }
            case .image: tab = .images
            case .doc: tab = .docs
            case .output, .frame: tab = .output
            }
        }
    }
}

private struct DocCard: View {
    let title: String
    let load: () async throws -> String
    let onCopied: () -> Void
    @State private var failed = false
    @State private var text: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(title).font(.footnote.weight(.semibold))
                Spacer()
                Button("复制", systemImage: "doc.on.doc") {
                    UIPasteboard.general.string = text
                    onCopied()
                }
                .labelStyle(.iconOnly)
                .disabled(text == nil)
            }
            if let text {
                Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
                    .font(.footnote)
                    .textSelection(.enabled)
            } else if failed {
                LoadFailure(title: "没读到文案", retry: reload)
            } else {
                ProgressView()
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .task { await reload() }
    }

    private func reload() async {
        failed = false
        do { text = try await load() }
        catch { failed = true }
    }
}

struct ImageViewer: View {
    let url: URL?
    @Environment(\.dismiss) private var dismiss
    @State private var loaded: UIImage?
    @State private var failed = false

    private var image: UIImage? { loaded ?? url.flatMap(MediaCache.shared.memoryImage) }

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.black.ignoresSafeArea()
            Group {
                if let image {
                    Image(uiImage: image).resizable().scaledToFit()
                } else if failed {
                    LoadFailure(title: "没读到图片", retry: reload).foregroundStyle(.white).tint(.white)
                } else {
                    ProgressView().tint(.white)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            Button { dismiss() } label: {
                Image(systemName: "xmark").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                    .frame(width: 44, height: 44).background(.ultraThinMaterial, in: Circle())
            }
            .padding(16)
            .accessibilityLabel("关闭")
        }
        .task { await reload() }
    }

    private func reload() async {
        guard image == nil else { return }
        failed = false
        if let url { loaded = await MediaCache.shared.image(url) }
        failed = image == nil
    }
}

struct VersionNote: View {
    let text: String
    @State private var expanded = false
    private var technical: Bool {
        [".mjs", "NaN", "file://", "TypeError", "ffmpeg", "/Users/"].contains(where: text.contains)
    }

    var body: some View {
        Button { expanded.toggle() } label: {
            Text(expanded || !technical ? text : "查看制作记录")
                .font(.footnote).foregroundStyle(CreationTheme.secondaryText)
                .multilineTextAlignment(.leading)
                .lineLimit(expanded ? nil : 2)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
