@preconcurrency import AVFoundation
import Observation
import SwiftUI
import UIKit

@MainActor
protocol CameraControlling: AnyObject {
  var session: AVCaptureSession { get }
  func start()
  func stop()
  func flip()
  func capturePhoto(_ done: @escaping (Data?) -> Void)
  func startVideo(to url: URL, done: @escaping (URL?) -> Void)
  func stopVideo() -> Bool
  func discardVideo() -> Bool
  func listen(_ handler: ((CMSampleBuffer) -> Void)?)
}

/// 自绘相机：预览层 + 提词器 + 快门都在一个 SwiftUI 视图里。
/// 不用 `UIImagePickerController`，因为它的 `cameraOverlayView` 会被系统拉伸成整屏，盖住取景画面。
@MainActor
final class CameraController: NSObject, CameraControlling {
  let session = AVCaptureSession()
  private let photos = AVCapturePhotoOutput()
  private let movies = AVCaptureMovieFileOutput()
  private let audio = AVCaptureAudioDataOutput()
  private let audioForward = AudioForward()
  private let audioQueue = DispatchQueue(label: "com.xiaoxiunique.shizhen.camera.audio")
  private let queue = DispatchQueue(label: "com.xiaoxiunique.shizhen.camera")
  private var photoResult: ((Data?) -> Void)?
  private var videoResult: ((URL?) -> Void)?
  private var cancelling = false
  private(set) var front = true
  private(set) var recording = false

  func start() {
    configure(front: front)
    audio.setSampleBufferDelegate(audioForward, queue: audioQueue)
    let box = SessionBox(session: session)
    queue.async { if !box.session.isRunning { box.session.startRunning() } }
  }

  func stop() {
    let box = SessionBox(session: session)
    queue.async { if box.session.isRunning { box.session.stopRunning() } }
  }

  func flip() {
    front.toggle()
    configure(front: front)
  }

  func capturePhoto(_ done: @escaping (Data?) -> Void) {
    photoResult = done
    let settings = photos.availablePhotoCodecTypes.contains(.jpeg)
      ? AVCapturePhotoSettings(format: [AVVideoCodecKey: AVVideoCodecType.jpeg])
      : AVCapturePhotoSettings()
    photos.capturePhoto(with: settings, delegate: self)
  }

  func startVideo(to url: URL, done: @escaping (URL?) -> Void) {
    guard !movies.isRecording else { return }
    cancelling = false
    videoResult = done
    recording = true
    movies.startRecording(to: url, recordingDelegate: self)
  }

  func stopVideo() -> Bool {
    guard movies.isRecording else { return false }
    movies.stopRecording()
    return true
  }

  func discardVideo() -> Bool {
    cancelling = true
    guard movies.isRecording else { return false }
    movies.stopRecording()
    return true
  }

  /// 提词跟随接在这里：音频队列上直接回调，不占主线程。
  func listen(_ handler: ((CMSampleBuffer) -> Void)?) {
    audioForward.handler = handler
  }

  private func configure(front: Bool) {
    session.beginConfiguration()
    session.sessionPreset = .high
    for input in session.inputs { session.removeInput(input) }
    for output in session.outputs { session.removeOutput(output) }
    let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: front ? .front : .back)
      ?? AVCaptureDevice.default(for: .video)
    if let device, let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) {
      session.addInput(input)
    }
    if let mic = AVCaptureDevice.default(for: .audio),
       let input = try? AVCaptureDeviceInput(device: mic), session.canAddInput(input) {
      session.addInput(input)
    }
    if session.canAddOutput(photos) { session.addOutput(photos) }
    if session.canAddOutput(movies) { session.addOutput(movies) }
    // 麦克风数据同时分一份给提词跟随；没人在听就没人接。
    if session.canAddOutput(audio) { session.addOutput(audio) }
    for output in [photos as AVCaptureOutput, movies as AVCaptureOutput] {
      guard let connection = output.connection(with: .video) else { continue }
      if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
      if connection.isVideoMirroringSupported {
        connection.automaticallyAdjustsVideoMirroring = false
        connection.isVideoMirrored = false
      }
    }
    session.commitConfiguration()
  }
}

extension CameraController: AVCapturePhotoCaptureDelegate, AVCaptureFileOutputRecordingDelegate {
  nonisolated func photoOutput(_ output: AVCapturePhotoOutput,
    didFinishProcessingPhoto photo: AVCapturePhoto, error: Error?) {
    let data = error == nil ? photo.fileDataRepresentation() : nil
    Task { @MainActor in
      let done = photoResult
      photoResult = nil
      done?(data)
    }
  }

  nonisolated func fileOutput(_ output: AVCaptureFileOutput, didStartRecordingTo fileURL: URL,
    from connections: [AVCaptureConnection]) {
    Task { @MainActor in
      if cancelling && output.isRecording { output.stopRecording() }
    }
  }

