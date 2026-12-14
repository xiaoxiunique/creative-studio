import Foundation
import Network
import Observation

@MainActor
@Observable
final class ServerStore {
    var connectionState = "unconfigured"
    var errorMessage: String?
    var lastSeenAt: Date?
    var routeRevision = 0
    var pairingCompletedRevision = 0

    let settings: AppSettings
    let connectionRouter: ServerConnectionRouter

    @ObservationIgnored private var isRunning = false
    @ObservationIgnored private var activeServerIdentity = ""
    @ObservationIgnored private var probeTask: Task<Void, Never>?
    @ObservationIgnored private var networkMonitor: NWPathMonitor?
    @ObservationIgnored private var lastNetworkStatus: NWPath.Status?

    var connectionIdentity: String {
        settings.activeServerIdentity
    }

    init(settings: AppSettings, connectionRouter: ServerConnectionRouter = ServerConnectionRouter()) {
        self.settings = settings
        self.connectionRouter = connectionRouter
        connectionRouter.onRouteChange = { [weak self] _ in
            self?.routeRevision &+= 1
        }
    }

    func start(force: Bool = false) {
        if !force, isRunning, activeServerIdentity == settings.activeServerIdentity {
            return
        }
        stop()
        isRunning = true
        activeServerIdentity = settings.activeServerIdentity

        guard let profile = settings.activeServerProfile, !profile.trimmedURL.isEmpty else {
            connectionState = "unconfigured"
            errorMessage = "尚未配置服务器地址"
            lastSeenAt = nil
            return
        }

        connectionState = "connecting"
        errorMessage = nil
        startNetworkMonitoring()
        probe(profile)
    }

    func applyPairing(_ pairing: PairingLink) {
        settings.applyPairing(pairing)
        connectionRouter.invalidate()
        start(force: true)
        pairingCompletedRevision &+= 1
    }

    func stop() {
        isRunning = false
        probeTask?.cancel()
        probeTask = nil
        stopNetworkMonitoring()
    }

    func resumeConnection() async {
        guard isRunning else { return }
        guard let profile = settings.activeServerProfile, !profile.trimmedURL.isEmpty else { return }
        await connectionRouter.resolve(profile)
        await checkHealth(for: profile)
    }

    func suspendConnection() {
        connectionRouter.invalidate()
        if connectionState == "live" {
            connectionState = "reconnecting"
        }
    }

    func makeClient() -> AmuxClient? {
        guard let profile = settings.activeServerProfile else { return nil }
        return try? client(for: profile)
    }

    func client(for profile: ServerProfile) throws -> AmuxClient {
        guard let baseURL = connectionRouter.baseURL(for: profile),
              ["http", "https"].contains(baseURL.scheme?.lowercased() ?? ""),
              baseURL.host != nil
        else {
            throw AgentMonitorError.invalidServerURL
        }
        return AmuxClient(baseURL: baseURL, token: profile.token)
    }

    func homeSubtitle(settings: AppSettings) -> String {
        guard let profile = settings.activeServerProfile, !profile.trimmedURL.isEmpty else { return "未连接" }
        let online = connectionState == "live" || connectionState == "reconnecting"
        return "\(profile.displayName) · \(online ? "在线" : "连接中…")"
    }

    func registerPushAll(deviceToken: String) async {
        for profile in settings.serverProfiles where !profile.trimmedURL.isEmpty {
            try? await client(for: profile).registerPush(deviceToken: deviceToken)
        }
    }

    func pushStatus(on profile: ServerProfile) async throws -> PushStatusResponse {
        try await client(for: profile).pushStatus()
    }

    func testPush(on profile: ServerProfile) async throws -> PushTestResponse {
        try await client(for: profile).testPush()
    }

    private func probe(_ profile: ServerProfile) {
        probeTask?.cancel()
        probeTask = Task { [weak self] in
            guard let self else { return }
            await connectionRouter.resolve(profile)
            guard !Task.isCancelled else { return }
            await checkHealth(for: profile)
        }
    }

    private func checkHealth(for profile: ServerProfile) async {
        let identity = profile.monitorIdentity
        do {
            let amux = try client(for: profile)
            _ = try await amux.checkCreationService()
            guard activeServerIdentity == identity else { return }
            connectionState = "live"
            errorMessage = nil
            lastSeenAt = Date()
        } catch {
            guard activeServerIdentity == identity else { return }
            let failedURL = connectionRouter.baseURL(for: profile)
            await connectionRouter.resolve(profile, failedURL: failedURL)
            if connectionRouter.baseURL(for: profile) != failedURL {
                do {
                    _ = try await client(for: profile).checkCreationService()
                    guard activeServerIdentity == identity else { return }
                    connectionState = "live"
                    errorMessage = nil
                    lastSeenAt = Date()
                    return
                } catch {
                    guard activeServerIdentity == identity else { return }
                    connectionState = "offline"
                    errorMessage = error.localizedDescription
                    return
                }
            }
            connectionState = "offline"
            errorMessage = error.localizedDescription
        }
    }

    private func startNetworkMonitoring() {
        guard networkMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            Task { @MainActor in
                guard let self, self.isRunning else { return }
                let previousStatus = self.lastNetworkStatus
                self.lastNetworkStatus = path.status
                self.connectionRouter.invalidate(allowsLAN: path.status == .satisfied && !path.isExpensive)
                if path.status == .satisfied, previousStatus != nil,
                   let profile = self.settings.activeServerProfile, !profile.trimmedURL.isEmpty {
                    self.probe(profile)
                }
            }
        }
        monitor.start(queue: DispatchQueue(label: "shizhen.network.monitor"))
        networkMonitor = monitor
    }

    private func stopNetworkMonitoring() {
        networkMonitor?.cancel()
        networkMonitor = nil
        lastNetworkStatus = nil
    }
}
