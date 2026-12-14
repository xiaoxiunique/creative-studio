import Foundation

/// 按对话缓存聊天记录：内存留最近打开过的对话，磁盘留一份在 Application Support，冷启动秒开上次对话。
@MainActor final class ChatCache {
  struct Entry: Codable, Equatable, Sendable {
    var replies: [ProjectReply]?
    var workChat: WorkConversation?
    var touchedAt: Date
  }

  struct Snapshot: Codable, Equatable, Sendable {
    var endpoint: String?
    var token: String?
    var projectId: String?
    var selectedByProject: [String: String] = [:]
    var projects: [Project] = []
    var conversationsByProject: [String: [ConversationSummary]] = [:]
    var materialsByProject: [String: [Material]] = [:]
    var worksByProject: [String: [Work]] = [:]
    var entries: [String: Entry] = [:]
  }

  static let maxEntries = 40
  let fileURL: URL
  private(set) var snapshot: Snapshot

  init(fileURL: URL = ChatCache.defaultURL(ephemeral: false), endpoint: String? = nil, token: String? = nil) {
    self.fileURL = fileURL
    if let data = try? Data(contentsOf: fileURL),
      let loaded = try? JSONDecoder().decode(Snapshot.self, from: data),
      loaded.endpoint == endpoint, loaded.token == token
    {
      snapshot = loaded
    } else {
      snapshot = Snapshot(endpoint: endpoint, token: token)
    }
  }

  nonisolated static func defaultURL(ephemeral: Bool) -> URL {
    URL.applicationSupportDirectory.appending(path: ephemeral ? "ChatCache-dev.json" : "ChatCache.json")
  }

  func replies(for conversationID: String) -> [ProjectReply]? {
    guard var entry = snapshot.entries[conversationID], let replies = entry.replies else { return nil }
    entry.touchedAt = Date()
    snapshot.entries[conversationID] = entry
    return replies
  }

  func workChat(for workID: String) -> WorkConversation? {
    guard var entry = snapshot.entries[workID], let chat = entry.workChat else { return nil }
    entry.touchedAt = Date()
    snapshot.entries[workID] = entry
    return chat
  }

  func hasReplies(for conversationID: String) -> Bool {
    snapshot.entries[conversationID]?.replies != nil
  }

  func hasWorkChat(for workID: String) -> Bool {
    snapshot.entries[workID]?.workChat != nil
  }

  func conversations(for projectId: String) -> [ConversationSummary] {
    snapshot.conversationsByProject[projectId] ?? []
  }

  func materials(for projectId: String) -> [Material] {
    snapshot.materialsByProject[projectId] ?? []
  }

  func works(for projectId: String) -> [Work] {
    snapshot.worksByProject[projectId] ?? []
  }

  func lastConversation(for projectId: String) -> String? {
    snapshot.selectedByProject[projectId]
  }

  @discardableResult
  func storeReplies(_ replies: [ProjectReply], for conversationID: String, persist: Bool = true) -> Bool {
    guard !conversationID.isEmpty else { return false }
    var entry = snapshot.entries[conversationID] ?? Entry(replies: nil, workChat: nil, touchedAt: Date())
    if entry.replies == replies { return false }
    entry.replies = replies
    entry.touchedAt = Date()
    snapshot.entries[conversationID] = entry
    trim()
    if persist { save() }
    return true
  }

  @discardableResult
  func storeWorkChat(_ chat: WorkConversation, for workID: String, persist: Bool = true) -> Bool {
    guard !workID.isEmpty else { return false }
    var entry = snapshot.entries[workID] ?? Entry(replies: nil, workChat: nil, touchedAt: Date())
    if entry.workChat == chat { return false }
    entry.workChat = chat
    entry.touchedAt = Date()
    snapshot.entries[workID] = entry
    trim()
    if persist { save() }
    return true
  }

  func rememberSelection(projectId: String, conversationID: String?) {
    guard !projectId.isEmpty else { return }
    var changed = false
    if snapshot.projectId != projectId {
      snapshot.projectId = projectId
      changed = true
    }
    if snapshot.selectedByProject[projectId] != conversationID {
      snapshot.selectedByProject[projectId] = conversationID
      changed = true
    }
    if changed { save() }
  }

  func storeProjectContext(
    projects: [Project],
    projectId: String,
    conversations: [ConversationSummary],
    materials: [Material],
    works: [Work],
    selectedID: String?
  ) {
    var changed = false
    if snapshot.projects != projects { snapshot.projects = projects; changed = true }
    if !projectId.isEmpty {
      if snapshot.projectId != projectId { snapshot.projectId = projectId; changed = true }
      if snapshot.conversationsByProject[projectId] != conversations {
        snapshot.conversationsByProject[projectId] = conversations
        changed = true
      }
      if snapshot.materialsByProject[projectId] != materials {
        snapshot.materialsByProject[projectId] = materials
        changed = true
      }
      if snapshot.worksByProject[projectId] != works {
        snapshot.worksByProject[projectId] = works
        changed = true
      }
      if snapshot.selectedByProject[projectId] != selectedID {
        snapshot.selectedByProject[projectId] = selectedID
        changed = true
      }
    }
    if changed { save() }
  }

  func remove(conversationID: String) {
    var changed = false
    if snapshot.entries.removeValue(forKey: conversationID) != nil { changed = true }
    for (projectId, selected) in snapshot.selectedByProject where selected == conversationID {
      snapshot.selectedByProject.removeValue(forKey: projectId)
      changed = true
    }
    if changed { save() }
  }

  func clear(endpoint: String? = nil, token: String? = nil) {
    let nextEndpoint = endpoint ?? snapshot.endpoint
    let nextToken = token ?? snapshot.token
    snapshot = Snapshot(endpoint: nextEndpoint, token: nextToken)
    try? FileManager.default.removeItem(at: fileURL)
  }

  func resetIdentity(endpoint: String?, token: String?) {
    if snapshot.endpoint == endpoint && snapshot.token == token { return }
    clear(endpoint: endpoint, token: token)
  }

  private func trim() {
    guard snapshot.entries.count > Self.maxEntries else { return }
    let sorted = snapshot.entries.sorted { $0.value.touchedAt > $1.value.touchedAt }
    snapshot.entries = Dictionary(uniqueKeysWithValues: sorted.prefix(Self.maxEntries).map { ($0.key, $0.value) })
  }

  func save() {
    guard let data = try? JSONEncoder().encode(snapshot) else { return }
    let dir = fileURL.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try? data.write(to: fileURL, options: .atomic)
  }
}
