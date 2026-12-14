import SwiftUI

extension CreationQuote {
    /// "3.0s–8.1s" for a segment, "7.2s" for a frame.
    var rangeText: String {
        if let t0, let t1 { return String(format: "%.1fs–%.1fs", t0, t1) }
        if let at { return String(format: "%.1fs", at) }
        return ""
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
            Image(systemName: quote.kindSymbol).font(.system(size: 13)).foregroundStyle(.secondary)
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
                        Text(q.label).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                        if !q.rangeText.isEmpty {
                            Text(q.rangeText).font(.system(size: 11)).foregroundStyle(.secondary)
                        }
                    }
                    Spacer(minLength: 4)
                    Button {
                        withAnimation(CreationTheme.change) { model.remove(q) }
                    } label: {
                        Image(systemName: "xmark").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
                            .frame(width: 28, height: 28)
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
                            Text([q.label, q.rangeText].filter { !$0.isEmpty }.joined(separator: " · "))
                                .font(.system(size: 11))
                                .foregroundStyle(CreationTheme.secondaryText)
                                .lineLimit(1)
                        }
                        .padding(5)
                        .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

/// One chip in the row over the input; inverted once it has quotes.
struct CreationChip: View {
    let title: String
    var symbol: String?
    var count = 0

    var body: some View {
        HStack(spacing: 4) {
            if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .semibold)) }
            Text(count > 0 ? "\(title) \(count)" : title).font(.system(size: 12, weight: .semibold)).lineLimit(1)
        }
        .foregroundStyle(count > 0 ? Color.black : Color.primary.opacity(0.82))
        .padding(.horizontal, 9)
        .frame(height: 32)
        .background(count > 0 ? CreationTheme.accent : Color.white.opacity(0.12), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(CreationTheme.stroke, lineWidth: 1))
        .contentShape(Rectangle())
    }
}

/// The quick row over the input: open a picker per kind, grab a frame, pick
/// the version to browse. Swipe up for the less used ones.
struct QuoteChipBar: View {
    @Bindable var model: ComposerModel
    let versions: [CreationVersion]
    let onPick: (QuoteKind) -> Void
    let onFrame: () -> Void
    let onBrief: () -> Void
    var onPeek: () -> Void = {}

    @State private var expanded = false
    @Environment(AppSettings.self) private var settings

    private var currentVersion: String { model.pickerVersion ?? versions.first?.version ?? "" }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if expanded {
                HStack(spacing: 6) {
                    Button(action: onBrief) { CreationChip(title: "项目说明", symbol: "doc.plaintext") }
                    Button { onPick(.doc) } label: { CreationChip(title: "发布文案", symbol: "text.quote") }
                    Spacer()
                }
                .buttonStyle(.plain)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    // Straight back to coding, like the film key there.
                    Button {
                        Haptics.tapped()
                        settings.appMode = .coding
                    } label: {
                        CreationChip(title: AppMode.coding.title, symbol: AppMode.coding.symbol)
                    }
                    .accessibilityLabel("切换到编码")
                    .accessibilityIdentifier("switch-to-coding")
                    Button(action: onPeek) { CreationChip(title: "预览", symbol: "doc.richtext") }
                        .accessibilityLabel("预览")
                        .accessibilityIdentifier("peek-open")
                    chip("片段", "film", .segment)
                    chip("成片", "play.rectangle", .output)
                    chip("图片", "photo", .image)
                    chip("文案", "doc.text", .doc)
                    Button(action: onFrame) { CreationChip(title: "帧", symbol: "mappin.and.ellipse", count: model.count(of: .frame)) }
                        .accessibilityLabel("引用一帧")
                    Menu {
                        ForEach(versions) { v in
                            Button(CreationFormat.versionTitle(v.version)) { model.pickerVersion = v.version }
                        }
                    } label: {
                        CreationChip(title: "\(currentVersion) ▾")
                    }
                    .accessibilityLabel("选择版本")
                }
                .buttonStyle(.plain)
            }
        }
        .gesture(DragGesture(minimumDistance: 12).onEnded { value in
            if value.translation.height < -12 { withAnimation(CreationTheme.change) { expanded = true } }
            if value.translation.height > 12 { withAnimation(CreationTheme.change) { expanded = false } }
        })
    }

    private func chip(_ title: String, _ symbol: String, _ kind: QuoteKind) -> some View {
        Button { onPick(kind) } label: { CreationChip(title: title, symbol: symbol, count: model.count(of: kind)) }
            .accessibilityLabel("引用\(title)")
    }
}
