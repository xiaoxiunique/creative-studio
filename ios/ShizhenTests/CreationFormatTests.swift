import XCTest
@testable import Shizhen

final class CreationFormatTests: XCTestCase {
    private var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "Asia/Shanghai")!
        c.locale = Locale(identifier: "zh_CN")
        return c
    }

    private func date(_ s: String) -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: s)!
    }

    func testRelativeTimeLikeWeChat() {
        // 2026-10-28 (Wed) 14:00 in Shanghai.
        let now = date("2026-10-28T06:00:00.000Z")
        func rel(_ s: String) -> String { CreationFormat.relativeTime(s, now: now, calendar: calendar) }
        XCTAssertEqual(rel("2026-10-28T05:59:30.000Z"), "刚刚")
        XCTAssertEqual(rel("2026-10-28T02:42:00.000Z"), "10:42")
        XCTAssertEqual(rel("2026-10-27T12:00:00.000Z"), "昨天")
        XCTAssertEqual(rel("2026-10-26T04:00:00.000Z"), "周一")
        XCTAssertEqual(rel("2026-10-20T04:00:00.000Z"), "10/20")
        XCTAssertEqual(rel("2025-10-20T04:00:00.000Z"), "2025/10/20")
        XCTAssertEqual(rel("garbage"), "")
    }

    func testVersionNumberAndDuration() {
        XCTAssertEqual(CreationFormat.versionNumber("v012"), 12)
        XCTAssertNil(CreationFormat.versionNumber("latest"))
        XCTAssertEqual(CreationFormat.versionTitle("v012"), "第 12 版")
        XCTAssertEqual(CreationFormat.seconds(28.44), "28.4s")
        XCTAssertEqual(CreationFormat.seconds(nil), "")
        XCTAssertEqual(CreationFormat.seconds(0), "")
    }

    func testDurationDeltaText() {
        XCTAssertEqual(CreationFormat.deltaText(-1.83), "短了 1.8 秒")
        XCTAssertEqual(CreationFormat.deltaText(2.0), "长了 2.0 秒")
        XCTAssertNil(CreationFormat.deltaText(0.01))
        XCTAssertNil(CreationFormat.deltaText(nil))
    }
}
