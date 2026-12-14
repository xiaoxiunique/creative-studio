import AVFoundation
import SwiftUI

struct ConversationEntry: Identifiable {
  enum Content {
    case pending(Upload)
    case material(Material)
    case bundle(media: [Material], note: Material?)
    case reply(ProjectReply)
    case work(Work)
  }
  let id: String
  let time: Date
  let content: Content

  static func timeline(
    media: [Material], uploads: [Upload], works: [Work], replies: [ProjectReply] = []
  ) -> [Self] {
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    func date(_ value: String) -> Date {
      (try? precise.parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value)) ?? .distantPast
    }
    let received = Set(media.compactMap(\.clientId))
    let selected = Set(replies.filter { $0.batchId != nil }.flatMap { $0.materialIds ?? [] })
    let waiting = uploads.filter { item in
      item.workId == nil && !received.contains(item.id) && !replies.contains { $0.batchId == item.id }
    }
    // 附件已经传上 Mac、但消息还在等助手回复时，别再单独显示一份：
    // 视频会先冒出来一条，等回复到了又被并回去，屏幕上就像闪了一下。
    let queued = Set(waiting.flatMap { ($0.attachments ?? []).compactMap(\.id) })
    var raw: [Self] = media.filter { !selected.contains($0.id) && !queued.contains($0.clientId ?? "") }.map {
      Self(id: $0.clientId ?? $0.id, time: date($0.capturedAt), content: .material($0))
    }
    for item in waiting {
      raw.append(Self(id: item.id, time: date(item.capturedAt), content: .pending(item)))
    }
    for reply in replies {
      raw.append(Self(id: reply.id, time: date(reply.createdAt), content: .reply(reply)))
    }
    for work in works {
      let stamp = work.current?.createdAt ?? work.createdAt ?? ""
      raw.append(Self(id: work.id, time: max(date(stamp), replies.last(where: { $0.workId == work.id }).map { date($0.createdAt).addingTimeInterval(0.001) } ?? .distantPast), content: .work(work)))
    }
    let sorted = raw.sorted { ($0.time, $0.id) < ($1.time, $1.id) }
    return compactVisualBundles(sorted)
  }

  /// Groups back-to-back visual materials (<= 60s apart) and an optional trailing note into one chat bubble.
  private static func compactVisualBundles(_ sorted: [Self]) -> [Self] {
    let visualKinds: Set<MaterialKind> = [.photo, .screenshot, .video]
    var out: [Self] = []
    var i = 0
    while i < sorted.count {
      guard case .material(let first) = sorted[i].content, visualKinds.contains(first.kind) else {
        out.append(sorted[i])
        i += 1
        continue
      }
      var batch = [first]
      var lastTime = sorted[i].time
      var j = i + 1
      while j < sorted.count {
        if case .material(let next) = sorted[j].content,
          visualKinds.contains(next.kind),
          abs(sorted[j].time.timeIntervalSince(lastTime)) <= 60,
          batch.count < 9
        {
          batch.append(next)
          lastTime = sorted[j].time
          j += 1
        } else {
          break
        }
      }
      var trailingNote: Material?
      if j < sorted.count,
        case .material(let maybeNote) = sorted[j].content,
        maybeNote.kind == .note,
        let text = maybeNote.text, !text.isEmpty,
        abs(sorted[j].time.timeIntervalSince(lastTime)) <= 60
      {
        trailingNote = maybeNote
        lastTime = sorted[j].time
        j += 1
      }
      if batch.count > 1 || trailingNote != nil {
        let bundleId = "bundle:" + batch.map(\.id).joined(separator: ",") + (trailingNote.map { "+" + $0.id } ?? "")
        out.append(Self(id: bundleId, time: lastTime, content: .bundle(media: batch, note: trailingNote)))
      } else {
        out.append(sorted[i])
      }
      i = j
    }
    return out
  }
}

struct Conversation: View {
  @Environment(Studio.self) private var studio
  let project: String
  var openWorks: () -> Void = {}
  @State private var detail: Material?
  @State private var selection: FilmSelection?
  private func attach(_ take: Take) {
    var list = studio.attachments[studio.conversationID] ?? []
    ComposerFiles.append(take, to: &list)
    studio.attachments[studio.conversationID] = list
  }
  @State private var suggestedPrompt = ""
  @State private var prompting: PromptRequest?
  @FocusState private var typing: Bool

