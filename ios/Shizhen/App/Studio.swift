import Foundation
import Observation

enum Connection: String {
  case checking = "连接中"
  case online = "电脑在线"
  case offline = "电脑离线"
  case unauthorized = "请重新配对"
}
struct Revision: Encodable {
  var versionN: Int
  var segmentIds: [String]
  var instruction: String
  var agent: Maker
}
struct Feedback: Encodable {
  var versionN: Int
  var atSec: Double
  var text: String
}
struct StartBrief: Encodable {
  var brief: String
  var materialIds: [String]
  var proposalId: String?
  var conversationId: String?
}

enum StudioSheet: String, Identifiable {
  case materials, profile, queue
  var id: String { rawValue }
}

enum ProposalPhase: Equatable {
  case ready, starting, started(String)
}

struct ProposalProgress {
  private var phases: [String: ProposalPhase] = [:]

  func phase(for proposal: ProjectReply, replies: [ProjectReply]) -> ProposalPhase {
    if let id = proposal.workId ?? replies.first(where: { $0.proposalId == proposal.id })?.workId {
      return .started(id)
    }
    return phases[proposal.id] ?? .ready
  }

  mutating func begin(_ proposal: ProjectReply, replies: [ProjectReply]) -> Bool {
    guard phase(for: proposal, replies: replies) == .ready else { return false }
    phases[proposal.id] = .starting
    return true
  }

  mutating func finish(_ id: String, workID: String?) {
    phases[id] = workID.map(ProposalPhase.started)
  }
}

private struct OrganizeMaterialsRequest: Encodable, Sendable {
  let projectId: String
  let tzOffset: Int
  let force: Bool
}

private struct ProjectChatRequest: Encodable, Sendable {
  let conversationId: String?
  let batchId: String
  let tzOffset: Int
  let text: String?
  let materialIds: [String]
}

@MainActor @Observable final class Studio {
  private static var isEphemeralDebug: Bool {
    #if DEBUG
      Pairing.ephemeralDevelopmentPairing != nil
    #else
      false
    #endif
  }
  private(set) var api: APIClient?
  let cache: ChatCache
  @ObservationIgnored private var outbox = Task<Void, Never> {}
  @ObservationIgnored private var coalescing = false
  @ObservationIgnored private var groupsKey = ""
  var projects: [Project] =
    Studio.isEphemeralDebug ? [] :
    (UserDefaults.standard.data(forKey: "projects")
    .flatMap { try? JSONDecoder().decode([Project].self, from: $0) } ?? [])
  {
    didSet {
      if !Studio.isEphemeralDebug && projects != oldValue {
        UserDefaults.standard.set(try? JSONEncoder().encode(projects), forKey: "projects")
      }
    }
  }
  var projectId = Studio.isEphemeralDebug ? "" : (UserDefaults.standard.string(forKey: "project") ?? "") {
    didSet {
      if !Studio.isEphemeralDebug {
        UserDefaults.standard.set(projectId, forKey: "project")
      }
    }
  }
  var current: Project? { projects.first { $0.id == projectId } }
  var materials: [Material] = []
  var materialGroups: [MaterialDayGroup] = []
  var materialGroupsNeedOrganize = false
  var organizingMaterials = false
  var replies: [ProjectReply] = []
  private(set) var proposals = ProposalProgress()
  var conversations: [ConversationSummary] = []
  /// 左侧对话抽屉：开合状态，以及右滑时手指拖出的距离。
  var drawerOpen = false
  var drawerDrag: CGFloat = 0
  private(set) var selectedID: String?
  var conversationID: String { selectedID ?? projectId }
  var activeConversation: ConversationSummary? { conversations.first { $0.id == conversationID } }
  /// 作品自己的对话（没有来源对话的旧作品），消息走作品接口。
  var chatWork: Work? { films.first { $0.id == conversationID } }
  /// 这条对话里开工的作品：进度卡、制作提问和回答都挂在这里。
  var conversationWorks: [Work] { films.filter { ($0.conversationId ?? $0.id) == conversationID } }
  /// 从作品库点开时，对话滚到这张作品卡。
  var focusWork: String?
  /// 旧版作品对话的缓存。页面已经并入作品卡，只留给缓存读取，不再单独显示。
  private(set) var workChat: WorkConversation?
  var references: [String: [String]] = [:]
  var returnToChat = 0
  var loadingChat: Bool {
    let id = conversationID
    guard !id.isEmpty else { return false }
    if cache.hasReplies(for: id) { return false }
    if !projectReplies.isEmpty || !chatUploads.isEmpty { return false }
    return api != nil && state != .offline
  }

