import Foundation

@MainActor
final class VoiceTranscriptionService {
    enum VoiceError: LocalizedError {
        case invalidServerURL
        case notStarted
        case noAudio
        case server(String)
        case timedOut

        var errorDescription: String? {
            switch self {
            case .invalidServerURL: "Invalid service URL"
            case .notStarted: "Voice input is not active."
            case .noAudio: "没有检测到声音，请靠近麦克风后重试。"
            case let .server(message): message
            case .timedOut: "Voice transcription timed out."
            }
        }
    }

    private let capture = AudioCaptureService()
    /// Loudness of the latest audio, 0...1, for a live waveform.
    var onLevel: ((Double) -> Void)?
    private var socket: URLSessionWebSocketTask?
    private var receiveTask: Task<Void, Never>?
    private var finishContinuation: CheckedContinuation<String, Error>?
    private var pendingError: Error?
    private var isEnding = false
    private var sentPCMBytes = 0
    private var peakSample = 0
    #if DEBUG
    private var isUITestSession = false
    #endif

    /// Transcribes audio recorded elsewhere — 16-bit mono PCM at
    /// `sampleRate` — the way a live recording is: same socket, same relay.
    func transcribe(pcm: Data, sampleRate: Int, baseURL: URL, token: String) async throws -> String {
        try await start(baseURL: baseURL, token: token, sampleRate: sampleRate, microphone: false)
        // About a tenth of a second per frame, as the microphone sends them.
        let frame = sampleRate / 10 * 2
        for offset in stride(from: 0, to: pcm.count, by: frame) {
            send(.data(pcm.subdata(in: offset..<min(offset + frame, pcm.count))))
        }
        return try await finish()
    }

    func start(baseURL: URL, token: String, sampleRate: Int = 48_000, microphone: Bool = true) async throws {
        cancel()
        sentPCMBytes = 0
        peakSample = 0
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("AGENT_MONITOR_VOICE_COMPOSER_UITEST") {
            isUITestSession = true
            return
        }
        #endif
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw VoiceError.invalidServerURL
        }
        components.path = "/api/voice/ws"
        components.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        guard let url = components.url else { throw VoiceError.invalidServerURL }

        var request = URLRequest(url: url)
        if !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let task = URLSession.shared.webSocketTask(with: request)
        socket = task
        task.resume()
        receiveTask = Task { [weak self, weak task] in
            guard let task else { return }
            await self?.receiveLoop(task)
        }

        if microphone {
            capture.onPCMChunk = { [weak self] data in
                self?.send(.data(data))
                self?.onLevel?(Self.level(of: data))
            }
        }
        do {
            try await sendStart(sampleRate: sampleRate)
            try throwPendingError()
            try Task.checkCancellation()
            if microphone {
                try await capture.start()
            }
            try throwPendingError()
        } catch {
            cancel()
            throw error
        }
    }

    func finish() async throws -> String {
        #if DEBUG
        if isUITestSession {
            isUITestSession = false
            return "这是模拟的语音转写内容，可编辑后发送。"
        }
        #endif
        try throwPendingError()
        guard socket != nil else { throw VoiceError.notStarted }
        capture.stop()
        // AudioTapProcessor delivers chunks back to the main actor. Give the
        // already-captured tail a turn before preventing further sends.
        await Task.yield()
        try throwPendingError()
        guard socket != nil else { throw VoiceError.notStarted }
        guard sentPCMBytes > 0, peakSample > 0 else {
            cancel()
            throw VoiceError.noAudio
        }
        isEnding = true
        return try await withCheckedThrowingContinuation { continuation in
            finishContinuation = continuation
            socket?.send(.string(#"{"type":"end"}"#)) { [weak self] error in
                guard let error else { return }
                Task { @MainActor [weak self] in
                    self?.fail(error)
                }
            }
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(45))
                guard let self, self.finishContinuation != nil else { return }
                self.finishContinuation?.resume(throwing: VoiceError.timedOut)
                self.finishContinuation = nil
                self.cancel()
            }
        }
    }

    /// RMS of 16-bit samples on a -50...0 dB scale: quiet rooms read near
    /// zero and speech fills most of the range.
    private static func level(of data: Data) -> Double {
        let sum = data.withUnsafeBytes { raw -> Double in
            raw.bindMemory(to: Int16.self).reduce(0) { $0 + Double($1) * Double($1) }
        }
        let count = data.count / MemoryLayout<Int16>.size
        guard count > 0 else { return 0 }
        let rms = (sum / Double(count)).squareRoot() / Double(Int16.max)
        guard rms > 0 else { return 0 }
        return min(1, max(0, (20 * log10(rms) + 50) / 50))
    }

    func cancel() {
        #if DEBUG
        isUITestSession = false
        #endif
        tearDown(pendingError: nil)
    }

    private func tearDown(pendingError: Error?) {
        capture.stop()
        capture.onPCMChunk = nil
        receiveTask?.cancel()
        receiveTask = nil
        let task = socket
        socket = nil
        finishContinuation?.resume(throwing: CancellationError())
        finishContinuation = nil
        isEnding = false
        sentPCMBytes = 0
        peakSample = 0
        self.pendingError = pendingError
        task?.cancel(with: .goingAway, reason: nil)
    }

    private func sendStart(sampleRate: Int) async throws {
        guard let socket else { throw VoiceError.notStarted }
        let message = #"{"type":"start","sampleRate":\#(sampleRate),"channels":1}"#
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            socket.send(.string(message)) { error in
                if let error { continuation.resume(throwing: error) }
                else { continuation.resume() }
            }
        }
    }

    private func throwPendingError() throws {
        guard let error = pendingError else { return }
        pendingError = nil
        throw error
    }

    private func fail(_ error: Error) {
        if let continuation = finishContinuation {
            finishContinuation = nil
            continuation.resume(throwing: error)
            cancel()
        } else {
            tearDown(pendingError: error)
        }
    }

    private func send(_ message: URLSessionWebSocketTask.Message) {
        guard socket != nil, !isEnding else { return }
        if case let .data(data) = message {
            sentPCMBytes += data.count
            if data.count >= MemoryLayout<Int16>.size {
                data.withUnsafeBytes { rawBuffer in
                    let samples = rawBuffer.bindMemory(to: Int16.self)
                    for sample in samples {
                        peakSample = max(peakSample, abs(Int(sample)))
                    }
                }
            }
        }
        socket?.send(message) { [weak self] error in
            guard let error else { return }
            Task { @MainActor [weak self] in
                self?.fail(error)
            }
        }
    }

    private nonisolated func receiveLoop(_ task: URLSessionWebSocketTask) async {
        while !Task.isCancelled {
            do {
                let message = try await task.receive()
                guard case let .string(text) = message,
                      let data = text.data(using: .utf8),
                      let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let type = value["type"] as? String else { continue }
                let eventText = value["text"] as? String ?? value["refinedText"] as? String ?? ""
                let eventMessage = value["message"] as? String ?? "Typeless relay failed"
                await MainActor.run { [weak self] in
                    guard let self, self.socket === task else { return }
                    switch type {
                    case "refine_completed":
                        self.finishContinuation?.resume(returning: eventText)
                        self.finishContinuation = nil
                        self.cancel()
                    case "error":
                        self.fail(VoiceError.server(eventMessage))
                    default:
                        break
                    }
                }
            } catch {
                if !Task.isCancelled {
                    await MainActor.run { [weak self] in
                        self?.fail(error)
                    }
                }
                return
            }
        }
    }
}
