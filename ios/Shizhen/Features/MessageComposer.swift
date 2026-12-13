import PhotosUI
import SwiftUI

struct MessageComposer: View {
  @Environment(Studio.self) private var studio
  let project: String
  let typing: FocusState<Bool>.Binding
  @Binding var suggestedDraft: String
  @AppStorage private var draft: String

  init(project: String, typing: FocusState<Bool>.Binding, suggestedDraft: Binding<String> = .constant("")) {
    self.project = project
    self.typing = typing
    _suggestedDraft = suggestedDraft
    _draft = AppStorage(wrappedValue: "", "ideaDraft." + project)
  }

  var body: some View {
    let files = Binding(get: { studio.attachments[project] ?? [] }, set: { studio.attachments[project] = $0 })
    ComposerInput(text: $draft, files: files,
      focus: typing, sendLabel: studio.online ? "发送" : "保存到待发") {
      do {
        try studio.sendMessage(project: project, text: draft.trimmingCharacters(in: .whitespacesAndNewlines),
          files: studio.attachments[project] ?? [])
        ComposerFiles.clear(&studio.attachments[project, default: []])
        draft = ""
        typing.wrappedValue = false
      } catch { studio.report(error) }
    }
    .padding(.horizontal, 12).padding(.vertical, 8).background(Color.canvas)
    .onChange(of: suggestedDraft) { _, value in
      guard !value.isEmpty else { return }
      draft = value
      suggestedDraft = ""
    }
  }
}

enum ComposerAction: Equatable {
  case microphone, send, blocked

  static func resolve(text: String, fileCount: Int, requiresText: Bool = false) -> Self {
    if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      if fileCount == 0 { return .microphone }
      if requiresText { return .blocked }
    }
    return text.utf16.count > 2000 ? .blocked : .send
  }
}

struct ComposerInput: View {
  @Environment(Studio.self) private var studio
  @Environment(\.scenePhase) private var scene
  @Environment(\.openURL) private var openURL
  @Binding var text: String
  @Binding var files: [Take]
  var focus: FocusState<Bool>.Binding?
  var placeholder = "写下想法或粘贴链接…"
  var sendLabel = "发送"
  var selectedCount = 0
  var requiresText = false
  var canSubmit = true
  var sending = false
  var cameraPresented: Binding<Bool>?
  var interrupt: (() -> Void)?
  let send: () -> Void

  @FocusState private var localFocus: Bool
  @State private var photos: [PhotosPickerItem] = []
  @State private var album = false
  @State private var localCamera = false
  @State private var browser = false
  @State private var voice = VoiceMemo()
  @State private var operation: Task<Void, Never>?
  @State private var progress = ""
  @State private var warning = ""
  @State private var permission: VoicePermission?
  @State private var sent = 0

