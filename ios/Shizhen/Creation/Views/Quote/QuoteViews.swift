import SwiftUI

extension CreationQuote {
    var rangeText: String {
        if let t0, let t1 { return "\(CreationFormat.timecode(t0, tenths: true))–\(CreationFormat.timecode(t1, tenths: true))" }
        if let at { return CreationFormat.timecode(at, tenths: true) }
        return ""
    }

    func displayLabel(in versions: [CreationVersion]) -> String {
        let v = versions.first { $0.version == version }
        let title: String = switch kind {
        case .segment: v?.segments.firstIndex { $0.id == segment }.map { "第 \($0 + 1) 段" } ?? "片段"
        case .frame: "画面"
        case .output: file.map(MaterialRef.outputLabel) ?? "成片"
        case .image: v?.images.firstIndex { $0 == file }.map { "图片 \($0 + 1)" } ?? "图片"
        case .doc: file == "brief.md" ? "项目说明" : "文案"
        }
        return version.isEmpty ? title : "\(title) · \(CreationFormat.versionTitle(version))"
    }

    var kindSymbol: String {
        switch kind {
        case .segment: "film"
        case .output: "play.rectangle"
        case .image: "photo"
        case .doc: "doc.text"
        case .frame: "mappin.and.ellipse"
        }
    }
}

/// A quote's little picture: the segment's clip, the output, the image, or
/// the frame grab while it's still on the phone.
struct QuoteThumb: View {
    let quote: CreationQuote
    let name: String
    let versions: [CreationVersion]
    @Environment(CreationStore.self) private var creation

    private func media(_ path: String?) -> URL? {
        path.flatMap { creation.client?.mediaURL(name, path: $0) }
    }

    var body: some View {
        Group {
            switch quote.kind {
            case .segment:
                let file = versions.first { $0.version == quote.version }?.segments.first { $0.id == quote.segment }?.file
                VideoThumbnail(url: media(file), name: quote.segment ?? "", at: 1)
            case .output:
                VideoThumbnail(url: media(quote.file), name: quote.file ?? "", at: 1)
            case .image:
                CreationThumbnail(url: media(quote.file), name: quote.file ?? "")
            case .frame:
                if let data = quote.image.flatMap(Self.decode), let image = UIImage(data: data) {
                    Image(uiImage: image).resizable().scaledToFill()
                } else {
                    symbol
                }
            case .doc:
                symbol
            }
        }
        .clipped()
    }

    private var symbol: some View {
        ZStack {
            CreationTheme.mediaBackground
            Image(systemName: quote.kindSymbol).font(.footnote).foregroundStyle(.secondary)
        }
    }

    private static func decode(_ dataURL: String) -> Data? {
        dataURL.split(separator: ",", maxSplits: 1).last.flatMap { Data(base64Encoded: String($0)) }
    }
}

/// Quotes stacked over the input, each removable.
struct QuoteCardStack: View {
    @Bindable var model: ComposerModel
    let name: String
    let versions: [CreationVersion]

    var body: some View {
        VStack(spacing: 6) {
            ForEach(model.quotes, id: \.self) { q in
                HStack(spacing: 8) {
                    QuoteThumb(quote: q, name: name, versions: versions)
                        .frame(width: 30, height: 40)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(q.displayLabel(in: versions)).font(.caption.weight(.semibold)).lineLimit(1)
                        if !q.rangeText.isEmpty {
                            Text(q.rangeText).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 4)
                    Button {
                        withAnimation(CreationTheme.change) { model.remove(q) }
                    } label: {
                        Image(systemName: "xmark").font(.caption.weight(.bold)).foregroundStyle(.secondary)
                            .frame(width: 44, height: 44)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("移除引用")
                }
                .padding(.horizontal, 8).padding(.vertical, 5)
                .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
    }
}

/// The quote strip under a sent message; tapping opens it in the materials.
struct SentQuotes: View {
    let quotes: [CreationQuote]
    let name: String
    let versions: [CreationVersion]
    let onOpen: (CreationQuote) -> Void

    var body: some View {
        if !quotes.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(quotes, id: \.self) { q in
                    Button { onOpen(q) } label: {
                        HStack(spacing: 6) {
                            QuoteThumb(quote: q, name: name, versions: versions)
                                .frame(width: 22, height: 30)
                                .clipShape(RoundedRectangle(cornerRadius: 4, style: .continuous))
                            Text([q.displayLabel(in: versions), q.rangeText].filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(CreationTheme.onAccent)
                                .lineLimit(1)
                        }
                        .padding(7)
                        .background(CreationTheme.onAccent.opacity(0.12), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

/// Keep the outgoing quote and file identifiers intact. Order comes from the version.
extension MaterialRef {
    func displayName(in source: CreationVersion?) -> String {
        switch kind {
        case .segment: source?.segments.firstIndex { $0.id == segment?.id }.map { "第 \($0 + 1) 段" } ?? "片段"
        case .image: source?.images.firstIndex(of: path).map { "图片 \($0 + 1)" } ?? "图片"
        case .doc: source?.docs.firstIndex(of: path).map { "文案 \($0 + 1)" } ?? "文案"
        case .output, .frame: label
        }
    }
}

struct QuoteChipBar: View {
    @Bindable var model: ComposerModel
    let versions: [CreationVersion]
    let onPick: (QuoteKind) -> Void
    let onFrame: () -> Void
    let onBrief: () -> Void

    var body: some View {
        HStack {
            Menu {
                Button("片段", systemImage: "film") { onPick(.segment) }
                Button("成片", systemImage: "play.rectangle") { onPick(.output) }
                Button("图片", systemImage: "photo") { onPick(.image) }
                Button("文案", systemImage: "doc.text") { onPick(.doc) }
                Button("截帧", systemImage: "viewfinder", action: onFrame)
                Button("项目说明", systemImage: "doc.plaintext", action: onBrief)
            } label: {
                Label("引用素材", systemImage: "quote.opening")
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            Spacer()
            if let current = model.pickerVersion ?? versions.first?.version {
                Menu {
                    ForEach(versions) { v in
                        Button(CreationFormat.versionTitle(v.version)) { model.pickerVersion = v.version }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(CreationFormat.versionTitle(current))
                        Image(systemName: "chevron.down").font(.caption)
                    }
                    .frame(minHeight: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("选择版本，\(CreationFormat.versionTitle(current))")
            }
        }
        .font(.subheadline.weight(.medium))
        .padding(.horizontal, 10)
    }
}
