import Foundation
import Network
import Security

struct Pairing: Codable, Equatable, Sendable {
  let base: URL
  let token: String
  static let desktopName = "notmac-mini.tail73e096.ts.net"

  // Upgrade only this Mac's previous address, never redirect another pairing's credentials.
  private static func desktopURL(_ url: URL) -> URL {
    guard url.host == "100.92.130.20", var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)
    else { return url }
    parts.host = desktopName
    return parts.url ?? url
  }

  static func isTailnet(_ url: URL) -> Bool {
    if url.host?.lowercased() == desktopName { return true }
    guard let host = url.host, let ip = IPv4Address(host) else { return false }
    return ip.rawValue[0] == 100 && (64...127).contains(ip.rawValue[1])
  }
  init(link: URL) throws {
    let c = URLComponents(url: link, resolvingAgainstBaseURL: false)
    func item(_ key: String) -> String? { c?.queryItems?.first { $0.name == key }?.value }
    guard c?.scheme == "shizhen", c?.host == "pair",
      let raw = item("url"), let url = URL(string: raw),
      ["http", "https"].contains(url.scheme), url.host != nil,
      url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
      ["", "/"].contains(url.path),
      let key = item("token"), !key.isEmpty, !key.contains(where: \.isWhitespace)
    else { throw StudioError.message("请用电脑上「设置」里的拾帧配对码。") }
    guard Self.isTailnet(url) else {
      throw StudioError.message("请让 Mac 和 iPhone 连上同一个 Tailscale 网络，重新扫描拾帧配对码。")
    }
    base = Self.desktopURL(url)
    token = key
  }

  private static var key: [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "com.xiaoxiunique.shizhen", kSecAttrAccount as String: "desktop",
    ]
  }
  #if DEBUG
    static var ephemeralDevelopmentPairing: Pairing? {
      guard let raw = ProcessInfo.processInfo.environment["SHIZHEN_DEV_PAIRING"]?.trimmingCharacters(in: .whitespacesAndNewlines),
        !raw.isEmpty, let url = URL(string: raw)
      else { return nil }
      return try? Pairing(link: url)
    }

    // Staged by the trusted Mac in the app's private tmp directory after install.
    static func importDevelopmentLink(at file: URL, save: (Pairing) throws -> Void) throws -> Pairing {
      let raw = try String(contentsOf: file, encoding: .utf8)
      defer { try? FileManager.default.removeItem(at: file) }
      guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)) else {
        throw StudioError.message("调试配对链接无效")
      }
      let pairing = try Pairing(link: url)
      try save(pairing)
      return pairing
    }
  #endif

  static func load() -> Pairing? {
    #if DEBUG
      if let ephemeral = ephemeralDevelopmentPairing { return ephemeral }
      let file = URL.temporaryDirectory.appending(path: "shizhen-device-pairing")
      if let installed = try? importDevelopmentLink(at: file, save: { try $0.store() }) {
        return installed
      }
    #endif
    var query = key
    query[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
      let data = result as? Data,
      let saved = try? JSONDecoder().decode(Self.self, from: data), isTailnet(saved.base)
    else { return nil }
    let updated = desktopURL(saved.base)
    if updated == saved.base { return saved }
    let migrated = Pairing(base: updated, token: saved.token)
    try? migrated.store()
    return migrated
  }
  private init(base: URL, token: String) {
    self.base = base
    self.token = token
  }
  func store() throws {
    let values: [String: Any] = [
      kSecValueData as String: try JSONEncoder().encode(self),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(Self.key as CFDictionary, values as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(Self.key.merging(values) { _, v in v } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw StudioError.message("配对信息保存失败，请重试。") }
  }
  static func clear() { SecItemDelete(key as CFDictionary) }
}
