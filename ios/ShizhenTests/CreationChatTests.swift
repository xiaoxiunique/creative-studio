import XCTest
@testable import Shizhen

@MainActor
final class CreationChatTests: XCTestCase {
    private func run(_ id: String, _ status: RunStatus, ack: String = "") -> CreationRun {
        CreationRun(id: id, kind: .feedback, text: "t-\(id)", quotes: [], mergedFrom: [], status: status, ack: ack,
                    stage: nil, progress: 0.1, etaSeconds: 60, changes: [], reply: "", version: nil, durationDelta: nil,
                    error: nil, retryable: false, startedAt: "2026-10-28T10:00:00.000Z", endedAt: nil)
    }

    func testRowsOrderingAndSuperseded() {
        let rows = ChatLayout.rows(for: [run("a", .superseded, ack: "好"), run("b", .starting), run("c", .done, ack: "行")])
        XCTAssertEqual(rows.map(\.id), [
            "mine-a", "ack-a", "superseded-a",
            "mine-b", "card-b",
            "mine-c", "ack-c", "card-c",
        ])
    }

    func testOnlyNewestResultGetsActions() {
        XCTAssertEqual(ChatLayout.latestResultID([run("a", .done), run("b", .replied), run("c", .done), run("d", .working)]), "c")
        XCTAssertNil(ChatLayout.latestResultID([run("a", .failed)]))
    }

    func testVersionsBuiltOutsideTheAppShowAsResultsInTimeOrder() {
        var mine = run("a", .done)
        mine.version = "v001"
        mine.startedAt = "2026-11-04T07:00:00.000Z"
        let versions = [
            CreationVersion(version: "v002", created: "2026-11-04 15:40:24", note: "03→04 黑场缩短", duration: 30,
                            outputs: ["builds/v002/x.mp4"], images: [], docs: [], segments: [], final: false),
            CreationVersion(version: "v001", created: "2026-11-04 15:01:00", note: "", duration: 30,
                            outputs: ["builds/v001/x.mp4"], images: [], docs: [], segments: [], final: false),
        ]
        let built = ChatLayout.builtElsewhere(versions, runs: [mine], timeZone: TimeZone(identifier: "Asia/Shanghai")!)
        XCTAssertEqual(built.map(\.version), ["v002"], "v001 already has its run")
        XCTAssertEqual(built[0].status, .done)
        XCTAssertEqual(built[0].changes, ["03→04 黑场缩短"])
        XCTAssertEqual(built[0].startedAt, "2026-11-04T07:40:24.000Z")

        let all = ChatLayout.merged([mine], built: built)
        // No message of the user's for a version made on the computer, only its card.
        XCTAssertEqual(ChatLayout.rows(for: all).map(\.id), ["mine-a", "card-a", "card-built-v002"])
        XCTAssertEqual(ChatLayout.latestResultID(all), "built-v002", "the newest video gets 发布")
    }

    func testVisibleRunsLimit() {
        let runs = (0..<120).map { run("\($0)", .done) }
        XCTAssertEqual(ChatLayout.visibleRuns(runs, limit: 50).map(\.id).first, "70")
        XCTAssertEqual(ChatLayout.visibleRuns(runs, limit: 50).count, 50)
        XCTAssertEqual(ChatLayout.visibleRuns(Array(runs.prefix(3)), limit: 50).count, 3)
    }

    func testInterpolatorApproachesTarget() {
        let t0 = Date(timeIntervalSince1970: 0)
        var p = ProgressInterpolator(start: 0.02, at: t0)
        p.target(0.6, at: t0)
        let a = p.value(at: t0.addingTimeInterval(0.5))
        let b = p.value(at: t0.addingTimeInterval(2))
        XCTAssertGreaterThan(a, 0.02)
        XCTAssertGreaterThan(b, a)
        XCTAssertLessThanOrEqual(b, 0.68)
    }

