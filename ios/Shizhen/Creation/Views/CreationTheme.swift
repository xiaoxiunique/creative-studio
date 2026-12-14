import SwiftUI

/// Creation mode's dark, WeChat-like palette, on coding mode's surfaces.
enum CreationTheme {
    static let accent = Color(red: 0x07 / 255, green: 0xC1 / 255, blue: 0x60 / 255)
    /// WeChat's dark-mode green; text on it is black.
    static let myBubble = Color(red: 0x3E / 255, green: 0xB5 / 255, blue: 0x75 / 255)
    static let background = AgentMonitorTheme.darkPrimary
    /// Bubbles, cards, the composer: coding's input field grey.
    static let card = Color(red: 0.15, green: 0.15, blue: 0.16)
    /// A quiet fill on a card: tracks, secondary buttons, chips.
    static let fill = Color.white.opacity(0.08)
    static let stroke = Color.white.opacity(0.08)
    /// Where media will be, before it loads.
    static let mediaBackground = Color.white.opacity(0.06)
    static let secondaryText = Color.white.opacity(0.72)
    static let pop = Animation.spring(response: 0.42, dampingFraction: 0.72)
    static let change = Animation.spring(response: 0.32, dampingFraction: 0.86)

    /// A stable placeholder gradient for a project without a cover.
    static func placeholder(for name: String) -> LinearGradient {
        let palettes: [[Color]] = [
            [Color(red: 0.49, green: 0.36, blue: 1), Color(red: 1, green: 0.37, blue: 0.64)],
            [Color(red: 0.12, green: 0.53, blue: 0.9), Color(red: 0.15, green: 0.78, blue: 0.85)],
            [Color(red: 0.96, green: 0.32, blue: 0.12), Color(red: 1, green: 0.7, blue: 0)],
            [Color(red: 0.26, green: 0.63, blue: 0.28), Color(red: 0.75, green: 0.79, blue: 0.2)],
            [Color(red: 0.56, green: 0.14, blue: 0.67), Color(red: 0.22, green: 0.29, blue: 0.67)],
        ]
        let index = name.unicodeScalars.reduce(0) { ($0 &* 31 &+ Int($1.value)) & 0x7fffffff } % palettes.count
        return LinearGradient(colors: palettes[index], startPoint: .topLeading, endPoint: .bottomTrailing)
    }
}

/// A project file shown as an image, falling back to the project's gradient.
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
                CreationTheme.placeholder(for: name)
            }
        }
        .clipped()
        .task(id: url) {
            guard let url, image == nil, let fetched = await MediaCache.shared.thumbnail(url) else { return }
            loaded = (url, fetched)
        }
    }
}
