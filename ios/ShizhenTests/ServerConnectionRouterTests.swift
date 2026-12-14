import CryptoKit
import XCTest
@testable import Shizhen

@MainActor
final class ServerConnectionRouterTests: XCTestCase {
    private func profile(_ host: String = "mac.test", id: String = "mac") -> ServerProfile {
        ServerProfile(id: id, name: "Mac", url: "http://\(host):8787", token: "test-token")
    }

    private func session(offline: Bool = false, scenario: String = "default") -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [LANFixtureProtocol.self]
        configuration.httpAdditionalHeaders = ["X-Fixture-Scenario": scenario]
        if offline { configuration.httpAdditionalHeaders?["X-Fixture-No-Tail"] = "yes" }
        return URLSession(configuration: configuration)
    }

    private func router(_ session: URLSession) -> ServerConnectionRouter {
        ServerConnectionRouter(session: session, load: { _ in nil }, save: { _, _ in })
    }

    func testPrefersVerifiedLANAndKeepsConfiguredIdentity() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile()
        let identity = profile.monitorIdentity
        var changes = 0
        router.onRouteChange = { _ in changes += 1 }
        await router.resolve(profile)
        XCTAssertEqual(router.baseURL(for: profile)?.host, "192.168.55.10")
        XCTAssertEqual(profile.monitorIdentity, identity)
        XCTAssertEqual(profile.url, "http://mac.test:8787")
        // Repeated calls don't churn live sockets.
        await router.resolve(profile)
        XCTAssertEqual(changes, 1)
    }

    func testLANFailureFallsBackThenCanReturnToLAN() async {
        let scenario = UUID().uuidString
        let session = session(scenario: scenario)
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile()
        await router.resolve(profile)
        let lan = router.baseURL(for: profile)!
        LANFixtureProtocol.setLAN(false, scenario: scenario)
        await router.resolve(profile, failedURL: lan)
        XCTAssertEqual(router.baseURL(for: profile)?.absoluteString, profile.url)
        LANFixtureProtocol.setLAN(true, scenario: scenario)
        router.invalidate()
        await router.resolve(profile)
        XCTAssertEqual(router.baseURL(for: profile), lan)
        // An old failure from Tailscale must not undo the newer LAN selection.
        await router.resolve(profile, failedURL: URL(string: profile.url))
        XCTAssertEqual(router.baseURL(for: profile), lan)
    }

    func testSocketFailureDoesNotFlipAReachableLANRoute() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile()
        await router.resolve(profile)
        let lan = router.baseURL(for: profile)!
        for _ in 0..<3 { await router.resolve(profile, failedURL: lan) }
        XCTAssertEqual(router.baseURL(for: profile), lan)
    }

    func testMultipleReachableInterfacesKeepCurrentSelection() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile("multi.test")
        await router.resolve(profile)
        let selected = router.baseURL(for: profile)!
        for _ in 0..<5 { await router.resolve(profile, failedURL: selected) }
        XCTAssertEqual(router.baseURL(for: profile), selected)
    }

    func testCellularUsesConfiguredAddressAndWifiRechecks() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile()
        await router.resolve(profile)
        router.invalidate(allowsLAN: false)
        XCTAssertEqual(router.baseURL(for: profile)?.absoluteString, profile.url)
        await router.resolve(profile)
        XCTAssertEqual(router.baseURL(for: profile)?.absoluteString, profile.url)
        router.invalidate(allowsLAN: true)
        await router.resolve(profile)
        XCTAssertEqual(router.baseURL(for: profile)?.host, "192.168.55.10")
    }

    func testRejectsWrongMacAndTimeoutAndSupportsOlderServer() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        for host in ["wrong.test", "timeout.test", "old.test", "unauthorized.test"] {
            let router = router(session)
            let profile = profile(host)
            await router.resolve(profile)
            XCTAssertEqual(router.baseURL(for: profile)?.absoluteString, profile.url, host)
        }
    }

    func testCachedLANSurvivesAppRestartWithoutTailscale() async {
        var cache: [String: String] = [:]
        let online = session()
        let offline = session(offline: true)
        defer { online.invalidateAndCancel(); offline.invalidateAndCancel() }
        let profile = profile()
        let first = ServerConnectionRouter(session: online, load: { cache[$0] }, save: { cache[$0] = $1 })
        await first.resolve(profile)
        XCTAssertFalse(cache.isEmpty)
        XCTAssertFalse(cache.keys.contains { $0.contains(profile.token) })
        let restored = ServerConnectionRouter(session: offline, load: { cache[$0] }, save: { cache[$0] = $1 })
        await restored.resolve(profile)
        XCTAssertEqual(restored.baseURL(for: profile)?.host, "192.168.55.10")
        var edited = profile
        edited.url = "http://other.test:8787"
        await restored.resolve(edited)
        XCTAssertEqual(restored.baseURL(for: edited)?.absoluteString, edited.url)
    }

    func testMultipleServersNeverBorrowEachOthersLANRoute() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let first = profile()
        let second = profile("second.test", id: "second")
        async let a: Void = router.resolve(first)
        async let b: Void = router.resolve(second)
        _ = await (a, b)
        XCTAssertEqual(router.baseURL(for: first)?.host, "192.168.55.10")
        XCTAssertEqual(router.baseURL(for: second)?.host, "192.168.55.20")
    }

    func testPathChangeDiscardsProbeAlreadyInFlight() async {
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let profile = profile("slow.test")
        let resolving = Task { await router.resolve(profile) }
        try? await Task.sleep(for: .milliseconds(50))
        router.invalidate(allowsLAN: false)
        await resolving.value
        XCTAssertEqual(router.baseURL(for: profile)?.absoluteString, profile.url)
    }

    func testCandidateValidationDoesNotProbePublicLoopbackOrTailscaleAddresses() {
        for url in ["http://8.8.8.8:8787", "http://127.0.0.1:8787", "http://100.64.0.1:8787",
                    "http://169.254.1.1:8787", "http://192.168.1.1:8787@evil.test", "file:///tmp/test",
                    "http://192.168.1.1:8787/path", "http://192.168.1.1:8787?token=bad"] {
            XCTAssertFalse(ServerNetworkInfo.isLANURL(URL(string: url)!), url)
        }
        for url in ["http://10.0.0.2:1234", "http://172.16.0.2:8787", "http://192.168.1.20:8787"] {
            XCTAssertTrue(ServerNetworkInfo.isLANURL(URL(string: url)!), url)
        }
    }

    func testMonitorClientsUseSameRouteWithoutEditingSettings() async throws {
        let suite = "lan-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        let fixture = profile(id: suite)
        defaults.set(try JSONEncoder().encode([fixture]), forKey: "serverProfiles")
        defaults.set(fixture.id, forKey: "activeServerID")
        defer {
            defaults.removePersistentDomain(forName: suite)
            SecureTokenStore.remove(account: "server.\(fixture.id)")
        }
        let settings = AppSettings(defaults: defaults)
        let session = session()
        defer { session.invalidateAndCancel() }
        let router = router(session)
        let store = ServerStore(settings: settings, connectionRouter: router)
        let identity = settings.activeServerIdentity
        await router.resolve(settings.activeServerProfile!)
        XCTAssertEqual(store.makeClient()?.baseURL.host, "192.168.55.10")
        XCTAssertEqual(store.connectionIdentity, identity)
        XCTAssertEqual(settings.serverURL, "http://mac.test:8787")
        XCTAssertEqual(
            store.makeClient()?.peekRequest(for: PeekScheme.documentURL(id: "1", version: 1, file: "a.md"))?.url?.host,
            "192.168.55.10"
        )
    }
}

