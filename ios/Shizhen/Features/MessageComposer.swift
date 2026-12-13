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
    ComposerInput(text: $draft, files: files, quickActions: true,
      focus: typing, sendLabel: studio.online ? "发送" : "保存到待发") {
      do {
        try studio.sendMessage(project: project, text: draft.trimmingCharacters(in: .whitespacesAndNewlines),
          files: studio.attachments[project] ?? [])
        // 临时文件的删除交给队列：入队拷贝完成之后它才删得掉。
        studio.attachments[project] = []
        draft = ""
        typing.wrappedValue = false
      } catch { studio.report(error) }
    }
    .overlay(alignment: .bottom) {
      // 装饰用的彩虹条画在卡片下方那截留白里，不占布局高度，输入卡位置和加它之前一样。
      if !typing.wrappedValue {
        RainbowStrip().offset(y: RainbowStrip.height + 8).allowsHitTesting(false)
      }
    }
    .padding(.horizontal, 8).padding(.top, 5).padding(.bottom, 6)
    .background(Color(.secondarySystemGroupedBackground).ignoresSafeArea(edges: .bottom))
    .overlay(alignment: .top) {
      Rectangle().fill(Color.hairline).frame(height: 0.5).ignoresSafeArea(edges: .horizontal)
    }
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
  /// 主对话额外提供素材和作品的入口，其它回复框只放附件来源。
  var quickActions = false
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
  @State private var transcribing = false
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

  var attachmentCamera: CameraView {
    CameraView(script: nil) { take in
      camera.wrappedValue = false
      if let take { ComposerFiles.append(take, to: &files) }
    }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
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
      } else if !files.isEmpty && !voice.recording && !studio.online {
        Text("离线 · 发送后排队，连接后自动上传").font(.caption).foregroundStyle(.secondary)
      }
      if quickActions { quickActionsBar }
      composerCard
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
    .fullScreenCover(isPresented: camera) { attachmentCamera }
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

  /// 输入框就是这张卡片：已选附件排在文字上方，卡片随内容变高，
  /// 和 agent-monitor 一样让附件跟着输入框，不单独浮在功能栏上面。
  private var composerCard: some View {
    VStack(alignment: .leading, spacing: 2) {
      if !files.isEmpty {
        AttachmentTray(files: files) { file in
          ComposerFiles.remove(file, from: &files)
          warning = ""
        }
        .padding(.horizontal, 10)
        .padding(.top, 8)
        .disabled(busy)
      }
      composerRow
        .padding(.horizontal, 5)
        .frame(minHeight: 44)
    }
    .background(Color.card, in: RoundedRectangle(cornerRadius: 21, style: .continuous))
    .overlay(RoundedRectangle(cornerRadius: 21, style: .continuous)
      .stroke(typing.wrappedValue ? Color.primary.opacity(0.30) : Color.hairline, lineWidth: 1))
    .shadow(color: .black.opacity(0.035), radius: 6, y: 2)
  }

  /// 一行四件：语音在左，发送常驻在右，和 agent-monitor 的输入条一致。
  /// 录音只让语音按钮自己变成停止键，不另开一条录音界面。
  private var composerRow: some View {
    HStack(alignment: .bottom, spacing: 6) {
      Button(action: toggleVoice) {
        if transcribing {
          ProgressView().controlSize(.small).tint(Color.primary.opacity(0.55))
            .frame(width: 32, height: 32).frame(width: 40, height: 44)
        } else {
          ComposerIcon(symbol: voice.recording ? "stop.fill" : "mic.fill", solid: voice.recording)
        }
      }
      .buttonStyle(.plain)
      .disabled(busy)
      .accessibilityLabel(voice.recording ? "结束说话" : "语音输入")
      .accessibilityHint(voice.recording ? "说完点一下，转成文字" : "点一下开始录音，转成文字")
      TextField(placeholder, text: $text, axis: .vertical)
        .font(.system(size: 16)).lineLimit(1...5).focused(typing)
        .padding(.leading, 2).padding(.trailing, 2).padding(.vertical, 11)
        .contentShape(Rectangle())
        .onTapGesture { typing.wrappedValue = true }
        .accessibilityLabel(placeholder).disabled(busy)
      if !quickActions { attachMenu }
      Button { submit(send) } label: {
        ComposerIcon(symbol: "arrow.up", solid: true, active: canSend)
      }
      .buttonStyle(.plain)
      .disabled(!canSend)
      .accessibilityLabel(sendLabel)
    }
  }

  /// 主对话的快捷入口：一排小胶囊，比等宽方块轻，也不占横向滑动手势。
  private var quickActionsBar: some View {
    HStack(spacing: 6) {
      pill("camera.fill", "拍一段") { camera.wrappedValue = true }
      pill("photo", "相册") { album = true }
      pill("folder", "文件") { browser = true }
      pill("square.stack", "素材") { studio.activeSheet = .materials }
      pill("play.rectangle", "作品", busy: activeWork) { studio.activeSheet = .works }
    }
    .disabled(busy)
  }

  private func pill(_ symbol: String, _ title: String, busy: Bool = false,
    tap: @escaping () -> Void) -> some View {
    Button(action: tap) {
      HStack(spacing: 4) {
        Image(systemName: symbol).font(.system(size: 12, weight: .medium))
        Text(title).font(.system(size: 12, weight: .medium)).lineLimit(1).minimumScaleFactor(0.85)
        if busy { Circle().fill(Color.ink).frame(width: 5, height: 5) }
      }
      .frame(maxWidth: .infinity).frame(height: 30)
      .background(Color.primary.opacity(0.05), in: Capsule())
      .contentShape(Capsule())
    }
    .buttonStyle(.plain)
    .accessibilityLabel(busy ? title + " · 制作中" : title)
  }

  private var activeWork: Bool {
    studio.films.contains { studio.job($0.id)?.active == true }
  }

  private var attachMenu: some View {
    Menu {
      Button("拍一段", systemImage: "camera.fill") { camera.wrappedValue = true }
      Button("照片或视频", systemImage: "photo.on.rectangle") { album = true }
      Button("选择文件", systemImage: "folder") { browser = true }
    } label: {
      ComposerIcon(symbol: "plus")
    }
    .disabled(busy || remaining <= 0)
    .accessibilityLabel("添加附件")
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

  /// 点一下开始录音，再点一下转成文字；按钮自己换图标，不铺另一条录音界面。
  private func toggleVoice() {
    voice.recording ? finish() : start()
  }

  private func start() {
    typing.wrappedValue = false
    warning = ""
    operation = Task {
      do { try await voice.start() }
      catch let error as VoicePermission { permission = error }
      catch { warning = error.localizedDescription }
      operation = nil
    }
  }

  private func finish() {
    guard let take = voice.finish() else { return }
    transcribing = true
    operation = Task {
      // 听写成功就只留文字；识别不出来才把录音留在附件里，当素材发出去。
      do {
        let words = try await VoiceMemo.transcript(for: take.url)
        try Task.checkCancellation()
        text += (text.isEmpty ? "" : "\n") + words
        try? FileManager.default.removeItem(at: take.url)
      } catch {
        if Task.isCancelled {
          try? FileManager.default.removeItem(at: take.url)
        } else {
          ComposerFiles.append(take, to: &files)
          warning = "没能识别出文字，录音已放进附件。"
        }
      }
      transcribing = false
      operation = nil
    }
  }

  private func cancel() {
    operation?.cancel()
    operation = nil
    progress = ""
    transcribing = false
    voice.cancel()
  }
}

