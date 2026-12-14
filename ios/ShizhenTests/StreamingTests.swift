import Foundation
import Testing
@testable import Shizhen

@Test func streamingSnapshotsAndStopDoNotRegressOrDuplicateTheOutgoingBatch() throws {
  let first = ProjectReply(status: "pending", revision: 0, userText: "写一段", batchId: "batch",
    id: "rep", projectId: "p", text: "", createdAt: "", materialIds: [])
  #expect(!first.isSilent)
  let partial = ProjectReply(status: "pending", revision: 2, userText: first.userText, batchId: first.batchId,
    id: first.id, projectId: first.projectId, text: "海风", createdAt: "", materialIds: [])
  var replies = [partial]
  replies.mergeReply(first)
  #expect(replies == [partial])
  let upload = Upload(id: "batch", projectId: "p", kind: .note, capturedAt: "", file: nil, text: first.userText, workId: nil)
  let entries = ConversationEntry.timeline(media: [], uploads: [upload], works: [], replies: replies)
  #expect(entries.map(\.id) == ["batch"])
  var stopped = partial
  stopped.status = "stopped"
  replies.mergeReply(stopped)
  replies.mergeReply(partial)
  #expect(replies == [stopped])
  var failed = first
  failed.status = "failed"
  #expect(failed.interrupted && !failed.isSilent)
}

@Test @MainActor func optimisticBatchIdSurvivesDurableQueueReload() async throws {
  let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let queue = UploadQueue(directory: directory)
  try await queue.enqueueMessage(id: "first", project: "p", text: "海", files: [], conversationId: "a")
  try await queue.enqueueMessage(id: "second", project: "p", text: "风", files: [], conversationId: "a")
  let restored = UploadQueue(directory: directory)
  #expect(restored.pending.map(\.id) == ["first", "second"])
}

@Test func streamingMarkdownHidesDanglingMarkersAndMatchesClosedResult() {
  // 孤立列表前缀 / 标题 / 围栏不露出
  for partial in ["-", "- ", "* ", "+", "#", "##", "1.", "**", "```", "```swift", "`", "``"] {
    let rendered = AssistantText.render(partial, streaming: true)
    #expect(String(rendered.characters).isEmpty)
  }

  // 多行末尾孤立列表符号不显示也不留多余空行，且紧邻的上一行未闭合粗体也能稳定化
  let danglingList = AssistantText.render("先看两点：\n- **第一点\n-", streaming: true)
  #expect(String(danglingList.characters) == "先看两点：\n•  第一点")
  #expect(danglingList.runs.last?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)

  // 未闭合粗体与闭合后完全一致，无跳版
  let openBold = AssistantText.render("这是 **重点", streaming: true)
  let halfCloseBold = AssistantText.render("这是 **重点*", streaming: true)
  let closedBold = AssistantText.render("这是 **重点**", streaming: false)
  #expect(String(openBold.characters) == "这是 重点")
  #expect(String(halfCloseBold.characters) == "这是 重点")
  #expect(openBold == closedBold)
  #expect(halfCloseBold == closedBold)

  // 未闭合代码块与闭合代码块渲染完全一致，半截闭围栏不露反引号
  let openFenceOnly = AssistantText.render("示例：\n```swift", streaming: true)
  #expect(String(openFenceOnly.characters) == "示例：")
  let openCode = AssistantText.render("示例：\n```swift\nlet a = 1", streaming: true)
  let halfCloseFence = AssistantText.render("示例：\n```swift\nlet a = 1\n``", streaming: true)
  let closedCode = AssistantText.render("示例：\n```swift\nlet a = 1\n```", streaming: false)
  #expect(String(openCode.characters) == "示例：\nlet a = 1")
  #expect(openCode == closedCode)
  #expect(halfCloseFence == closedCode)
  #expect(closedCode.runs.last?.inlinePresentationIntent?.contains(.code) == true)

  // 未闭合行内代码和链接不露孤立标记
  let inlineCode = AssistantText.render("运行 `bun test", streaming: true)
  #expect(inlineCode == AssistantText.render("运行 `bun test`", streaming: false))
  let unclosedLink = AssistantText.render("打开 [拾帧](https://example.com/a", streaming: true)
  #expect(String(unclosedLink.characters) == "打开 拾帧")
}

@Test func proposalMaterialIdsAreNotRenderedAsUserAttachments() {
  let proposalLegacy = ProjectReply(
    userText: "做条 15 秒短片", batchId: "b1", brief: "用刚才两张图",
    id: "r1", projectId: "p", text: "好的", createdAt: "", materialIds: ["m1", "m2"])
  #expect(Conversation.userAttachmentIDs(for: proposalLegacy).isEmpty)

  let proposalWithNewPhoto = ProjectReply(
    attachmentIds: ["m3"], userText: "加上这张", batchId: "b2", brief: "三张一起剪",
    id: "r2", projectId: "p", text: "好的", createdAt: "", materialIds: ["m1", "m2", "m3"])
  #expect(Conversation.userAttachmentIDs(for: proposalWithNewPhoto) == ["m3"])

  let ordinaryLegacy = ProjectReply(
    userText: nil, batchId: "b3", id: "r3", projectId: "p", text: "", createdAt: "", materialIds: ["m1"])
  #expect(Conversation.userAttachmentIDs(for: ordinaryLegacy) == ["m1"])
}
