import XCTest
@testable import Shizhen

final class CreationTabsTests: XCTestCase {
    private func project(_ name: String, _ tags: [String]?) -> CreationProject {
        CreationProject(name: name, tier: "demo", title: name, kind: .video, versions: 0, updatedAt: "", tags: tags)
    }

    func testAllThenTagsByCountThenUntagged() {
        let projects = [
            project("a", ["儿童英语对话"]),
            project("b", ["全占说"]),
            project("c", ["全占说"]),
            project("d", nil),
            project("e", []),
        ]
        let tabs = CreationTab.tabs(projects)
        XCTAssertEqual(tabs.map(\.label), ["全部", "全占说", "儿童英语对话", "其他"])
        XCTAssertEqual(tabs.map(\.count), [5, 2, 1, 2])
    }

    func testNoTagsNoTabs() {
        XCTAssertEqual(CreationTab.tabs([project("a", nil)]), [])
    }

    func testNoOtherTabWhenEveryProjectIsTagged() {
        XCTAssertEqual(CreationTab.tabs([project("a", ["全占说"])]).map(\.label), ["全部", "全占说"])
    }

    func testWhatATabShows() {
        let tagged = project("a", ["全占说"]), bare = project("b", nil)
        XCTAssertTrue(CreationTab.shows(tagged, in: ""))
        XCTAssertTrue(CreationTab.shows(bare, in: ""))
        XCTAssertTrue(CreationTab.shows(tagged, in: "全占说"))
        XCTAssertFalse(CreationTab.shows(bare, in: "全占说"))
        XCTAssertTrue(CreationTab.shows(bare, in: CreationTab.other))
        XCTAssertFalse(CreationTab.shows(tagged, in: CreationTab.other))
    }
}
