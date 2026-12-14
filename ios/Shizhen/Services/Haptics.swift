import UIKit

@MainActor
enum Haptics {
    private static let tapImpact = UIImpactFeedbackGenerator(style: .light)
    private static let confirmationImpact = UIImpactFeedbackGenerator(style: .medium)
    private static let errorNotification = UINotificationFeedbackGenerator()

    static func tapped() {
        tapImpact.impactOccurred(intensity: 0.7)
        tapImpact.prepare()
    }

    static func confirmed() {
        confirmationImpact.impactOccurred()
        confirmationImpact.prepare()
    }

    static func sent(success: Bool) {
        if success {
            tapImpact.impactOccurred()
            tapImpact.prepare()
        } else {
            errorNotification.notificationOccurred(.error)
            errorNotification.prepare()
        }
    }
}
