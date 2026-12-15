import XCTest
@testable import Shizhen

final class OpsViewSeriesTests: XCTestCase {
    func testAccountsShareTheSameAxisAndPublicationDates() throws {
        let video = OpsViewWeek([10035, 22231, 17189, 35069, 24645, 9780, 15709])
        let douyin = OpsViewWeek([8666, 19199, 14845, 30286, 21284, 8446, 13566])
        XCTAssertEqual(video.total, 134658)
        XCTAssertEqual(douyin.total, 116292)
        XCTAssertEqual(video.peak?.id, 3)
        let maximum = max(try XCTUnwrap(video.peak).value, try XCTUnwrap(douyin.peak).value)
        XCTAssertEqual(OpsViewWeek.ticks(through: maximum), [0, 10000, 20000, 30000, 40000])
        let today = try XCTUnwrap(OpsCalendar.date("2026-12-15"))
        XCTAssertEqual(OpsViewWeek.dates(ending: today)[4], "12/13")
        XCTAssertEqual(video.points[4].value, 24645)
        XCTAssertEqual(douyin.points[4].value, 21284)
    }

    func testZeroAndMissingDaysAreDifferent() {
        XCTAssertTrue(OpsViewWeek([]).points.isEmpty)
        let zero = OpsViewWeek([0, 0])
        XCTAssertNil(zero.peak)
        XCTAssertEqual(zero.points.map(\.id), [5, 6])
        XCTAssertEqual(OpsViewWeek([5, 3, 5, 2]).peak?.id, 5)
        XCTAssertEqual(OpsViewWeek([900, 1, 2, 3, 4, 5, 6, 7]).total, 28)
    }

    func testDatesCrossTheYearAndLeapDay() throws {
        XCTAssertEqual(OpsViewWeek.dates(ending: try XCTUnwrap(OpsCalendar.date("2026-01-02"))).first, "12/27")
        XCTAssertEqual(OpsViewWeek.dates(ending: try XCTUnwrap(OpsCalendar.date("2024-03-01")))[5], "02/29")
    }

    func testAxisHandlesSmallAndLargeValues() {
        for top in [0, 1, 2, 5, 11, 61, 173, 8042, 25504, 99999, 1250001, 1234567890] {
            let ticks = OpsViewWeek.ticks(through: top)
            XCTAssertEqual(ticks.first, 0)
            XCTAssertGreaterThanOrEqual(ticks.last ?? 0, max(1, top))
            XCTAssertLessThanOrEqual(ticks.count, 5)
            XCTAssertEqual(Set(ticks.map(OpsViewWeek.number)).count, ticks.count)
        }
        XCTAssertEqual(OpsViewWeek.number(54_325_678), "5433万")
        XCTAssertEqual(OpsViewWeek.number(99_999_999), "1亿")
        XCTAssertEqual(OpsViewWeek.number(100_000_000), "1亿")
    }
}
