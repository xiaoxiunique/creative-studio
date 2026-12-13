import AVKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct Take {
  let kind: MaterialKind
  let url: URL
}

struct CameraView: View {
  let script: String?
  let completion: (Take?) -> Void
  @State private var ready = false
  @State private var denied = false
  var body: some View {
    Group {
      if !UIImagePickerController.isSourceTypeAvailable(.camera) || denied {
        ContentUnavailableView {
          Label("相机不可用", systemImage: "camera")
        } description: {
          Text(denied ? "请在系统设置中允许访问相机和麦克风。" : "模拟器没有摄像头，请用真机拍摄，或从相册选择视频。")
        } actions: {
          Button("返回") { completion(nil) }
        }
      } else if ready {
        Camera(script: script, completion: completion).ignoresSafeArea()
      } else {
        ProgressView()
      }
    }.task {
      guard UIImagePickerController.isSourceTypeAvailable(.camera) else { return }
      let camera = await AVCaptureDevice.requestAccess(for: .video)
      let microphone = await AVCaptureDevice.requestAccess(for: .audio)
      ready = camera && microphone
      denied = !ready
    }
  }
}

private struct Camera: UIViewControllerRepresentable {
  let script: String?
  let completion: (Take?) -> Void
  func makeCoordinator() -> Delegate { Delegate(completion) }
  func makeUIViewController(context: Context) -> UIImagePickerController {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.mediaTypes =
      script == nil
      ? [UTType.image.identifier, UTType.movie.identifier] : [UTType.movie.identifier]
    picker.videoQuality = .typeHigh
    picker.delegate = context.coordinator
    if let script {
      if UIImagePickerController.isCameraDeviceAvailable(.front) { picker.cameraDevice = .front }
      let host = UIHostingController(rootView: Prompter(script: script))
      host.view.backgroundColor = .clear
      host.view.frame = CGRect(x: 16, y: 92, width: picker.view.bounds.width - 32, height: 192)
      host.view.autoresizingMask = .flexibleWidth
      picker.addChild(host)
      picker.cameraOverlayView = host.view
      host.didMove(toParent: picker)
    }
    return picker
  }
  func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
  final class Delegate: NSObject, UINavigationControllerDelegate, UIImagePickerControllerDelegate {
    let completion: (Take?) -> Void
    init(_ completion: @escaping (Take?) -> Void) { self.completion = completion }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completion(nil) }
    func imagePickerController(
      _ picker: UIImagePickerController,
      didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
    ) {
      do {
        if let file = info[.mediaURL] as? URL {
          completion(Take(kind: .video, url: try MediaFile.copy(file).url))
        } else if let data = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.92)
        {
          let file = URL.temporaryDirectory.appending(path: UUID().uuidString + ".jpg")
          try data.write(to: file)
          completion(Take(kind: .photo, url: file))
        } else {
          completion(nil)
        }
      } catch { completion(nil) }
    }
  }
}

struct Prompter: View {
  let script: String
  @State private var playing = false
  @State private var speed = 4.5
  @State private var offset = 0.0
  @State private var height = 0.0
  var body: some View {
    VStack {
      Text(script).font(.system(size: 22, weight: .semibold)).lineSpacing(8)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGFloat.self) {
          $0.size.height
        } action: {
          height = $0
        }
        .offset(y: -offset).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .clipped()
      HStack {
        Button(playing ? "暂停" : "滚动", systemImage: playing ? "pause.fill" : "play.fill") {
          playing.toggle()
        }
        Button("重来", systemImage: "arrow.counterclockwise") {
          offset = 0
          playing = false
        }
        Slider(value: $speed, in: 2...8)
        Text(String(format: "%.1f 字/秒", speed)).font(.caption.monospacedDigit())
      }.labelStyle(.iconOnly)
    }.padding(14).foregroundStyle(.white).tint(.white).background(
      .black.opacity(0.68), in: RoundedRectangle(cornerRadius: 15)
    )
    .task(id: playing) {
      while playing && !Task.isCancelled {
        try? await Task.sleep(for: .milliseconds(33))
        if offset < height - 60 { offset += speed * 34 / 14 / 30 } else { playing = false }
      }
    }
  }
}

struct MaterialDetail: View {
  @Environment(Studio.self) var studio
  let item: Material
  @State private var player: AVPlayer?
  var body: some View {
    NavigationStack {
      ScrollView {
        if let player {
          VideoPlayer(player: player).frame(height: 420)
        } else if item.file != nil {
          RemoteImage(path: "/api/materials/" + item.id + "/file").frame(height: 420)
        }
        if let text = item.text {
          Text(text).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
            .padding()
        }
      }.navigationTitle(item.kind.label).navigationBarTitleDisplayMode(.inline)
        .onAppear {
          if item.file != nil && [.video, .voice].contains(item.kind) {
            player = studio.api?.video("/api/materials/" + item.id + "/file")
          }
        }
        .onDisappear { player?.pause() }
    }.presentationDragIndicator(.visible)
  }
}