  /// 本对话里有作品正在等用户回答制作提问；一旦本地开始发送回答，提示立刻收起。
  var awaitingQuestion: (work: Work, job: Job, question: String)? {
    guard !chatUploads.contains(where: { $0.failure == nil && $0.rejected != true }) else { return nil }
    for work in conversationWorks {
      guard let task = job(work.id), task.active else { continue }
      if let line = task.log.last(where: { $0.hasPrefix("等你回复：") || $0.hasPrefix("你：") }),
        line.hasPrefix("等你回复：") {
        let text = String(line.dropFirst("等你回复：".count)).trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { return (work, task, text) }
      }
    }
    return nil
  }

  init(cache: ChatCache? = nil, api: APIClient? = Pairing.load().map(APIClient.init)) {
    self.api = api
    self.cache = cache ?? ChatCache(
      fileURL: ChatCache.defaultURL(ephemeral: Self.isEphemeralDebug),
      endpoint: api?.pairing.base.absoluteString,
      token: api?.pairing.token)
    restoreFromCache()
  }

  private func restoreFromCache() {
    if projects.isEmpty && !cache.snapshot.projects.isEmpty {
      projects = cache.snapshot.projects
    }
    if projectId.isEmpty, let cachedProject = cache.snapshot.projectId, !cachedProject.isEmpty {
      projectId = cachedProject
    }
    if !projectId.isEmpty {
      restoreCachedProject(projectId)
    }
  }

  private func restoreCachedProject(_ id: String) {
    let cachedConversations = cache.conversations(for: id)
    if conversations != cachedConversations { conversations = cachedConversations }
    let cachedMaterials = cache.materials(for: id)
    if !cachedMaterials.isEmpty { materials = cachedMaterials }
    let cachedWorks = cache.works(for: id)
    if !cachedWorks.isEmpty { works = cachedWorks }
    // 缓存只认当前配对，比全局 UserDefaults 更可信；两者一致时没有区别。
    let remembered = Self.isEphemeralDebug
      ? cache.lastConversation(for: id)
      : (cache.lastConversation(for: id) ?? UserDefaults.standard.string(forKey: "chat." + id))
    let target = remembered ?? cachedConversations.first?.id
    selectedID = target
    let activeID = target ?? id
    if let cachedReplies = cache.replies(for: activeID) {
      replies = cachedReplies
      workChat = nil
    } else if let cachedWork = cache.workChat(for: activeID) {
      workChat = cachedWork
      replies = []
    } else {
      replies = []
      workChat = nil
    }
  }
  private var staging: [Upload] = []
  var chatUploads: [Upload] {
    let queued = Set(pendingUploads.map(\.id))
    return (pendingUploads + staging.filter { !queued.contains($0.id) })
      .filter { ($0.conversationId ?? $0.workId ?? $0.projectId) == conversationID }
  }

  nonisolated static func makeStagedUpload(
    id: String,
    project: String,
    text: String,
    files: [Take],
    childIDs: [String],
    ids: [String],
    workId: String?,
    conversationId: String,
    versionN: Int?,
    jobId: String?,
    interrupt: Bool,
    now: Date = Date()
  ) -> Upload {
    let stamp = now.ISO8601Format(.init(includingFractionalSeconds: true))
    let children = zip(childIDs, files).map { childID, take in
      Upload(id: childID, projectId: project, kind: take.kind, capturedAt: stamp,
        file: nil, text: nil, workId: nil, previewPath: take.url.path)
    }
    return Upload(id: id, projectId: project, kind: .note, capturedAt: stamp, file: nil,
      text: text, workId: workId, conversationId: conversationId, versionN: versionN,
      jobId: jobId, interrupt: interrupt, attachments: children, existingIds: ids.isEmpty ? nil : ids)
  }
  private func clearChat() {
    selectedID = nil
    conversations = []
    replies = []
    focusWork = nil
  }

  func openConversation(_ id: String, popToRoot: Bool = false, focus: String? = nil) {
    serial += 1
    let previous = conversationID
    if previous != id {
      if let cachedReplies = cache.replies(for: id) {
        if replies != cachedReplies { replies = cachedReplies }
        if workChat != nil { workChat = nil }
      } else if let cachedWork = cache.workChat(for: id) {
        if workChat != cachedWork { workChat = cachedWork }
        if !replies.isEmpty { replies = [] }
      } else {
        if !replies.isEmpty { replies = [] }
        if workChat != nil { workChat = nil }
      }
    }
    selectedID = id
    focusWork = focus
    if !Self.isEphemeralDebug { UserDefaults.standard.set(id, forKey: "chat." + projectId) }
    cache.rememberSelection(projectId: projectId, conversationID: id)
    if popToRoot { returnToChat += 1 }
    Task { await refresh() }
  }

