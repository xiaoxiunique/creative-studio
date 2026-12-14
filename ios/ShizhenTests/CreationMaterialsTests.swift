import XCTest
@testable import Shizhen

final class CreationMaterialsTests: XCTestCase {
    private let segs = [
        CreationSegment(id: "01_intro", t0: 0, dur: 3.0, change: "same", file: "builds/v011/segments/01_intro.mp4"),
        CreationSegment(id: "02_hook", t0: 3.0, dur: 5.1, change: "changed", file: "builds/v011/segments/02_hook.mp4"),
        CreationSegment(id: "03_end", t0: 8.1, dur: 1.9, change: "new", file: nil),
    ]

    func testTimelineFractionsSumToOne() {
        let blocks = MaterialRef.timelineBlocks(segs)
        XCTAssertEqual(blocks.map(\.id), ["01_intro", "02_hook", "03_end"])
        XCTAssertEqual(blocks.map(\.fraction).reduce(0, +), 1, accuracy: 1e-9)
        XCTAssertEqual(blocks[1].fraction, 0.51, accuracy: 1e-9)
        XCTAssertEqual(blocks[2].change, "new")
        XCTAssertTrue(MaterialRef.timelineBlocks([]).isEmpty)
    }

    func testSegmentQuoteFields() {
        let q = MaterialRef(kind: .segment, version: "v011", path: segs[1].file!, segment: segs[1], label: "02_hook").quote()
        XCTAssertEqual(q.kind, .segment)
        XCTAssertEqual(q.version, "v011")
        XCTAssertEqual(q.segment, "02_hook")
        XCTAssertEqual(q.t0, 3.0)
        XCTAssertEqual(q.t1!, 8.1, accuracy: 1e-9)
        XCTAssertEqual(q.file, "segments/02_hook.mjs")
        XCTAssertEqual(q.label, "02_hook · v011")
    }

    func testOutputQuoteUsesMp4Path() {
        let q = MaterialRef(kind: .output, version: "v011", path: "builds/v011/out_9x16.mp4", segment: nil, label: "9:16").quote()
        XCTAssertEqual(q.file, "builds/v011/out_9x16.mp4")
        XCTAssertNil(q.segment)
        XCTAssertEqual(q.label, "成片 9:16 · v011")
        let frame = MaterialRef(kind: .output, version: "v011", path: "builds/v011/out.mp4", segment: nil, label: "成片").quote(at: 7.25)
        XCTAssertEqual(frame.kind, .frame)
        XCTAssertEqual(frame.at, 7.25)
    }

    func testOutputLabels() {
        XCTAssertEqual(MaterialRef.outputLabel("builds/v011/free_databases_3x4.mp4"), "3:4")
        XCTAssertEqual(MaterialRef.outputLabel("builds/v011/x_music.mp4"), "无配音")
        XCTAssertEqual(MaterialRef.outputLabel("builds/v011/x_16x9_music.mp4"), "16:9 无配音")
        XCTAssertEqual(MaterialRef.outputLabel("builds/v011/x.mp4"), "成片")
    }
}
