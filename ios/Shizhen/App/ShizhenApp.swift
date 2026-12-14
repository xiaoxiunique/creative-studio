import SwiftUI

@main
struct ShizhenApp: App {
    @UIApplicationDelegateAdaptor(AgentPortAppDelegate.self) private var appDelegate
    @State private var settings: AppSettings
    @State private var store: ServerStore
    @State private var creation = CreationStore()

    init() {
        let settings = AppSettings()
        let store = ServerStore(settings: settings)
        _settings = State(initialValue: settings)
        _store = State(initialValue: store)
    }

    private func attachNotifications() {
        CreationNotifications.shared.attach(server: store, creation: creation)
    }

    var body: some Scene {
        WindowGroup {
            AppRootView()
                .environment(settings)
                .environment(store)
                .environment(creation)
                .onAppear(perform: attachNotifications)
        }
    }
}
