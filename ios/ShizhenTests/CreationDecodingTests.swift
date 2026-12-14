import XCTest
@testable import Shizhen

final class CreationDecodingTests: XCTestCase {
    private let decoder = JSONDecoder()

    private let runJSON = """
    {"id":"r1","kind":"feedback","text":"改快一点",
     "quotes":[{"kind":"segment","version":"v011","label":"02_hook · v011","segment":"02_hook","t0":3.0,"t1":8.1,"file":"segments/02_hook.mjs"},
               {"kind":"frame","version":"v011","label":"成片 7.2s","at":7.2,"imagePath":"/up/a.jpg"}],
     "mergedFrom":[],"status":"working","ack":"好，我会提速","stage":"调整节奏","progress":0.35,"etaSeconds":60,
     "changes":[],"reply":"","version":null,"durationDelta":null,"error":null,"retryable":false,
     "startedAt":"2026-10-28T10:00:00.000Z","endedAt":null}
    """

    func testDecodesProjectSummary() throws {
        let idle = """
        {"name":"x","tier":"demo","title":"测试","kind":"video","versions":2,
         "latest":{"version":"v002","created":"2026-10-28 10:00:00","duration":7.0,"cover":"builds/v002/cover_a.png","output":"builds/v002/out.mp4"},
         "finalVersion":null,"run":null,"lastMessage":null,"updatedAt":"2026-10-28T02:00:00.000Z"}
        """
        let p = try decoder.decode(CreationProject.self, from: Data(idle.utf8))
        XCTAssertEqual(p.id, "x")
        XCTAssertEqual(p.kind, .video)
        XCTAssertEqual(p.latest?.cover, "builds/v002/cover_a.png")
        XCTAssertNil(p.run)

        let busy = idle.replacingOccurrences(of: "\"run\":null", with: "\"run\":\(runJSON)")
            .replacingOccurrences(of: "\"latest\":{\"version\":\"v002\",\"created\":\"2026-10-28 10:00:00\",\"duration\":7.0,\"cover\":\"builds/v002/cover_a.png\",\"output\":\"builds/v002/out.mp4\"}", with: "\"latest\":null")
        let b = try decoder.decode(CreationProject.self, from: Data(busy.utf8))
        XCTAssertEqual(b.run?.status, .working)
        XCTAssertEqual(b.run?.status.isActive, true)
        XCTAssertNil(b.latest)
    }

    func testDecodesDetailWithSegments() throws {
        let json = """
        {"name":"x","tier":"demo","title":"测试","kind":"image","versions":1,"latest":null,"finalVersion":"v002",
         "run":null,"lastMessage":"改","updatedAt":"2026-10-28T02:00:00.000Z","brief":"# 测试",
         "versionList":[{"version":"v002","created":"c","note":"n","duration":7.0,"outputs":[],"images":["builds/v002/a.png"],
           "docs":["builds/v002/publish_xhs.md"],"segments":[{"id":"01","t0":3.0,"dur":4.0,"change":"new","file":"builds/v002/segments/01.mp4"}],"final":true}]}
        """
        let d = try decoder.decode(CreationProjectDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.project.kind, .image)
        XCTAssertEqual(d.project.finalVersion, "v002")
        XCTAssertEqual(d.brief, "# 测试")
        XCTAssertEqual(d.versionList[0].segments[0].t0, 3.0)
        XCTAssertTrue(d.versionList[0].final)
    }

    func testDecodesRunWithQuotes() throws {
        let run = try decoder.decode(CreationRun.self, from: Data(runJSON.utf8))
        XCTAssertEqual(run.quotes.count, 2)
        XCTAssertEqual(run.quotes[0].kind, .segment)
        XCTAssertEqual(run.quotes[1].at, 7.2)
        XCTAssertEqual(run.etaSeconds, 60)
    }

    func testDecodesEventKinds() throws {
        let hello = try decoder.decode(CreationEvent.self, from: Data(#"{"type":"hello","projects":[]}"#.utf8))
        guard case .hello(let projects) = hello else { return XCTFail("\(hello)") }
        XCTAssertTrue(projects.isEmpty)

        let run = try decoder.decode(CreationEvent.self, from: Data(#"{"type":"run","project":"x","run":\#(runJSON)}"#.utf8))
        guard case .run(let project, let r) = run else { return XCTFail("\(run)") }
        XCTAssertEqual(project, "x")
        XCTAssertEqual(r.id, "r1")

        let ack = try decoder.decode(CreationEvent.self, from: Data(#"{"type":"ack","project":"x","runId":"r1","delta":"好"}"#.utf8))
        XCTAssertEqual(ack, .ack(project: "x", runId: "r1", delta: "好"))

        let unknown = try decoder.decode(CreationEvent.self, from: Data(#"{"type":"foo"}"#.utf8))
        XCTAssertEqual(unknown, .unknown)
    }

    func testEncodesQuoteForPost() throws {
        let q = CreationQuote(kind: .frame, version: "v011", label: "成片 7.2s", at: 7.2, image: "data:image/jpeg;base64,xx")
        let obj = try JSONSerialization.jsonObject(with: JSONEncoder().encode(q)) as! [String: Any]
        XCTAssertEqual(obj["kind"] as? String, "frame")
        XCTAssertEqual(obj["image"] as? String, "data:image/jpeg;base64,xx")
        XCTAssertNil(obj["segment"])
    }

    func testMediaURLCarriesToken() {
        let client = CreationClient(baseURL: URL(string: "http://h:8787")!, token: "t")
        XCTAssertEqual(
            client.mediaURL("x", path: "builds/v002/out.mp4").absoluteString,
            "http://h:8787/api/creation/media/x/builds/v002/out.mp4?token=t"
        )
        let noToken = CreationClient(baseURL: URL(string: "http://h:8787/")!, token: "")
        XCTAssertEqual(noToken.mediaURL("x", path: "a b.png").absoluteString, "http://h:8787/api/creation/media/x/a%20b.png")
    }

    func testEventsURLUsesWS() {
        XCTAssertEqual(
            CreationClient(baseURL: URL(string: "https://h")!, token: "t").eventsURL().absoluteString,
            "wss://h/api/creation/ws?token=t"
        )
        XCTAssertEqual(
            CreationClient(baseURL: URL(string: "http://h:8787")!, token: "").eventsURL().absoluteString,
            "ws://h:8787/api/creation/ws"
        )
    }
}
