import SwiftUI
import UIKit

struct AppRootView: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(ServerStore.self) private var store
    @Environment(AppSettings.self) private var settings
    @State private var incomingURLError: String?
    private let relay = SmsRelay.shared

    var body: some View {
        Group {
            if settings.hasCompletedOnboarding {
                mainView
            } else {
                OnboardingView()
            }
        }
        .onOpenURL { url in
            handleIncomingURL(url)
        }
        .alert(
            "无法连接",
            isPresented: Binding(
                get: { incomingURLError != nil },
                set: { if !$0 { incomingURLError = nil } }
            )
        ) {
            Button("好", role: .cancel) {}
        } message: {
            Text(incomingURLError ?? "")
        }
        .onChange(of: settings.hasCompletedOnboarding) { _, completed in
            if completed {
                UIApplication.shared.isIdleTimerDisabled = settings.keepScreenAwake
                store.start()
            } else {
                store.stop()
            }
        }
        .onChange(of: settings.keepScreenAwake) { _, value in
            UIApplication.shared.isIdleTimerDisabled = value
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active:
                guard settings.hasCompletedOnboarding else { return }
                UIApplication.shared.isIdleTimerDisabled = settings.keepScreenAwake
                Task { await store.resumeConnection() }
            case .background:
                UIApplication.shared.isIdleTimerDisabled = false
                store.suspendConnection()
            case .inactive:
                break
            @unknown default:
                break
            }
        }
    }

    private var mainView: some View {
        CreationRootView()
            .sheet(isPresented: Binding(get: { relay.showing }, set: { if !$0 { relay.close() } })) {
                SmsCodeSheet()
                    .environment(relay)
                    .presentationDetents([.medium, .large])
            }
            .task(id: "\(settings.activeServerIdentity)#\(store.routeRevision)") {
                guard let baseURL = store.makeClient()?.baseURL else { return }
                relay.configure(baseURL: baseURL, token: settings.accessToken)
                await relay.checkOnActivate()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { Task { await relay.checkOnActivate() } }
            }
            .task {
                UIApplication.shared.isIdleTimerDisabled = settings.keepScreenAwake
                store.start()
            }
    }

    private func handleIncomingURL(_ url: URL) {
        guard url.scheme?.lowercased() == "shizhen" else { return }
        do {
            let pairing = try PairingLink(url: url)
            store.applyPairing(pairing)
            Haptics.sent(success: true)
        } catch {
            incomingURLError = error.localizedDescription
            Haptics.sent(success: false)
        }
    }
}