private final class LANFixtureProtocol: URLProtocol, @unchecked Sendable {
    private static let scenarioLock = NSLock()
    private nonisolated(unsafe) static var unavailableLAN: Set<String> = []
    static func setLAN(_ available: Bool, scenario: String) {
        scenarioLock.withLock {
            if available { unavailableLAN.remove(scenario) } else { unavailableLAN.insert(scenario) }
        }
    }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    private let lock = NSLock()
    private var work: DispatchWorkItem?
    override func stopLoading() { lock.withLock { work?.cancel() } }

    override func startLoading() {
        if request.url?.port == 8790 {
            let work = DispatchWorkItem { [weak self] in self?.reply() }
            lock.withLock { self.work = work }
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2, execute: work)
        } else { reply() }
    }

    private func reply() {
        do {
            let url = request.url!
            let key = Data(repeating: 11, count: 32)
            let serverID = String(repeating: "a", count: 64)
            var status = 200
            let value: [String: Any]
            if url.path == "/api/network" {
                guard request.value(forHTTPHeaderField: "Authorization") == "Bearer test-token",
                      request.value(forHTTPHeaderField: "X-Fixture-No-Tail") != "yes" else { throw URLError(.timedOut) }
                if url.host == "old.test" { throw URLError(.cannotParseResponse) }
                if url.host == "unauthorized.test" { status = 401 }
                let port = ["wrong.test": 8788, "timeout.test": 8789, "slow.test": 8790][url.host!] ?? 8787
                let ip = url.host == "second.test" ? "192.168.55.20" : "192.168.55.10"
                let urls = url.host == "multi.test" ? ["http://192.168.55.10:8787", "http://192.168.55.20:8787"] : ["http://\(ip):\(port)"]
                value = ["ok": true, "serverId": serverID, "probeKey": key.map { String(format: "%02x", $0) }.joined(),
                         "localUrls": urls]
            } else {
                // If the implementation ever leaks its bearer token to a
                // candidate, even the successful-LAN tests fail.
                let unavailable = Self.scenarioLock.withLock { Self.unavailableLAN.contains(request.value(forHTTPHeaderField: "X-Fixture-Scenario") ?? "default") }
                guard !unavailable, request.value(forHTTPHeaderField: "Authorization") == nil,
                      url.path == "/api/network/probe", url.port != 8789 else { throw URLError(.timedOut) }
                let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first!.value!
                let signingKey = url.port == 8788 ? Data(repeating: 12, count: 32) : key
                let proof = HMAC<SHA256>.authenticationCode(for: Data(nonce.utf8), using: SymmetricKey(data: signingKey))
                value = ["ok": true, "serverId": serverID, "proof": proof.map { String(format: "%02x", $0) }.joined()]
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: try JSONSerialization.data(withJSONObject: value))
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
}
