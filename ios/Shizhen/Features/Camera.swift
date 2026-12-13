import AVKit
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct Take {
  let kind: MaterialKind
  let url: URL
  var displayName: String?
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
          Button("取消") { completion(nil) }.buttonStyle(Secondary())
        }
      } else if ready {
        CameraScreen(script: script, completion: completion)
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

struct MaterialDetail: View {
  @Environment(\.dismiss) private var dismiss
  @State private var draft: String?
  @State private var correction: String?
  @State private var saving = false
  @State private var deleting = false
  @State private var problem = ""

  private func update(delete: Bool = false, retry: Bool = false) {
    guard let api = studio.api else { return }
    saving = true
    problem = ""
    Task {
      defer { saving = false }
      do {
        let path = "/api/materials/" + item.id
        if delete { try await api.delete(path) }
        else if retry { try await api.patch(path, ["retry": true]) }
        else { try await api.patch(path, edits) }
        await studio.refresh()
        if !retry { dismiss() }
      } catch { problem = error.localizedDescription }
    }
  }

  @Environment(Studio.self) var studio
  let item: Material
  private var current: Material { studio.materials.first(where: { $0.id == item.id }) ?? item }
  private var original: String { current.text ?? "" }
  private var edits: [String: String] {
    var changes: [String: String] = [:]
    if value != original { changes["text"] = value }
    if let correction, correction != current.understanding { changes["understanding"] = correction }
    return changes
  }
  private var canSave: Bool {
    !edits.isEmpty && (edits["text"]?.utf16.count ?? 0) <= 50000 &&
      edits.values.allSatisfy { !$0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
  }
  private var value: String { draft ?? original }
  @State private var player: AVPlayer?
  var body: some View {
    NavigationStack {
      ScrollView {
        if let player {
          VideoPlayer(player: player).frame(height: 420)
        } else if item.file != nil {
          RemoteImage(fit: true, path: "/api/materials/" + item.id + "/file").frame(height: 420)
        }
        let label = item.kind == .voice ? "语音转写"
          : (item.kind == .note && item.file == nil) ? "随记" : "说明"
        VStack(alignment: .leading, spacing: 12) {
          HStack {
            Text("助手的理解").font(.headline)
            Spacer()
            Text(current.stageLabel).font(.caption).foregroundStyle(.secondary)
          }
          if current.failed {
            Text(current.understandingError ?? "暂时没有读到内容").font(.subheadline).foregroundStyle(.secondary)
            Button("重新理解") { update(retry: true) }.disabled(!studio.online)
          }
          TextField("补充或纠正这条素材的内容和用途", text: Binding(
            get: { correction ?? current.understanding ?? "" }, set: { correction = $0 }
          ), axis: .vertical)
            .lineLimit(3...12).textFieldStyle(.roundedBorder)
          Text(label).font(.headline)
          TextField(item.kind == .voice || item.kind == .note ? "输入文字" : "这条素材是什么，哪里值得用",
            text: Binding(get: { value }, set: { draft = $0 }), axis: .vertical)
            .lineLimit(3...12).textFieldStyle(.roundedBorder)
        }.padding()
        if !problem.isEmpty { Text(problem).foregroundStyle(.red).padding() }
        Button("删除素材", role: .destructive) { deleting = true }
          .buttonStyle(Secondary()).disabled(!studio.online || saving)
          .confirmationDialog("永久删除这条素材？", isPresented: $deleting, titleVisibility: .visible) {
            Button("确认删除", role: .destructive) { update(delete: true) }
          }
      }.navigationTitle(item.kind.label).navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) }
          ToolbarItem(placement: .confirmationAction) {
            Button(saving ? "处理中…" : "保存") { update(delete: false) }
              .disabled(!studio.online || saving || !canSave)
          }
        }
        .disabled(saving)
        .interactiveDismissDisabled(saving || !edits.isEmpty)
        .onAppear {
          if item.file != nil && [.video, .voice].contains(item.kind) {
            player = studio.api?.video("/api/materials/" + item.id + "/file")
          }
        }
        .onDisappear { player?.pause() }
    }.presentationDragIndicator(.visible)
  }
}
