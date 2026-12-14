import Foundation
import Observation

struct Upload: Codable, Identifiable, Sendable {
  let id: String
  let projectId: String
  let kind: MaterialKind
  let capturedAt: String
  let file: String?
  var text: String?
  let workId: String?
  var conversationId: String?
  var versionN: Int?
  var jobId: String?
  var interrupt: Bool?
  var nextDraft: Bool?
  var uploadedIds: [String]?
  var rejected: Bool?
  var failure: String?
  var attachments: [Upload]?
  var existingIds: [String]?

  @MainActor func receipts(send: (Upload) async throws -> Material?) async throws -> [String] {
    var ids = existingIds ?? []
    for child in attachments ?? [] {
      guard let saved = try await send(child), saved.clientId == child.id, saved.projectId == projectId
      else { throw StudioError.message("未收到对应素材的回执") }
      ids.append(saved.id)
    }
    return ids
  }
  var path: String {
    // Recordings queued by older versions are still ordinary video materials.
    return file == nil ? "/api/materials/text" : "/api/materials"
  }
  var fields: [String: String] {
    var dict = [
      "projectId": projectId, "kind": kind.rawValue, "clientId": id, "capturedAt": capturedAt,
    ]
    dict["text"] = text
    return dict
  }
}

extension APIClient {
  static func multipart(_ item: Upload, file: URL, boundary: String) throws -> URL {
    let tmp = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    try Data().write(to: tmp)
    do {
      let handle = try FileHandle(forWritingTo: tmp)
      defer { try? handle.close() }
      func write(_ text: String) throws { try handle.write(contentsOf: Data(text.utf8)) }
      for (key, value) in item.fields {
        try write(
          "--\(boundary)\r\nContent-Disposition: form-data; name=\"\(key)\"\r\n\r\n\(value)\r\n")
      }
      try write(
        "--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(file.lastPathComponent)\"\r\nContent-Type: application/octet-stream\r\n\r\n"
      )
      let source = try FileHandle(forReadingFrom: file)
      defer { try? source.close() }
      while let chunk = try source.read(upToCount: 512 * 1024), !chunk.isEmpty {
        try handle.write(contentsOf: chunk)
      }
      try write("\r\n--\(boundary)--\r\n")
      return tmp
    } catch {
      try? FileManager.default.removeItem(at: tmp)
      throw error
    }
  }
  func send(_ item: Upload, directory: URL) async throws -> Material? {
    guard let name = item.file else {
      return try await post(item.path, item.fields) as Material
    }
    let boundary = UUID().uuidString
    let file = try Self.multipart(item, file: directory.appending(path: name), boundary: boundary)
    defer { try? FileManager.default.removeItem(at: file) }
    var req = request(item.path)
    req.httpMethod = "POST"
    req.timeoutInterval = 600
    req.setValue("multipart/form-data; boundary=" + boundary, forHTTPHeaderField: "Content-Type")
    let (data, response) = try await URLSession.shared.upload(for: req, fromFile: file)
    try check(response, data: data)
    return try JSONDecoder().decode(Material.self, from: data)
  }
}

@MainActor @Observable final class UploadQueue {
  let directory: URL
  private(set) var items: [Upload]
  var pending: [Upload] { items.filter { $0.nextDraft != true } }
  func inFlight(_ item: Upload) -> Bool { sending == item.id || preparing == item.id }

