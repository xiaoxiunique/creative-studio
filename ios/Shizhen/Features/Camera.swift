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
struct RecordView: View {
  @Environment(Studio.self) var studio
  let work: Work
  @State private var file: PhotosPickerItem?
  @State private var camera = false
  @State private var take: URL?
  @State private var composing = false
  @State private var editing = false
  @State private var draft = ""
  @State private var original = ""
  @State private var saving = false
  @State private var scriptError = ""
  @State private var images: [String] = []
  @State private var preview: AVPlayer?
  @State private var loading = false
  private func clean() {
    preview?.pause()
    preview = nil
    if let take { try? FileManager.default.removeItem(at: take) }
    take = nil
    file = nil
  }
  private func show(_ url: URL) {
    take = url
    preview = AVPlayer(url: url)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(work.title).font(.title2.bold())
      if let preview, let take {
        VideoPlayer(player: preview).frame(height: 400).clipShape(
          RoundedRectangle(cornerRadius: 18))
        Button("用这条，交给电脑剪辑") {
          do {
            try studio.save(kind: .video, project: work.projectId, file: take, work: work.id)
            clean()
          } catch { studio.report(error) }
        }.buttonStyle(Primary())
        Button("重新选择") { clean() }
      } else {
        HStack {
          Label("视频脚本", systemImage: "text.quote").font(.headline)
          Spacer()
          if work.takeFile == nil && studio.job(work.id)?.active != true {
            Button("编辑") {
              original = work.script
              draft = work.script
              scriptError = ""
              editing = true
            }.disabled(!studio.online)
          }
        }
        Text(work.script).textSelection(.enabled).lineSpacing(7).card()
        if studio.queue.items.contains(where: { $0.workId == work.id }) {
          PendingList()
        } else if let job = studio.job(work.id), job.active {
          VideoTask(work: work, job: job)
        } else if loading {
          ProgressView("正在读取视频…")
        } else {
          if let job = studio.job(work.id) { VideoTask(work: work, job: job) }
          if work.takeFile == nil {
            Button("制作视频") { composing = true }
              .buttonStyle(Primary()).disabled(!studio.online || studio.busy != nil)
            Text("按脚本设计分镜、配音，先出一版草稿。").font(.subheadline).foregroundStyle(.secondary)
            DisclosureGroup("只做图片轮播和配音") {
              let photos = studio.materials.filter { $0.projectId == work.projectId && $0.file != nil && ($0.kind == .photo || $0.kind == .screenshot) }
              Text("不用出镜 · Mac 中文配音").font(.headline)
              Text(photos.isEmpty ? "用标题做底图，自动配旁白和字幕。想配图？先把图片存进素材库。" : "按顺序选择图片，随旁白逐段轮播。不选则使用标题底图。")
                .font(.subheadline).foregroundStyle(.secondary)
              if !photos.isEmpty {
                PhotoStrip(photos: photos, images: $images, limit: 60)
              }
              Button("配音并制作视频") {
                Task {
                  await studio.run(work.path("narrate"), payload: ["images": images], label: "Mac 正在配音…")
                }
              }.buttonStyle(Primary()).disabled(!studio.online || studio.busy != nil)
            }
            Divider()
          }
          Button { camera = true } label: {
            Label("打开提词器录口播", systemImage: "video").frame(maxWidth: .infinity)
          }.buttonStyle(.bordered)
          PhotosPicker(selection: $file, matching: .videos, preferredItemEncoding: .current) {
            Label("从相册选一段口播", systemImage: "photo.on.rectangle").frame(maxWidth: .infinity)
          }
        }
      }
    }.sheet(isPresented: $composing) { MotionSheet(work: work) }
    .sheet(isPresented: $editing) {
      NavigationStack {
        VStack {
          TextEditor(text: $draft).lineSpacing(6)
          if !scriptError.isEmpty { Text(scriptError).foregroundStyle(.red) }
        }.padding().navigationTitle("编辑脚本").navigationBarTitleDisplayMode(.inline)
          .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("取消") { editing = false } }
            ToolbarItem(placement: .confirmationAction) {
              Button("保存") {
                guard let api = studio.api else { return }
                saving = true
                Task {
                  defer { saving = false }
                  do {
                    let _: Work = try await api.post(work.path("script"), ["script": draft, "original": original])
                    await studio.refresh()
                    editing = false
                  } catch { scriptError = error.localizedDescription }
                }
              }.disabled(draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
          }
      }.disabled(saving).interactiveDismissDisabled(saving)
    }.fullScreenCover(isPresented: $camera) {
      CameraView(script: work.script) { result in
        camera = false
        if let result { show(result.url) }
      }
    }.onChange(of: file) { _, item in
      guard let item else { return }
      loading = true
      Task {
        defer { loading = false }
        do {
          guard let media = try await item.loadTransferable(type: MediaFile.self) else {
            throw StudioError.message("视频读取失败")
          }
          show(media.url)
        } catch { studio.report(error) }
      }
    }.onDisappear { if !camera { clean() } }
  }
}
