import Foundation
import Testing
@testable import Shizhen

@Test func composerActionFollowsContent() {
  #expect(ComposerAction.resolve(text: " \n", fileCount: 0) == .microphone)
  #expect(ComposerAction.resolve(text: "保留原声", fileCount: 0) == .send)
  #expect(ComposerAction.resolve(text: "", fileCount: 1) == .send)
  #expect(ComposerAction.resolve(text: "", fileCount: 1, requiresText: true) == .blocked)
  #expect(ComposerAction.resolve(text: String(repeating: "字", count: 2001), fileCount: 1) == .blocked)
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
}
