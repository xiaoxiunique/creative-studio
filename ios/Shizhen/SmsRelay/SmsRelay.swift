import Foundation
import Observation

/// One request on amux's SMS code relay (`/api/sms/requests`): a tool on the
/// Mac needs an SMS code, the phone shows which number it goes to and sends
/// back the code the user types.
struct SmsRequest: Decodable, Identifiable, Equatable, Sendable {
    enum Status: String, Decodable, Sendable {
        case pending, sent, answered, cancelled, expired
    }

    let id: String
    let source: String
    /// Platform and account, e.g. 小蜜蜂 · 138****0000.
    let title: String
    /// What the code is for, e.g. 登录.
    let purpose: String
    let phone: String
    let status: Status
    let createdAt: Int

    var isOpen: Bool { status == .pending || status == .sent }
}

struct SmsRelayClient: Sendable {
    let baseURL: URL
    let token: String

    private struct ListReply: Decodable { let requests: [SmsRequest] }
    private struct OneReply: Decodable { let request: SmsRequest }
    private struct ErrorBody: Decodable { let error: String? }

    func list() async throws -> [SmsRequest] {
        try JSONDecoder().decode(ListReply.self, from: try await send("GET", "/api/sms/requests")).requests
    }

    func answer(_ id: String, code: String) async throws -> SmsRequest {
        try JSONDecoder().decode(OneReply.self, from: try await send("POST", "/api/sms/requests/\(id)/code", body: ["code": code])).request
    }

    func cancel(_ id: String) async throws {
        _ = try await send("POST", "/api/sms/requests/\(id)/cancel")
    }

    private func send(_ method: String, _ path: String, body: [String: String]? = nil) async throws -> Data {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let base = components.percentEncodedPath.hasSuffix("/") ? String(components.percentEncodedPath.dropLast()) : components.percentEncodedPath
        components.percentEncodedPath = base + path
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        request.timeoutInterval = 20
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error
            throw CreationClientError.server(message ?? "请求失败（\(status)）")
        }
        return data
    }
}

/// The code sheet's state: what amux has open, and whether the sheet shows.
@MainActor
@Observable
final class SmsRelay {
    static let shared = SmsRelay()

    private(set) var requests: [SmsRequest] = []
    /// Set by a tapped push (its request) or by finding one open on launch.
    var showing = false
    /// The request a tapped push was about; listed first.
    var focus: String?
    var error: String?
    /// Requests the user closed the sheet on: not shown again by themselves.
    private var dismissed: Set<String> = []
    private var client: SmsRelayClient?

    var open: [SmsRequest] {
        requests.filter(\.isOpen).sorted { a, b in
            if a.id == focus { return true }
            if b.id == focus { return false }
            return a.createdAt > b.createdAt
        }
    }

    func configure(baseURL: URL, token: String) {
        client = SmsRelayClient(baseURL: baseURL, token: token)
    }

    /// A tapped push.
    func show(_ id: String) {
        focus = id
        showing = true
        Task { await refresh() }
    }

    /// The app came to the front: a request still open shows by itself.
    func checkOnActivate() async {
        await refresh()
        if !showing, open.contains(where: { !dismissed.contains($0.id) }) { showing = true }
    }

    func refresh() async {
        guard let client else { return }
        do {
            requests = try await client.list()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func answer(_ id: String, code: String) async -> Bool {
        guard let client else { return false }
        do {
            _ = try await client.answer(id, code: code)
            await refresh()
            // The last one answered: nothing left to wait for.
            if open.isEmpty { close() }
            return true
        } catch {
            self.error = error.localizedDescription
            return false
        }
    }

    func cancel(_ id: String) async {
        guard let client else { return }
        do {
            try await client.cancel(id)
        } catch {
            self.error = error.localizedDescription
        }
        await refresh()
    }

    func close() {
        dismissed.formUnion(open.map(\.id))
        showing = false
        focus = nil
    }
}
