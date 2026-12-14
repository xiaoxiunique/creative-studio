import CoreGraphics
import Foundation
import Testing
@testable import Shizhen

@Test func singleAttachmentKeepsItsAspect() {
  let landscape = MediaLayout.single(aspect: 16.0 / 9)
  #expect(abs(landscape.width - 186) <= 1)
  #expect(abs(landscape.height - 105) < 1)

  let portrait = MediaLayout.single(aspect: 3.0 / 4)
  #expect(abs(portrait.width - 186) < 1 || portrait.height == 260)

  #expect(MediaLayout.single(aspect: nil) == MediaLayout.fallback)
  #expect(MediaLayout.single(aspect: 0) == MediaLayout.fallback)
  // 极端长图不会把气泡撑出屏幕。
  let tall = MediaLayout.single(aspect: 0.1)
  #expect(tall.height <= 260)
}

@Test func fullScreenPagerFollowsOnlyOneDirectionAtATime() {
  let width: CGFloat = 400
  #expect(MediaLayout.page(current: 1, translation: 0, width: width, count: 3) == 1)
  #expect(MediaLayout.page(current: 1, translation: -500, width: width, count: 3) == 2)
  #expect(MediaLayout.page(current: 1, translation: 500, width: width, count: 3) == 0)
  #expect(MediaLayout.page(current: 2, translation: -200, width: width, count: 3) == 2)
  #expect(MediaLayout.page(current: 0, translation: 900, width: width, count: 1) == 0)
}

@Test func zoomEndsExactlyAtTheThumbnailAndTheScreen() {
  let thumb = CGRect(x: 20, y: 500, width: 54, height: 54)
  let screen = CGRect(x: 0, y: 0, width: 390, height: 700)
  #expect(MediaLayout.halfway(thumb, screen, 0) == thumb)
  #expect(MediaLayout.halfway(thumb, screen, 1) == screen)
  let middle = MediaLayout.halfway(thumb, screen, 0.5)
  #expect(middle.midX > thumb.midX && middle.midX < screen.midX)
}

@Test @MainActor func chatScrollAsksForLatestOnlyAfterOneScreen() {
  let scroll = ChatScrollState()
  #expect(scroll.atBottom && !scroll.scrolledUp)
  scroll.update(remaining: 20, viewport: 600)
  #expect(scroll.atBottom)
  scroll.update(remaining: 300, viewport: 600)
  #expect(!scroll.atBottom && !scroll.scrolledUp)
  scroll.update(remaining: 900, viewport: 600)
  #expect(!scroll.atBottom && scroll.scrolledUp)
  scroll.arriving()
  #expect(scroll.atBottom && !scroll.scrolledUp)
}

@Test func attachmentSizesGiveAnAspect() throws {
  let portrait = try JSONDecoder().decode(MediaSize.self, from: Data(#"{"width":1080,"height":1440,"duration":12.5}"#.utf8))
  #expect(portrait.aspect == 0.75)
  #expect(portrait.duration == 12.5)
  let broken = MediaSize(width: 0, height: 1440, duration: nil)
  #expect(broken.aspect == nil)
}

@MainActor private func photo(_ name: String, in folder: URL) throws -> Take {
  let url = folder.appending(path: name)
  try Data([1]).write(to: url)
  return Take(kind: .photo, url: url)
}

@MainActor private func saved(_ child: Upload) -> Material {
  Material(id: "m-" + child.id, capturedAt: "", kind: child.kind, projectId: child.projectId,
    file: "f.jpg", text: nil, clientId: child.id, duration: nil)
}

@Test @MainActor func attachmentUploadKeepsProgressAndRetriesOnlyTheFailedOne() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "两张",
    files: [try photo("a.jpg", in: folder), try photo("b.jpg", in: folder)])
  let first = try #require(queue.items.first)
  let children = try #require(first.attachments)
  #expect(children.count == 2)

  var calls: [String] = []
  try await queue.prepare(projects: ["p"]) { child, report in
    calls.append(child.id)
    report(0.5)
    try await Task.sleep(for: .milliseconds(60))
    // 进度环跟着每个附件自己的字节数走。
    #expect(queue.fraction(child.id) == 0.5)
    if calls.count == 2 { throw StudioError.rejected("不支持这种格式") }
    return saved(child)
  }

  let failed = try #require(queue.items.first)
  #expect(calls == [children[0].id, children[1].id])
  #expect(failed.uploadedIds == ["m-" + children[0].id])
  #expect(failed.attachments?[0].receiptId == "m-" + children[0].id)
  #expect(failed.attachments?[1].failure == "不支持这种格式")
  #expect(failed.failure == "1 份附件没传完")
  #expect(queue.fraction(children[0].id) == 1)
  #expect(queue.fraction(children[1].id) == nil)
  #expect(queue.status(failed) == "同步失败 · 1 份附件没传完")

  // 单独点那张失败的缩略图：只重试它，已经传完的不再上传。
  let failedChild = try #require(failed.attachments?[1])
  try queue.retry(failed, child: failedChild)
  #expect(queue.items.first?.failure == nil)
  calls = []
  try await queue.prepare(projects: ["p"]) { child, _ in
    calls.append(child.id)
    return saved(child)
  }
  #expect(calls == [children[1].id])
  let done = try #require(queue.items.first)
  #expect(done.failure == nil)
  #expect(done.uploadedIds?.count == 2)
}

