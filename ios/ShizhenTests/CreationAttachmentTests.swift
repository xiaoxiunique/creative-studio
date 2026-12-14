import XCTest
@testable import Shizhen

@MainActor
final class CreationAttachmentTests: XCTestCase {
    private struct Boom: Error {}

    func testUploadingBlocksSendThenPathRidesInTheText() async {
        let model = ComposerModel()
        model.text = "参考这个节奏"
        let gate = AsyncStream<Void>.makeStream()
        let upload = Task {
            await model.attach(.video) { _ in
                for await _ in gate.stream { break }
                return "/v/.cr/uploads/1-ab.mov"
            }
        }
        while model.attachments.isEmpty { await Task.yield() }
        XCTAssertTrue(model.isUploading)
        XCTAssertFalse(model.canSend)
        gate.continuation.yield()
        await upload.value
        XCTAssertFalse(model.isUploading)
        XCTAssertTrue(model.canSend)

        var sent: String?
        let ok = await model.send { text, _ in sent = text }
        XCTAssertTrue(ok)
        XCTAssertEqual(sent, "参考这个节奏\n/v/.cr/uploads/1-ab.mov")
        XCTAssertTrue(model.attachments.isEmpty)
    }

    func testAttachmentAloneCanBeSent() async {
        let model = ComposerModel()
        XCTAssertFalse(model.canSend)
        await model.attach(.image) { _ in "/v/.cr/uploads/2-cd.jpg" }
        XCTAssertTrue(model.canSend)
        var sent: String?
        _ = await model.send { text, _ in sent = text }
        XCTAssertEqual(sent, "/v/.cr/uploads/2-cd.jpg")
    }

    func testFailedUploadIsDroppedWithAnError() async {
        let model = ComposerModel()
        await model.attach(.video) { _ in throw Boom() }
        XCTAssertTrue(model.attachments.isEmpty)
        XCTAssertNotNil(model.error)
    }

    func testFailedSendKeepsAttachments() async {
        let model = ComposerModel()
        await model.attach(.image) { _ in "/p.jpg" }
        let ok = await model.send { _, _ in throw Boom() }
        XCTAssertFalse(ok)
        XCTAssertEqual(model.attachments.count, 1)
    }

    func testRemoveAttachment() async {
        let model = ComposerModel()
        await model.attach(.image) { _ in "/p.jpg" }
        model.removeAttachment(model.attachments[0])
        XCTAssertTrue(model.attachments.isEmpty)
        XCTAssertFalse(model.canSend)
    }

    func testSentTextSplitsOutUploadedFiles() {
        let sent = "参考这个节奏\n/Users/x/video/.cr/uploads/1793252188028-2faf7a.mp4\n/Users/x/video/.cr/uploads/2-cd.jpg"
        let parts = SentAttachments.split(sent)
        XCTAssertEqual(parts.text, "参考这个节奏")
        XCTAssertEqual(parts.files, [
            SentAttachments.File(name: "1793252188028-2faf7a.mp4", kind: .video),
            SentAttachments.File(name: "2-cd.jpg", kind: .image),
        ])
    }

    func testOnlyUploadPathLinesAreTakenOut() {
        let sent = "看看 /tmp/a.mp4 这个\n/Users/x/projects/demo/out.mp4\n/Users/x/video/.cr/uploads/3.mov"
        let parts = SentAttachments.split(sent)
        XCTAssertEqual(parts.text, "看看 /tmp/a.mp4 这个\n/Users/x/projects/demo/out.mp4")
        XCTAssertEqual(parts.files.map(\.name), ["3.mov"])
    }

    func testProjectRowPreviewTagsMedia() {
        XCTAssertEqual(CreationProjectRow.preview("看这个\n/v/.cr/uploads/1.mp4"), "[视频] 看这个")
        XCTAssertEqual(CreationProjectRow.preview("/v/.cr/uploads/2.jpg"), "[图片]")
        XCTAssertEqual(CreationProjectRow.preview("只有字"), "只有字")
    }
}
