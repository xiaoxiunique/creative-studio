import PhotosUI
import SwiftUI

struct MessageComposer: View {
  @Environment(Studio.self) private var studio
  let project: String
  let conversationID: String
  let typing: FocusState<Bool>.Binding
  @Binding var suggestedDraft: String
  @AppStorage private var draft: String
  let openWorks: () -> Void

  init(project: String, conversationID: String, typing: FocusState<Bool>.Binding,
    suggestedDraft: Binding<String>, openWorks: @escaping () -> Void) {
    self.project = project
    self.conversationID = conversationID
    self.typing = typing
    self.openWorks = openWorks
    _suggestedDraft = suggestedDraft
    _draft = AppStorage(wrappedValue: "", "ideaDraft." + conversationID)
  }

  private func submit(interrupt: Bool = false) {
    do {
      guard studio.conversationID == conversationID else { return }
      try studio.sendMessage(project: project, text: draft.trimmingCharacters(in: .whitespacesAndNewlines),
        files: studio.attachments[conversationID] ?? [], ids: studio.references[conversationID] ?? [], interrupt: interrupt)
      studio.attachments[conversationID] = []
      studio.references[conversationID] = []
      draft = ""
      typing.wrappedValue = false
    } catch { studio.report(error) }
  }

  nonisolated static func blockedNotice(for job: Job?) -> String? {
    guard let job, job.active, job.canInterject != true else { return nil }
    return job.status == "queued" ? "排队中，就绪后可发补充要求" : "准备中，就绪后可发补充要求"
  }

  var body: some View {
    let files = Binding(get: { studio.attachments[conversationID] ?? [] }, set: { studio.attachments[conversationID] = $0 })
    let ids = studio.references[conversationID] ?? []
    let pending = studio.projectReplies.first(where: { $0.pending })
    let awaiting = studio.awaitingQuestion
    let job = awaiting?.job ?? studio.conversationWorks.compactMap { studio.job($0.id) }.first { $0.active }
    let waiting = awaiting != nil
    let canInterrupt = job?.canInterject == true && studio.online && !waiting
    let standalone = studio.chatWork != nil
    if !ids.isEmpty {
      Button { studio.references[conversationID] = [] } label: {
        Label("已引用 \(ids.count) 份素材 · 移除", systemImage: "xmark.circle")
      }.font(.footnote).padding(6)
    }
    ComposerInput(text: $draft, files: files, openWorks: openWorks, focus: typing,
      placeholder: waiting ? "回答制作助手的问题…"
        : standalone ? "继续聊或提出修改…"
        : job?.active == true ? "发补充要求…" : "写下想法或粘贴链接…",
      sendLabel: studio.online ? "发送" : "保存到待发", selectedCount: ids.count,
      canSubmit: job?.active != true || job?.canInterject == true,
      waitingQuestion: awaiting?.question,
      statusNotice: waiting ? nil : Self.blockedNotice(for: job),
      interrupt: canInterrupt ? { submit(interrupt: true) } : nil,
      stop: pending.map { reply in { Task { await studio.stopReply(reply) } } }
    ) { submit() }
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
      if !draft.hasSuffix(value) { draft += (draft.isEmpty ? "" : "\n") + value }
      typing.wrappedValue = true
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
    return .send
  }
}

struct ComposerInput: View {
  @Environment(Studio.self) private var studio
  @Environment(\.scenePhase) private var scene
  @Environment(\.openURL) private var openURL
  @Binding var text: String
  @Binding var files: [Take]
  /// 主对话额外提供素材和作品的入口，其它回复框只放附件来源。
  var openWorks: (() -> Void)?
  var focus: FocusState<Bool>.Binding?
  var placeholder = "写下想法或粘贴链接…"
  var sendLabel = "发送"
  var formAction = false
  var selectedCount = 0
  var requiresText = false
  var canSubmit = true
  var waitingQuestion: String? = nil
  var statusNotice: String? = nil
  var sending = false
  var cameraPresented: Binding<Bool>?
  var interrupt: (() -> Void)?
  var stop: (() -> Void)?
  let send: () -> Void

  @FocusState private var localFocus: Bool
  @State private var photos: [PhotosPickerItem] = []
  @State private var album = false
  @State private var localCamera = false
  @State private var browser = false
  @State private var voice = VoiceMemo()
  @State private var voiceTask: Task<Void, Never>?
  @State private var operation: Task<Void, Never>?
  @State private var progress = ""
  @State private var warning = ""
  @State private var selection: TextSelection?
  @State private var transcribing = false
  @State private var voiceError: String?
  @State private var permission: VoicePermission?
  @State private var sent = 0