  private(set) var sending: String?
  private(set) var preparing: String?
  init(directory: URL = URL.applicationSupportDirectory.appending(path: "Uploads")) {
    self.directory = directory
    let files =
      (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil))
      ?? []
    items = files.filter { $0.pathExtension == "json" }.compactMap {
      try? JSONDecoder().decode(Upload.self, from: Data(contentsOf: $0))
    }.sorted { $0.capturedAt < $1.capturedAt }
  }
  private func manifest(_ item: Upload) -> URL { directory.appending(path: item.id + ".json") }
  func enqueue(
    project: String, kind: MaterialKind, text: String? = nil, file: URL? = nil,
    workId: String? = nil, conversationId: String? = nil, versionN: Int? = nil, jobId: String? = nil, interrupt: Bool? = nil, nextDraft: Bool? = nil, attachments: [Upload]? = nil, existingIds: [String]? = nil
  ) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let id = UUID().uuidString
    var name: String?
    if let file {
      let dest = directory.appending(path: id).appendingPathExtension(file.pathExtension)
      try FileManager.default.copyItem(at: file, to: dest)
      name = dest.lastPathComponent
    }
    // Multi-selection can enqueue several attachments within the same millisecond.
    let now = Date()
    let previous = items.last.flatMap { try? Date($0.capturedAt, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) }
    let stamp = max(now, previous?.addingTimeInterval(0.002) ?? now)
    let item = Upload(
      id: id, projectId: project, kind: kind, capturedAt: stamp.ISO8601Format(.init(includingFractionalSeconds: true)), file: name,
      text: text, workId: workId, conversationId: conversationId, versionN: versionN, jobId: jobId, interrupt: interrupt, nextDraft: nextDraft, attachments: attachments, existingIds: existingIds)
    try JSONEncoder().encode(item).write(to: manifest(item), options: .atomic)
    items.append(item)
  }
  /// 拷贝放到后台线程：短视频几十兆，留在主线程会让点发送的那一下卡住。
  private nonisolated static func copyOffMain(_ from: URL, _ to: URL) async throws {
    try await Task.detached(priority: .userInitiated) {
      try FileManager.default.copyItem(at: from, to: to)
    }.value
  }

  func enqueueMessage(project: String, text: String, files: [Take], ids: [String] = [],
    workId: String? = nil, conversationId: String? = nil, versionN: Int? = nil, jobId: String? = nil, interrupt: Bool = false, nextDraft: Bool = false) async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var children: [Upload] = []
    do {
      for take in files {
        let id = UUID().uuidString
        let url = directory.appending(path: id).appendingPathExtension(take.url.pathExtension)
        try await Self.copyOffMain(take.url, url)
        children.append(Upload(id: id, projectId: project, kind: take.kind,
          capturedAt: Date().ISO8601Format(.init(includingFractionalSeconds: true)),
          file: url.lastPathComponent, text: nil, workId: nil))
      }
      try enqueue(project: project, kind: .note, text: text, workId: workId, conversationId: conversationId, versionN: versionN, jobId: jobId, interrupt: interrupt, nextDraft: nextDraft, attachments: children, existingIds: ids)
    } catch {
      for name in children.compactMap(\.file) { try? FileManager.default.removeItem(at: directory.appending(path: name)) }
      if let missing = error as? CocoaError, missing.code == .fileReadNoSuchFile {
        throw StudioError.message("素材已不在手机上，请重新录制或选择")
      }
      throw error
    }
  }

  func status(_ item: Upload) -> String {
    if preparing == item.id { return "正在上传素材…" }
    if sending == item.id { return "正在同步…" }
    if item.nextDraft == true { return "下一轮草稿 · 未发送" }
    if let failure = item.failure { return "同步失败 · " + failure }
    return "待同步 · 已保存在手机"
  }
  func remove(_ item: Upload) throws {
    try FileManager.default.removeItem(at: manifest(item))
    for name in ([item] + (item.attachments ?? [])).compactMap(\.file) {
      try? FileManager.default.removeItem(at: directory.appending(path: name))
    }
    items.removeAll { $0.id == item.id }
  }
  /// 调试清空用：丢掉手机上所有待同步的素材。
  func removeAll() {
    try? FileManager.default.removeItem(at: directory)
    items = []
  }
  private func persist(_ item: Upload) throws {
    guard let i = items.firstIndex(where: { $0.id == item.id }) else { return }
    try JSONEncoder().encode(item).write(to: manifest(item), options: .atomic)
    items[i] = item
  }

  func retry(_ item: Upload, text: String? = nil) throws {
    guard item.failure != nil else { return }
    var updated = item
    if let text {
      guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || item.attachments?.isEmpty == false || item.existingIds?.isEmpty == false
      else { throw StudioError.message("请发送素材或文字") }
      updated.text = text
    }
    updated.failure = nil
    updated.rejected = nil
    try persist(updated)
  }

  private func failed(_ item: Upload, _ error: Error) throws {
    var updated = item
    switch error {
    case StudioError.rejected where item.jobId != nil && item.uploadedIds != nil:
      updated.nextDraft = true
      updated.interrupt = false
    case StudioError.rejected(let reason):
      updated.failure = reason + (item.attachments == nil ? " · 请删除后重新上传" : " · 请修改或删除，无法直接重试")
      updated.rejected = true
    case StudioError.message(let reason): updated.failure = reason
    case let file as CocoaError where file.code == .fileReadNoSuchFile:
      updated.failure = "找不到本地素材，请删除这条消息并重新选择素材"
      updated.rejected = true
    case is DecodingError: updated.failure = "无法读取回执，请检查 Mac 客户端版本"
    default: throw error
    }
    try persist(updated)
  }

  // The upload lane remains available while the previous chat waits for the agent.
  func prepare(projects: Set<String>, upload: (Upload) async throws -> Material?) async throws {
    guard preparing == nil else { return }
    defer { preparing = nil }
    while let item = items.first(where: {
      projects.contains($0.projectId) && $0.nextDraft != true && $0.attachments != nil && $0.uploadedIds == nil && $0.failure == nil
    }) {
      try Task.checkCancellation()
      preparing = item.id
      do {
        var ready = item
        ready.uploadedIds = try await item.receipts(send: upload)
        try persist(ready)
      } catch { try failed(item, error) }
    }
  }

  func drain(projects: Set<String>, preparedOnly: Bool = false, send: (Upload) async throws -> Void) async throws {
    guard sending == nil else { return }
    defer { sending = nil }
    var attempted: Set<String> = []
    while let item = items.first(where: {
      projects.contains($0.projectId) && $0.nextDraft != true && !attempted.contains($0.id) &&
        ($0.failure == nil || ($0.attachments == nil && $0.rejected != true))
    }) {
      if preparedOnly && item.attachments != nil && item.uploadedIds == nil { return }
      try Task.checkCancellation()
      sending = item.id
      attempted.insert(item.id)
      do {
        try await send(item)
        try remove(item)
      } catch { try failed(item, error) }
    }
  }
}