/// 输入框下面那条彩虹：只做装饰，尺寸和配色照 agent-monitor 的最近会话条。
/// 打字时让位给键盘，和那边一致。
private struct RainbowStrip: View {
  static let height: CGFloat = 16
  private static let widthFraction: CGFloat = 0.72
  private static let gradient = LinearGradient(
    stops: [
      .init(color: Color(red: 0.96, green: 0.28, blue: 0.36), location: 0.00),
      .init(color: Color(red: 0.98, green: 0.34, blue: 0.32), location: 0.10),
      .init(color: Color(red: 0.99, green: 0.42, blue: 0.28), location: 0.20),
      .init(color: Color(red: 1.00, green: 0.52, blue: 0.24), location: 0.30),
      .init(color: Color(red: 1.00, green: 0.59, blue: 0.20), location: 0.38),
      .init(color: Color(red: 0.35, green: 0.76, blue: 0.42), location: 0.56),
      .init(color: Color(red: 0.18, green: 0.68, blue: 0.86), location: 0.75),
      .init(color: Color(red: 0.52, green: 0.42, blue: 0.90), location: 1.00)
    ],
    startPoint: .leading, endPoint: .trailing)

  var body: some View {
    GeometryReader { proxy in
      Self.gradient
        .frame(width: proxy.size.width * Self.widthFraction, height: Self.height)
        .clipShape(Capsule())
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    }
    .frame(height: Self.height)
    .accessibilityHidden(true)
  }
}

private struct ComposerIcon: View {
  @Environment(\.isEnabled) private var enabled
  let symbol: String
  /// 描边圆形给语音和附件，实心圆形留给发送。
  var solid = false
  var active = true

  var body: some View {
    ZStack {
      if solid {
        Circle().fill(active ? Color.ink : Color.primary.opacity(0.06))
      } else {
        Circle()
          .fill(Color.primary.opacity(enabled ? 0.06 : 0.03))
          .overlay(Circle().stroke(Color.hairline.opacity(0.9), lineWidth: 1))
      }
      Image(systemName: symbol)
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(iconColor)
    }
    .frame(width: 32, height: 32)
    .frame(width: 40, height: 44)
    .contentShape(Rectangle())
  }

  private var iconColor: Color {
    if solid { return active ? Color.onInk : .secondary.opacity(0.7) }
    return .primary.opacity(enabled ? 0.78 : 0.35)
  }
}