  private var camera: Binding<Bool> { cameraPresented ?? $localCamera }
  private var typing: FocusState<Bool>.Binding { focus ?? $localFocus }
  private var remaining: Int { ComposerFiles.limit - files.count }
  private var busy: Bool { operation != nil || sending || voiceTask != nil }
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
      } else if !warning.isEmpty {
        Text(warning)
          .font(.caption).foregroundStyle(.secondary)
      } else if !files.isEmpty && !studio.online {
        Text("离线 · 发送后排队，连接后自动上传").font(.caption).foregroundStyle(.secondary)
      } else if let statusNotice {
        HStack(spacing: 5) {
          Image(systemName: "clock").font(.caption2)
          Text(statusNotice)
        }
        .font(.caption).foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      }
      if let waitingQuestion {
        Button { typing.wrappedValue = true } label: {
          HStack(alignment: .top, spacing: 8) {
            Circle()
              .fill(Color.ink)
              .frame(width: 7, height: 7)
              .padding(.top, 5)
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
              Text("制作助手在等你回答")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color.ink)
              Text(waitingQuestion)
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
            }
            Spacer(minLength: 0)
          }
          .padding(.horizontal, 12).padding(.vertical, 8)
          .background(Color.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
          .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
              .stroke(Color.ink.opacity(0.22), lineWidth: 1)
          )
        }
        .buttonStyle(.plain)
      }
      if let openWorks {
        quickActionsBar(openWorks).disabled(voice.recording)
      }
      composerCard
      if let interrupt {
        Text("发送后，助手最晚在本轮结束时查看。打断会丢弃未交付的样片。")
          .font(.caption).foregroundStyle(.secondary)
        Button { submit(interrupt) } label: {
          Text("打断并发送").frame(minHeight: 44).contentShape(Rectangle())
        }.disabled(!canSend).font(.subheadline.weight(.medium))
      }
    }
    .buttonStyle(.plain)
    .toolbar {
      if formAction {
        ToolbarItem(placement: .confirmationAction) {
          Button(sendLabel) { submit(send) }.disabled(!canSend)
        }
      }
    }
    .sensoryFeedback(.impact(weight: .light), trigger: sent)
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
      if phase == .background && !transcribing && (voice.recording || voiceTask != nil) { cancel() }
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
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 2)
        .disabled(busy || voice.recording)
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

  private var voiceButton: some View {
    Button(action: toggleVoice) {
      VoiceIcon(recording: voice.recording, transcribing: transcribing)
    }
    .buttonStyle(.plain)
    .disabled(busy)
    .overlay {
      // 加载指示不跟随禁用的按钮一起变淡。
      if transcribing {
        ProgressView().controlSize(.small).scaleEffect(0.9).tint(Color.primary.opacity(0.76))
          .allowsHitTesting(false).accessibilityHidden(true)
      }
    }
    .accessibilityLabel(voice.recording ? "结束说话" : "语音输入")
    .accessibilityValue(transcribing ? "正在转成文字" : "")
    .alert("语音没识别出来", isPresented: Binding(get: { voiceError != nil }, set: { if !$0 { voiceError = nil } })) {
      Button("好", role: .cancel) {}
    } message: { Text(voiceError ?? "") }
    .task(id: voice.recording) {
      // 系统中断录音时也要收尾，不让按钮一直停在录音态。
      while !Task.isCancelled && voice.recording {
        guard voice.sample() else { finish(); return }
        try? await Task.sleep(for: .milliseconds(500))
      }
    }
  }

  private var composerRow: some View {
    HStack(alignment: .bottom, spacing: 6) {
      voiceButton
      TextField(placeholder, text: $text, selection: $selection, axis: .vertical)
        .font(.body).lineLimit(1...5).focused(typing)
        .padding(.horizontal, 2).padding(.vertical, 11)
        .contentShape(Rectangle())
        .onTapGesture { typing.wrappedValue = true }
        .accessibilityLabel(placeholder).disabled(sending || operation != nil)
      if openWorks == nil { attachMenu.disabled(voice.recording) }
      if let stop {
        Button(action: stop) { ComposerIcon(symbol: "stop.fill", solid: true) }.accessibilityLabel("停止")
      }
      if !formAction && (stop == nil || canSend) {
        Button { submit(send) } label: {
          ComposerIcon(symbol: "arrow.up", solid: true, active: canSend)
        }.disabled(!canSend).accessibilityLabel(sendLabel)
      }
    }
  }

  /// 主对话的快捷入口：一排等宽小胶囊，和之前一样轻。
  private func quickActionsBar(_ openWorks: @escaping () -> Void) -> some View {
    HStack(spacing: 6) {
      Group {
        pill("camera.fill", "拍一段") { camera.wrappedValue = true }
        pill("photo", "相册") { album = true }
        pill("folder", "文件") { browser = true }
      }.disabled(remaining <= 0)
      pill("square.stack", "素材") { studio.activeSheet = .materials }
      pill("play.rectangle", "作品", busy: activeWork, tap: openWorks)
        .accessibilityHint("也可以在对话区向左滑动")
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

  /// 点一下开始录音，再点一下转成文字。
  private func toggleVoice() {
    guard !busy else { return }
    if voice.recording {
      finish()
      UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.7)
      return
    }
    // 识别失败时要给原录音留一个附件位置。
    guard remaining > 0 else { warning = "附件已满，请先移除一份再录音。"; return }
    warning = ""
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    voiceTask = Task {
      do { try await voice.start() }
      catch let error as VoicePermission { if !Task.isCancelled { permission = error } }
      catch { if !Task.isCancelled { voiceError = error.localizedDescription } }
      if !Task.isCancelled { voiceTask = nil }
    }
  }

  private func finish() {
    guard let take = voice.finish() else { return }
    transcribing = true
    voiceTask = Task {
      // 听写成功就只留文字；识别不出来才把录音留在附件里，当素材发出去。
      do {
        let words = try await VoiceMemo.transcript(for: take.url).trimmingCharacters(in: .whitespacesAndNewlines)
        try Task.checkCancellation()
        guard !words.isEmpty else { throw StudioError.message("没有听清。录音已放进附件。") }
        let updated = text + words
        text = updated
        typing.wrappedValue = true
        selection = TextSelection(insertionPoint: updated.endIndex)
        try? FileManager.default.removeItem(at: take.url)
      } catch {
        if Task.isCancelled {
          try? FileManager.default.removeItem(at: take.url)
        } else {
          ComposerFiles.append(take, to: &files)
          voiceError = error.localizedDescription
        }
      }
      guard !Task.isCancelled else { return }
      transcribing = false
      voiceTask = nil
    }
  }

  private func cancel() {
    operation?.cancel()
    operation = nil
    progress = ""
    voiceTask?.cancel()
    voiceTask = nil
    transcribing = false
    voice.cancel()
  }
}