  private var camera: Binding<Bool> { cameraPresented ?? $localCamera }
  private var typing: FocusState<Bool>.Binding { focus ?? $localFocus }
  private var remaining: Int { ComposerFiles.limit - files.count }
  private var busy: Bool { operation != nil || sending }
  private var action: ComposerAction {
    .resolve(text: text, fileCount: files.count + selectedCount, requiresText: requiresText)
  }
  private var canSend: Bool { action == .send && !busy && canSubmit && !voice.recording }

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if !files.isEmpty {
        AttachmentTray(files: files) { file in
          ComposerFiles.remove(file, from: &files)
          warning = ""
        }.disabled(busy)
      }
      if !progress.isEmpty || sending {
        HStack {
          ProgressView().controlSize(.small)
          Text(sending ? (files.isEmpty ? "正在提交…" : "正在上传素材…") : progress)
          Spacer()
          if operation != nil {
            Button(action: cancel) {
              Text("取消").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
            }
          }
        }.font(.caption).foregroundStyle(.secondary)
      } else if !warning.isEmpty || text.utf16.count > 2000 {
        Text(text.utf16.count > 2000 ? "最多 2000 字，请精简后再发。" : warning)
          .font(.caption).foregroundStyle(.secondary)
      } else if !files.isEmpty && !voice.recording {
        Text(studio.online ? "已选 \(files.count) 份 · 发送时一起上传" : "已选 \(files.count) 份 · 发送后排队，连接后上传")
          .font(.caption).foregroundStyle(.secondary)
      }
      Group {
        if voice.recording {
          RecordingBar(voice: voice, cancel: cancel, finish: finish)
        } else {
          HStack(alignment: .bottom, spacing: 4) {
            addMenu
            TextField(placeholder, text: $text, axis: .vertical)
              .font(.body).lineLimit(1...5).focused(typing)
              .padding(.vertical, 10).frame(minHeight: 44)
              .contentShape(Rectangle())
              .onTapGesture { typing.wrappedValue = true }
              .accessibilityLabel(placeholder).disabled(busy)
            if action == .microphone {
              ComposerButton(symbol: "mic.fill", title: "录语音", action: record)
                .disabled(busy)
            } else {
              ComposerButton(symbol: "arrow.up", title: sendLabel) { submit(send) }
                .disabled(!canSend)
            }
          }
        }
      }
      .padding(5)
      .background(.white, in: RoundedRectangle(cornerRadius: 27))
      .overlay(RoundedRectangle(cornerRadius: 27).stroke(typing.wrappedValue ? .black.opacity(0.22) : Color.hairline))
      .shadow(color: .black.opacity(0.035), radius: 6, y: 2)
      if let interrupt {
        Button { submit(interrupt) } label: {
          Text("打断并发送").frame(minHeight: 44).contentShape(Rectangle())
        }.disabled(!canSend).font(.subheadline.weight(.medium))
      }
    }
    .buttonStyle(.plain)
    .sensoryFeedback(.impact(weight: .light), trigger: sent)
    .sensoryFeedback(.impact(weight: .light), trigger: voice.recording) { _, recording in recording }
    .photosPicker(isPresented: $album, selection: $photos, maxSelectionCount: max(1, remaining),
      selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current)
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      photos = []
      load(items, copy: ComposerFiles.photo)
    }
    .fileImporter(isPresented: $browser, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
      do { load(try result.get(), copy: ComposerFiles.document) }
      catch { warning = error.localizedDescription }
    }
    .fullScreenCover(isPresented: camera) {
      CameraView(script: nil) { take in
        camera.wrappedValue = false
        if let take { ComposerFiles.append(take, to: &files) }
      }
    }
    .alert("需要授权", isPresented: Binding(get: { permission != nil }, set: { if !$0 { permission = nil } })) {
      Button("打开设置") {
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
      }
      Button("暂不开启", role: .cancel) {}
    } message: { Text(permission?.localizedDescription ?? "") }
    .onChange(of: scene) { _, phase in
      if phase == .background && voice.recording { cancel() }
    }
    .onChange(of: studio.activeSheet != nil || studio.showProjects) { _, covered in
      if covered { cancel() }
    }
    .onDisappear(perform: cancel)
  }

  private var addMenu: some View {
    Menu {
      Button("照片或视频", systemImage: "photo.on.rectangle") { album = true }
      Button("拍照或录像", systemImage: "camera") { camera.wrappedValue = true }
      Button("选择文件", systemImage: "folder") { browser = true }
      if action != .microphone {
        Button("录音转文字", systemImage: "mic", action: record)
      }
    } label: {
      Image(systemName: "plus").font(.title3.weight(.medium))
        .frame(width: 44, height: 44).contentShape(Circle())
    }.accessibilityLabel("添加附件").disabled(busy || remaining <= 0)
  }

  private func submit(_ action: () -> Void) {
    guard canSend else { return }
    warning = ""
    sent += 1
    action()
  }

  private func perform(_ label: String, work: @escaping @MainActor () async throws -> Void) {
    warning = ""
    progress = label
    operation = Task {
      do { try await work() }
      catch let error as VoicePermission { if !Task.isCancelled { permission = error } }
      catch { if !Task.isCancelled { warning = error.localizedDescription } }
      guard !Task.isCancelled else { return }
      progress = ""
      operation = nil
    }
  }

  private func load<Item>(_ items: [Item], copy: @escaping (Item) async throws -> Take) {
    guard items.count <= remaining else { warning = "每次最多添加 12 份附件。"; return }
    perform("正在读取附件…") {
      for item in items {
        try Task.checkCancellation()
        let file = try await copy(item)
        if Task.isCancelled {
          try? FileManager.default.removeItem(at: file.url)
          return
        }
        ComposerFiles.append(file, to: &files)
      }
    }
  }

  private func record() {
    typing.wrappedValue = false
    perform("正在准备录音…") { try await voice.start() }
  }

  private func finish() {
    guard let take = voice.finish() else { return }
    ComposerFiles.append(take, to: &files)
    perform("正在转成文字…") {
      let words = try await VoiceMemo.transcript(for: take.url)
      try Task.checkCancellation()
      guard files.contains(where: { $0.url == take.url }) else { return }
      text += (text.isEmpty ? "" : "\n") + words
    }
  }

  private func cancel() {
    operation?.cancel()
    operation = nil
    progress = ""
    voice.cancel()
  }
}

private struct ComposerButton: View {
  @Environment(\.isEnabled) private var enabled
  let symbol: String
  let title: String
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: symbol).font(.body.bold()).foregroundStyle(.white)
        .frame(width: 44, height: 44).background(Color.ink, in: Circle())
    }.opacity(enabled ? 1 : 0.35).accessibilityLabel(title)
  }
}

private struct RecordingBar: View {
  let voice: VoiceMemo
  let cancel: () -> Void
  let finish: () -> Void

  var body: some View {
    let levels = voice.levels
    HStack(spacing: 8) {
      Button(action: cancel) {
        Image(systemName: "xmark").font(.body.weight(.medium))
          .frame(width: 44, height: 44).contentShape(Circle())
      }.accessibilityLabel("取消并删除录音")
      Text(String(format: "%02d:%02d", voice.elapsed / 60, voice.elapsed % 60))
        .monospacedDigit().font(.subheadline.weight(.semibold)).fixedSize()
        .accessibilityLabel("正在录音，已录 \(voice.elapsed) 秒")
      Canvas { context, size in
        let count = max(0, Int(size.width / 5))
        let bars = levels.suffix(count)
        for index in 0..<count {
          let height = index < bars.count ? max(3, bars[bars.startIndex + index] * size.height) : 3
          let rect = CGRect(x: CGFloat(index * 5), y: (size.height - height) / 2, width: 3, height: height)
          context.fill(Path(roundedRect: rect, cornerRadius: 1.5),
            with: .color(index < bars.count ? .ink : .hairline))
        }
      }.frame(height: 30).accessibilityHidden(true)
      ComposerButton(symbol: "checkmark", title: "完成录音并转成文字", action: finish)
    }
    .task {
      while !Task.isCancelled {
        guard voice.sample() else { finish(); return }
        try? await Task.sleep(for: .milliseconds(80))
      }
    }
  }
}
