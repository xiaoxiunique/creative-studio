import AVFoundation
import Observation
import Speech

/// 台词按句切开：提词器照着句子的位置滚动，跟随只认「已经念过的那一截」。
struct ScriptChunk: Identifiable {
  let id: Int
  let text: String
  /// 在去掉空白和标点后的整段台词里的位置。
  let range: Range<Int>
}

struct ParsedScript {
  let chunks: [ScriptChunk]
  let template: [Character]

  init(_ script: String) {
    var template: [Character] = []
    var chunks: [ScriptChunk] = []
    var raw = ""
    var start = 0
    for character in script {
      raw.append(character)
      if let clean = ScriptAligner.clean(character) { template.append(clean) }
      guard ScriptAligner.stops.contains(character), template.count > start else { continue }
      let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if !text.isEmpty {
        chunks.append(ScriptChunk(id: chunks.count, text: text, range: start..<template.count))
      }
      raw = ""
      start = template.count
    }
    let tail = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if !tail.isEmpty, template.count > start {
      chunks.append(ScriptChunk(id: chunks.count, text: tail, range: start..<template.count))
    }
    self.chunks = chunks
    self.template = template
  }
}

enum ScriptAligner {
  static let stops: Set<Character> = ["。", "！", "？", "…", "!", "?", "；", ";", "\n"]

  static func clean(_ character: Character) -> Character? {
    if character.isWhitespace || character.isPunctuation || character.isSymbol { return nil }
    return character
  }

  static func normalize(_ text: String) -> [Character] {
    text.compactMap(clean)
  }

  /// 只往前进：识别结果会被反复改写，取最长能对上的尾巴。
  /// 最后两个字容错，同音字或漏字不会把进度原地卡住。
  static func advance(template: [Character], spoken: [Character], from reached: Int) -> Int {
    guard !template.isEmpty else { return reached }
    let floor = max(0, reached - 6)
    for trim in 0...2 {
      let end = spoken.count - trim
      guard end >= 3 else { continue }
      for length in stride(from: min(14, end), through: 3, by: -1) {
        let suffix = spoken[(end - length)..<end]
        let ceiling = min(template.count, reached + (length >= 6 ? 200 : 24))
        var position = floor
        while position + length <= ceiling {
          if template[position..<(position + length)].elementsEqual(suffix) {
            return max(reached, position + length)
          }
          position += 1
        }
      }
    }
    return reached
  }
}

/// 边录边听：麦克风数据由相机那份分出来，本机识别成文字，让提词器跟着念到的地方走。
/// 音频不出手机，没有网络也能用；识别不了就退回按速度滚动。
@MainActor @Observable final class SpeechFollower {
  enum State: Equatable {
    case idle
    case listening
    case unavailable(String)
    case failed(String)

    var followsSpeech: Bool {
      switch self {
      case .idle, .listening: true
      case .failed, .unavailable: false
      }
    }
  }

  private(set) var state: State = .idle
  private(set) var spoken = ""

  @ObservationIgnored private let buffers = AudioBuffers()
  @ObservationIgnored private var recognizer: SFSpeechRecognizer?
  @ObservationIgnored private var task: SFSpeechRecognitionTask?
  @ObservationIgnored private var base = ""
  @ObservationIgnored private var applied = ""
  @ObservationIgnored private var restarts = 0
  @ObservationIgnored private var preparing = false
  @ObservationIgnored private var prepared = false

  var following: Bool { state.followsSpeech }
  var listening: Bool { state == .listening }

  /// 相机一打开就问权限，省得按了录制才弹窗打断。
  func prepare() async {
    guard !prepared, !preparing else { return }
    prepared = true
    preparing = true
    defer { preparing = false }
    let status = await withCheckedContinuation { (continuation: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
      SFSpeechRecognizer.requestAuthorization { @Sendable status in
        continuation.resume(returning: status)
      }
    }
    guard status == .authorized else {
      state = .unavailable("没有语音识别权限，台词按速度滚。")
      return
    }
    guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "zh-CN")),
      recognizer.supportsOnDeviceRecognition else {
      state = .unavailable("这台手机还没装好本机语音识别，台词按速度滚。")
      return
    }
    self.recognizer = recognizer
    state = .idle
  }

  func start() async {
    if recognizer == nil { await prepare() }
    guard let recognizer, recognizer.supportsOnDeviceRecognition, recognizer.isAvailable else {
      state = .unavailable("本机语音识别暂时用不了，台词按速度滚。")
      return
    }
    guard state != .listening else { return }
    spoken = ""
    base = ""
    applied = ""
    restarts = 0
    state = .listening
    begin()
  }

  /// 重新开一条：换台词或正式开录时用到。
  func restart() async {
    stop()
    spoken = ""
    base = ""
    applied = ""
    restarts = 0
    await start()
  }

  func stop() {
    guard state == .listening else { return }
    state = .idle
    endRequest()
  }

  private func begin() {
    guard let recognizer else { return }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    request.addsPunctuation = true
    request.taskHint = .dictation
    buffers.request = request
    task = recognizer.recognitionTask(with: request) { [weak self] result, error in
      let said = result?.bestTranscription.formattedString
      let ended = error != nil
      Task { @MainActor [weak self] in
        self?.receive(said, ended: ended)
      }
    }
  }

  private func receive(_ said: String?, ended: Bool) {
    guard state == .listening else { return }
    if let said, !said.isEmpty, said != applied {
      applied = said
      restarts = 0
      spoken = base.isEmpty ? said : base + said
    }
    guard ended else { return }
    endRequest()
    // 本机识别一段念完就会自己结束，还在听就接着开一段，念到的位置不会丢。
    guard restarts < 4 else {
      state = .failed("已切换为按速度滚动")
      return
    }
    restarts += 1
    base = String(spoken.suffix(20))
    Task {
      try? await Task.sleep(for: .milliseconds(300))
      guard state == .listening else { return }
      begin()
    }
  }

  private func endRequest() {
    task?.cancel()
    task = nil
    buffers.request?.endAudio()
    buffers.request = nil
  }

  /// 相机那边在音频队列上直接喊进来，不经过主线程。
  nonisolated func feed(_ buffer: CMSampleBuffer) {
    buffers.append(buffer)
  }
}

private final class AudioBuffers: @unchecked Sendable {
  private let lock = NSLock()
  private var recognition: SFSpeechAudioBufferRecognitionRequest?

  var request: SFSpeechAudioBufferRecognitionRequest? {
    get { lock.withLock { recognition } }
    set { lock.withLock { recognition = newValue } }
  }

  func append(_ buffer: CMSampleBuffer) {
    request?.appendAudioSampleBuffer(buffer)
  }
}