  private var hasUserChat: Bool {
    !studio.chatUploads.isEmpty || !studio.projectReplies.isEmpty
  }

  private var quickPrompts: [String] {
    studio.media.isEmpty
      ? ["我想记录今天，先拍些什么？", "帮我把一个想法写成口播稿"]
      : ["帮我把最近的素材做成 15 秒短片", "从最近的素材里挑个选题"]
  }

  private func suggest(_ prompt: String) {
    suggestedPrompt = prompt
    typing = true
  }

  private var welcome: some View {
    VStack(alignment: .leading, spacing: 12) {
      Label("拾帧助手", systemImage: "sparkles").font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
      Text(studio.media.isEmpty ? "今天想记录什么？" : "想用素材讲个什么故事？")
        .font(.title.bold())
      Text(studio.media.isEmpty ? "拍一段、从相册选几张照片，或写下一句话。我们可以先聊聊，再决定怎么剪。" : "素材已按日期整理，可以从一条随记开始。")
        .font(.callout).lineSpacing(4).foregroundStyle(.secondary)
      VStack(alignment: .leading, spacing: 6) {
        ForEach(quickPrompts, id: \.self) { prompt in
          Button { suggest(prompt) } label: {
            HStack {
              Text(prompt).multilineTextAlignment(.leading)
              Image(systemName: "arrow.up.left").font(.caption.bold())
            }
          }.buttonStyle(Secondary())
        }
      }.padding(.top, 4)
    }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6).padding(.vertical, 18)
  }

  var body: some View {
    let entries = ConversationEntry.timeline(
      media: [],
      uploads: studio.chatUploads,
      works: [],
      replies: studio.projectReplies)
    VStack(spacing: 0) {
      ScrollViewReader { reader in
        ScrollView {
          LazyVStack(spacing: 14) {
            if entries.isEmpty {
              welcome
            }

            ForEach(entries) { entry in
              VStack(spacing: 14) {
                switch entry.content {
                case .work(let work):
                  WorkMessageRow(work: work)
                case .reply(let reply):
                  if reply.batchId != nil || reply.isSilent {
                    // 语音只是这条消息的输入方式，转成的文字已经作为正文显示，不再单独占一条气泡。
                    let said = reply.userText?.isEmpty == false
                    let attached = (reply.attachmentIds ?? reply.materialIds ?? []).compactMap { id in studio.media.first { $0.id == id } }
                      .filter { !($0.kind == .voice && said) }
                    if attached.count > 1 && attached.allSatisfy({ [.photo, .screenshot, .video].contains($0.kind) }) {
                      bundleMessage(entry, items: attached, note: nil, quiet: reply.isSilent)
                    } else {
                      ForEach(attached) { item in
                        message(entry, kind: item.kind, text: item.text, item: item, quiet: reply.isSilent)
                      }
                    }
                  }
                  if let text = reply.userText, !text.isEmpty {
                    Text(text).padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
                      .padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
                  }
                  if reply.isSilent {
                    Image(systemName: "checkmark").font(.caption).foregroundStyle(.secondary)
                      .accessibilityLabel("已收到").frame(maxWidth: .infinity, alignment: .trailing)
                  } else if let id = reply.workId, let film = studio.films.first(where: { $0.id == id }) {
                    let started = reply.proposalId != nil || reply.text == "已开始制作"
                    if !started { AssistantText(reply.text) }
                    Button { studio.openConversation(id) } label: {
                      VStack(alignment: .leading, spacing: 9) {
                        let title = studio.conversations.first { $0.id == id }?.title ?? film.title
                        Text((started ? "已开始制作" : "") + "《" + title + "》")
                          .font(.headline)
                        Label("进入作品对话", systemImage: "arrow.right.circle").font(.subheadline)
                      }.card()
                    }.buttonStyle(.plain)
                  } else {
                    AssistantReplyRow(reply: reply) { text in prompting = PromptRequest(text: text) }
                  }
                case .bundle(let items, let note):
                  bundleMessage(entry, items: items, note: note)
                case .pending(let upload):
                  let visual = [MaterialKind.photo, .screenshot, .video]
                  if let children = upload.attachments, !children.isEmpty,
                    children.allSatisfy({ visual.contains($0.kind) }) {
                    pendingMessage(upload: upload, children: children)
                  } else {
                    message(entry, kind: upload.kind, text: upload.text, upload: upload)
                  }
                case .material(let item):
                  message(entry, kind: item.kind, text: item.text, item: item)
                }
              }.fixedSize(horizontal: false, vertical: true)
            }

            if let planning = studio.planningJob, planning.active {
              AssistantBubble(title: "拾帧助手 · 制作准备") {
                HStack(spacing: 10) {
                  ProgressView().tint(Color.ink)
                  VStack(alignment: .leading, spacing: 2) {
                    Text(planning.label).font(.subheadline.weight(.medium))
                    Text("Mac 正在处理，完成后会发到这里").font(.caption).foregroundStyle(.secondary)
                  }
                }
              }
            }

            if studio.conversationID == project && !studio.ideas.isEmpty {
              AssistantBubble(title: "拾帧助手 · 选题建议") {
                NavigationLink { IdeaPicker() } label: {
                  HStack(spacing: 8) {
                    Image(systemName: "lightbulb.fill").foregroundStyle(Color.ink)
                    Text("为你挑了 \(studio.ideas.count) 个选题，点开看看").font(.subheadline.weight(.medium))
                    Spacer(minLength: 4)
                    Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
                  }
                }.buttonStyle(.plain)
              }
            }

            if let deck = studio.current?.inspiration, !hasUserChat {
              SparkBubble(deck: deck, suggest: suggest)
            }

            Color.clear.frame(height: 1).id("latest")
          }.padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 12)
            .contentShape(Rectangle())
            .gesture(WorksSwipe(open: openWorks))
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onTapGesture { typing = false }
        .onChange(of: entries.last?.id, initial: true) { _, _ in
          reader.scrollTo("latest", anchor: .bottom)
        }
        .onChange(of: typing) { _, focused in
          if focused { reader.scrollTo("latest", anchor: .bottom) }
        }
        // Focus changes before the keyboard has reduced the visible message area.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { old, new in
          if typing && new < old { reader.scrollTo("latest", anchor: .bottom) }
        }
        .refreshable { await studio.refresh(); await studio.drain() }
      }
      MessageComposer(project: project, conversationID: studio.conversationID, typing: $typing, suggestedDraft: $suggestedPrompt, openWorks: openWorks)
    }

    .background(Color.canvas)
    // Leaving the chat (opening a work, swiping to works) must not bring the keyboard back on return.
    .onDisappear { typing = false }
    .sheet(item: $selection) { FilmDraft(project: project, ids: $0.ids) }
    .sheet(item: $detail) { MaterialDetail(item: $0) }
    .fullScreenCover(item: $prompting) { request in
      ScriptTake(script: request.text, project: project) { take in
        prompting = nil
        guard let take else { return }
        attach(take)
      }
    }
  }

  nonisolated static func isWorksSwipe(_ t: CGSize) -> Bool {
    t.width < -96 && abs(t.height) < abs(t.width) / 3
  }

  private func bundleMessage(_ entry: ConversationEntry, items: [Material], note: Material?, quiet: Bool = false) -> some View {
    let columns = items.count == 1 ? 1 : (items.count == 2 || items.count == 4 ? 2 : 3)
    let tileSize: CGFloat = columns == 1 ? 186 : (columns == 2 ? 112 : 76)
    let allIds = items.map(\.id) + (note.map { [$0.id] } ?? [])
    return VStack(alignment: .trailing, spacing: 6) {
      LazyVGrid(
        columns: Array(repeating: GridItem(.fixed(tileSize), spacing: 5), count: columns),
        alignment: .trailing,
        spacing: 5
      ) {
        ForEach(items) { item in
          Button { detail = item } label: {
            MessagePreview(kind: item.kind, path: "/api/materials/" + item.id + "/file")
              .frame(width: tileSize, height: tileSize)
              .clipShape(RoundedRectangle(cornerRadius: 13))
          }.buttonStyle(.plain)
        }
      }
      if let text = note?.text {
        Button { detail = note } label: {
          Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain)
      }
      if !quiet {
        HStack(spacing: 7) {
          filmButton(allIds)
          Spacer(minLength: 6)
          Text(entry.time, format: .dateTime.hour().minute())
          Image(systemName: "checkmark").accessibilityLabel("已同步")
        }.font(.caption).foregroundStyle(.secondary)
      }
    }.padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func filmButton(_ ids: [String]) -> some View {
    Button {
      typing = false
      selection = FilmSelection(ids: ids)
    } label: {
      Label("制作视频", systemImage: "film")
    }.buttonStyle(Secondary())
      .accessibilityHint("先编辑要求和素材，再开始制作")
  }

  private func message(_ entry: ConversationEntry, kind: MaterialKind, text: String?,
    upload: Upload? = nil, item: Material? = nil, quiet: Bool = false) -> some View {
    let local = upload?.file.map { studio.queue.directory.appending(path: $0) }
    let path = item.map { "/api/materials/" + $0.id + "/file" }
    return VStack(alignment: .trailing, spacing: 5) {
      if let upload { QueuedAttachments(upload: upload) }
      Button {
        detail = item
      } label: {
        if let text {
          Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
        } else if kind == .voice {
          Label("语音消息", systemImage: "waveform").padding(14).background(Color.card, in: Capsule())
        } else {
          MessagePreview(kind: kind, local: local, path: path)
            .frame(width: 174, height: 166).clipShape(RoundedRectangle(cornerRadius: 16))
        }
      }.buttonStyle(.plain).disabled(item == nil)
      HStack(spacing: 7) {
        if let upload {
          if upload.failure != nil {
            FailedUpload(item: upload)
          } else {
            Text(studio.queue.status(upload))
          }
        } else if !quiet {
          if let item {
            filmButton([item.id])
            Spacer(minLength: 6)
          }
          Text(entry.time, format: .dateTime.month().day().hour().minute())
          Image(systemName: "checkmark").accessibilityLabel("已同步")
        }
      }.font(.caption).foregroundStyle(.secondary)
    }.padding(.leading, 54).frame(maxWidth: .infinity, alignment: .trailing)
  }

  /// 排队中的消息先按最终的样子画：附件用本机文件铺成大图，文字在下面。
  /// 上传素材和等助手回复都要好几秒，先给一排小胶囊、回复到了再换成大图，
  /// 视频就会在屏幕上跳一下。
  private func pendingMessage(upload: Upload, children: [Upload]) -> some View {
    struct Tile: Identifiable {
      let id: String
      let kind: MaterialKind
      let url: URL
    }
    let tiles: [Tile] = children.compactMap { child in
      child.file.map { Tile(id: child.id, kind: child.kind, url: studio.queue.directory.appending(path: $0)) }
    }
    let text = upload.text.flatMap { $0.isEmpty ? nil : $0 }
    let columns = tiles.count == 2 || tiles.count == 4 ? 2 : 3
    let side: CGFloat = tiles.count == 1 ? 174 : (columns == 2 ? 112 : 76)
    return VStack(alignment: .trailing, spacing: 6) {
      if tiles.count == 1 {
        MessagePreview(kind: tiles[0].kind, local: tiles[0].url)
          .frame(width: side, height: 166).clipShape(RoundedRectangle(cornerRadius: 16))
      } else if tiles.count > 1 {
        // 和回复行的排法一致：2 张和 4 张两列，其余三列。
        LazyVGrid(
          columns: Array(repeating: GridItem(.fixed(side), spacing: 5), count: columns),
          alignment: .trailing, spacing: 5
        ) {
          ForEach(tiles) { tile in
            MessagePreview(kind: tile.kind, local: tile.url)
              .frame(width: side, height: side)
              .clipShape(RoundedRectangle(cornerRadius: 13))
          }
        }
      }
      if let text {
        Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
          .padding(.horizontal, 15).padding(.vertical, 11)
          .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
      }
      if upload.failure != nil {
        FailedUpload(item: upload)
      } else {
        Text(studio.queue.status(upload)).font(.caption).foregroundStyle(.secondary)
      }
    }.padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
  }
}

