import AVFoundation
import Speech
import SwiftUI

@MainActor protocol VoiceCapture: AnyObject {
  var url: URL { get }
  var currentTime: TimeInterval { get }
  var isRecording: Bool { get }
  func record() -> Bool
  func stop()
  func updateMeters()
  func averagePower(forChannel channelNumber: Int) -> Float
}

extension AVAudioRecorder: VoiceCapture {}

enum VoicePermission: LocalizedError {
  case microphone, speech

  var errorDescription: String? {
    switch self {
    case .microphone: "请在设置中允许拾帧使用麦克风，或改用键盘输入。"
    case .speech: "未获得语音识别权限。录音已保留，可以手动输入文字，或去设置开启语音识别。"
    }
  }
}

@MainActor @Observable final class VoiceMemo {
  private var capture: (any VoiceCapture)?
  @ObservationIgnored private var restoreAudio: (() -> Void)?
  private(set) var elapsed = 0
  private(set) var levels = [CGFloat]()
  var recording: Bool { capture != nil }

  func start() async throws {
    guard await AVAudioApplication.requestRecordPermission() else { throw VoicePermission.microphone }
    try Task.checkCancellation()
    let session = AVAudioSession.sharedInstance()
    let category = session.category
    let mode = session.mode
    let options = session.categoryOptions
    restoreAudio = {
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
      try? session.setCategory(category, mode: mode, options: options)
    }
    let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
    do {
      try session.setCategory(.record)
      try session.setActive(true)
      let recorder = try AVAudioRecorder(url: url, settings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1,
      ])
      recorder.isMeteringEnabled = true
      try begin(recorder)
    } catch {
      try? FileManager.default.removeItem(at: url)
      restoreAudio?()
      restoreAudio = nil
      throw error
    }
  }

  func begin(_ recorder: any VoiceCapture) throws {
    guard recorder.record() else { throw StudioError.message("无法开始录音，请重试。") }
    elapsed = 0
    levels = []
    capture = recorder
  }

  func sample() -> Bool {
    guard let capture, capture.isRecording else { return false }
    capture.updateMeters()
    elapsed = Int(capture.currentTime)
    let power = CGFloat(capture.averagePower(forChannel: 0))
    levels.append(min(1, max(0.08, (power + 55) / 55)))
    if levels.count > 64 { levels.removeFirst() }
    return true
  }

  // Ownership of the temporary file moves to the attachment tray only on Finish.
  func finish() -> Take? {
    guard let capture else { return nil }
    capture.stop()
    self.capture = nil
    restoreAudio?()
    restoreAudio = nil
    return Take(kind: .voice, url: capture.url)
  }

  func cancel() {
    if let take = finish() { try? FileManager.default.removeItem(at: take.url) }
  }

  static func transcript(for url: URL) async throws -> String {
    let status = await withCheckedContinuation { continuation in
      SFSpeechRecognizer.requestAuthorization { @Sendable status in continuation.resume(returning: status) }
    }
    try Task.checkCancellation()
    guard status == .authorized else { throw VoicePermission.speech }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
      recognizer.supportsOnDeviceRecognition, recognizer.isAvailable
    else { throw StudioError.message("本机语音识别暂不可用。已保留录音，可手动补充文字。") }

    let request = SFSpeechURLRecognitionRequest(url: url)
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = false
    request.addsPunctuation = true
    let (results, continuation) = AsyncStream<String>.makeStream()
    let task = recognizer.recognitionTask(with: request) { @Sendable result, error in
      if let result, result.isFinal {
        continuation.yield(result.bestTranscription.formattedString)
        continuation.finish()
      } else if error != nil {
        continuation.finish()
      }
    }
    defer { task.cancel() }
    for await text in results where !text.isEmpty { return text }
    try Task.checkCancellation()
    throw StudioError.message("没能识别出文字。已保留录音，可手动补充文字。")
  }
}
