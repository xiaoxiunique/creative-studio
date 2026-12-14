import Foundation

enum AgentMonitorError: LocalizedError {
    case invalidServerURL
    case invalidResponse
    case server(String)

    var errorDescription: String? {
        switch self {
        case .invalidServerURL: "无效的服务地址"
        case .invalidResponse: "服务端响应异常"
        case let .server(message): message
        }
    }
}

private struct PushRegistrationResponse: Codable {
    let ok: Bool
    let error: String?
}

private struct ErrorResponse: Codable {
    let error: String?
}

struct PushStatusResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let configured: Bool
    let env: String
    let deviceCount: Int
    let liveActivityCount: Int
}

struct PushTestResponse: Codable, Equatable, Sendable {
    let ok: Bool
    let error: String?
}

struct AmuxClient: Sendable {
    let baseURL: URL
    let token: String
    var session: URLSession = .shared

    /// Verifies the Mac service and returns the number of creation projects.
    func checkCreationService() async throws -> Int {
        let state = try await CreationClient(baseURL: baseURL, token: token).projects()
        return state.projects.count
    }

    /// What agents pushed to the Mac's Peek.
    func peekLibrary() async throws -> PeekLibrary {
        try Self.decode(PeekLibrary.self, from: await data(path: "/api/peek/items", method: "GET"))
    }

    /// A request for a Peek snapshot file, with the token in its header.
    func peekRequest(for url: URL) -> URLRequest? {
        guard let target = PeekScheme.serverURL(for: url, base: baseURL) else { return nil }
        var request = URLRequest(url: target)
        request.timeoutInterval = 20
        setAuthorizationHeader(on: &request)
        return request
    }

    /// This phone's APNs token, for amux's pushes (creation runs ending).
    func registerPush(deviceToken: String) async throws {
        let response: PushRegistrationResponse = try Self.decode(
            PushRegistrationResponse.self,
            from: await data(path: "/api/push/register", method: "POST", body: ["deviceToken": deviceToken])
        )
        guard response.ok else {
            throw AgentMonitorError.server(response.error ?? "推送注册失败")
        }
    }

    func pushStatus() async throws -> PushStatusResponse {
        let data = try await data(path: "/api/push/status", method: "GET")
        return try Self.decode(PushStatusResponse.self, from: data)
    }

    func testPush(title: String? = nil, body: String? = nil) async throws -> PushTestResponse {
        var payload: [String: Any] = [:]
        if let title { payload["title"] = title }
        if let body { payload["body"] = body }
        let data = try await data(path: "/api/push/test", method: "POST", body: payload, timeout: 20)
        return try Self.decode(PushTestResponse.self, from: data)
    }

    private func data(
        path: String,
        method: String,
        body: [String: Any]? = nil,
        timeout: TimeInterval? = nil,
        extraHeaders: [String: String] = [:]
    ) async throws -> Data {
        let components = try components(path: path)
        guard let url = components.url else { throw AgentMonitorError.invalidServerURL }

        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout ?? (method == "GET" ? 8 : 15)
        setAuthorizationHeader(on: &request)
        for (header, value) in extraHeaders {
            request.setValue(value, forHTTPHeaderField: header)
        }

        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }

        let (data, response) = try await session.data(for: request)
        try validate(response, data: data)
        return data
    }

    private func components(path: String) throws -> URLComponents {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)
        components?.path = path
        guard let components else { throw AgentMonitorError.invalidServerURL }
        return components
    }

    private func setAuthorizationHeader(on request: inout URLRequest) {
        if !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
    }

    private func validate(_ response: URLResponse, data: Data? = nil) throws {
        guard let http = response as? HTTPURLResponse else {
            throw AgentMonitorError.invalidResponse
        }
        guard (200..<300).contains(http.statusCode) else {
            if let message = Self.serverErrorMessage(from: data) {
                throw AgentMonitorError.server(message)
            }
            throw AgentMonitorError.server("HTTP \(http.statusCode)")
        }
    }

    static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        try JSONDecoder().decode(type, from: data)
    }

    private static func serverErrorMessage(from data: Data?) -> String? {
        guard let data, !data.isEmpty else { return nil }
        if let response = try? JSONDecoder().decode(ErrorResponse.self, from: data),
           let error = response.error?.trimmingCharacters(in: .whitespacesAndNewlines),
           !error.isEmpty {
            return error
        }

        let raw = String(decoding: data, as: UTF8.self)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return raw.isEmpty ? nil : raw
    }
}