/// 只接管横向开始的手势，竖向阅读交还 ScrollView；横滑经过按钮不能触发点按。
/// 左滑进作品列表，右滑拉出左侧的对话列表（跟手）。
struct WorksSwipe: UIGestureRecognizerRepresentable {
  let open: () -> Void
  @Environment(Studio.self) private var studio

  final class Coordinator: NSObject, UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
      guard let pan = gesture as? UIPanGestureRecognizer else { return false }
      let velocity = pan.velocity(in: nil)
      return abs(velocity.y) < abs(velocity.x) / 2
    }
  }

  func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

  func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
    let pan = UIPanGestureRecognizer()
    pan.maximumNumberOfTouches = 1
    pan.delegate = context.coordinator
    return pan
  }

  func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
    let delta = pan.translation(in: nil)
    switch pan.state {
    case .changed:
      let drag = max(0, delta.x)
      if studio.drawerDrag != drag { studio.drawerDrag = drag }
    case .ended, .cancelled, .failed:
      let speed = pan.velocity(in: nil).x
      let opens = pan.state == .ended && delta.x > 0 && (delta.x > 90 || speed > 600)
      withAnimation(.snappy(duration: 0.26)) {
        if opens { studio.drawerOpen = true }
        studio.drawerDrag = 0
      }
      if pan.state == .ended && Conversation.isWorksSwipe(CGSize(width: delta.x, height: delta.y)) { open() }
    default: break
    }
  }
}

