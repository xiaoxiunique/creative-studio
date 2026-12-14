import CryptoKit
import Foundation
import Observation

struct ServerNetworkInfo: Codable, Equatable, Sendable {
    let ok: Bool
    let serverId: String
    let probeKey: String
    let localUrls: [String]

    var candidates: [URL] {
        Array(Set(localUrls.compactMap { value -> URL? in
            guard let url = URL(string: value), Self.isLANURL(url) else { return nil }
            return url
        })).sorted { $0.absoluteString < $1.absoluteString }.prefix(8).map { $0 }
    }

    static func isLANURL(_ url: URL) -> Bool {
        guard url.scheme == "http", url.user == nil, url.password == nil,
              url.query == nil, url.fragment == nil,
              url.path.isEmpty || url.path == "/",
              let host = url.host, let port = url.port, (1...65535).contains(port)
        else { return false }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let bytes = parts.compactMap { UInt8($0) }
        guard parts.count == 4, bytes.count == 4,
              zip(parts, bytes).allSatisfy({ String($0.0) == String($0.1) }) else { return false }
        return bytes[0] == 10 || (bytes[0] == 172 && (16...31).contains(bytes[1]))
            || (bytes[0] == 192 && bytes[1] == 168)
    }
}

/// The saved profile remains the server's identity. Only its transport URL
/// changes, so navigation, drafts, device receipts and session labels survive.
@MainActor
@Observable
final class ServerConnectionRouter {
    private var routes: [String: URL] = [:]
    @ObservationIgnored var onRouteChange: ((String) -> Void)?
    @ObservationIgnored private var hints: [String: ServerNetworkInfo] = [:]
    @ObservationIgnored private var checkedAt: [String: Date] = [:]
    @ObservationIgnored private var pending: [String: Task<(URL, ServerNetworkInfo?), Never>] = [:]
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var allowsLAN = true
    private let session: URLSession
    private let load: (String) -> String?
    private let save: (String, String) -> Void

    init(
        session: URLSession = ServerConnectionRouter.discoverySession,
        load: @escaping (String) -> String? = { SecureTokenStore.value(for: $0) },
        save: @escaping (String, String) -> Void = { SecureTokenStore.set($1, for: $0, deviceOnly: true) }
    ) {
        self.session = session
        self.load = load
        self.save = save
    }

    func baseURL(for profile: ServerProfile) -> URL? {
        routes[profile.monitorIdentity] ?? URL(string: profile.trimmedURL)
    }

    func invalidate(allowsLAN: Bool? = nil) {
        if let allowsLAN { self.allowsLAN = allowsLAN }
        generation += 1
        pending.values.forEach { $0.cancel() }
        pending.removeAll()
        checkedAt.removeAll()
        // A private IP may belong to a different Mac on the next Wi-Fi.
        // Retire verified routes immediately; cached hints must pass a fresh
        // challenge before they become eligible again.
        let identities = Array(routes.keys)
        routes.removeAll()
        identities.forEach { onRouteChange?($0) }
    }

    func resolve(_ profile: ServerProfile, failedURL: URL? = nil) async {
        guard let configured = URL(string: profile.trimmedURL),
              ["http", "https"].contains(configured.scheme), configured.host != nil else { return }
        let identity = profile.monitorIdentity
        let current = baseURL(for: profile) ?? configured
        if let failedURL, failedURL != current { return }
        if failedURL != nil {
            pending.removeValue(forKey: identity)?.cancel()
        }
        if failedURL == nil, let date = checkedAt[identity], Date().timeIntervalSince(date) < 30 { return }
        let revision = generation
        let task: Task<(URL, ServerNetworkInfo?), Never>
        if let existing = pending[identity] {
            task = existing
        } else {
            let account = Self.cacheAccount(identity)
            if hints[identity] == nil, let stored = load(account), let data = stored.data(using: .utf8) {
                hints[identity] = try? JSONDecoder().decode(ServerNetworkInfo.self, from: data)
            }
            let cached = hints[identity]
            let localAllowed = allowsLAN
            let session = session
            task = Task {
                // A verified cached route works even before Tailscale connects.
                if localAllowed, let cached,
                   let local = await Self.firstReachable(cached, preferred: current, session: session) {
                    return (local, cached)
                }
                guard !Task.isCancelled else { return (configured, nil) }
                // Discovery uses the configured, trusted address, never an
                // unverified candidate. Older amux simply fails this decode.
                guard let info = try? await Self.discover(configured, token: profile.token, session: session), info.ok else {
                    return (configured, nil)
                }
                if localAllowed, info != cached,
                   let local = await Self.firstReachable(info, preferred: current, session: session) {
                    return (local, info)
                }
                return (configured, info)
            }
            pending[identity] = task
        }
        let (url, info) = await task.value
        guard generation == revision, !Task.isCancelled, !task.isCancelled else { return }
        pending[identity] = nil
        checkedAt[identity] = Date()
        if let info {
            hints[identity] = info
            if let data = try? JSONEncoder().encode(info), let json = String(data: data, encoding: .utf8) {
                save(Self.cacheAccount(identity), json)
            }
        }
        let old = baseURL(for: profile)
        routes[identity] = url
        if old != url { onRouteChange?(identity) }
    }

