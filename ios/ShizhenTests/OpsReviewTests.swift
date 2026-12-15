import XCTest
@testable import Shizhen

final class OpsReviewTests: XCTestCase {
    private func plan(_ name: String, auto: Bool, days: String) throws -> OpsPlanSummary {
        let json = """
        {"plan":{"name":"\(name)","product":"同一标签","productPath":"","accountId":"","nickname":"","postAt":"18:00",
                 "template":"","direction":"","accounts":[],"autoPublish":\(auto)},"items":[\(days)]}
        """
        return try JSONDecoder().decode(OpsPlanSummary.self, from: Data(json.utf8))
    }

    func testQueueGroupsByNextActionWithoutConfusingPlansOrLosingHistory() throws {
        let first = try plan("history", auto: false, days: """
        {"id":"2026-12-15#1","date":"2026-12-15","status":"review","project":"ship","latestVersion":"v002","confirmedVersion":"v001"},
        {"id":"2026-12-16#1","date":"2026-12-16","status":"failed"},
        {"id":"2026-12-17#1","date":"2026-12-17","status":"posted","project":"older"}
        """)
        let second = try plan("auto", auto: true, days: """
        {"id":"2026-12-15#1","date":"2026-12-15","status":"unclear","project":"port","posts":{
            "channels":{"due":"2026-12-15T20:00","accountId":"a","nickname":"号","status":"unclear"}}},
        {"id":"2026-12-16#1","date":"2026-12-16","status":"review","project":"auto-video"}
        """)
        let queue = OpsReview([first, second])
        XCTAssertEqual(queue.items(.confirm).map(\.item.project), ["ship"])
        XCTAssertEqual(queue.items(.confirm).first?.version, "v002")
        XCTAssertEqual(queue.items(.retry).map(\.item.project), ["port"])
        XCTAssertEqual(queue.items(.redo).count, 1)
        XCTAssertEqual(Set(queue.pending.map(\.id)).count, 3)
        XCTAssertEqual(queue.byProject["older"]?.item.status, .posted)
        XCTAssertTrue(queue.byProject["auto-video"]?.auto == true)
        XCTAssertNil(queue.byProject["同一标签"])
        XCTAssertEqual(queue.pending.count, OpsBoard.needsYou(first.days, auto: false) + OpsBoard.needsYou(second.days, auto: true))
    }

    func testFailedRemakeWithReservedPlatformCanStillBeFound() throws {
        let source = try plan("reserved", auto: true, days: """
        {"date":"2026-12-15","status":"failed","posts":{"channels":{"status":"planned"}}}
        """)
        XCTAssertEqual(OpsReview([source]).items(.redo).count, 1)
        XCTAssertEqual(OpsBoard.statusLabel(source.days[0], auto: true), "没做出来")
    }

    func testHistoryFillsOnlyMissingClosedSlotsFromTheSamePlan() throws {
        let first = try plan("archive", auto: false, days: """
        {"date":"2026-12-01","status":"posted","postAt":""},
        {"date":"2026-12-02","status":"skipped"},
        {"date":"2026-12-03","status":"planned"},
        {"date":"2026-12-04","status":"posted"}
        """)
        let other = try plan("other", auto: false, days: """
        {"date":"2026-12-05","status":"posted"}
        """)
        var newer = first.days[3]
        newer.status = .review
        let items = OpsReview([first, other]).withHistory([newer], for: "archive")
        XCTAssertEqual(items.map(\.status), [.review, .posted, .skipped])
        XCTAssertEqual(OpsBoard.posted(items).map(\.date), ["2026-12-01"])
        XCTAssertEqual(OpsBoard.itemsOn(items, date: "2026-12-02").count, 1)
    }

    func testLegacyAccountKeepsItsSavedFields() throws {
        var old = try plan("old", auto: false, days: "").plan
        old.accountId = "simple"
        XCTAssertEqual(old.postingAccounts.first?.platform, "xiaohongshu")
        old.accountId = "channels:x"
        XCTAssertEqual(old.postingAccounts.first?.platform, "channels")
        old.accountId = "legacy:1"
        XCTAssertEqual(old.postingAccounts.first?.platform, "xiaohongshu")
        XCTAssertEqual(old.accounts, [])
    }

    func testCalendarSpansNewYearAndUsesActualDateAfterRescheduling() throws {
        let now = try XCTUnwrap(OpsCalendar.date("2026-12-31"))
        let week = OpsBoard.week(now: now, page: 0)
        XCTAssertEqual(week.first, "2026-12-30")
        XCTAssertEqual(week.last, "2027-01-05")
        XCTAssertEqual(OpsBoard.week(now: now, page: 1).first, "2027-01-06")
        let summary = try plan("year", auto: false, days: """
        {"date":"2026-12-30","postAt":"2027-01-01T17:30","status":"confirmed"}
        """)
        XCTAssertEqual(OpsBoard.itemsOn(summary.days, date: "2026-12-30").count, 0)
        XCTAssertEqual(OpsBoard.itemsOn(summary.days, date: "2027-01-01").count, 1)
    }

    func testJumpingChangesPreservesOriginalFrameTimes() {
        let v = CreationVersion(version: "v002", created: "", note: "", outputs: ["out.mp4"], images: [], docs: [], segments: [
            .init(id: "b", t0: 6.5, dur: 2, change: "new"),
            .init(id: "invalid", t0: -1, dur: 1, change: "changed"),
            .init(id: "same", t0: 0, dur: 2, change: "same"),
            .init(id: "a", t0: 2, dur: 2, change: "changed"),
        ], final: false)
        XCTAssertEqual(v.changedSegments.map(\.id), ["a", "b"])
        XCTAssertEqual([0, 2.7, 4, 7, 9].map { CreationVersion.changePosition(in: v.changedSegments, at: $0, duration: 10) },
                       [2, 2.7, 6.5, 7, nil])
    }
}
