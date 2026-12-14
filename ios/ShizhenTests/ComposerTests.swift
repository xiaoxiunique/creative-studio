@preconcurrency import AVFoundation
import Foundation
import Testing
@testable import Shizhen

@Test func composerActionFollowsContent() {
  #expect(ComposerAction.resolve(text: " \n", fileCount: 0) == .microphone)
  #expect(ComposerAction.resolve(text: "保留原声", fileCount: 0) == .send)
  #expect(ComposerAction.resolve(text: "", fileCount: 1) == .send)
  #expect(ComposerAction.resolve(text: "", fileCount: 1, requiresText: true) == .blocked)
  #expect(ComposerAction.resolve(text: String(repeating: "字", count: 2001), fileCount: 1) == .send)
}

@Test @MainActor func cameraIgnoresDraft() {
  let input = ComposerInput(text: .constant("保留原声"), files: .constant([])) {}
  #expect(input.attachmentCamera.script == nil)
}

@Test @MainActor func composerRemovesOnlyTheChosenCopy() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  var files: [Take] = []
  for name in ["frame.jpg", "walk.mp4", "notes.pdf"] {
    let url = folder.appending(path: name)
    try Data([42]).write(to: url)
    let file = Take(kind: ComposerFiles.kind(url), url: url)
    ComposerFiles.append(file, to: &files)
    ComposerFiles.append(file, to: &files)
  }
  #expect(files.map(\.kind) == [.photo, .video, .note])
  let movie = files[1]
  ComposerFiles.remove(movie, from: &files)
  #expect(!FileManager.default.fileExists(atPath: movie.url.path))
  #expect(files.map(\.kind) == [.photo, .note])
  let queue = UploadQueue(directory: folder.appending(path: "queue"))
  try await queue.enqueueMessage(project: "p", text: "一起发", files: files)
  ComposerFiles.clear(&files)
  #expect(files.isEmpty)
  let children = try #require(queue.items.first?.attachments)
  #expect(children.count == 2)
  for child in children {
    let name = try #require(child.file)
    #expect(try Data(contentsOf: queue.directory.appending(path: name)) == Data([42]))
  }
}

@Test @MainActor func discardWaitsUntilTheQueueHasItsCopy() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let source = folder.appending(path: UUID().uuidString + ".mov")
  try Data([7]).write(to: source)
  let take = Take(kind: .video, url: source)
  let queue = UploadQueue(directory: folder.appending(path: "queue"))
  try await queue.enqueueMessage(project: "p", text: "口播", files: [take])
  ComposerFiles.discard([take])
  #expect(!FileManager.default.fileExists(atPath: source.path))
  let child = try #require(queue.items.first?.attachments?.first)
  let name = try #require(child.file)
  #expect(try Data(contentsOf: queue.directory.appending(path: name)) == Data([7]))
}

@Test @MainActor func retakeOnlyReplacesOnSuccessAndTransferKeepsFile() throws {
  let first = URL.temporaryDirectory.appending(path: UUID().uuidString + ".mov")
  let next = URL.temporaryDirectory.appending(path: UUID().uuidString + ".mov")
  defer {
    try? FileManager.default.removeItem(at: first)
    try? FileManager.default.removeItem(at: next)
  }
  try Data([1]).write(to: first)
  try Data([2]).write(to: next)
  var clip = RecordedClip()
  clip.replace(with: Take(kind: .video, url: first))
  clip.replace(with: nil)
  #expect(clip.take?.url == first)
  #expect(FileManager.default.fileExists(atPath: first.path))
  clip.replace(with: Take(kind: .video, url: next))
  #expect(!FileManager.default.fileExists(atPath: first.path))
  let transferred = clip.transfer()
  clip.discard()
  #expect(clip.take == nil)
  #expect(transferred?.url == next)
  #expect(FileManager.default.fileExists(atPath: next.path))
}

