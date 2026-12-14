import Foundation
import Testing
@testable import Shizhen

@MainActor private func makeTestClient(port: Int = 4433, token: String = "tok_cache") throws -> APIClient {
  let link = try #require(URL(string: "shizhen://pair?url=http%3A%2F%2F100.64.0.10%3A\(port)&token=\(token)"))
  return APIClient(pairing: try Pairing(link: link))
}

@MainActor private func makeSampleProject(_ id: String = "prj_1") throws -> Project {
  let json = """
    {"id":"\(id)","name":"缓存测试","type":"personal-ip",
     "settings":{"goal":"测试","audience":"作者","destination":"xiaohongshu",
     "sources":[],"avoid":[],"triggers":[{"kind":"manual"}],"review":"","production":{"agent":"codex"}}}
    """
  return try JSONDecoder().decode(Project.self, from: Data(json.utf8))
}

@Test @MainActor func openingCachedConversationShowsCachedRepliesImmediatelyWithoutLoading() throws {
  let dir = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let client = try makeTestClient()
  let cache = ChatCache(
    fileURL: dir.appending(path: "ChatCache.json"),
    endpoint: client.pairing.base.absoluteString,
    token: client.pairing.token)
  let repliesA = [
    ProjectReply(conversationId: "cnv_a", userText: "第一段想法", batchId: "b1",
      id: "r1", projectId: "prj_1", text: "收到，我们先看开场。", createdAt: "2026-12-14T01:00:00Z", materialIds: []),
  ]
  let repliesB = [
    ProjectReply(conversationId: "cnv_b", userText: "第二段口播", batchId: "b2",
      id: "r2", projectId: "prj_1", text: "已整理成口播稿。", createdAt: "2026-12-14T01:05:00Z", materialIds: []),
  ]
  cache.storeReplies(repliesA, for: "cnv_a")
  cache.storeReplies(repliesB, for: "cnv_b")

  let studio = Studio(cache: cache, api: client)
  studio.projects = [try makeSampleProject()]
  studio.projectId = "prj_1"

  // 切到有缓存的对话 A：首帧立即呈现缓存内容，不显示加载占位，也不触发重建 NavigationStack。
  studio.openConversation("cnv_a")
  #expect(studio.conversationID == "cnv_a")
  #expect(studio.replies == repliesA)
  #expect(!studio.loadingChat)
  #expect(studio.returnToChat == 0)

  // 切到有缓存的对话 B：首帧立即呈现 B 的缓存内容。
  studio.openConversation("cnv_b")
  #expect(studio.conversationID == "cnv_b")
  #expect(studio.replies == repliesB)
  #expect(!studio.loadingChat)
  #expect(studio.returnToChat == 0)

  // 切到未缓存的对话 C：不显示旧消息，进入轻量占位而非欢迎页。
  studio.openConversation("cnv_c")
  #expect(studio.conversationID == "cnv_c")
  #expect(studio.replies.isEmpty)
  #expect(studio.loadingChat)

  // 从子页面返回对话才递增 returnToChat。
  studio.openConversation("cnv_a", popToRoot: true)
  #expect(studio.replies == repliesA)
  #expect(studio.returnToChat == 1)
}

@Test @MainActor func refreshWithIdenticalPayloadDoesNotReplaceCurrentChat() throws {
  let dir = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let client = try makeTestClient()
  let cache = ChatCache(
    fileURL: dir.appending(path: "ChatCache.json"),
    endpoint: client.pairing.base.absoluteString,
    token: client.pairing.token)
  let replies = [
    ProjectReply(conversationId: "cnv_a", userText: "拍日落", batchId: "b1",
      id: "r1", projectId: "prj_1", text: "好主意。", createdAt: "2026-12-14T01:00:00Z", materialIds: []),
  ]
  cache.storeReplies(replies, for: "cnv_a")

  let studio = Studio(cache: cache, api: client)
  studio.projectId = "prj_1"
  studio.openConversation("cnv_a")

  // 刷新返回相同内容时不触发替换。
  let unchanged = studio.applyChatUpdate(
    conversationID: "cnv_a", workID: nil, replies: replies, workChat: nil)
  #expect(!unchanged)
  #expect(studio.replies == replies)

  // 有新增消息时才替换并更新缓存。
  let updated = replies + [
    ProjectReply(conversationId: "cnv_a", userText: "加字幕", batchId: "b2",
      id: "r2", projectId: "prj_1", text: "已安排字幕。", createdAt: "2026-12-14T01:02:00Z", materialIds: []),
  ]
  let changed = studio.applyChatUpdate(
    conversationID: "cnv_a", workID: nil, replies: updated, workChat: nil)
  #expect(changed)
  #expect(studio.replies == updated)
  #expect(cache.replies(for: "cnv_a") == updated)

  // 作品对话同理：相同内容不替换，有变化才替换。
  let workChat = WorkConversation(
    brief: "三步合一",
    turns: [WorkConversation.Turn(seq: 1, message: "快一点", reply: "好的", versionN: 1, shot: nil, at: nil, mentions: nil)])
  #expect(studio.applyChatUpdate(conversationID: "wrk_1", workID: "wrk_1", replies: [], workChat: workChat))
  #expect(!studio.applyChatUpdate(conversationID: "wrk_1", workID: "wrk_1", replies: [], workChat: workChat))
}

@Test @MainActor func chatCachePersistsAcrossColdLaunchAndClearsCleanly() throws {
  let dir = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let file = dir.appending(path: "ChatCache.json")
  let client = try makeTestClient()
  let project = try makeSampleProject()
  let summary = ConversationSummary(id: "cnv_b", title: "第二段口播", updatedAt: "2026-12-14T01:05:00Z", workId: nil)
  let material = Material(
    id: "mat_1", capturedAt: "2026-12-14T01:00:00Z", kind: .note,
    projectId: project.id, file: nil, text: "随记", clientId: nil)
  let repliesB = [
    ProjectReply(conversationId: "cnv_b", userText: "继续写", batchId: "b2",
      id: "r2", projectId: project.id, text: "这是上次冷启动前的记录。", createdAt: "2026-12-14T01:05:00Z", materialIds: []),
  ]

  let firstCache = ChatCache(fileURL: file, endpoint: client.pairing.base.absoluteString, token: client.pairing.token)
  firstCache.storeProjectContext(
    projects: [project], projectId: project.id, conversations: [summary],
    materials: [material], works: [], selectedID: "cnv_b")
  firstCache.storeReplies(repliesB, for: "cnv_b")
  #expect(FileManager.default.fileExists(atPath: file.path))

  // 模拟冷启动：从磁盘 JSON 重建 ChatCache 与 Studio，首帧立刻恢复上次对话。
  let coldCache = ChatCache(fileURL: file, endpoint: client.pairing.base.absoluteString, token: client.pairing.token)
  let coldStudio = Studio(cache: coldCache, api: client)
  #expect(coldStudio.projectId == project.id)
  #expect(coldStudio.conversationID == "cnv_b")
  #expect(coldStudio.replies == repliesB)
  #expect(coldStudio.materials == [material])
  #expect(!coldStudio.loadingChat)

  // 不同 token 不串缓存。
  let isolated = ChatCache(fileURL: file, endpoint: client.pairing.base.absoluteString, token: "other_token")
  #expect(!isolated.hasReplies(for: "cnv_b"))

  // 清空所有数据时同步清理内存和磁盘缓存。
  coldCache.clear()
  #expect(!coldCache.hasReplies(for: "cnv_b"))
  #expect(!FileManager.default.fileExists(atPath: file.path))
}