  @discardableResult
  func applyChatUpdate(
    conversationID target: String,
    workID: String?,
    replies incomingReplies: [ProjectReply],
    workChat incomingWorkChat: WorkConversation?,
    originalReplies: [String: ProjectReply] = [:]
  ) -> Bool {
    var replaced = false
    if let workID {
      if workChat != incomingWorkChat {
        workChat = incomingWorkChat
        replaced = true
      }
      if let incomingWorkChat {
        cache.storeWorkChat(incomingWorkChat, for: workID)
      }
      if !replies.isEmpty {
        replies = []
        replaced = true
      }
      return replaced
    }
    if workChat != nil {
      workChat = nil
      replaced = true
    }
    var merged = incomingReplies
    for reply in replies where (reply.conversationId ?? reply.projectId) == target && originalReplies[reply.id] != reply {
      merged.mergeReply(reply)
    }
    if replies != merged {
      replies = merged
      replaced = true
    }
    if !target.isEmpty {
      cache.storeReplies(merged, for: target)
    }
    return replaced
  }

  /// 抽屉里长按删除：对话消息删掉，从它开工的作品保留并回到各自的对话。
  /// 作品自己就是对话时（没有来源的旧作品），删掉对话等于删作品。
  func deleteConversation(_ chat: ConversationSummary) async {
    guard let api else { return }
    do {
      try await api.delete("/api/conversations/" + chat.id)
      conversations.removeAll { $0.id == chat.id }
      cache.remove(conversationID: chat.id)
      if conversationID == chat.id {
        selectedID = nil
        replies = []
        if !Self.isEphemeralDebug { UserDefaults.standard.removeObject(forKey: "chat." + projectId) }
      }
      await refresh()
    } catch { report(error) }
  }

  /// 刷新时决定停在哪个对话。空对话不在服务端列表里：刚打开的空对话要留在原地，不能被拽回第一个。
  nonisolated static func pickConversation(_ chats: [ConversationSummary], preferred: String?, selected: String?)
    -> (summary: ConversationSummary?, emptyID: String?)
  {
    if let chat = chats.first(where: { $0.id == preferred }) { return (chat, nil) }
    if let selected, selected == preferred { return (nil, selected) }
    return (chats.first, nil)
  }

  func createConversation() async {
    guard let api, online else { return }
    let project = projectId
    do {
      let chat: ConversationSummary = try await api.post("/api/projects/\(project)/conversations", [String: String]())
      guard self.api == api, projectId == project else { return }
      cache.storeReplies([], for: chat.id)
      activeSheet = nil
      openConversation(chat.id)
    } catch { report(error) }
  }

  var works: [Work] = []
  var topics: [Topic] = []
  var jobs: [Job] = []
  var agents: [AgentInfo] = []
  var state = Connection.checking
  var online: Bool { state == .online }
  var busy: String?
  var error: String?
  var activeSheet: StudioSheet?
  var attachments: [String: [Take]] = [:]
  var showProjects = false
  var showPermissions = false
  var incoming: URL?
  let queue = UploadQueue()
  private var serial = 0

