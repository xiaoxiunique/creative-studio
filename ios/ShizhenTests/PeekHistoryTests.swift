import XCTest
@testable import Shizhen

final class PeekHistoryTests: XCTestCase {
    private let json = """
    {"installed":true,"items":[
      {"id":"pv_new","title":"OPC 架构","updatedAt":"2026-10-31T05:27:52.702Z","identity":"x",
       "project":{"key":"/a","name":"xiaoxiunique","path":"/a"},"agent":{"kind":"claude","name":"Claude Code"},
       "versions":[{"number":1,"createdAt":"2026-10-31T05:27:52.702Z","message":"画了一张图",
                    "files":[{"relPath":"docs/architecture.html","sourcePath":"/a/docs/architecture.html","type":"html"}]}]},
      {"id":"pv_md","title":"工作汇报","updatedAt":"2026-10-30T05:27:52.702Z",
       "project":{"key":"/b","name":"iotex","path":"/b"},
       "versions":[{"number":1,"createdAt":"2026-10-30T01:00:00.000Z","files":[{"relPath":"r.md","type":"markdown"}]},
                   {"number":2,"createdAt":"2026-10-30T05:27:52.702Z","files":[{"relPath":"r.md","type":"markdown"},{"relPath":"b.md","type":"markdown"}]}]}
    ]}
    """

    private func library() throws -> PeekLibrary {
        try JSONDecoder().decode(PeekLibrary.self, from: Data(json.utf8))
    }

    func testDecodesItemsWithOptionalAgentAndMessage() throws {
        let lib = try library()
        XCTAssertTrue(lib.installed)
        XCTAssertEqual(lib.items.map(\.id), ["pv_new", "pv_md"])
        XCTAssertEqual(lib.items[0].agent?.name, "Claude Code")
        XCTAssertNil(lib.items[1].agent)
        XCTAssertEqual(lib.items[1].latest?.number, 2)
        XCTAssertEqual(lib.items[1].latest?.files.count, 2)
        XCTAssertEqual(lib.items[0].latest?.message, "画了一张图")
    }

    func testGroupsByProjectAndFilters() throws {
        let items = try library().items
        XCTAssertEqual(PeekHistory.groups(items, query: "").map(\.project), ["xiaoxiunique", "iotex"])
        XCTAssertEqual(PeekHistory.groups(items, query: "汇报").flatMap(\.items).map(\.id), ["pv_md"])
        XCTAssertEqual(PeekHistory.groups(items, query: "IOTEX").flatMap(\.items).map(\.id), ["pv_md"])
        XCTAssertTrue(PeekHistory.groups(items, query: "没有").isEmpty)
    }

    func testDocumentURLsMapToTheServer() throws {
        let page = PeekScheme.documentURL(id: "pv_md", version: 2, file: "r.md")
        XCTAssertEqual(page.absoluteString, "amuxpeek://item/pv_md/v/2/r.md")
        let base = URL(string: "http://mac:8787")!
        XCTAssertEqual(
            PeekScheme.serverURL(for: page, base: base)?.absoluteString,
            "http://mac:8787/api/peek/items/pv_md/v/2/r.md?render=html"
        )
        // An asset the page pulls in by a relative path comes back the same way.
        let asset = URL(string: "img/a%20b.png", relativeTo: PeekScheme.documentURL(id: "pv_new", version: 1, file: "docs/architecture.html"))!
        XCTAssertEqual(
            PeekScheme.serverURL(for: asset.absoluteURL, base: base)?.absoluteString,
            "http://mac:8787/api/peek/items/pv_new/v/1/docs/img/a%20b.png"
        )
        XCTAssertNil(PeekScheme.serverURL(for: URL(string: "https://example.com/x")!, base: base))
    }
}
