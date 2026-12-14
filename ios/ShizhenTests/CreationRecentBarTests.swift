import XCTest
@testable import Shizhen

final class CreationRecentBarTests: XCTestCase {
    private func project(_ name: String, _ updated: String) throws -> CreationProject {
        try JSONDecoder().decode(CreationProject.self, from: Data(#"{"name":"\#(name)","tier":"demo","title":"\#(name)","kind":"video","versions":0,"updatedAt":"\#(updated)"}"#.utf8))
    }

    func testFiveMostRecentlyUpdatedFirst() throws {
        let projects = try (1...7).map { try project("p\($0)", "2026-10-30T0\($0):00:00.000Z") }.shuffled()
        XCTAssertEqual(CreationRecentBar.recent(projects).map(\.name), ["p7", "p6", "p5", "p4", "p3"])
    }
}
