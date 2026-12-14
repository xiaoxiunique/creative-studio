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
  /// Mac 回执里的素材 ID：逐个落盘，重试时已传完的附件不再重复上传。
  var receiptId: String?
  /// 拷贝进持久化队列前，指向原临时文件供聊天流立刻预览。
  var previewPath: String? = nil

  func localURL(in directory: URL) -> URL? {
    if let file { return directory.appending(path: file) }
    if let previewPath { return URL(filePath: previewPath) }
    return nil
  }

  var isStaging: Bool {
    (file == nil && previewPath != nil)
      || (attachments?.contains { $0.file == nil && $0.previewPath != nil } == true)
  }

  /// 作品页提交时一次性传完草稿附件，拿回执里的素材 ID。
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
  func send(_ item: Upload, directory: URL,
    onProgress: (@Sendable (Double) -> Void)? = nil) async throws -> Material? {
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
    let observer = onProgress.map(UploadProgressObserver.init)
    let (data, response) = try await URLSession.shared.upload(for: req, fromFile: file, delegate: observer)
    try check(response, data: data)
    return try JSONDecoder().decode(Material.self, from: data)
  }
}

/// 把 URLSession 的上行字节数换成 0…1 的进度。
private final class UploadProgressObserver: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let report: @Sendable (Double) -> Void
  init(_ report: @escaping @Sendable (Double) -> Void) { self.report = report }

  func urlSession(_ session: URLSession, task: URLSessionTask,
    didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
    guard totalBytesExpectedToSend > 0 else { return }
    report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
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
    }.map(Self.adoptReceipts).sorted { $0.capturedAt < $1.capturedAt }
  }

  /// 旧版本只记下整条消息的 uploadedIds；按顺序把它们分回每个附件，
  /// 这样升级后不会把已经传过的素材再传一遍。
  private static func adoptReceipts(_ item: Upload) -> Upload {
    guard var children = item.attachments, children.contains(where: { $0.receiptId == nil }),
      let ids = item.uploadedIds
    else { return item }
    var rest = Array(ids.dropFirst((item.existingIds ?? []).count))
    for position in children.indices where children[position].receiptId == nil {
      guard !rest.isEmpty else { break }
      children[position].receiptId = rest.removeFirst()
    }
    var updated = item
    updated.attachments = children
    return updated
  }
  private func manifest(_ item: Upload) -> URL { directory.appending(path: item.id + ".json") }
  func enqueue(
    id: String = UUID().uuidString, project: String, kind: MaterialKind, text: String? = nil, file: URL? = nil,
    workId: String? = nil, conversationId: String? = nil, versionN: Int? = nil, jobId: String? = nil, interrupt: Bool? = nil, nextDraft: Bool? = nil, attachments: [Upload]? = nil, existingIds: [String]? = nil
  ) throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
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

  func enqueueMessage(id: String = UUID().uuidString, project: String, text: String, files: [Take], ids: [String] = [],
    workId: String? = nil, conversationId: String? = nil, versionN: Int? = nil, jobId: String? = nil, interrupt: Bool = false, nextDraft: Bool = false, attachmentIds: [String] = []) async throws {
    try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    var children: [Upload] = []
    do {
      for (index, take) in files.enumerated() {
        let id = attachmentIds.indices.contains(index) ? attachmentIds[index] : UUID().uuidString
        let url = directory.appending(path: id).appendingPathExtension(take.url.pathExtension)
        try await Self.copyOffMain(take.url, url)
        // 队列里的副本也要有原比例和时长：附件发出去之前就能按原比例占位、显示时长。
        await MediaProbe.local(Take(kind: take.kind, url: url))
        children.append(Upload(id: id, projectId: project, kind: take.kind,
          capturedAt: Date().ISO8601Format(.init(includingFractionalSeconds: true)),
          file: url.lastPathComponent, text: nil, workId: nil))
      }
      try enqueue(id: id, project: project, kind: .note, text: text, workId: workId, conversationId: conversationId, versionN: versionN, jobId: jobId, interrupt: interrupt, nextDraft: nextDraft, attachments: children, existingIds: ids)
    } catch {
      for name in children.compactMap(\.file) { try? FileManager.default.removeItem(at: directory.appending(path: name)) }
      if let missing = error as? CocoaError, missing.code == .fileReadNoSuchFile {
        throw StudioError.message("素材已不在手机上，请重新录制或选择")
      }
      throw error
    }
  }

  func status(_ item: Upload) -> String {
    if item.isStaging { return "正在准备素材…" }
    if preparing == item.id {
      let children = item.attachments ?? []
      let done = children.filter { $0.receiptId != nil }.count
      if done > 0 { return "正在上传素材 · \(done)/\(children.count)" }
      return "正在上传素材…"
    }
    if sending == item.id { return "正在同步…" }
    if item.nextDraft == true { return "下一轮草稿 · 未发送" }
    if let failure = item.failure { return "同步失败 · " + failure }
    let children = item.attachments ?? []
    let done = children.filter { $0.receiptId != nil }.count
    if done > 0 { return "待同步 · \(done)/\(children.count) 已上传" }
    return "待同步 · 已保存在手机"
  }

  /// 每个附件自己的上传进度，界面画细环用；0…1。
  private(set) var progress: [String: Double] = [:]
  /// 正在传的附件：失败或取消之后，迟到的进度回调不能再把它点亮。
  private var uploading: Set<String> = []
  func fraction(_ id: String) -> Double? { progress[id] }
  func failed(_ item: Upload) -> Bool { item.failure != nil }

  func remove(_ item: Upload) throws {
    try FileManager.default.removeItem(at: manifest(item))
    for name in ([item] + (item.attachments ?? [])).compactMap(\.file) {
      try? FileManager.default.removeItem(at: directory.appending(path: name))
    }
    for id in [item.id] + (item.attachments ?? []).map(\.id) {
      progress[id] = nil
      uploading.remove(id)
    }
    items.removeAll { $0.id == item.id }
  }
  /// 调试清空用：丢掉手机上所有待同步的素材。
  func removeAll() {
    try? FileManager.default.removeItem(at: directory)
    items = []
    progress = [:]
  }
  private func persist(_ item: Upload) throws {
    guard let i = items.firstIndex(where: { $0.id == item.id }) else { return }
    try JSONEncoder().encode(item).write(to: manifest(item), options: .atomic)
    items[i] = item
  }

  /// 重试整条消息，或者只重试其中一个附件。
  func retry(_ item: Upload, text: String? = nil, child: Upload? = nil) throws {
    guard item.failure != nil || child != nil else { return }
    var updated = item
    if let text {
      guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        || item.attachments?.isEmpty == false || item.existingIds?.isEmpty == false
      else { throw StudioError.message("请发送素材或文字") }
      updated.text = text
    }
    if let child {
      guard var children = updated.attachments,
        let index = children.firstIndex(where: { $0.id == child.id })
      else { return }
      children[index].failure = nil
      updated.attachments = children
      progress[child.id] = nil
    } else {
      updated.attachments = (updated.attachments ?? []).map { child in
        var cleared = child
        if cleared.receiptId == nil { cleared.failure = nil }
        return cleared
      }
    }
    updated.failure = nil
    updated.rejected = nil
    if let children = updated.attachments,
      !children.isEmpty, children.allSatisfy({ $0.receiptId != nil }) {
      updated.uploadedIds = merged(updated)
    }
    try persist(updated)
  }

  /// 还有附件没拿到回执，且这条消息没有需要人工处理的失败。
  private func needsPrepare(_ item: Upload) -> Bool {
    guard item.nextDraft != true, item.failure == nil, let children = item.attachments else { return false }
    // 没有附件（纯文字）也要 prepare 一次，把 existingIds 变成 uploadedIds。
    return item.uploadedIds == nil || children.contains { $0.receiptId == nil }
  }

  private func merged(_ item: Upload) -> [String] {
    (item.existingIds ?? []) + (item.attachments ?? []).compactMap(\.receiptId)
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
    case let file as CocoaError where file.code == .fileNoSuchFile || file.code == .fileReadNoSuchFile:
      updated.failure = "找不到本地素材，请删除这条消息并重新选择素材"
      updated.rejected = true
    case is DecodingError: updated.failure = "无法读取回执，请检查 Mac 客户端版本"
    default: throw error
    }
    try persist(updated)
  }

  /// 能在附件上标出来的错误；断网、超时之类的返回 nil，留给在线监听自动续传。
  private nonisolated static func reason(_ error: Error) -> String? {
    switch error {
    case StudioError.rejected(let reason), StudioError.message(let reason): reason
    case let file as CocoaError where file.code == .fileNoSuchFile || file.code == .fileReadNoSuchFile:
      "找不到本地素材，请重新选择"
    case is DecodingError: "无法读取回执，请检查 Mac 客户端版本"
    default: nil
    }
  }

  func prepare(projects: Set<String>, upload: (Upload) async throws -> Material?) async throws {
    try await prepare(projects: projects) { child, _ in try await upload(child) }
  }

  // The upload lane remains available while the previous chat waits for the agent.
  func prepare(projects: Set<String>,
    upload: (Upload, @escaping @Sendable (Double) -> Void) async throws -> Material?) async throws {
    guard preparing == nil else { return }
    defer { preparing = nil }
    while let current = items.first(where: {
      projects.contains($0.projectId) && needsPrepare($0)
    }) {
      try Task.checkCancellation()
      preparing = current.id
      var item = current
      var children = item.attachments ?? []
      for position in children.indices {
        var child = children[position]
        guard child.receiptId == nil else { continue }
        let id = child.id
        do {
          try Task.checkCancellation()
          uploading.insert(id)
          progress[id] = 0
          let saved = try await upload(child) { [weak self] value in
            Task { @MainActor in
              guard let self, self.uploading.contains(id) else { return }
              self.progress[id] = max(self.progress[id] ?? 0, min(1, value))
            }
          }
          uploading.remove(id)
          guard let saved, saved.clientId == child.id, saved.projectId == child.projectId else {
            throw StudioError.message("未收到对应素材的回执")
          }
          child.receiptId = saved.id
          child.failure = nil
          progress[id] = 1
          children[position] = child
          item.attachments = children
          item.uploadedIds = merged(item)
          // 传完一个就落盘：中途断网重试时，前面的附件不会重传。
          try persist(item)
        } catch is CancellationError {
          uploading.remove(id)
          progress[id] = nil
          throw CancellationError()
        } catch {
          uploading.remove(id)
          progress[id] = nil
          // 断网时进度停在这里，附件保持「待同步」；联网后的下一轮 drain 从这一张继续。
          guard let failure = Self.reason(error) else { throw error }
          child.failure = failure
          children[position] = child
          item.attachments = children
          item.uploadedIds = merged(item)
          item.failure = "\(children.filter { $0.failure != nil }.count) 份附件没传完"
          if let missing = error as? CocoaError,
            missing.code == .fileNoSuchFile || missing.code == .fileReadNoSuchFile { item.rejected = true }
          try persist(item)
        }
      }
      item.attachments = children
      item.uploadedIds = merged(item)
      item.failure = children.contains { $0.failure != nil }
        ? "\(children.filter { $0.failure != nil }.count) 份附件没传完" : nil
      try persist(item)
    }
  }

  func drain(projects: Set<String>, preparedOnly: Bool = false,
    send: (Upload) async throws -> Void) async throws {
    try await drain(projects: projects, preparedOnly: preparedOnly) { item, _ in try await send(item) }
  }

  func drain(projects: Set<String>, preparedOnly: Bool = false,
    send: (Upload, @escaping @Sendable (Double) -> Void) async throws -> Void) async throws {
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
        let id = item.id
        try await send(item) { [weak self] value in
          Task { @MainActor in
            guard let self else { return }
            self.progress[id] = max(self.progress[id] ?? 0, min(1, value))
          }
        }
        try remove(item)
      } catch { try failed(item, error) }
    }
  }
}
