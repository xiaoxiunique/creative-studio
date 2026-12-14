import Foundation
import Network

enum PairingError: LocalizedError, Equatable, Sendable {
    case notShizhenQRCode
    case invalidServerAddress
    case nonTailscaleAddress
    case missingToken

    var errorDescription: String? {
        switch self {
        case .notShizhenQRCode:
            "这不是拾帧的配对二维码，请在 Mac 上打开拾帧「设置 → 连接手机」再扫。"
        case .invalidServerAddress:
            "这个配对码里的服务器地址格式不对，请在 Mac 上重新打开配对码后再试。"
        case .nonTailscaleAddress:
            "这个配对码不是 Tailscale 地址。请确认 Mac 和手机连上同一个 Tailscale 网络后，重新扫描 Mac 上的配对码。"
        case .missingToken:
            "这个配对码缺少访问令牌，请在 Mac 上重新生成配对码后再扫。"
        }
    }
}

struct PairingLink: Equatable, Sendable {
    let url: URL
    let token: String

    var normalizedURLString: String {
        var text = url.absoluteString
        while text.hasSuffix("/") {
            text.removeLast()
        }
        return text
    }

    init(rawValue: String) throws {
        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, let link = URL(string: trimmed) else {
            throw PairingError.notShizhenQRCode
        }
        try self.init(url: link)
    }

    init(url link: URL) throws {
        guard let components = URLComponents(url: link, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "shizhen",
              components.host?.lowercased() == "pair"
        else {
            throw PairingError.notShizhenQRCode
        }

        func queryItem(_ name: String) -> String? {
            components.queryItems?.first(where: { $0.name == name })?.value
        }

        guard let rawTarget = queryItem("url")?.trimmingCharacters(in: .whitespacesAndNewlines),
              let targetURL = URL(string: rawTarget),
              let scheme = targetURL.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = targetURL.host, !host.isEmpty,
              targetURL.user == nil, targetURL.password == nil,
              targetURL.query == nil, targetURL.fragment == nil,
              targetURL.path.isEmpty || targetURL.path == "/"
        else {
            throw PairingError.invalidServerAddress
        }

        guard Self.isTailscaleHost(host) else {
            throw PairingError.nonTailscaleAddress
        }

        guard let token = queryItem("token"),
              !token.isEmpty,
              !token.contains(where: \.isWhitespace)
        else {
            throw PairingError.missingToken
        }

        self.url = targetURL
        self.token = token
    }

    static func isTailscaleHost(_ host: String) -> Bool {
        let lower = host.lowercased()
        if lower.hasSuffix(".ts.net") {
            return true
        }
        guard let ip = IPv4Address(lower) else { return false }
        let bytes = ip.rawValue
        return bytes[0] == 100 && (64...127).contains(bytes[1])
    }
}