  nonisolated func fileOutput(_ output: AVCaptureFileOutput, didFinishRecordingTo url: URL,
    from connections: [AVCaptureConnection], error: Error?) {
    Task { @MainActor in
      let discarded = cancelling
      cancelling = false
      recording = false
      let done = videoResult
      videoResult = nil
      if discarded {
        try? FileManager.default.removeItem(at: url)
        done?(nil)
        return
      }
      done?(error == nil ? url : nil)
    }
  }
}

/// AVCaptureSession 只做启停，跨线程使用时包一层。
private struct SessionBox: @unchecked Sendable {
  let session: AVCaptureSession
}

/// 音频回调在采集队列上，只负责把数据递给当前接的人。
final class AudioForward: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate, @unchecked Sendable {
  private let lock = NSLock()
  private var forward: ((CMSampleBuffer) -> Void)?

  var handler: ((CMSampleBuffer) -> Void)? {
    get { lock.withLock { forward } }
    set { lock.withLock { forward = newValue } }
  }

  func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
    from connection: AVCaptureConnection) {
    handler?(sampleBuffer)
  }
}

struct CameraPreview: UIViewRepresentable {
  let session: AVCaptureSession
  let mirrored: Bool

  func makeUIView(context: Context) -> PreviewView {
    let view = PreviewView()
    view.previewLayer.session = session
    view.previewLayer.videoGravity = .resizeAspectFill
    return view
  }

  func updateUIView(_ view: PreviewView, context: Context) {
    guard let connection = view.previewLayer.connection else { return }
    if connection.isVideoRotationAngleSupported(90) { connection.videoRotationAngle = 90 }
    if connection.isVideoMirroringSupported {
      connection.automaticallyAdjustsVideoMirroring = false
      connection.isVideoMirrored = mirrored
    }
  }

  final class PreviewView: UIView {
    override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
    var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
  }
}

private final class RecordingAttempt {
  let file: URL
  var discarded = false
  init(file: URL) { self.file = file }
}

@MainActor @Observable
final class CameraRecorder {
  let camera: any CameraControlling
  private let completion: (Take?) -> Void
  var front = true
  var recording = false
  var elapsed = 0
  var busy = false
  var problem = ""
  var prompterReset = 0

  @ObservationIgnored private var tick: Task<Void, Never>?
  @ObservationIgnored private var attempt: RecordingAttempt?

  var discarding: Bool { attempt?.discarded == true }

  init(camera: any CameraControlling = CameraController(), completion: @escaping (Take?) -> Void) {
    self.camera = camera
    self.completion = completion
  }

  func close() {
    completion(nil)
  }

  func flip() {
    front.toggle()
    camera.flip()
  }

  func stop() {
    tick?.cancel()
    tick = nil
    camera.stop()
  }

  func shoot() {
    busy = true
    problem = ""
    camera.capturePhoto { [weak self] data in
      guard let self else { return }
      busy = false
      guard let data else { problem = "拍照失败，请重试"; return }
      let file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".jpg")
      do {
        try data.write(to: file)
        completion(Take(kind: .photo, url: file))
      } catch { problem = error.localizedDescription }
    }
  }

  func toggleRecording() {
    problem = ""
    if recording {
      guard camera.stopVideo() else { return }
      busy = true
      recording = false
      tick?.cancel()
      tick = nil
      return
    }
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".mov")
    let current = RecordingAttempt(file: file)
    attempt = current
    elapsed = 0
    recording = true
    camera.startVideo(to: file) { [weak self] url in
      guard let self else {
        if let url { try? FileManager.default.removeItem(at: url) }
        try? FileManager.default.removeItem(at: file)
        return
      }
      let isCurrent = attempt === current
      if isCurrent {
        attempt = nil
        busy = false
      }
      if current.discarded {
        if let url { try? FileManager.default.removeItem(at: url) }
        try? FileManager.default.removeItem(at: file)
        return
      }
      recording = false
      tick?.cancel()
      tick = nil
      guard let url else {
        try? FileManager.default.removeItem(at: file)
        problem = "没有录到画面，请重试"
        return
      }
      completion(Take(kind: .video, url: url))
    }
    tick = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(1))
        if Task.isCancelled { return }
        self?.elapsed += 1
      }
    }
  }

  func discardRecording() {
    guard recording else { return }
    problem = ""
    let current = attempt
    current?.discarded = true
    let waiting = camera.discardVideo()
    recording = false
    elapsed = 0
    prompterReset += 1
    tick?.cancel()
    tick = nil
    if waiting {
      busy = true
    } else if let current {
      if attempt === current { attempt = nil }
      try? FileManager.default.removeItem(at: current.file)
    }
  }
}

struct CameraScreen: View {
  let script: String?

  @State private var recorder: CameraRecorder
  @State private var follower = SpeechFollower()
  @State private var videoMode: Bool