@Test @MainActor func offlineUploadPausesWithoutMarkingTheAttachmentFailed() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "断网", files: [try photo("a.jpg", in: folder)])
  let item = try #require(queue.items.first)
  await #expect(throws: URLError.self) {
    try await queue.prepare(projects: ["p"]) { _, report in
      report(0.3)
      throw URLError(.notConnectedToInternet)
    }
  }
  let paused = try #require(queue.items.first)
  #expect(paused.failure == nil)
  #expect(paused.attachments?.first?.failure == nil)
  #expect(paused.uploadedIds == nil)
  #expect(queue.status(paused) == "待同步 · 已保存在手机")
  #expect(queue.fraction(item.attachments?[0].id ?? "") == nil)

  // 联网后从同一张继续，不需要手动重试。
  try await queue.prepare(projects: ["p"]) { child, _ in saved(child) }
  #expect(queue.items.first?.uploadedIds?.count == 1)
}

@Test @MainActor func retryingTheWholeMessageClearsEveryAttachmentFailure() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "",
    files: [try photo("a.jpg", in: folder), try photo("b.jpg", in: folder)])
  try await queue.prepare(projects: ["p"]) { _, _ in
    throw StudioError.rejected("格式不对")
  }
  let item = try #require(queue.items.first)
  #expect(item.failure == "2 份附件没传完")
  #expect(item.attachments?.allSatisfy { $0.failure == "格式不对" } == true)
  try queue.retry(item)
  let cleared = try #require(queue.items.first)
  #expect(cleared.failure == nil)
  #expect(cleared.attachments?.allSatisfy { $0.failure == nil } == true)
}

@Test @MainActor func attachmentsDoNotUploadTwiceWhenAlreadyStored() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "", files: [try photo("a.jpg", in: folder)])
  try await queue.prepare(projects: ["p"]) { child, _ in saved(child) }
  let first = try #require(queue.items.first)
  #expect(first.uploadedIds?.count == 1)
  var called = false
  try await queue.prepare(projects: ["p"]) { _, _ in
    called = true
    return nil
  }
  #expect(!called)
}


@Test @MainActor func missingLocalFileIsMarkedOnTheAttachment() async throws {
  let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
  try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
  defer { try? FileManager.default.removeItem(at: folder) }
  let queue = UploadQueue(directory: folder)
  try await queue.enqueueMessage(project: "p", text: "", files: [try photo("a.jpg", in: folder)])
  let child = try #require(queue.items.first?.attachments?.first)
  let name = try #require(child.file)
  try FileManager.default.removeItem(at: queue.directory.appending(path: name))
  try await queue.prepare(projects: ["p"]) { upload, _ in
    _ = try APIClient.multipart(upload, file: queue.directory.appending(path: upload.file!), boundary: "b")
    return nil
  }
  let item = try #require(queue.items.first)
  #expect(item.attachments?.first?.failure == "找不到本地素材，请重新选择")
  #expect(item.rejected == true)
}