private struct VoiceIcon: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var scheme
  let recording: Bool
  let transcribing: Bool

  var body: some View {
    ZStack {
      if recording {
        Circle().fill(Color.ink)
      } else {
        Circle().fill(Color.primary.opacity(scheme == .dark ? 0.08 : 0.055))
          .overlay(Circle().stroke(Color.hairline.opacity(0.82), lineWidth: 1))
      }
      if !transcribing {
        Image(systemName: recording ? "stop.fill" : "mic")
          .font(.system(size: 18, weight: .semibold)).symbolRenderingMode(.hierarchical)
          .foregroundStyle(recording ? Color.onInk : Color.primary.opacity(0.76))
      }
    }
    .frame(width: 32, height: 32)
    .frame(width: 40, height: 44)
    .contentShape(Rectangle())
    .background { if recording && !reduceMotion { ListeningRing() } }
    .scaleEffect(recording && !reduceMotion ? 1.08 : 1)
    .animation(reduceMotion ? nil : .spring(response: 0.3, dampingFraction: 0.6), value: recording)
  }
}

private struct ListeningRing: View {
  @State private var spread = false

  var body: some View {
    Circle()
      .stroke(Color.accentColor.opacity(0.6), lineWidth: 2)
      .scaleEffect(spread ? 1.7 : 1)
      .opacity(spread ? 0 : 1)
      .onAppear {
        withAnimation(.easeOut(duration: 1.1).repeatForever(autoreverses: false)) { spread = true }
      }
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
  /// 描边圆形给附件，实心圆形给发送和停止。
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
    .frame(width: 44, height: 44)
    .contentShape(Rectangle())
  }

  private var iconColor: Color {
    if solid { return active ? Color.onInk : .secondary.opacity(0.7) }
    return .primary.opacity(enabled ? 0.78 : 0.35)
  }
}
