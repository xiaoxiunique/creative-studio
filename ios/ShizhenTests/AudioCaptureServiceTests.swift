import AVFoundation
import XCTest
@testable import Shizhen

final class AudioCaptureServiceTests: XCTestCase {
    func testConverterInputKeepsStreamOpenBetweenTapBuffers() throws {
        let format = try XCTUnwrap(
            AVAudioFormat(
                commonFormat: .pcmFormatFloat32,
                sampleRate: 48_000,
                channels: 1,
                interleaved: false
            )
        )
        let buffer = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 128))
        buffer.frameLength = 128
        let input = AudioConverterInput(buffer: buffer)
        var status = AVAudioConverterInputStatus.noDataNow

        XCTAssertNotNil(input.next(status: &status))
        XCTAssertEqual(status, .haveData)
        XCTAssertNil(input.next(status: &status))
        XCTAssertEqual(status, .noDataNow)
    }
}