private struct AssistantAvatar: View {
  var body: some View {
    Image(systemName: "sparkles")
      .font(.system(size: 13, weight: .semibold))
      .foregroundStyle(Color.ink)
      .frame(width: 28, height: 28)
      .background(Color.wash, in: Circle())
  }
}

private struct PromptRequest: Identifiable {
  let id = UUID()
  let text: String
}

struct AssistantBubble<Content: View>: View {
  let title: String
  @ViewBuilder var content: () -> Content

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      AssistantAvatar()
      VStack(alignment: .leading, spacing: 5) {
        Text(title).font(.caption2.weight(.medium)).foregroundStyle(.secondary).padding(.leading, 2)
        content()
          .padding(.horizontal, 14).padding(.vertical, 12)
          .background(Color.card, in: RoundedRectangle(cornerRadius: 16))
          .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
      }
    }
    .padding(.trailing, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct AssistantReplyRow: View {
  @Environment(Studio.self) private var studio
  let reply: ProjectReply
  let onRead: (String) -> Void

  var body: some View {
    AssistantBubble(title: "拾帧助手") {
      VStack(alignment: .leading, spacing: 16) {
        AssistantText(reply.text).font(.callout).lineSpacing(4)
        if let script = reply.script, !script.isEmpty {
          Button { onRead(script) } label: {
            VStack(alignment: .leading, spacing: 8) {
              HStack {
                Label("口播稿", systemImage: "quote.opening").font(.subheadline.bold())
                Spacer()
                Text(ParsedScript(script).readTime).font(.caption).foregroundStyle(.secondary)
              }
              Text(script).font(.callout).lineSpacing(5).lineLimit(4)
                .multilineTextAlignment(.leading)
              HStack(spacing: 5) {
                Image(systemName: "video")
                Text("查看全文 · 提词录制")
                Spacer()
                Image(systemName: "chevron.right").font(.caption.bold())
              }.font(.subheadline.weight(.semibold)).frame(minHeight: 44)
            }.padding(.horizontal, 12).padding(.top, 14)
              .background(Color.canvas, in: RoundedRectangle(cornerRadius: 14))
              .contentShape(Rectangle())
          }.buttonStyle(.plain).accessibilityLabel("查看全文").accessibilityValue("口播稿，\(script.count) 字")
            .accessibilityHint("读完可打开提词器录制")
        }
        if let brief = reply.brief, !brief.isEmpty {
          Divider()
          VStack(alignment: .leading, spacing: 10) {
            HStack {
              Text("制作提议").font(.subheadline.bold())
              Spacer()
              if let ids = reply.materialIds, !ids.isEmpty {
                Button { studio.activeSheet = .materials } label: {
                  Label("素材库", systemImage: "square.stack")
                }.buttonStyle(Secondary())
              }
            }
            if brief != reply.text {
              Text(brief).font(.subheadline).lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)
            }
            switch studio.proposals.phase(for: reply, replies: studio.projectReplies) {
            case .started:
              Label("已确认", systemImage: "checkmark").font(.caption).foregroundStyle(.secondary)
            case .starting:
              HStack {
                ProgressView().tint(Color.onInk)
                Text("正在提交…").font(.headline)
              }.foregroundStyle(Color.onInk).frame(maxWidth: .infinity, minHeight: 50)
                .background(Color.ink, in: Capsule())
            case .ready:
              Button {
                Task { await studio.startProposal(reply) }
              } label: {
                Label("开始制作", systemImage: "film")
              }.buttonStyle(Primary()).disabled(!studio.online || studio.busy != nil)
            }
          }
        }
      }
    }
  }
}