  func connect(_ link: URL) async throws {
    let client = try await APIClient(pairing: Pairing(link: link)).resolved()
    let list = try await client.validate()
    try client.pairing.store()
    reset()
    cache.resetIdentity(endpoint: client.pairing.base.absoluteString, token: client.pairing.token)
    projects = list
    if !list.contains(where: { $0.id == projectId }) { projectId = list.first?.id ?? "" }
    api = client
    state = .online
  }
  private func reset() {
    serial += 1
    for take in attachments.values.joined() { try? FileManager.default.removeItem(at: take.url) }
    attachments = [:]
    staging = []
    projects = []
    works = []
    focusWork = nil
    materials = []
    materialGroups = []
    groupsKey = ""
    materialGroupsNeedOrganize = false
    organizingMaterials = false
    clearChat()
    references = [:]
    proposals = ProposalProgress()
    topics = []
    jobs = []
    agents = []
    activeSheet = nil
    busy = nil
    error = nil
  }
  func disconnect() {
    Pairing.clear()
    api = nil
    cache.clear(endpoint: nil, token: nil)
    reset()
    state = .checking
  }
  #if DEBUG
    /// 开发调试：清空 Mac 上的创作数据和手机本地缓存，从头测流程。配对和平台账号保留。
    func resetAllData() async {
      guard let api else { return }
      struct Reset: Decodable { let backup: String }
      do {
        let _: Reset = try await api.post("/api/debug/reset", [String: String]())
        queue.removeAll()
        staging = []
        cache.clear()
        for key in UserDefaults.standard.dictionaryRepresentation().keys where key.hasPrefix("chat.") {
          UserDefaults.standard.removeObject(forKey: key)
        }
        projects = []; projectId = ""; selectedID = nil
        materials = []; materialGroups = []; groupsKey = ""
        works = []; jobs = []; topics = []
        conversations = []; replies = []; focusWork = nil
        proposals = ProposalProgress()
        await refresh()
      } catch { report(error) }
    }
  #endif
  func report(_ issue: Error) {
    if issue is CancellationError || (issue as? URLError)?.code == .cancelled { return }
    if issue as? StudioError == .unauthorized {
      state = .unauthorized
    } else if issue is URLError || issue as? StudioError == .offline {
      if state != .unauthorized { state = .offline }
    } else {
      error = issue.localizedDescription
    }
  }
  func choose(_ id: String) {
    guard id != projectId else { return }
    serial += 1
    projectId = id
    activeSheet = nil
    topics = []
    restoreCachedProject(id)
    cache.rememberSelection(projectId: id, conversationID: selectedID)
    materialGroups = []
    groupsKey = ""
    materialGroupsNeedOrganize = false
    Task { await refresh() }
  }
  func refresh() async {
    guard let api, state != .unauthorized else { return }
    serial += 1
    let revision = serial
    let original = Dictionary(uniqueKeysWithValues: replies.map { ($0.id, $0) })
    do {
      if !online {
        let client = try await api.resolved()
        guard revision == serial, self.api == api, !Task.isCancelled else { return }
        if client != api {
          self.api = client
          return // The monitor task restarts with the new route.
        }
      }
      async let allProjects: [Project] = api.get("/api/spaces")
      async let allMaterials: [Material] = api.get("/api/materials")
      async let allWorks: [Work] = api.get("/api/works")
      async let allJobs: [Job] = api.get("/api/jobs")
      let (list, media, films, tasks) = try await (allProjects, allMaterials, allWorks, allJobs)
      let id = list.contains { $0.id == projectId } ? projectId : (list.first?.id ?? "")
      let ideas: [Topic] = id.isEmpty ? [] : try await api.get("/api/projects/\(id)/topics")
      let chats: [ConversationSummary] = id.isEmpty ? [] : try await api.get("/api/projects/\(id)/conversations")
      let remembered = Self.isEphemeralDebug
        ? cache.lastConversation(for: id)
        : (cache.lastConversation(for: id) ?? UserDefaults.standard.string(forKey: "chat." + id))
      let preferred = (id == projectId ? selectedID : nil) ?? remembered
      let pick = Self.pickConversation(chats, preferred: preferred, selected: id == projectId ? selectedID : nil)
      let chat = pick.summary
      var chatReplies: [ProjectReply] = []
      if let chat {
        chatReplies = try await loadReplies(chat, project: id, api: api)
      }
      guard revision == serial, state != .unauthorized, !Task.isCancelled else { return }
      // 事件很密时，相同数据重复赋值会让整个界面重算一遍。
      if projects != list { projects = list }
      if projectId != id { projectId = id }
      if materials != media { materials = media }
      if works != films { works = films }
      if jobs != tasks { jobs = tasks }
      if topics != ideas { topics = ideas }
      if conversations != chats { conversations = chats }
      let nextSelected = chat?.id ?? pick.emptyID
      if selectedID != nextSelected { selectedID = nextSelected }
      let target = nextSelected ?? id
      // WS 或发送回执可能先于带附件尺寸的快照抵达；只补回请求期间变动的消息。
      applyChatUpdate(
        conversationID: target,
        workID: nil,
        replies: chatReplies,
        workChat: nil,
        originalReplies: original)
      cache.storeProjectContext(
        projects: list,
        projectId: id,
        conversations: chats,
        materials: media.filter { $0.projectId == id },
        works: films.filter { $0.projectId == id },
        selectedID: nextSelected)
      if state != .online { state = .online }
      // 分组只跟素材集合有关：集合没变就不再请求一次。
      let groupKey = id + ":" + self.media.map { $0.id + ":" + ($0.stage ?? "") }.joined(separator: ",")
      if !id.isEmpty && groupKey != groupsKey {
        groupsKey = groupKey
        Task { await self.loadMaterialGroups(projectId: id) }
      }
    } catch { if revision == serial { report(error) } }
  }