  init(script: String?, completion: @escaping (Take?) -> Void) {
    self.script = script
    _recorder = State(initialValue: CameraRecorder(completion: completion))
    _videoMode = State(initialValue: script != nil)
  }

  init(script: String?, recorder: CameraRecorder) {
    self.script = script
    _recorder = State(initialValue: recorder)
    _videoMode = State(initialValue: script != nil)
  }

  var body: some View {
    ZStack {
      Color.black.ignoresSafeArea()
      CameraPreview(session: recorder.camera.session, mirrored: recorder.front).ignoresSafeArea()
      VStack(spacing: 10) {
        HStack(spacing: 10) {
          control(script == nil ? "关闭相机" : "返回上一页", symbol: script == nil ? "xmark" : "chevron.left") {
            recorder.close()
          }
          Spacer()
          control("切换前后镜头", symbol: "arrow.triangle.2.circlepath.camera") {
            recorder.flip()
          }
        }
        .disabled(recorder.recording || recorder.busy)
        .opacity(recorder.recording || recorder.busy ? 0 : 1)
        .overlay {
          if recorder.recording || script != nil {
            HStack(spacing: 8) {
              if recorder.recording { Circle().fill(.red).frame(width: 9, height: 9) }
              Text(recorder.recording
                ? String(format: "%02d:%02d", recorder.elapsed / 60, recorder.elapsed % 60)
                : "口播录制")
                .font(.headline.monospacedDigit())
            }.foregroundStyle(.white).padding(.horizontal, 16).padding(.vertical, 9)
              .background(.black.opacity(0.6), in: Capsule())
          }
        }
        .padding(.horizontal, 16)
        .padding(.top, 6)
        if let script, !script.isEmpty {
          Prompter(script: script, maxHeight: 174, follower: follower,
            rolling: recorder.recording, resetTrigger: recorder.prompterReset)
            .padding(.horizontal, 16)
        }
        Spacer(minLength: 0)
        if !recorder.problem.isEmpty {
          Text(recorder.problem)
            .font(.footnote).foregroundStyle(.white)
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(.red.opacity(0.75), in: Capsule())
        }
        bottomBar
      }
    }
    .environment(\.colorScheme, .dark)
    .task {
      recorder.camera.listen { buffer in follower.feed(buffer) }
      recorder.camera.start()
      if script != nil { await follower.prepare() }
    }
    .onDisappear {
      follower.stop()
      recorder.stop()
    }
    .statusBarHidden()
  }

  private var bottomBar: some View {
    VStack(spacing: 14) {
      if script == nil {
        Picker("拍摄模式", selection: $videoMode) {
          Text("拍照").tag(false)
          Text("录像").tag(true)
        }
        .pickerStyle(.segmented)
        .frame(width: 176)
        .disabled(recorder.recording || recorder.busy)
      }
      if script != nil {
        Text(recorder.busy && !recorder.discarding ? "正在保存…" : recorder.recording ? "点停止，回看口播" : "点红色按钮开始录制")
          .font(.subheadline.weight(.medium)).foregroundStyle(.white)
          .padding(.horizontal, 14).padding(.vertical, 8)
          .background(.black.opacity(0.6), in: Capsule())
      }
      HStack(spacing: 12) {
        Group {
          if recorder.recording {
            Button(action: recorder.discardRecording) {
              Label("放弃重录", systemImage: "arrow.counterclockwise")
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .foregroundStyle(.white)
                .padding(.horizontal, 14).frame(minHeight: 44)
                .background(.black.opacity(0.62), in: Capsule())
                .overlay(Capsule().stroke(.white.opacity(0.22)))
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(recorder.busy)
            .accessibilityLabel("放弃重录")
          }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)

        Button {
          videoMode ? recorder.toggleRecording() : recorder.shoot()
        } label: {
          ZStack {
            Circle().strokeBorder(.white, lineWidth: 4).frame(width: 74, height: 74)
            if videoMode {
              RoundedRectangle(cornerRadius: recorder.recording ? 7 : 31)
                .fill(.red).frame(width: recorder.recording ? 30 : 62, height: recorder.recording ? 30 : 62)
            } else {
              Circle().fill(.white).frame(width: 62, height: 62)
            }
          }
        }
        .buttonStyle(.plain)
        .disabled(recorder.busy)
        .accessibilityLabel(videoMode ? (recorder.recording ? "停止录像" : "开始录像") : "拍照")
        .animation(.snappy(duration: 0.18), value: recorder.recording)

        Color.clear
          .frame(maxWidth: .infinity, maxHeight: 1)
          .accessibilityHidden(true)
      }
      .padding(.horizontal, 16)
    }
    .padding(.bottom, 26)
  }

  private func control(_ title: String, symbol: String, action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: symbol)
        .font(.headline)
        .frame(width: 44, height: 44)
        .background(.black.opacity(0.45), in: Circle())
    }
    .buttonStyle(.plain)
    .foregroundStyle(.white)
    .accessibilityLabel(title)
  }
}
