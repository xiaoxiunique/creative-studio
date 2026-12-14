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