  func sendMessage(project: String, text: String, files: [Take] = [], ids: [String] = [], interrupt: Bool = false) throws {
    let target = conversationID
    // 没有来源对话的旧作品仍走作品接口；对话里的作品交给项目对话判断回答、修改还是新开工。
    let standalone = chatWork
    let active = interrupt
      ? conversationWorks.compactMap { job($0.id) }.first(where: { $0.active && $0.canInterject == true })
      : standalone.flatMap { job($0.id) }.flatMap { $0.active ? $0 : nil }
    if interrupt, active == nil { throw StudioError.message("制作助手还未就绪，请稍后发送") }
    if let active, active.canInterject != true { throw StudioError.message("制作助手还未就绪，请稍后发送") }
    guard !project.isEmpty, project == projectId else { throw StudioError.message("请选择项目") }
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !files.isEmpty || !ids.isEmpty else {
      throw StudioError.message("请发送素材或文字")
    }
    // 有任务在跑时把消息直接交给它（回答提问或打断）；否则交给项目对话，由助手判断下一步。
    let workId = (interrupt || standalone != nil) ? (active?.workId ?? standalone?.id) : nil
    let jobId = active?.id
    let versionN = standalone?.currentVersion
    // 连点发送时保持顺序：上一条入队完成再处理下一条。
    let batch = UUID().uuidString
    let childIDs = files.map { _ in UUID().uuidString }
    staging.append(Self.makeStagedUpload(
      id: batch, project: project, text: text, files: files, childIDs: childIDs, ids: ids,
      workId: workId, conversationId: target, versionN: versionN,
      jobId: jobId, interrupt: interrupt))
    let previous = outbox
    outbox = Task {
      _ = await previous.value
      do {
        defer { staging.removeAll { $0.id == batch } }
        try await queue.enqueueMessage(id: batch, project: project, text: text, files: files, ids: ids,
          workId: workId, conversationId: target, versionN: versionN,
          jobId: jobId, interrupt: interrupt, attachmentIds: childIDs)
        // 入队真正拷贝文件是异步的。拷贝落定之前删临时件，录像会报「文件不存在」。
        ComposerFiles.discard(files)
        Task { await drain() }
      } catch { report(error) }
    }
  }

  /// 新版 Mac 的对话接口同时带回附件尺寸，图片视频在下载前就能按原比例占位。
  private func loadReplies(_ chat: ConversationSummary, project: String, api: APIClient) async throws -> [ProjectReply] {
    struct Payload: Decodable { let projectId: String; let replies: [ProjectReply] }
    do {
      let payload: Payload = try await api.get("/api/conversations/\(chat.id)/replies")
      return payload.replies
    } catch StudioError.rejected {
      // 老版本 Mac 只有项目级接口，不带附件尺寸。
      return try await api.get("/api/projects/\(project)/replies",
        query: [URLQueryItem(name: "conversationId", value: chat.id)])
    }
  }

  func loadMaterialGroups(projectId id: String) async {
    guard let api, !id.isEmpty, state != .unauthorized else { return }
    let tzOffset = TimeZone.current.secondsFromGMT() / 60
    do {
      let result: MaterialGroupsResponse = try await api.get(
        "/api/materials/groups",
        query: [
          URLQueryItem(name: "projectId", value: id),
          URLQueryItem(name: "tzOffset", value: String(tzOffset)),
        ])
      guard self.api == api, self.projectId == id else { return }
      materialGroups = result.days
      materialGroupsNeedOrganize = result.needsOrganize
    } catch {
      // Fall back to local date+kind grouping when offline or connected to an older server.
    }
  }

