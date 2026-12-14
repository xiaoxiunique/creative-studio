import UIKit
import UserNotifications

/// "第 N 版好了" pushes from amux: permission (asked on the first creation
/// message, not at launch), the device token, and opening the project on tap.
@MainActor
final class CreationNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let shared = CreationNotifications()

    weak var settings: AppSettings?
    weak var monitor: MonitorStore?
    weak var creation: CreationStore?

    /// An SMS code the Mac waits for (amux's `/api/sms/requests`).
    nonisolated static func smsRequest(from userInfo: [AnyHashable: Any]) -> String? {
        guard let id = userInfo["smsRequest"] as? String, !id.isEmpty else { return nil }
        return id
    }

    nonisolated static func project(from userInfo: [AnyHashable: Any]) -> String? {
        guard let name = userInfo["creationProject"] as? String, !name.isEmpty else { return nil }
        return name
    }

    /// An https link to open when the push is tapped (e.g. a universal link
    /// into 订阅号助手); other schemes are ignored.
    nonisolated static func openURL(from userInfo: [AnyHashable: Any]) -> URL? {
        guard let text = userInfo["openURL"] as? String, text.hasPrefix("https://") else { return nil }
        return URL(string: text)
    }

    /// A terminal session pane from amux's APNs notification.
    nonisolated static func paneId(from userInfo: [AnyHashable: Any]) -> String? {
        guard let id = userInfo["paneId"] as? String, !id.isEmpty else { return nil }
        return id
    }

    /// No banner for the project already on screen; the chat shows it.
    nonisolated static func shouldPresent(project: String?, viewing: String?) -> Bool {
        guard let project else { return true }
        return project != viewing
    }

    nonisolated static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }

    func attach(settings: AppSettings, monitor: MonitorStore, creation: CreationStore) {
        self.settings = settings
        self.monitor = monitor
        self.creation = creation
        UNUserNotificationCenter.current().delegate = self
        // Already allowed earlier: refresh the token with this Mac.
        Task {
            if await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .authorized {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func requestIfNeeded() {
        Task {
            let center = UNUserNotificationCenter.current()
            guard await center.notificationSettings().authorizationStatus == .notDetermined else { return }
            if (try? await center.requestAuthorization(options: [.alert, .sound])) == true {
                UIApplication.shared.registerForRemoteNotifications()
            }
        }
    }

    func didRegister(deviceToken: Data) {
        guard let monitor else { return }
        let token = Self.hex(deviceToken)
        Task { await monitor.registerPushAll(deviceToken: token) }
    }

    // The completion-handler forms, called back on the main thread: with the
    // async forms the system's completion ran on a background thread and
    // UIKit's state-restoration snapshot after a tap aborted (TestFlight 188).
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let project = Self.project(from: notification.request.content.userInfo)
        DispatchQueue.main.async {
            let viewing = MainActor.assumeIsolated { self.creation?.viewing }
            completionHandler(Self.shouldPresent(project: project, viewing: viewing) ? [.banner, .sound] : [])
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let userInfo = response.notification.request.content.userInfo
        let project = Self.project(from: userInfo)
        let sms = Self.smsRequest(from: userInfo)
        let paneId = Self.paneId(from: userInfo)
        let link = Self.openURL(from: userInfo)
        DispatchQueue.main.async {
            if let link {
                MainActor.assumeIsolated { UIApplication.shared.open(link) }
            }
            if let sms {
                MainActor.assumeIsolated { SmsRelay.shared.show(sms) }
            }
            if let project {
                MainActor.assumeIsolated {
                    self.settings?.appMode = .creation
                    self.creation?.pendingOpen = project
                }
            } else if let paneId {
                MainActor.assumeIsolated {
                    self.settings?.appMode = .coding
                    SessionOpenRequest.shared.paneId = paneId
                }
            }
            completionHandler()
        }
    }
}

final class AgentPortAppDelegate: NSObject, UIApplicationDelegate {
    /// The delegate must be in place before launch finishes, or the tap that
    /// launched the app is never delivered.
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        MainActor.assumeIsolated {
            UNUserNotificationCenter.current().delegate = CreationNotifications.shared
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        MainActor.assumeIsolated { CreationNotifications.shared.didRegister(deviceToken: deviceToken) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {}
}