@Test @MainActor func failedEnqueueKeepsChosenFiles() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let kept = folder.appending(path: UUID().uuidString + ".mov")
  try Data([7]).write(to: kept)
  let missing = folder.appending(path: UUID().uuidString + ".mov")
  let queue = UploadQueue(directory: folder.appending(path: "queue"))
  await #expect(throws: (any Error).self) {
    try await queue.enqueueMessage(project: "p", text: "口播",
      files: [Take(kind: .video, url: kept), Take(kind: .video, url: missing)])
  }
  #expect(queue.items.isEmpty)
  #expect(FileManager.default.fileExists(atPath: kept.path))
}

@MainActor private final class TestCapture: VoiceCapture {
  let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
  let currentTime: TimeInterval = 3.25
  var isRecording = false
  func record() -> Bool { isRecording = true; return true }
  func stop() { isRecording = false }
  func updateMeters() {}
  func averagePower(forChannel channelNumber: Int) -> Float { -22 }
}

@Test @MainActor func composerCancelDeletesRecording() throws {
  let recorder = TestCapture()
  try Data([1]).write(to: recorder.url)
  defer { try? FileManager.default.removeItem(at: recorder.url) }
  let voice = VoiceMemo()
  try voice.begin(recorder)
  #expect(voice.recording)
  #expect(voice.sample())
  #expect(voice.elapsed == 3)
  #expect(voice.levels.count == 1)
  voice.cancel()
  voice.cancel()
  #expect(!voice.recording && !recorder.isRecording)
  #expect(!FileManager.default.fileExists(atPath: recorder.url.path))
}

@Test @MainActor func composerFinishPreservesVoiceUntilRemoved() throws {
  let recorder = TestCapture()
  try Data([1]).write(to: recorder.url)
  defer { try? FileManager.default.removeItem(at: recorder.url) }
  let voice = VoiceMemo()
  try voice.begin(recorder)
  let take = try #require(voice.finish())
  #expect(take.kind == .voice)
  voice.cancel()
  #expect(FileManager.default.fileExists(atPath: take.url.path))
  var files = [take]
  ComposerFiles.remove(take, from: &files)
  #expect(!FileManager.default.fileExists(atPath: take.url.path))
}

@Test func onlyAClearLeftSwipeOpensWorks() {
  #expect(Conversation.isWorksSwipe(CGSize(width: -120, height: 10)))
  #expect(!Conversation.isWorksSwipe(CGSize(width: 120, height: 0)))
  #expect(!Conversation.isWorksSwipe(CGSize(width: -40, height: 0)))
  #expect(!Conversation.isWorksSwipe(CGSize(width: -120, height: -90)))
  #expect(!Conversation.isWorksSwipe(CGSize(width: -120, height: 50)))
}

@Test func proposalLocksImmediatelyAndUnlocksOnlyOnFailure() {
  let reply = ProjectReply(brief: "做成短片", id: "idea", projectId: "p", text: "提议",
    createdAt: "", materialIds: [])
  var progress = ProposalProgress()
  #expect(progress.phase(for: reply, replies: []) == .ready)
  #expect(progress.begin(reply, replies: []) == true)
  #expect(progress.phase(for: reply, replies: []) == .starting)
  #expect(progress.begin(reply, replies: []) == false)
  progress.finish(reply.id, workID: nil)
  #expect(progress.begin(reply, replies: []) == true)
  progress.finish(reply.id, workID: "w1")
  #expect(progress.phase(for: reply, replies: []) == .started("w1"))
  #expect(progress.begin(reply, replies: []) == false)
}

@Test func proposalResolvesOnlyItsOwnMacReceiptAfterReload() throws {
  let replies = try JSONDecoder().decode([ProjectReply].self, from: Data("""
    [
      {"id":"a","projectId":"p","brief":"提议一","text":"","createdAt":""},
      {"id":"b","projectId":"p","brief":"提议二","text":"","createdAt":""},
      {"id":"c","projectId":"p","workId":"other","text":"","createdAt":""},
      {"id":"d","projectId":"p","proposalId":"b","workId":"w2","text":"","createdAt":""}
    ]
    """.utf8))
  var progress = ProposalProgress()
  #expect(progress.phase(for: replies[0], replies: replies) == .ready)
  #expect(progress.phase(for: replies[1], replies: replies) == .started("w2"))
  #expect(progress.begin(replies[1], replies: replies) == false)
}

