import SwiftUI

/// Neutral surfaces and inverse actions, including on sheets and in dark mode.
enum CreationTheme {
    static let accent = Color("AccentColor")
    static let onAccent = Color(uiColor: .systemBackground)
    static let myBubble = accent
    static let background = Color(uiColor: .systemGroupedBackground)
    static let card = Color(uiColor: .secondarySystemGroupedBackground)
    static let fill = Color.primary.opacity(0.07)
    static let stroke = Color.primary.opacity(0.11)
    static let mediaBackground = Color(uiColor: .systemGray5)
    static let secondaryText = Color(uiColor: .secondaryLabel)
    static let pop = Animation.spring(response: 0.42, dampingFraction: 0.72)
    static let change = Animation.spring(response: 0.32, dampingFraction: 0.86)

}

struct PlatformBadge: View {
    let platform: String

    var body: some View {
        Text(PublishPlatform.badge(platform))
            .font(.caption.bold())
            .foregroundStyle(.primary)
            .padding(4)
            .frame(minWidth: 22, minHeight: 22)
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(CreationTheme.stroke))
            .accessibilityLabel(PublishPlatform.label(platform))
    }
}

struct StudioMark: View {
    var body: some View {
        Image("StudioMark").resizable().scaledToFit().frame(width: 40, height: 34)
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
        let ticks = seconds.isFinite ? Int(max(0, seconds) * 10) : 0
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
