import AVFoundation
import Foundation

final class AudioConverterInput: @unchecked Sendable {
    private var buffer: AVAudioPCMBuffer?

    init(buffer: AVAudioPCMBuffer) {
        self.buffer = buffer
    }

    func next(status: UnsafeMutablePointer<AVAudioConverterInputStatus>) -> AVAudioBuffer? {
        guard let buffer else {
            status.pointee = .noDataNow
            return nil
        }
        self.buffer = nil
        status.pointee = .haveData
        return buffer
    }
}

private final class AudioTapProcessor: @unchecked Sendable {
    private let converter: AVAudioConverter
    private let targetFormat: AVAudioFormat
    private let chunkHandler: @MainActor @Sendable (Data) -> Void

    init?(
        inputFormat: AVAudioFormat,
        targetFormat: AVAudioFormat,
        chunkHandler: @escaping @MainActor @Sendable (Data) -> Void
    ) {
        guard let converter = AVAudioConverter(from: inputFormat, to: targetFormat) else {
            return nil
        }
        self.converter = converter
        self.targetFormat = targetFormat
        self.chunkHandler = chunkHandler
    }

    func makeTapBlock() -> AVAudioNodeTapBlock {
        { [weak self] buffer, _ in
            self?.process(buffer)
        }
    }

    private func process(_ buffer: AVAudioPCMBuffer) {
        let ratio = targetFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 32))
        guard let output = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: capacity) else { return }
        var conversionError: NSError?
        let input = AudioConverterInput(buffer: buffer)
        converter.convert(to: output, error: &conversionError) { _, status in
            input.next(status: status)
        }
        guard conversionError == nil,
              output.frameLength > 0,
              let samples = output.int16ChannelData?.pointee else { return }
        let data = Data(bytes: samples, count: Int(output.frameLength) * MemoryLayout<Int16>.size)
        Task { @MainActor [chunkHandler] in
            chunkHandler(data)
        }
    }
}

@MainActor
final class AudioCaptureService {
    enum CaptureError: LocalizedError {
        case permissionDenied
        case noInput
        case converterUnavailable
        case startFailed(String)

        var errorDescription: String? {
            switch self {
            case .permissionDenied: "Microphone permission is required for voice input."
            case .noInput: "No microphone is available."
            case .converterUnavailable: "The microphone format could not be prepared."
            case let .startFailed(message): message
            }
        }
    }

    private let engine = AVAudioEngine()
    private var tapProcessor: AudioTapProcessor?
    private var isRunning = false
    var onPCMChunk: (@MainActor @Sendable (Data) -> Void)?

    func start() async throws {
        guard !isRunning else { return }
        let granted = await withCheckedContinuation { continuation in
            AVAudioApplication.requestRecordPermission { allowed in
                continuation.resume(returning: allowed)
            }
        }
        try Task.checkCancellation()
        guard granted else { throw CaptureError.permissionDenied }

        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
        // iOS mutes haptics under a recording session unless told otherwise,
        // so every press after the first lost its tap, and so did the
        // slide-to-cancel ticks while talking.
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true, options: .notifyOthersOnDeactivation)

        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.channelCount > 0 else { throw CaptureError.noInput }
        let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatInt16,
            sampleRate: 48_000,
            channels: 1,
            interleaved: true
        )
        guard let targetFormat else { throw CaptureError.converterUnavailable }
        guard let chunkHandler = onPCMChunk,
              let processor = AudioTapProcessor(
                  inputFormat: inputFormat,
                  targetFormat: targetFormat,
                  chunkHandler: chunkHandler
              ) else { throw CaptureError.converterUnavailable }
        tapProcessor = processor

        input.installTap(
            onBus: 0,
            bufferSize: 24_000,
            format: inputFormat,
            block: processor.makeTapBlock()
        )

        try Task.checkCancellation()
        engine.prepare()
        do {
            try engine.start()
            isRunning = true
        } catch {
            input.removeTap(onBus: 0)
            tapProcessor = nil
            throw CaptureError.startFailed(error.localizedDescription)
        }
    }

    func stop() {
        guard isRunning || tapProcessor != nil else { return }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        tapProcessor = nil
        isRunning = false
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
