import AVFoundation
import Foundation

enum StudioError: LocalizedError, Equatable {
  case unauthorized, offline
  case message(String), rejected(String)
  var errorDescription: String? {
    switch self {
    case .unauthorized: "配对口令失效，请重新扫码。"
    case .offline: "请检查两端的 Tailscale 连接，并确认 Mac 上的拾帧正在运行。"
    case .message(let text), .rejected(let text): text
    }
  }
}

struct APIClient: Sendable, Equatable {
  let pairing: Pairing
  private var route: URL?
  private var endpoint: URL { route ?? pairing.base }
  init(pairing: Pairing) { self.pairing = pairing }

  func resolved() async throws -> APIClient {
    guard let host = pairing.base.host?.lowercased(), host == Pairing.desktopName else { return self }
    var address = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
    switch desktopRoute(host, &address) {
    case 0: return APIClient(pairing: pairing)
    case 1:
      var parts = URLComponents(url: pairing.base, resolvingAgainstBaseURL: false)
      parts?.host = address.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
      guard pairing.base.scheme == "http", let url = parts?.url, Pairing.isTailnet(url) else { throw StudioError.offline }
      var client = self
      client.route = url
      return client
    default: throw StudioError.offline
    }
  }

  var headers: [String: String] { ["Authorization": "Bearer " + pairing.token] }

  func request(_ path: String, query: [URLQueryItem] = [],
    cache: URLRequest.CachePolicy = .reloadIgnoringLocalCacheData) -> URLRequest {
    var url = endpoint.appending(path: path)
    if !query.isEmpty, var components = URLComponents(url: url, resolvingAgainstBaseURL: false) {
      components.queryItems = query
      if let composed = components.url { url = composed }
    }
    var r = URLRequest(url: url, cachePolicy: cache, timeoutInterval: 12)
    r.allHTTPHeaderFields = headers
    return r
  }
  func check(_ response: URLResponse, data: Data? = nil) throws {
    struct Failure: Decodable { let error: String }
    guard let status = (response as? HTTPURLResponse)?.statusCode else { throw StudioError.offline }
    if status == 401 { throw StudioError.unauthorized }
    if !(200..<300).contains(status) {
      let reason = data.flatMap { try? JSONDecoder().decode(Failure.self, from: $0) }?.error
      if (400..<500).contains(status) && ![408, 425, 429].contains(status) {
        throw StudioError.rejected(reason ?? "请求未被接受（HTTP \(status)）")
      }
      throw StudioError.message(reason ?? "电脑返回错误 \(status)")
    }
  }
  func data(_ path: String, query: [URLQueryItem] = [],
    cache: URLRequest.CachePolicy = .reloadIgnoringLocalCacheData) async throws -> Data {
    let (data, response) = try await URLSession.shared.data(for: request(path, query: query, cache: cache))
    try check(response, data: data)
    return data
  }
  /// 图片和封面允许走 URLCache：重复打开列表时不重新下载。
  func image(_ path: String) async throws -> Data {
    try await data(path, cache: .useProtocolCachePolicy)
  }
  func get<T: Decodable & Sendable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
    try JSONDecoder().decode(T.self, from: await data(path, query: query))
  }
  private func postRequest(_ path: String, _ payload: some Encodable & Sendable) throws -> URLRequest {
    var r = request(path)
    r.httpMethod = "POST"
    r.setValue("application/json", forHTTPHeaderField: "Content-Type")
    r.httpBody = try JSONEncoder().encode(payload)
    r.timeoutInterval = path.hasSuffix("/organize") || path.hasSuffix("/chat") ? 3600 : 180
    return r
  }

  func preview(_ path: String, _ payload: some Encodable & Sendable) async throws -> URL {
    let (file, response) = try await URLSession.shared.download(for: postRequest(path, payload))
    defer { try? FileManager.default.removeItem(at: file) }
    if (response as? HTTPURLResponse)?.statusCode != 200 {
      try check(response, data: try? Data(contentsOf: file))
    }
    guard response.mimeType == "audio/mp4" || response.mimeType == "video/mp4" else {
      throw StudioError.message("请更新 Mac 端后重新预览")
    }
    let url = URL.temporaryDirectory.appending(path: UUID().uuidString)
      .appendingPathExtension(response.mimeType == "audio/mp4" ? "m4a" : "mp4")
    try FileManager.default.moveItem(at: file, to: url)
    return url
  }

  func post<T: Decodable & Sendable>(_ path: String, _ payload: some Encodable & Sendable)
    async throws -> T
  {
    let (data, response) = try await URLSession.shared.data(for: postRequest(path, payload))
    try check(response, data: data)
    return try JSONDecoder().decode(T.self, from: data)
  }
  func delete(_ path: String) async throws {
    var req = request(path)
    req.httpMethod = "DELETE"
    let (data, response) = try await URLSession.shared.data(for: req)
    try check(response, data: data)
  }
  func patch(_ path: String, _ payload: some Encodable & Sendable) async throws {
    var request = try postRequest(path, payload)
    request.httpMethod = "PATCH"
    let (data, response) = try await URLSession.shared.data(for: request)
    try check(response, data: data)
  }
  func validate() async throws -> [Project] {
    struct Health: Decodable { let name: String }
    do {
      let health: Health = try await get("/api/health")
      guard health.name == "shizhen" else { throw StudioError.message("没有找到拾帧桌面端") }
      return try await get("/api/spaces")
    } catch is URLError { throw StudioError.offline }
  }
  func asset(_ path: String) -> AVURLAsset {
    AVURLAsset(url: request(path).url!, options: ["AVURLAssetHTTPHeaderFieldsKey": headers])
  }
  func video(_ path: String) -> AVPlayer {
    AVPlayer(playerItem: AVPlayerItem(asset: asset(path)))
  }
  func download(_ path: String, ext: String) async throws -> URL {
    let (file, response) = try await URLSession.shared.download(for: request(path))
    try check(response)
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + "." + ext)
    try FileManager.default.moveItem(at: file, to: url)
    return url
  }
  func socket() -> URLSessionWebSocketTask {
    var c = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
    c.scheme = c.scheme == "https" ? "wss" : "ws"
    c.path = "/ws"
    c.queryItems = [URLQueryItem(name: "token", value: pairing.token)]
    return URLSession.shared.webSocketTask(with: c.url!)
  }
}