private struct WorkMessageRow: View {
  @Environment(Studio.self) private var studio
  let work: Work

  private var headerLabel: String {
    if let job = studio.job(work.id), job.active {
      return job.label.hasPrefix("等你回复：") ? "拾帧助手 · 等你回复" : "拾帧助手 · 制作中"
    }
    if work.current != nil { return "拾帧助手 · 成片已就绪" }
    return "拾帧助手 · 作品"
  }

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      AssistantAvatar()
      VStack(alignment: .leading, spacing: 5) {
        Text(headerLabel).font(.caption2.weight(.medium)).foregroundStyle(.secondary).padding(.leading, 2)
        NavigationLink(value: work.id) {
          WorkMessageCard(work: work)
        }.buttonStyle(.plain)
      }
    }
    .padding(.trailing, 24)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct WorkMessageCard: View {
  @Environment(Studio.self) private var studio
  let work: Work

  private var activeJob: Job? {
    let task = studio.job(work.id)
    return task?.active == true ? task : nil
  }

  private var failedJob: Job? {
    let task = studio.job(work.id)
    return task?.status == "failed" ? task : nil
  }

  private var hint: String {
    if let activeJob { return activeJob.label.hasPrefix("等你回复：") ? "查看提问" : "查看制作进度" }
    if work.current != nil { return "查看成片" }
    return "继续创作"
  }

  var body: some View {
    HStack(spacing: 12) {
      thumb
      VStack(alignment: .leading, spacing: 5) {
        Text(work.title).font(.subheadline.bold()).lineLimit(2).multilineTextAlignment(.leading)
        Text(studio.status(work))
          .font(.caption)
          .foregroundStyle(failedJob != nil ? Color.red : Color.secondary)
          .lineLimit(2)
        HStack(spacing: 6) {
          if activeJob != nil {
            Text(activeJob?.label.hasPrefix("等你回复：") == true ? "待回复" : "制作中").font(.caption.bold()).foregroundStyle(Color.ink)
              .padding(.horizontal, 7).padding(.vertical, 2)
              .background(Color.wash, in: Capsule())
          } else if let n = work.currentVersion {
            Text("v\(n)").font(.caption2.bold()).foregroundStyle(Color.ink)
              .padding(.horizontal, 7).padding(.vertical, 2)
              .background(Color.wash, in: Capsule())
          }
          Text(hint).font(.caption.weight(.medium)).foregroundStyle(Color.ink)
        }
      }
      Spacer(minLength: 4)
      Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
    }
    .padding(13)
    .background(Color.card, in: RoundedRectangle(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
  }

  @ViewBuilder private var thumb: some View {
    if activeJob != nil {
      ZStack {
        RoundedRectangle(cornerRadius: 13).fill(Color.wash)
        ProgressView().tint(Color.ink)
      }.frame(width: 48, height: 58)
    } else if let v = work.preparedVersion, v == work.currentVersion {
      RemoteImage(path: work.path("versions/\(v)/cover"))
        .frame(width: 48, height: 62)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(alignment: .center) {
          Image(systemName: "play.fill").font(.caption).foregroundStyle(.white)
            .padding(6).background(.black.opacity(0.45), in: Circle())
        }
    } else if failedJob != nil {
      Image(systemName: "exclamationmark.triangle.fill")
        .font(.headline).foregroundStyle(.red)
        .frame(width: 48, height: 58)
        .background(Color.red.opacity(0.09), in: RoundedRectangle(cornerRadius: 13))
    } else {
      Image(systemName: work.current == nil ? "text.quote" : "play.fill")
        .font(.headline).foregroundStyle(Color.onInk)
        .frame(width: 46, height: 46)
        .background(Color.ink, in: Circle())
    }
  }
}

struct MessagePreview: View {
  @Environment(Studio.self) private var studio
  let kind: MaterialKind
  var local: URL?
  var path: String?
  @State private var image: UIImage?

  var body: some View {
    GeometryReader { size in
      ZStack {
        Color.primary.opacity(0.06)
        if let image {
          Image(uiImage: image).resizable().scaledToFill()
            .frame(width: size.size.width, height: size.size.height).clipped()
        } else {
          Image(systemName: kind.icon).font(.title2).foregroundStyle(.secondary)
        }
        if kind == .video {
          Image(systemName: "play.fill").foregroundStyle(.white).padding(9).background(.black.opacity(0.48), in: Circle())
        }
      }
    }.task(id: path ?? local?.absoluteString) {
      if let frame = await Self.thumbnail(api: studio.api, kind: kind, local: local, path: path) {
        image = UIImage(cgImage: frame)
      }
    }
  }

  private nonisolated static func thumbnail(api: APIClient?, kind: MaterialKind, local: URL?, path: String?) async -> CGImage? {
    if kind == .video {
      guard let asset = local.map({ AVURLAsset(url: $0) }) ?? path.flatMap({ api?.asset($0) }) else { return nil }
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 540, height: 540)
      return try? await generator.image(at: .zero).image
    }
    let source: CGImageSource?
    if kind == .voice { return nil }
    if let local { source = CGImageSourceCreateWithURL(local as CFURL, nil) }
    else if let path, let data = try? await api?.data(path) { source = CGImageSourceCreateWithData(data as CFData, nil) }
    else { return nil }
    guard let source else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 540,
    ] as CFDictionary)
  }
}