@Test @MainActor func voiceMeterIsBoundedAndCancelResetsNextTake() throws {
  let voice = VoiceMemo()
  let recorder = TestCapture()
  try Data([1]).write(to: recorder.url)
  defer { try? FileManager.default.removeItem(at: recorder.url) }
  try voice.begin(recorder)
  for _ in 0..<100 { _ = voice.sample() }
  #expect(voice.levels.count == 64)
  #expect(voice.levels.allSatisfy { $0 > 0 && $0 <= 1 })
  voice.cancel()
  #expect(!voice.sample())
  #expect(voice.finish() == nil)
  #expect(!FileManager.default.fileExists(atPath: recorder.url.path))
  try voice.begin(recorder)
  #expect(voice.elapsed == 0 && voice.levels.isEmpty)
  voice.cancel()
}

@Test func prompterFallsBackToTimedScrollingOnFailure() {
  #expect(SpeechFollower.State.listening.followsSpeech)
  #expect(!SpeechFollower.State.failed("连续失败").followsSpeech)
  #expect(!SpeechFollower.State.unavailable("未授权").followsSpeech)
}

@Test @MainActor func pendingQueueIncludesAllProjectsButNoDrafts() throws {
  let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let queue = UploadQueue(directory: directory)
  try queue.enqueue(project: "p1", kind: .note, text: "第一条")
  try queue.enqueue(project: "p2", kind: .note, text: "下一轮", nextDraft: true)
  try queue.enqueue(project: "p2", kind: .note, text: "另一项目")
  #expect(queue.pending.map(\.projectId) == ["p1", "p2"])
  try queue.remove(queue.pending[1])
  #expect(queue.pending.count == 1 && queue.items.count == 2)
}

@Test @MainActor func queuedChatKeepsItsDestinationAfterRestart() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "随记", files: [], conversationId: "idea")
  try await queue.enqueueMessage(project: "p", text: "改开头", files: [], workId: "w", conversationId: "w", versionN: 3)
  let restored = UploadQueue(directory: folder)
  #expect(restored.items.map(\.conversationId) == ["idea", "w"])
  #expect(restored.items.last?.versionN == 3)
  #expect(restored.items.first?.workId == nil)
}

@Test func quietReceiptIsNotAnAssistantBubble() {
  let note = ProjectReply(userText: "下雨了", id: "r", projectId: "p", text: "", createdAt: "", materialIds: [])
  #expect(note.isSilent)
  let card = ProjectReply(workId: "w", id: "a", projectId: "p", text: "", createdAt: "", materialIds: [])
  #expect(!card.isSilent)
}

@Test func scriptRecordingCarriesEditedDraftBackToComposer() {
  #expect(ScriptTake.mergeDraft(message: ScriptTake.defaultMessage, into: "") == nil)
  #expect(ScriptTake.mergeDraft(message: "   ", into: "原有草稿") == nil)
  #expect(ScriptTake.mergeDraft(message: "开头加快节奏", into: "") == "开头加快节奏")
  #expect(ScriptTake.mergeDraft(message: "开头加快节奏", into: "先拍封面") == "先拍封面\n开头加快节奏")
  #expect(ScriptTake.mergeDraft(message: "开头加快节奏", into: "先拍封面\n开头加快节奏") == "先拍封面\n开头加快节奏")
}

@MainActor private final class FakeCamera: CameraControlling {
  let session = AVCaptureSession()
  var startedURL: URL?
  var pendingDone: ((URL?) -> Void)?
  var discarded = false

  func start() {}
  func stop() {}
  func flip() {}
  func capturePhoto(_ done: @escaping (Data?) -> Void) { done(nil) }
  func listen(_ handler: ((CMSampleBuffer) -> Void)?) {}

