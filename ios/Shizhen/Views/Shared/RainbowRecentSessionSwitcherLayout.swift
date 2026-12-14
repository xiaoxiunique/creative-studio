import SwiftUI

enum RainbowRecentSessionSwitcherLayout {
    static let colors: [Color] = [
        Color(red: 0.96, green: 0.28, blue: 0.36),
        Color(red: 1.00, green: 0.59, blue: 0.20),
        Color(red: 0.35, green: 0.76, blue: 0.42),
        Color(red: 0.18, green: 0.68, blue: 0.86),
        Color(red: 0.52, green: 0.42, blue: 0.90)
    ]
    static let height: CGFloat = 16
    static let widthFraction: CGFloat = 0.72

    static var gradient: LinearGradient {
        LinearGradient(
            gradient: Gradient(stops: [
                .init(color: colors[0], location: 0.00),
                .init(color: Color(red: 0.98, green: 0.34, blue: 0.32), location: 0.10),
                .init(color: Color(red: 0.99, green: 0.42, blue: 0.28), location: 0.20),
                .init(color: Color(red: 1.00, green: 0.52, blue: 0.24), location: 0.30),
                .init(color: colors[1], location: 0.38),
                .init(color: colors[2], location: 0.56),
                .init(color: colors[3], location: 0.75),
                .init(color: colors[4], location: 1.00)
            ]),
            startPoint: .leading,
            endPoint: .trailing
        )
    }
}
