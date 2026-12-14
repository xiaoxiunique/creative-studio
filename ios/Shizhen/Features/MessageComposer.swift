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
    let pending = studio.chatWork == nil ? studio.projectReplies.first(where: { $0.pending }) : nil
    let job = studio.chatWork.flatMap { studio.job($0.id) }
    let canInterrupt = job?.canInterject == true && studio.online && job?.label.hasPrefix("等你回复：") != true
    if !ids.isEmpty {
      Button { studio.references[conversationID] = [] } label: {
        Label("已引用 \(ids.count) 份素材 · 移除", systemImage: "xmark.circle")
      }.font(.footnote).padding(6)
    }
    ComposerInput(text: $draft, files: files, openWorks: openWorks, focus: typing,
      placeholder: studio.chatWork == nil ? "写下想法或粘贴链接…" : "回复制作助手或提出修改…",
      sendLabel: studio.online ? "发送" : "保存到待发", selectedCount: ids.count,
      canSubmit: job?.active != true || job?.canInterject == true,
      statusNotice: Self.blockedNotice(for: job),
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
      } else if !warning.isEmpty {
        Text(warning)
          .font(.caption).foregroundStyle(.secondary)
      } else if !files.isEmpty && !voice.recording && !studio.online {
        Text("离线 · 发送后排队，连接后自动上传").font(.caption).foregroundStyle(.secondary)
      } else if let statusNotice {
        HStack(spacing: 5) {
          Image(systemName: "clock").font(.caption2)
          Text(statusNotice)
        }
        .font(.caption).foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      }
      if voice.recording {
        Label("正在录音 · 点停止转成文字", systemImage: "waveform")
          .font(.footnote.weight(.medium)).foregroundStyle(.secondary)
          .frame(maxWidth: .infinity, minHeight: 44)
      } else if let openWorks {
        quickActionsBar(openWorks)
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

  /// 录音和停止放在同一位置，避免用户需要重新寻找按钮。
  private var composerRow: some View {
    HStack(alignment: .bottom, spacing: 6) {
      Button(action: toggleVoice) {
        if transcribing {
          ProgressView().controlSize(.small).tint(Color.primary.opacity(0.55))
            .frame(width: 32, height: 32).frame(width: 44, height: 44)
        } else {
          ComposerIcon(symbol: voice.recording ? "stop.fill" : "mic.fill", solid: voice.recording)
        }
      }
      .buttonStyle(.plain)
      .disabled(busy)
      .accessibilityLabel(voice.recording ? "结束说话" : "语音输入")
      .accessibilityHint(voice.recording ? "说完点一下，转成文字" : "点一下开始录音，转成文字")
      if voice.recording {
        VoiceMeter(voice: voice)
          .task {
            while !Task.isCancelled && voice.recording {
              guard voice.sample() else { finish(); return }
              try? await Task.sleep(for: .milliseconds(100))
            }
          }
        Button(action: cancel) {
          Text("取消").font(.subheadline.bold()).frame(minWidth: 52, minHeight: 44)
            .contentShape(Rectangle())
        }.accessibilityLabel("取消录音")
      } else {
        TextField(placeholder, text: $text, axis: .vertical)
          .font(.body).lineLimit(1...5).focused(typing)
          .padding(.horizontal, 2).padding(.vertical, 11)
          .contentShape(Rectangle())
          .onTapGesture { typing.wrappedValue = true }
          .accessibilityLabel(placeholder).disabled(busy)
        if openWorks == nil { attachMenu }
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

  /// 点一下开始录音，再点一下转成文字。
  private func toggleVoice() {
    voice.recording ? finish() : start()
  }

  private func start() {
    typing.wrappedValue = false
    warning = ""
    perform("正在打开麦克风…") { try await voice.start() }
  }

  private func finish() {
    guard let take = voice.finish() else { return }
    transcribing = true
    progress = "正在转成文字…"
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
      guard !Task.isCancelled else { return }
      progress = ""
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

private struct VoiceMeter: View {
  let voice: VoiceMemo
  var body: some View {
    HStack(spacing: 9) {
      Circle().fill(.red).frame(width: 8, height: 8)
      Text(clock(Double(voice.elapsed))).font(.subheadline.monospacedDigit().bold())
      Canvas { context, size in
        let count = Int(size.width / 5)
        let samples = voice.levels.suffix(count)
        for bar in 0..<count {
          let index = bar - (count - samples.count)
          let power = index < 0 ? 0 : samples[samples.startIndex + index]
          let height = max(3, power * size.height)
          let rect = CGRect(x: CGFloat(bar * 5), y: (size.height - height) / 2, width: 3, height: height)
          context.fill(Path(roundedRect: rect, cornerRadius: 1.5),
            with: .color(Color.ink.opacity(index < 0 ? 0.18 : 0.85)))
        }
      }.frame(height: 28).accessibilityHidden(true)
    }.frame(height: 44).accessibilityElement(children: .combine)
      .accessibilityLabel("正在录音，已录 \(voice.elapsed) 秒")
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
    .frame(width: 44, height: 44)
    .contentShape(Rectangle())
  }

  private var iconColor: Color {
    if solid { return active ? Color.onInk : .secondary.opacity(0.7) }
    return .primary.opacity(enabled ? 0.78 : 0.35)
  }
}