    private static func cacheAccount(_ identity: String) -> String {
        "lan-route-" + SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private nonisolated static func discover(_ baseURL: URL, token: String, session: URLSession) async throws -> ServerNetworkInfo {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        components.path = "/api/network"
        components.query = nil
        components.fragment = nil
        var request = URLRequest(url: components.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1.5)
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let (data, response) = try await session.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
        let info = try JSONDecoder().decode(ServerNetworkInfo.self, from: data)
        guard info.ok, hexData(info.probeKey)?.count == 32, info.serverId.count == 64 else { throw URLError(.badServerResponse) }
        return info
    }

    private nonisolated static func firstReachable(_ info: ServerNetworkInfo, preferred: URL, session: URLSession) async -> URL? {
        let candidates = info.candidates
        // A Mac can have both Ethernet and Wi-Fi addresses. Keep a healthy
        // selection instead of moving sockets whenever probe timings vary.
        if candidates.contains(preferred), await verify(preferred, info: info, session: session) { return preferred }
        return await withTaskGroup(of: URL?.self) { group in
            for candidate in candidates where candidate != preferred {
                group.addTask { await verify(candidate, info: info, session: session) ? candidate : nil }
            }
            while let result = await group.next() {
                if let result { group.cancelAll(); return result }
            }
            return nil
        }
    }

    private nonisolated static func verify(_ url: URL, info: ServerNetworkInfo, session: URLSession) async -> Bool {
        struct Proof: Decodable { let ok: Bool; let serverId: String; let proof: String }
        guard let key = hexData(info.probeKey), key.count == 32, !Task.isCancelled else { return false }
        let nonce = (UUID().uuidString + UUID().uuidString).replacingOccurrences(of: "-", with: "").lowercased()
        var components = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        components.path = "/api/network/probe"
        components.queryItems = [URLQueryItem(name: "nonce", value: nonce)]
        var request = URLRequest(url: components.url!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 0.8)
        // No access token, cookies or cached response goes to a candidate IP.
        request.httpShouldHandleCookies = false
        do {
            let (data, response) = try await session.data(for: request)
            guard !Task.isCancelled, (response as? HTTPURLResponse)?.statusCode == 200,
                  response.url == request.url else { return false }
            let proof = try JSONDecoder().decode(Proof.self, from: data)
            guard proof.ok, proof.serverId == info.serverId, let signature = hexData(proof.proof) else { return false }
            return HMAC<SHA256>.isValidAuthenticationCode(signature, authenticating: Data(nonce.utf8), using: SymmetricKey(data: key))
        } catch { return false }
    }

    private nonisolated static func hexData(_ string: String) -> Data? {
        guard string.count == 64, string.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }) else { return nil }
        let bytes = Array(string.utf8)
        return Data(stride(from: 0, to: bytes.count, by: 2).map { index in
            UInt8(String(decoding: bytes[index...index + 1], as: UTF8.self), radix: 16)!
        })
    }

    private static let discoverySession: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.waitsForConnectivity = false
        configuration.httpMaximumConnectionsPerHost = 8
        configuration.urlCache = nil
        configuration.httpCookieStorage = nil
        return URLSession(configuration: configuration, delegate: NoDiscoveryRedirects(), delegateQueue: nil)
    }()
}

private final class NoDiscoveryRedirects: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