  func organizeMaterials(projectId id: String, force: Bool = false) async {
    guard let api, online, !id.isEmpty, !organizingMaterials else { return }
    organizingMaterials = true
    defer { if self.api == api { organizingMaterials = false } }
    let tzOffset = TimeZone.current.secondsFromGMT() / 60
    do {
      let result: MaterialGroupsResponse = try await api.post(
        "/api/materials/organize",
        OrganizeMaterialsRequest(projectId: id, tzOffset: tzOffset, force: force))
      guard self.api == api, self.projectId == id else { return }
      materialGroups = result.days
      materialGroupsNeedOrganize = result.needsOrganize
    } catch {
      if force, self.api == api { report(error) }
    }
  }
  func monitor() async {
    guard let api else { return }
    while !online && self.api == api && state != .unauthorized && !Task.isCancelled {
      await refresh()
      if !online && self.api == api { try? await Task.sleep(for: .seconds(4)) }
    }
    guard self.api == api, !Task.isCancelled, online else { return }
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await self.events(api) }
      group.addTask {
        if let agents: [AgentInfo] = try? await api.get("/api/agents") {
          await MainActor.run { if self.api == api { self.agents = agents } }
        }
      }
      while api == self.api && state != .unauthorized && !Task.isCancelled {
        await drain()
        try? await Task.sleep(for: .seconds(online ? 25 : 4))
        if !Task.isCancelled { await refresh() }
      }
      group.cancelAll()
    }
  }
  /// 服务端事件可能每秒好几条，合并成最多 3 次/秒的刷新。
  private func refreshSoon() {
    guard !coalescing else { return }
    coalescing = true
    Task {
      try? await Task.sleep(for: .milliseconds(300))
      coalescing = false
      await refresh()
    }
  }

  private struct ReplyEvent: Decodable { let reply: ProjectReply }

  private func receive(_ message: URLSessionWebSocketTask.Message) {
    let data: Data
    switch message {
    case .string(let text): data = Data(text.utf8)
    case .data(let bytes): data = bytes
    @unknown default: return
    }
    guard let event = try? JSONDecoder().decode(ReplyEvent.self, from: data) else {
      refreshSoon()
      return
    }
    let reply = event.reply
    guard reply.projectId == projectId, (reply.conversationId ?? reply.projectId) == conversationID else { return }
    replies.mergeReply(reply)
    cache.storeReplies(replies, for: conversationID, persist: !reply.pending)
  }

  func stopReply(_ reply: ProjectReply) async {
    guard let api, let i = replies.firstIndex(where: { $0.id == reply.id && $0.pending }) else { return }
    replies[i].status = "stopped"
    cache.storeReplies(replies, for: conversationID, persist: true)
    do {
      let stopped: ProjectReply = try await api.post("/api/replies/" + reply.id + "/stop", [String: String]())
      guard self.api == api, conversationID == (reply.conversationId ?? reply.projectId) else { return }
      replies.mergeReply(stopped)
      cache.storeReplies(replies, for: conversationID, persist: true)
    } catch {
      guard self.api == api else { return }
      report(error)
      await refresh()
    }
  }

  /// 对安静收下的回合主动要求助手回复：原地进入思考态，流式回复出现在原消息下方。
  func answerReply(_ reply: ProjectReply) async {
    guard let api, let i = replies.firstIndex(where: { $0.id == reply.id && ($0.isSilent || $0.interrupted) }) else { return }
    replies[i].status = "pending"
    replies[i].error = nil
    replies[i].activity = "正在想…"
    replies[i].revision = (replies[i].revision ?? 0) + 1
    cache.storeReplies(replies, for: conversationID, persist: false)
    do {
      let tzOffset = TimeZone.current.secondsFromGMT() / 60
      let started: ProjectReply = try await api.post("/api/replies/" + reply.id + "/answer", ["tzOffset": tzOffset])
      guard self.api == api, conversationID == (reply.conversationId ?? reply.projectId) else { return }
      replies.mergeReply(started)
      cache.storeReplies(replies, for: conversationID, persist: !started.pending)
    } catch {
      guard self.api == api else { return }
      report(error)
      await refresh()
    }
  }

  private func events(_ client: APIClient) async {
    while !Task.isCancelled && state != .unauthorized && api == client {
      let socket = client.socket()
      socket.resume()
      await withTaskCancellationHandler {
        do {
          try await withCheckedThrowingContinuation {
            (continuation: CheckedContinuation<Void, Error>) in
            socket.sendPing { error in
              if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
          }
          await refresh()
          Task { await drain() }
          while !Task.isCancelled && state != .unauthorized {
            let message = try await socket.receive()
            guard api == client, !Task.isCancelled else { break }
            receive(message)
          }
        } catch {
          if !Task.isCancelled { await refresh() }
        }
        socket.cancel(with: .goingAway, reason: nil)
      } onCancel: {
        socket.cancel(with: .goingAway, reason: nil)
      }
      try? await Task.sleep(for: .seconds(2))
    }
  }
  func drain() async {
    guard online, let api, !queue.items.isEmpty else { return }
    do {
      let scope = Set(projects.map(\.id))
      try await queue.prepare(projects: scope) { child, report in
        guard self.api == api, self.online else { throw CancellationError() }
        return try await api.send(child, directory: queue.directory, onProgress: report)
      }
      guard queue.sending == nil else { return }
      try await queue.drain(projects: scope, preparedOnly: true) { item, report in
        guard self.api == api, self.online else { throw CancellationError() }
        if let ids = item.uploadedIds {
          if let job = item.jobId {
            let ack: [String: Bool] = try await api.post("/api/jobs/" + job + "/message",
              LiveRequest(message: item.text ?? "", materialIds: ids, workId: item.workId,
                batchId: item.id, interrupt: item.interrupt == true))
            guard ack["ok"] == true else { throw StudioError.message("未收到插话回执") }
            return
          }
          if let work = item.workId {
            let message = item.text ?? ""
            let job: Job = try await api.post("/api/works/\(work)/chat",
              FilmMessage(batchId: item.id, projectId: item.projectId,
                message: message.isEmpty ? "请参考补充素材" : message,
                versionN: item.versionN, at: nil, materialIds: ids))
            guard job.workId == work, job.batchId == item.id else { throw StudioError.message("未收到作品消息回执") }
            return
          }
          let reply: ProjectReply = try await api.post("/api/projects/\(item.projectId)/chat",
            ProjectChatRequest(conversationId: item.conversationId, batchId: item.id, tzOffset: TimeZone.current.secondsFromGMT() / 60,
              text: item.text, materialIds: ids))
          guard reply.batchId == item.id else { throw StudioError.message("请更新 Mac 客户端") }
          if self.api == api, projectId == item.projectId, conversationID == (item.conversationId ?? item.projectId) {
            replies.mergeReply(reply)
            cache.storeReplies(replies, for: conversationID, persist: !reply.pending)
          }
          return
        }
        if let saved = try await api.send(item, directory: queue.directory, onProgress: report),
          self.api == api, !self.materials.contains(where: { $0.id == saved.id }) {
          self.materials.insert(saved, at: 0)
        }
      }
      await refresh()
    } catch { if self.api == api { report(error) } }
  }
  func save(
    kind: MaterialKind, project: String, text: String? = nil, file: URL? = nil, work: String? = nil
  ) throws {
    guard !project.isEmpty else { throw StudioError.message("请先选择项目") }
    try queue.enqueue(project: project, kind: kind, text: text, file: file, workId: work)
    Task { await drain() }
  }
  /// 被中断、失败或取消后，按上次的要求和素材再跑一次。
  func retryFilm(_ work: Work) async {
    guard let api, online else { return }
    do {
      let _: Job = try await api.post("/api/works/" + work.id + "/retry", [String: String]())
      await refresh()
    } catch { report(error) }
  }
  @discardableResult func run(_ path: String, payload: some Encodable & Sendable, label: String) async -> Job? {
    guard let api, online, busy == nil else { return nil }
    busy = label
    defer { if self.api == api { busy = nil } }
    do {
      var job: Job = try await api.post(path, payload)
      // Long renders continue on the Mac. Events update progress without blocking other works.
      if job.active && job.videoAction != nil && self.api == api {
        await refresh()
        return job
      }
      while job.active && self.api == api {
        try await Task.sleep(for: .seconds(1.5))
        job = try await api.get("/api/jobs/" + job.id)
      }
      guard self.api == api else { return nil }
      if job.status == "failed" { error = job.error ?? "制作失败" }
      await refresh()
      return job
    } catch {
      if self.api == api { report(error) }
      return nil
    }
  }
  var projectReplies: [ProjectReply] { replies.filter { $0.projectId == projectId } }
  var pendingUploads: [Upload] { queue.pending.filter { $0.projectId == projectId } }
  var media: [Material] { materials.filter { $0.projectId == projectId } }
  var films: [Work] { works.filter { $0.projectId == projectId } }
  var ideas: [Topic] { topics.filter { $0.status == "new" && $0.projectId == projectId } }
  func job(_ id: String) -> Job? { jobs.first { $0.workId == id } }
  struct ListActionStatus: Equatable, Sendable {
    enum Tone: Equatable, Sendable { case waiting, active, failed, normal }
    let text: String
    let tone: Tone
  }

  /// 对话标题是自动生成的数量标题（如「1 段语音」「6 张照片」）且已有作品时，用作品标题。
  nonisolated static func displayConversationTitle(_ title: String, work: Work?) -> String {
    let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if let workTitle = work?.title, !workTitle.isEmpty {
      if clean.isEmpty || clean == "新对话" || isAutoCountTitle(clean) { return workTitle }
    }
    return clean.isEmpty ? (work?.title ?? "新对话") : clean
  }

  private nonisolated static func isAutoCountTitle(_ text: String) -> Bool {
    let parts = text.split(separator: "、", omittingEmptySubsequences: false)
    guard !parts.isEmpty else { return false }
    let units = ["张照片", "张截图", "个视频", "段语音"]
    return parts.allSatisfy { part in
      let trimmed = part.trimmingCharacters(in: .whitespaces)
      guard let unit = units.first(where: { trimmed.hasSuffix($0) }) else { return false }
      let countPart = trimmed.dropLast(unit.count).trimmingCharacters(in: .whitespaces)
      return !countPart.isEmpty && countPart.allSatisfy(\.isNumber)
    }
  }

  /// 抽屉/侧栏行副标题：只在需要用户行动或正在制作时出现，用简短人话，不堆叠内部版本号和草稿术语。
  func listActionStatus(for work: Work) -> ListActionStatus? {
    if let task = job(work.id) {
      if task.active {
        if let line = task.log.last(where: { $0.hasPrefix("等你回复：") || $0.hasPrefix("你：") }),
          line.hasPrefix("等你回复：") {
          return ListActionStatus(text: "等你回复", tone: .waiting)
        }
        return ListActionStatus(text: "制作中", tone: .active)
      }
      if task.outcome != nil {
        return ListActionStatus(text: "制作失败", tone: .failed)
      }
    }
    guard let n = work.currentVersion, let version = work.current else { return nil }
    if let motion = version.motion {
      if !motion.passed { return ListActionStatus(text: "待修正", tone: .normal) }
      if motion.draft { return nil }
    }
    let published = (work.publications ?? []).contains { $0.versionN == n && $0.status == "success" }
    if published { return nil }
    return ListActionStatus(text: "待审片", tone: .normal)
  }

  func status(_ work: Work) -> String {
    if let upload = queue.items.first(where: { $0.workId == work.id && $0.projectId == work.projectId && $0.nextDraft != true }) {
      return (upload.jobId == nil ? "视频 · " : "插话 · ") + queue.status(upload)
    }
    if !online { return "状态未知 · 电脑未连接" }
    if let task = job(work.id) {
      if task.active {
        if let line = task.log.last(where: { $0.hasPrefix("等你回复：") || $0.hasPrefix("你：") }),
          line.hasPrefix("等你回复：") {
          return "等你回复"
        }
        return task.status == "queued" ? "排队中" : "制作中" + (task.stage.map { " · " + $0.label } ?? "")
      }
      if let outcome = task.outcome {
        return outcome + (task.finishedLabel.map { " · " + $0 } ?? "")
      }
    }
    guard let n = work.currentVersion else { return "待制作 · 继续创作" }
    if let motion = work.current?.motion {
      if !motion.passed { return "v\(n) · 画面待修正" }
      if motion.draft { return "草稿 v\(n) · 历史版本" }
    }
    let published = (work.publications ?? []).filter { $0.versionN == n && $0.status == "success" }
    if !published.isEmpty {
      let names = published.map { ["xiaohongshu": "小红书", "douyin": "抖音", "channels": "视频号",
        "kuaishou": "快手", "weibo": "微博", "bilibili": "哔哩哔哩"][$0.platform] ?? $0.platform }
      return "v\(n) · 已发布 " + names.joined(separator: "、")
    }
    return "v\(n) · " + (work.preparedVersion == n ? "发布包已就绪" : "待审片")
  }
}

extension Studio {
  /// 用户点「开始制作」：直接用助手提议里的要求开工，不再经过一次对话判断。
  func startProposal(_ reply: ProjectReply) async {
    let origin = conversationID
    guard let api, online, let brief = reply.brief, reply.projectId == projectId,
      proposals.begin(reply, replies: replies) else { return }
    do {
      guard !brief.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
        throw StudioError.message("请填写制作要求")
      }
      let job: Job = try await api.post("/api/projects/\(reply.projectId)/brief",
        StartBrief(brief: brief, materialIds: reply.materialIds ?? [], proposalId: reply.id, conversationId: origin))
      guard self.api == api else { return }
      proposals.finish(reply.id, workID: job.workId ?? job.resultWorkId)
      if conversationID == origin { await refresh() }
    } catch {
      guard self.api == api else { return }
      proposals.finish(reply.id, workID: nil)
      report(error)
    }
  }
}
