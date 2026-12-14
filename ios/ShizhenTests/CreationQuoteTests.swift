import XCTest
import UIKit
@testable import Shizhen

@MainActor
final class CreationQuoteTests: XCTestCase {
    private func seg(_ id: String, _ version: String = "v011") -> CreationQuote {
        CreationQuote(kind: .segment, version: version, label: "\(id) · \(version)", segment: id, t0: 0, t1: 1, file: "segments/\(id).mjs")
    }

    func testDraftDedupes() {
        let model = ComposerModel()
        model.add(seg("02_hook"))
        model.add(seg("02_hook"))
        model.add(seg("02_hook", "v010"))
        model.add(CreationQuote(kind: .frame, version: "v011", label: "a", at: 1.0))
        model.add(CreationQuote(kind: .frame, version: "v011", label: "b", at: 1.0))
        model.add(CreationQuote(kind: .frame, version: "v011", label: "c", at: 2.0))
        XCTAssertEqual(model.quotes.count, 4)
        model.remove(model.quotes[0])
        XCTAssertEqual(model.quotes.count, 3)
    }

    func testQuotesKeepTheirVersionWhenPickerChanges() {
        let model = ComposerModel()
        model.pickerVersion = "v011"
        model.add(seg("02_hook"))
        model.pickerVersion = "v010"
        XCTAssertEqual(model.quotes.first?.version, "v011")
    }

    func testChipCountPerKind() {
        let model = ComposerModel()
        model.add(seg("01"))
        model.add(seg("02"))
        model.add(CreationQuote(kind: .image, version: "v011", label: "封面", file: "builds/v011/cover.png"))
        XCTAssertEqual(model.count(of: .segment), 2)
        XCTAssertEqual(model.count(of: .image), 1)
        XCTAssertEqual(model.count(of: .doc), 0)
        XCTAssertTrue(model.isQuoted(seg("01")))
        XCTAssertFalse(model.isQuoted(seg("03")))
    }

    func testFrameQuoteDataURLPrefix() {
        let image = UIGraphicsImageRenderer(size: CGSize(width: 1, height: 1)).image { ctx in
            UIColor.red.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
        }
        let url = FrameGrab.dataURL(from: image)
        XCTAssertTrue(url?.hasPrefix("data:image/jpeg;base64,") == true)
        let big = UIGraphicsImageRenderer(size: CGSize(width: 2160, height: 3840)).image { _ in }
        XCTAssertEqual(FrameGrab.scaled(big, longestSide: 1080).size.height, 1080, accuracy: 1)
    }
}
