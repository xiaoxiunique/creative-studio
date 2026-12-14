import XCTest
@testable import Shizhen

final class CreationPublishTests: XCTestCase {
    private let decoder = JSONDecoder()

    private let detailJSON = """
    {"name":"x","tier":"demo","title":"测试","kind":"video","versions":1,"latest":null,"finalVersion":null,
     "run":null,"lastMessage":null,"updatedAt":"2026-10-31T02:00:00.000Z","brief":"","versionList":[]
     PUBLICATIONS}
    """

    private func publicationJSON(id: String, status: String, url: String? = nil) -> String {
        """
        {"id":"\(id)","version":"v002","platform":"xiaohongshu","accountId":"xiaohongshu:a","nickname":"全占",
         "status":"\(status)","title":"十个技巧","desc":"正文","noteId":\(url == nil ? "null" : "\"n9\""),
         "url":\(url.map { "\"\($0)\"" } ?? "null"),"error":null,"createdAt":"2026-10-31T02:00:00.000Z",
         "publishStartedAt":null,"publishedAt":null}
        """
    }

    func testDetailDecodesWithoutPublications() throws {
        let d = try decoder.decode(CreationProjectDetail.self, from: Data(detailJSON.replacingOccurrences(of: "PUBLICATIONS", with: "").utf8))
        XCTAssertTrue(d.publications.isEmpty)
    }

    func testDetailDecodesPublications() throws {
        let json = detailJSON.replacingOccurrences(
            of: "PUBLICATIONS",
            with: ",\"publications\":[\(publicationJSON(id: "p1", status: "published", url: "https://www.xiaohongshu.com/explore/n9")),\(publicationJSON(id: "p0", status: "draftfailed"))]"
        )
        let d = try decoder.decode(CreationProjectDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.publications.map(\.status), [.published, .draftFailed])
        XCTAssertEqual(d.publications[0].url, "https://www.xiaohongshu.com/explore/n9")
        XCTAssertEqual(d.publications[0].nickname, "全占")
    }

    func testPublicationEventUpsertsIntoDetail() throws {
        var d = try decoder.decode(CreationProjectDetail.self, from: Data(detailJSON.replacingOccurrences(of: "PUBLICATIONS", with: "").utf8))
        let event = try decoder.decode(
            CreationEvent.self,
            from: Data(#"{"type":"publication","project":"x","publication":\#(publicationJSON(id: "p1", status: "drafting"))}"#.utf8)
        )
        guard case .publication(let project, let p) = event else { return XCTFail("\(event)") }
        XCTAssertEqual(project, "x")
        d.upsert(p)
        XCTAssertEqual(d.publications.map(\.status), [.drafting])
        var later = p
        later.status = .drafted
        d.upsert(later)
        XCTAssertEqual(d.publications.map(\.status), [.drafted])
        var other = p
        other.id = "p2"
        d.upsert(other)
        XCTAssertEqual(d.publications.map(\.id), ["p2", "p1"], "newest first")
    }

    func testPublicationLabels() {
        let labels = [CreationPublication.Status.drafting, .drafted, .draftFailed, .publishing, .published, .failed, .unknown]
            .map(PublicationList.label(for:))
        XCTAssertEqual(labels, ["起草中", "待确认", "没写出文案", "发布中", "已发布", "没发成", "结果不明"])
    }
}
