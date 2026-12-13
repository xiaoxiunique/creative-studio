import Foundation
import Observation

struct Upload: Codable, Identifiable, Sendable {
  let id: String
  let projectId: String
  let kind: MaterialKind
  let capturedAt: String
  let file, text, workId: String?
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
  private(set) var sending: String?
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
    workId: String? = nil, attachments: [Upload]? = nil, existingIds: [String]? = nil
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
      text: text, workId: workId, attachments: attachments, existingIds: existingIds)
    try JSONEncoder().encode(item).write(to: manifest(item), options: .atomic)
    items.append(item)
  }
  func enqueueMessage(project: String, text: String, files: [Take], ids: [String] = []) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var children: [Upload] = []
    do {
      for take in files {
        let id = UUID().uuidString
        let url = directory.appending(path: id).appendingPathExtension(take.url.pathExtension)
        try FileManager.default.copyItem(at: take.url, to: url)
        children.append(Upload(id: id, projectId: project, kind: take.kind,
          capturedAt: Date().ISO8601Format(.init(includingFractionalSeconds: true)),
          file: url.lastPathComponent, text: nil, workId: nil))
      }
      try enqueue(project: project, kind: .note, text: text, attachments: children, existingIds: ids)
    } catch {
      for name in children.compactMap(\.file) { try? FileManager.default.removeItem(at: directory.appending(path: name)) }
      throw error
    }
  }

  func status(_ item: Upload) -> String {
    if sending == item.id { return "正在同步…" }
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
  func drain(projects: Set<String>, send: (Upload) async throws -> Void) async throws {
    guard sending == nil else { return }
    defer { sending = nil }
    var attempted: Set<String> = []
    var blocked: Set<String> = []
    while let item = items.first(where: {
      projects.contains($0.projectId) && !blocked.contains($0.projectId) && !attempted.contains($0.id)
    }) {
      try Task.checkCancellation()
      sending = item.id
      attempted.insert(item.id)
      do {
        try await send(item)
        try remove(item)
      } catch StudioError.message(let reason) {
        if item.attachments != nil { blocked.insert(item.projectId) }
        if let i = items.firstIndex(where: { $0.id == item.id }) {
          items[i].failure = reason
          try JSONEncoder().encode(items[i]).write(to: manifest(item), options: .atomic)
        }
      }
    }
  }
}
