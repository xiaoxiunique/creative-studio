import XCTest
@testable import Shizhen

final class CreationSpecTests: XCTestCase {
    func testDefaultsAreFreeStyle3x4AndTheServersVoice() {
        // An empty voice is the server's default: the first one the repo lists.
        XCTAssertEqual(CreationSpec().json, ["style": "free", "ratio": "3:4", "voice": ""])
    }

    func testVoicesComeFromTheServerAndTheFirstIsPickedFirst() throws {
        let data = Data(#"{"voices":[{"id":"manbo","title":"曼波","summary":"Fish Audio"},{"id":"none","title":"不要配音"}]}"#.utf8)
        struct Body: Decodable { let voices: [CreationVoice] }
        let voices = try JSONDecoder().decode(Body.self, from: data).voices
        XCTAssertEqual(voices.map(\.title), ["曼波", "不要配音"])
        XCTAssertEqual(voices[1].summary, "")
        XCTAssertEqual(CreationSpec.voice("", in: voices), "manbo")
        XCTAssertEqual(CreationSpec.voice("none", in: voices), "none")
        XCTAssertEqual(CreationSpec.voice("xiaoxiao", in: voices), "manbo", "a voice the repo dropped")
    }

    func testPickedStyleIsSentByID() {
        let spec = CreationSpec(style: "dev-dark", ratio: "9:16", voice: "manbo")
        XCTAssertEqual(spec.json, ["style": "dev-dark", "ratio": "9:16", "voice": "manbo"])
    }

    func testStyleDecodesWithoutCover() throws {
        let data = Data(#"{"styles":[{"id":"newspaper","title":"旧报纸海报","summary":"米黄纸底","project":"p-1","cover":null,"output":"builds/v001/a.mp4"}]}"#.utf8)
        struct Body: Decodable { let styles: [CreationStyle] }
        let style = try JSONDecoder().decode(Body.self, from: data).styles[0]
        XCTAssertNil(style.cover)
        XCTAssertEqual(style.output, "builds/v001/a.mp4")
    }
}