    func testInterpolatorNeverGoesBackwards() {
        let t0 = Date(timeIntervalSince1970: 0)
        var p = ProgressInterpolator(start: 0.02, at: t0)
        p.target(0.5, at: t0)
        let before = p.value(at: t0.addingTimeInterval(3))
        p.target(0.2, at: t0.addingTimeInterval(3))
        XCTAssertGreaterThanOrEqual(p.value(at: t0.addingTimeInterval(3.1)), before)
        XCTAssertGreaterThanOrEqual(p.value(at: t0.addingTimeInterval(10)), before)
    }

    func testInterpolatorCreepsButCapped() {
        let t0 = Date(timeIntervalSince1970: 0)
        var p = ProgressInterpolator(start: 0, at: t0)
        p.target(0.3, at: t0)
        let v10 = p.value(at: t0.addingTimeInterval(10))
        let v60 = p.value(at: t0.addingTimeInterval(60))
        XCTAssertGreaterThan(v10, 0.3)
        XCTAssertLessThanOrEqual(v60, 0.38 + 1e-9)
        var high = ProgressInterpolator(start: 0.95, at: t0)
        high.target(0.95, at: t0)
        XCTAssertLessThanOrEqual(high.value(at: t0.addingTimeInterval(600)), 0.97)
    }

    func testEtaText() {
        let start = Date(timeIntervalSince1970: 1000)
        XCTAssertEqual(CreationFormat.etaText(etaSeconds: 60, startedAt: start, now: start.addingTimeInterval(15)), "约 45 秒")
        XCTAssertEqual(CreationFormat.etaText(etaSeconds: 200, startedAt: start, now: start), "约 3 分钟")
        XCTAssertEqual(CreationFormat.etaText(etaSeconds: 60, startedAt: start, now: start.addingTimeInterval(61)), "快好了")
        XCTAssertEqual(CreationFormat.etaText(etaSeconds: nil, startedAt: start, now: start), "")
    }

    func testPublishTookFromConfirmToPublished() {
        XCTAssertEqual(CreationFormat.took(from: "2026-11-04T06:30:08.001Z", to: "2026-11-04T06:30:55.195Z"), "耗时 47 秒")
        XCTAssertEqual(CreationFormat.took(from: "2026-11-04T02:02:37.336Z", to: "2026-11-04T02:10:21.711Z"), "耗时 7 分 44 秒")
        XCTAssertEqual(CreationFormat.took(from: "2026-11-04T02:02:00.000Z", to: "2026-11-04T02:04:00.000Z"), "耗时 2 分钟")
        XCTAssertNil(CreationFormat.took(from: nil, to: "2026-11-04T02:04:00.000Z"))
        XCTAssertNil(CreationFormat.took(from: "2026-11-04T02:04:00.000Z", to: nil))
    }

    func testSendFailureKeepsDraft() async {
        struct Boom: Error {}
        let model = ComposerModel()
        model.text = "节奏加快"
        model.quotes = [CreationQuote(kind: .segment, version: "v011", label: "02_hook")]
        let ok = await model.send { _, _ in throw Boom() }
        XCTAssertFalse(ok)
        XCTAssertEqual(model.text, "节奏加快")
        XCTAssertEqual(model.quotes.count, 1)
        XCTAssertNotNil(model.error)

        var sent: (String, [CreationQuote])?
        let ok2 = await model.send { text, quotes in sent = (text, quotes) }
        XCTAssertTrue(ok2)
        XCTAssertEqual(sent?.0, "节奏加快")
        XCTAssertEqual(sent?.1.count, 1)
        XCTAssertEqual(model.text, "")
        XCTAssertTrue(model.quotes.isEmpty)
        XCTAssertNil(model.error)
    }

    func testEmptyDraftDoesNotSend() async {
        let model = ComposerModel()
        model.text = "   "
        var called = false
        let ok = await model.send { _, _ in called = true }
        XCTAssertFalse(ok)
        XCTAssertFalse(called)
        XCTAssertFalse(model.canSend)
    }
}