private struct SparkBubble: View {
  let deck: Inspiration
  let suggest: (String) -> Void
  @State private var idea: (String, String)

  init(deck: Inspiration, suggest: @escaping (String) -> Void) {
    self.deck = deck
    self.suggest = suggest
    _idea = State(initialValue: deck.draw())
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Label("灵感卡", systemImage: "lightbulb").font(.subheadline.weight(.medium))
        Spacer()
        Button {
          withAnimation(.easeInOut(duration: 0.2)) { idea = deck.draw(after: idea) }
        } label: {
          Label("换一个", systemImage: "shuffle")
        }.buttonStyle(Secondary())
      }
      VStack(alignment: .leading, spacing: 6) {
        Text(idea.0).font(.title3.bold())
        Text(idea.1).font(.callout).lineSpacing(4).foregroundStyle(.secondary)
      }.id(idea.0).transition(.opacity)
      Button("用这个想法聊聊") { suggest(idea.0 + "。" + idea.1) }.buttonStyle(Primary())
    }.card()
  }
}

struct FilmSelection: Identifiable {
  let ids: [String]
  var id: [String] { ids }
}

struct FilmDraft: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let project: String
  @State var draft = "用这些素材制作一条视频，保留原声"
  @State var ids: [String]
  var onStarted: (() -> Void)?

  @State private var selection = ComposerSelection()
  @State private var submitting = false
  @State private var failure = ""

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ComposerInput(text: $draft, files: $selection.files, placeholder: "写下你的想法",
            sendLabel: "开始制作", formAction: true, selectedCount: ids.count, requiresText: true,
            canSubmit: studio.online && studio.busy == nil && studio.planningJob?.active != true,
            sending: submitting
          ) { Task { await submit() } }
          .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        } footer: {
          if !studio.online {
            Text("连接到 Mac 后才能开始制作。")
          } else if let busy = studio.busy {
            Text(busy)
          } else {
            Text("可以说说比例、配音和配乐偏好，也可以交给助手决定。")
          }
        }
        FilmMaterials(project: project, ids: $ids).disabled(submitting)
        if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
      }.navigationTitle("制作视频").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(submitting) } }
    }
    .interactiveDismissDisabled(submitting)
  }

  private func submit() async {
    guard let api = studio.api, !submitting else { return }
    submitting = true
    failure = ""
    defer { submitting = false }
    do {
      let uploaded = try await ComposerFiles.upload(selection.files, project: project, api: api)
      let origin = studio.conversationID
      let brief = FilmBrief(conversationId: studio.chatWork == nil ? origin : nil, brief: draft, materialIds: ids + uploaded)
      guard let job = await studio.run("/api/projects/\(project)/brief", payload: brief, label: "正在提交…"),
        job.status != "failed" else {
        failure = studio.error ?? "还未提交，请稍后重试。"
        return
      }
      if studio.conversationID == origin, let id = job.workId { studio.openConversation(id) }
      onStarted?()
      dismiss()
    } catch { failure = error.localizedDescription }
  }
}
