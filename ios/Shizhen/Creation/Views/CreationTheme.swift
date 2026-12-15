import SwiftUI

/// Neutral surfaces and inverse actions, including on sheets and in dark mode.
enum CreationTheme {
    static let accent = Color("AccentColor")
    static let onAccent = background
    static let myBubble = accent
    static let background = Color("StudioBackground")
    static let card = Color("StudioCard")
    static let fill = Color.primary.opacity(0.06)
    static let stroke = Color.primary.opacity(0.08)
    static let mediaBackground = Color(uiColor: .systemGray5)
    static let secondaryText = Color("StudioSecondaryText")
    static let pop = Animation.spring(response: 0.42, dampingFraction: 0.72)
    static let change = Animation.spring(response: 0.32, dampingFraction: 0.86)
}

/// Muted status colors: still read as error / warning at a glance, without the system red and orange glare.
extension ShapeStyle where Self == Color {
    static var danger: Color { Color("StudioDanger") }
    static var warning: Color { Color("StudioWarning") }
}


/// Project tags and account platforms use the same independently sized filters.
struct StudioFilters: View {
    @Binding var selection: String
    let choices: [(id: String, title: String, count: Int?)]
    var showsPlatformLogos = false

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(choices, id: \.id) { choice in
                    let selected = selection == choice.id
                    Button { selection = choice.id } label: {
                        HStack(spacing: 4) {
                            if showsPlatformLogos {
                                PlatformBadge(platform: choice.id, size: 18).accessibilityHidden(true)
                            }
                            Text(choice.title)
                            if let count = choice.count {
                                Text("\(count)").foregroundStyle(selected ? CreationTheme.onAccent.opacity(0.8) : .secondary)
                            }
                        }
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .fixedSize()
                        .padding(.horizontal, 12)
                        .frame(minWidth: 44, minHeight: 44)
                        .foregroundStyle(selected ? CreationTheme.onAccent : .primary)
                        .background(selected ? CreationTheme.accent : CreationTheme.fill, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(selected ? .isSelected : [])
                }
            }
        }
    }
}

/// Keep each choice tappable, even when the system text size no longer fits one row.
struct StudioTabs<Value: Hashable>: View {
    @Binding var selection: Value
    let choices: [(Value, String)]

    var body: some View {
        ViewThatFits(in: .horizontal) {
            tabs
            ScrollView(.horizontal, showsIndicators: false) { tabs }
        }
    }

    private var tabs: some View {
        HStack(spacing: 2) {
            ForEach(choices, id: \.0) { value, title in
                let selected = selection == value
                Button { selection = value } label: {
                    Text(title)
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .fixedSize()
                        .padding(.horizontal, 8)
                        .frame(minWidth: 44, maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(selected ? CreationTheme.onAccent : .primary)
                        .background(selected ? CreationTheme.accent : .clear, in: RoundedRectangle(cornerRadius: 10))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(3)
        .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 13))
    }
}

struct PlatformBadge: View {
    let platform: String
    var size: CGFloat = 22

    static func logo(_ platform: String) -> UIImage? {
        guard PublishPlatform.labels[platform] != nil else { return nil }
        return UIImage(named: "platform-\(platform)")
    }

    var body: some View {
        Group {
            if let image = Self.logo(platform) {
                Image(uiImage: image)
                    .renderingMode(.original)
                    .resizable()
                    .scaledToFit()
                    .overlay(RoundedRectangle(cornerRadius: size * 0.22, style: .circular)
                        .stroke(Color.gray.opacity(0.3), lineWidth: 0.5))
            } else {
                Image(systemName: "globe").resizable().scaledToFit().foregroundStyle(.secondary)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(PublishPlatform.label(platform))
    }
}

struct StudioMark: View {
    var body: some View {
        Image("StudioMark").resizable().scaledToFit().frame(width: 36, height: 36)
            .foregroundStyle(.primary).accessibilityHidden(true)
    }
}

struct LoadFailure: View {
    let title: String
    let retry: () async -> Void

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "arrow.clockwise.circle")
        } actions: {
            Button("重试") { Task { await retry() } }.controlSize(.large)
        }
    }
}

extension CreationFormat {
    static func timecode(_ seconds: Double, tenths: Bool = false) -> String {
        let ticks = Int(exactly: (max(0, seconds) * 10).rounded(.down)) ?? 0
        let time = String(format: "%d:%02d", ticks / 600, ticks / 10 % 60)
        return tenths ? "\(time).\(ticks % 10)" : time
    }

    static func durationText(_ seconds: Double?) -> String {
        guard let seconds, seconds.isFinite, seconds > 0 else { return "" }
        if seconds < 1 { return String(format: "%.1f 秒", seconds) }
        return seconds < 60 ? "\(Int(seconds)) 秒" : timecode(seconds)
    }

    static func dateText(_ value: String) -> String {
        let parser = DateFormatter()
        parser.locale = Locale(identifier: "en_US_POSIX")
        parser.dateFormat = "yyyy-MM-dd HH:mm:ss"
        guard let date = date(value) ?? parser.date(from: value) else { return "" }
        parser.locale = Locale(identifier: "zh_CN")
        parser.doesRelativeDateFormatting = true
        parser.dateStyle = .medium
        parser.timeStyle = .short
        return parser.string(from: date)
    }
}

struct CreationThumbnail: View {
    let url: URL?
    let name: String
    @State private var loaded: (url: URL, image: UIImage)?

    /// One seen before is drawn in the first frame, with no placeholder.
    private var image: UIImage? {
        guard let url else { return nil }
        if let loaded, loaded.url == url { return loaded.image }
        return MediaCache.shared.memoryThumbnail(url)
    }

    var body: some View {
        ZStack {
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                CreationTheme.mediaBackground.overlay { Image(systemName: "photo").foregroundStyle(.secondary) }
            }
        }
        .clipped()
        .task(id: url) {
            guard let url, image == nil, let fetched = await MediaCache.shared.thumbnail(url) else { return }
            loaded = (url, fetched)
        }
    }
}
