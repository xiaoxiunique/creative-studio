import SwiftUI
import WebKit

extension PlatformLoginSite: Identifiable {
    var id: String { rawValue }
}

/// The platform's login page in a fresh web view; once its session cookie
/// shows up, the cookies go to the Mac.
struct PlatformLoginWebScreen: View {
    let site: PlatformLoginSite
    let client: PlatformLoginClient?
    let onDone: (LoggedInAccount) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var state: LoginState = .waiting

    enum LoginState: Equatable {
        case waiting, sending, failed(String)
    }

    var body: some View {
        PlatformLoginWebView(site: site) { cookies in
            guard state == .waiting, let client else { return }
            state = .sending
            Task {
                do {
                    onDone(try await client.login(site, cookies: cookies))
                } catch {
                    state = .failed(error.localizedDescription)
                }
            }
        }
        .ignoresSafeArea(edges: .bottom)
        .safeAreaInset(edge: .top) {
            switch state {
            case .waiting:
                EmptyView()
            case .sending:
                Label("登录上了，正在交给电脑上的薯薯…", systemImage: "arrow.up.circle")
                    .font(.footnote).frame(maxWidth: .infinity).padding(8).background(.thinMaterial)
            case .failed(let message):
                VStack(spacing: 6) {
                    Text(message).font(.footnote).foregroundStyle(.danger)
                    Button("再交一次") { state = .waiting }.font(.footnote)
                }
                .frame(maxWidth: .infinity).padding(8).background(.thinMaterial)
            }
        }
        .navigationTitle("登录\(site.label)")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        }
    }
}

private struct PlatformLoginWebView: UIViewRepresentable {
    let site: PlatformLoginSite
    let onLoggedIn: ([HTTPCookie]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(site: site, onLoggedIn: onLoggedIn) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Starts logged out every time; nothing is kept on the phone.
        config.websiteDataStore = .nonPersistent()
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.customUserAgent = site.userAgent
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.load(URLRequest(url: site.loginURL))
        context.coordinator.watch(webView)
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        context.coordinator.onLoggedIn = onLoggedIn
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        coordinator.stop()
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let site: PlatformLoginSite
        var onLoggedIn: ([HTTPCookie]) -> Void
        private var task: Task<Void, Never>?

        init(site: PlatformLoginSite, onLoggedIn: @escaping ([HTTPCookie]) -> Void) {
            self.site = site
            self.onLoggedIn = onLoggedIn
        }

        /// Looks at the cookies every 2 seconds until the session cookie is set.
        func watch(_ webView: WKWebView) {
            task = Task { [weak self, weak webView] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    guard let self, let webView else { return }
                    let cookies = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
                    if self.site.isLoggedIn(cookies) {
                        // Let the page finish setting the rest of its cookies.
                        try? await Task.sleep(for: .seconds(3))
                        self.onLoggedIn(await webView.configuration.websiteDataStore.httpCookieStore.allCookies())
                        return
                    }
                }
            }
        }

        func stop() { task?.cancel() }

        /// Stays on the web login: links that would open the platform's app are dropped.
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async -> WKNavigationActionPolicy {
            let scheme = navigationAction.request.url?.scheme ?? ""
            return ["http", "https", "about", "blob", "data"].contains(scheme) ? .allow : .cancel
        }

        /// `window.open` (protocols, third-party login) opens in the same view.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            webView.load(navigationAction.request)
            return nil
        }
    }
}
