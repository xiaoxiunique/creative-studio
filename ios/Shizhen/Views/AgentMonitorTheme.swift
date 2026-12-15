import SwiftUI

enum AgentMonitorTheme {
    static let darkPrimary = Color(red: 0.11, green: 0.11, blue: 0.118)
    static let darkSecondary = Color(red: 0.137, green: 0.137, blue: 0.145)
    static let darkTertiary = Color(red: 0.165, green: 0.165, blue: 0.173)

    static let lightPrimary = Color(red: 0.988, green: 0.988, blue: 0.98)
    static let lightSecondary = Color(red: 0.957, green: 0.953, blue: 0.941)

    static func backgroundGradient(for colorScheme: ColorScheme) -> LinearGradient {
        LinearGradient(
            colors: colorScheme == .dark
                ? [darkPrimary, darkSecondary]
                : [lightPrimary, lightSecondary],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    static func surface(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? darkSecondary : lightPrimary
    }

    static func elevatedSurface(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? darkTertiary : lightPrimary
    }

    static func softFill(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? Color.white.opacity(0.08) : Color.black.opacity(0.055)
    }

    static func separator(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? Color.white.opacity(0.06) : Color.black.opacity(0.045)
    }

    static func cardShadow(for colorScheme: ColorScheme) -> Color {
        colorScheme == .dark ? Color.black.opacity(0.18) : Color.black.opacity(0.045)
    }
}

extension Animation {
    static let agentThemeChange = Animation.easeInOut(duration: 0.28)
}
