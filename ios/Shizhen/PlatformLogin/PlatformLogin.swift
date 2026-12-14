import Foundation

/// A platform the phone can log into for the Mac: when a 薯薯 account is
/// logged out (the Mac's login kicked, a QR code nobody can scan), the user
/// logs in here in a web view (phone number and SMS code, which iOS fills
/// in from Messages), and the cookies go to the Mac through amux
/// (`POST /api/creation/accounts/login`) for 薯薯 to keep.
enum PlatformLoginSite: String, CaseIterable, Sendable {
    case douyin

    init?(platform: String) {
        self.init(rawValue: platform)
    }

    var label: String {
        switch self {
        case .douyin: "抖音"
        }
    }

    /// The creator center's own login page: it has a phone number + code login.
    var loginURL: URL {
        switch self {
        case .douyin: URL(string: "https://creator.douyin.com/")!
        }
    }

    /// The creator center serves its login form to desktop browsers only.
    var userAgent: String {
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36"
    }

    var cookieDomain: String {
        switch self {
        case .douyin: "douyin.com"
        }
    }

    /// Set (with a value) once the user is logged in.
    var sessionCookie: String {
        switch self {
        case .douyin: "sessionid"
        }
    }

    func isLoggedIn(_ cookies: [HTTPCookie]) -> Bool {
        cookies.contains { $0.name == sessionCookie && !$0.value.isEmpty && belongs($0) }
    }

    /// The platform's cookies as a browser extension exports them, which is
    /// what 薯薯's `import_cookie` reads.
    func cookieJSON(_ cookies: [HTTPCookie]) -> [[String: Any]] {
        cookies.filter(belongs).map { c in
            var item: [String: Any] = [
                "name": c.name, "value": c.value, "domain": c.domain, "path": c.path,
                "secure": c.isSecure, "httpOnly": c.isHTTPOnly,
            ]
            if let expires = c.expiresDate { item["expirationDate"] = expires.timeIntervalSince1970 }
            return item
        }
    }

    private func belongs(_ cookie: HTTPCookie) -> Bool {
        let host = cookie.domain.hasPrefix(".") ? String(cookie.domain.dropFirst()) : cookie.domain
        return host == cookieDomain || host.hasSuffix("." + cookieDomain)
    }
}

/// The account 薯薯 kept the login for.
struct LoggedInAccount: Decodable, Equatable, Sendable {
    let accountId: String
    let nickname: String
    let status: String?
    let statusLabel: String?
}

struct PlatformLoginClient: Sendable {
    let baseURL: URL
    let token: String

    private struct AccountsReply: Decodable { let accounts: [PublishAccount] }
    private struct LoginReply: Decodable { let account: LoggedInAccount }
    private struct ErrorBody: Decodable { let error: String? }

    /// Every account on the Mac, with whether it is logged in.
    func accounts() async throws -> [PublishAccount] {
        try JSONDecoder().decode(AccountsReply.self, from: try await send("GET", "/api/creation/publish/accounts", body: nil)).accounts
    }

    func login(_ site: PlatformLoginSite, cookies: [HTTPCookie]) async throws -> LoggedInAccount {
        let body: [String: Any] = ["platform": site.rawValue, "cookies": site.cookieJSON(cookies)]
        return try JSONDecoder().decode(LoginReply.self, from: try await send("POST", "/api/creation/accounts/login", body: body)).account
    }

    func send(_ method: String, _ path: String, body: [String: Any]?) async throws -> Data {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let base = components.percentEncodedPath.hasSuffix("/") ? String(components.percentEncodedPath.dropLast()) : components.percentEncodedPath
        components.percentEncodedPath = base + path
        var request = URLRequest(url: components.url!)
        request.httpMethod = method
        // 薯薯 opens the platform with the cookies to see who logged in.
        request.timeoutInterval = 60
        if !token.isEmpty { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error
            throw NSError(domain: "PlatformLogin", code: status, userInfo: [NSLocalizedDescriptionKey: message ?? "请求失败（\(status)）"])
        }
        return data
    }
}