  func startVideo(to url: URL, done: @escaping (URL?) -> Void) {
    startedURL = url
    pendingDone = done
    discarded = false
    try? Data([1, 2, 3]).write(to: url)
  }

  func stopVideo() -> Bool { pendingDone != nil }

  func discardVideo() -> Bool {
    discarded = true
    return pendingDone != nil
  }

  func finish(_ url: URL?) {
    let done = pendingDone
    pendingDone = nil
    done?(url)
  }
}

@Test @MainActor func cameraDiscardRecordingResetsStateAndDeletesFile() throws {
  let fake = FakeCamera()
  var finished: [Take?] = []
  let recorder = CameraRecorder(camera: fake) { finished.append($0) }

  recorder.toggleRecording()
  #expect(recorder.recording)
  let firstURL = try #require(fake.startedURL)
  #expect(FileManager.default.fileExists(atPath: firstURL.path))

  recorder.discardRecording()
  #expect(!recorder.recording)
  #expect(recorder.busy)
  #expect(recorder.elapsed == 0)
  #expect(recorder.prompterReset == 1)
  #expect(fake.discarded)

  fake.finish(firstURL)
  #expect(!recorder.busy)
  #expect(recorder.problem.isEmpty)
  #expect(finished.isEmpty)
  #expect(!FileManager.default.fileExists(atPath: firstURL.path))

  recorder.toggleRecording()
  let secondURL = try #require(fake.startedURL)
  defer { try? FileManager.default.removeItem(at: secondURL) }
  recorder.toggleRecording()
  fake.finish(secondURL)
  #expect(finished.count == 1)
  #expect(finished[0]?.url == secondURL)
}

@Test @MainActor func stagedMediaUploadShowsImmediatelyBeforeCopyFinishes() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let clip = folder.appending(path: "big.mov")
  try Data([9, 8, 7]).write(to: clip)
  let take = Take(kind: .video, url: clip)

  let queue = UploadQueue(directory: folder.appending(path: "queue"))
  let staged = Studio.makeStagedUpload(
    id: "batch-1", project: "p", text: "", files: [take], childIDs: ["child-1"], ids: [],
    workId: nil, conversationId: "cnv-1", versionN: nil, jobId: nil, interrupt: false)
  #expect(staged.isStaging)
  #expect(queue.status(staged) == "正在准备素材…")
  #expect(staged.attachments?.first?.id == "child-1")
  #expect(staged.attachments?.first?.localURL(in: queue.directory) == clip)

  try await queue.enqueueMessage(
    id: "batch-1", project: "p", text: "", files: [take], conversationId: "cnv-1", attachmentIds: ["child-1"])
  let persisted = try #require(queue.pending.first)
  #expect(!persisted.isStaging)
  #expect(persisted.id == staged.id)
  #expect(persisted.attachments?.first?.id == "child-1")
  #expect(persisted.attachments?.first?.localURL(in: queue.directory)?.lastPathComponent == "child-1.mov")
}

@Test func composerBlockedNoticeExplainsWhenInterjectionIsNotReady() throws {
  let queued = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j1","kind":"produce","videoAction":"film","status":"queued","log":[]}"#.utf8))
  let preparing = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j2","kind":"produce","videoAction":"film","status":"running","canInterject":false,"log":[]}"#.utf8))
  let ready = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j3","kind":"produce","videoAction":"film","status":"running","canInterject":true,"log":[]}"#.utf8))
  let done = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j4","kind":"produce","videoAction":"film","status":"done","log":[]}"#.utf8))
  #expect(MessageComposer.blockedNotice(for: queued) == "排队中，就绪后可发补充要求")
  #expect(MessageComposer.blockedNotice(for: preparing) == "准备中，就绪后可发补充要求")
  #expect(MessageComposer.blockedNotice(for: ready) == nil)
  #expect(MessageComposer.blockedNotice(for: done) == nil)
  #expect(MessageComposer.blockedNotice(for: nil) == nil)
}
