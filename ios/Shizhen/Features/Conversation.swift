import AVFoundation
import SwiftUI

struct ConversationEntry: Identifiable {
  enum Content {
    case pending(Upload)
    case material(Material)
    case bundle(media: [Material], note: Material?)
    case reply(ProjectReply)
  }
  let id: String
  let time: Date
  let content: Content

  static func timeline(media: [Material], uploads: [Upload], replies: [ProjectReply] = []) -> [Self] {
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
      raw.append(Self(id: reply.batchId ?? reply.id, time: date(reply.createdAt), content: .reply(reply)))
    }
    let sorted = raw.sorted { $0.time < $1.time }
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

  /// 对话里回答制作提问时服务端落库的纯转发回执：UI 只留用户气泡，不额外画一条机械助手回复。
  nonisolated static func isForwardAck(_ reply: ProjectReply) -> Bool {
    reply.entry == nil && reply.jobId != nil
      && reply.text.trimmingCharacters(in: .whitespacesAndNewlines) == "收到，已转给制作助手。"
  }

  /// 将时间线条目整理成更清晰的展示块：
  /// 1. 同一次修改的说明（turn）和版本卡（version）成组；
  /// 2. 正在改版（已有版本且运行中）的作品只在对话末尾展示唯一一张进度卡，上方作品卡保持成片态。
  nonisolated static func displayItems(
    entries: [ConversationEntry],
    works: [Work],
    jobs: [Job]
  ) -> [ChatDisplayItem] {
    var consumed = Set<Int>()
    var noteForVersion: [Int: Int] = [:]

    for i in entries.indices {
      guard case .reply(let reply) = entries[i].content,
        reply.isVersion, let workId = reply.workId, let versionN = reply.versionN
      else { continue }
      var match: Int?
      for j in stride(from: i - 1, through: max(0, i - 2), by: -1) {
        if !consumed.contains(j),
          case .reply(let candidate) = entries[j].content,
          candidate.isTurn, candidate.workId == workId, candidate.versionN == versionN,
          (candidate.question ?? "").isEmpty,
          !candidate.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        {
          match = j
          break
        }
      }
      if match == nil {
        for j in (i + 1)..<min(entries.count, i + 3) {
          if !consumed.contains(j),
            case .reply(let candidate) = entries[j].content,
            candidate.isTurn, candidate.workId == workId, candidate.versionN == versionN,
            (candidate.question ?? "").isEmpty,
            !candidate.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          {
            match = j
            break
          }
        }
      }
      if let match {
        noteForVersion[i] = match
        consumed.insert(match)
      }
    }

    var activeRevising = Set<String>()
    for work in works where !work.versions.isEmpty {
      if jobs.first(where: { $0.workId == work.id })?.active == true {
        activeRevising.insert(work.id)
      }
    }

    var out: [ChatDisplayItem] = []
    for i in entries.indices {
      if consumed.contains(i) { continue }
      let entry = entries[i]
      if case .reply(let reply) = entry.content {
        if reply.isVersion, let workId = reply.workId, let versionN = reply.versionN {
          let noteReply: ProjectReply? = noteForVersion[i].flatMap { idx in
            if case .reply(let r) = entries[idx].content { return r }
            return nil
          }
          out.append(.versionGroup(id: reply.id, workId: workId, versionN: versionN,
            noteReply: noteReply, versionReply: reply))
          continue
        }
        if reply.isWorkCard, let workId = reply.workId {
          out.append(.work(entry: entry, workId: workId,
            mode: activeRevising.contains(workId) ? .staticCard : .inline))
          continue
        }
        if reply.isTurn, let workId = reply.workId {
          let hasContent = !(reply.userText ?? "").isEmpty
            || !(reply.question ?? "").isEmpty
            || !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
          if !hasContent { continue }
          out.append(.turn(entry: entry, reply: reply, workId: workId))
          continue
        }
      }
      out.append(.entry(entry))
    }

    for work in works where activeRevising.contains(work.id) {
      out.append(.activeProgress(workId: work.id))
    }
    return out
  }
}

enum WorkCardMode: Equatable, Sendable {
  case inline, staticCard, progress
}

enum ChatDisplayItem: Identifiable {
  case entry(ConversationEntry)
  case work(entry: ConversationEntry, workId: String, mode: WorkCardMode)
  case turn(entry: ConversationEntry, reply: ProjectReply, workId: String)
  case versionGroup(id: String, workId: String, versionN: Int, noteReply: ProjectReply?, versionReply: ProjectReply)
  case activeProgress(workId: String)

  var id: String {
    switch self {
    case .entry(let entry): entry.id
    case .work(let entry, _, _): entry.id
    case .turn(let entry, _, _): entry.id
    case .versionGroup(let id, _, _, _, _): id
    case .activeProgress(let workId): "progress:" + workId
    }
  }
}

struct Conversation: View {
  @Environment(Studio.self) private var studio
  let project: String
  var openWorks: () -> Void = {}
  @State private var detail: Material?
  @State private var selection: FilmSelection?
  @State private var viewer: ViewerRequest?
  @State private var frames: [String: CGRect] = [:]
  @State private var scroll = ChatScrollState()
  @State private var chatHeight: CGFloat = 0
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

  private var sizes: [String: MediaSize] {
    studio.projectReplies.reduce(into: [String: MediaSize]()) { map, reply in
      for (id, size) in reply.media ?? [:] { map[id] = size }
    }
  }

  /// 附件在 Mac 上的原比例：优先用回复里带回来的尺寸，其次是之前看过一次记下的。
  private func aspect(_ id: String?, sizes: [String: MediaSize]) -> CGFloat? {
    guard let id else { return nil }
    return sizes[id]?.aspect ?? MediaFacts.shared.aspect("/api/materials/" + id + "/file")
  }

  private func media(_ item: Material, sizes: [String: MediaSize]) -> ViewerMedia {
    ViewerMedia(id: item.id, kind: item.kind, path: "/api/materials/" + item.id + "/file",
      duration: item.duration ?? sizes[item.id]?.duration, aspect: aspect(item.id, sizes: sizes))
  }

  private func openViewer(_ items: [ViewerMedia], at index: Int) {
    guard items.indices.contains(index) else { return }
    viewer = ViewerRequest(items: items, index: index, origin: frames[items[index].id] ?? .zero)
  }

  private func copy(_ text: String) { UIPasteboard.general.string = text }

  private func retry(_ item: Upload, child: Upload? = nil) {
    do {
      try studio.queue.retry(item, child: child)
      Task { await studio.drain() }
    } catch { studio.report(error) }
  }

  var body: some View {
    let entries = ConversationEntry.timeline(
      media: [],
      uploads: studio.chatUploads,
      replies: studio.projectReplies)
    let displayItems = ConversationEntry.displayItems(
      entries: entries,
      works: studio.conversationWorks,
      jobs: studio.jobs)
    let sizes = self.sizes
    VStack(spacing: 0) {
      if studio.loadingChat {
        ProgressView()
          .controlSize(.small)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .contentShape(Rectangle())
          .gesture(WorksSwipe(open: openWorks))
      } else {
      ScrollViewReader { reader in
        ScrollView {
          VStack(spacing: 14) {
            if displayItems.isEmpty {
              welcome
            }

            ForEach(displayItems) { item in
              VStack(spacing: 14) {
                switch item {
                case .turn(_, let reply, let workId):
                  turnMessage(reply, workId: workId)
                case .versionGroup(_, let workId, let versionN, let noteReply, _):
                  versionGroupView(workId: workId, versionN: versionN, noteReply: noteReply)
                case .work(_, let workId, let mode):
                  workCard(workId: workId, mode: mode)
                case .activeProgress(let workId):
                  workCard(workId: workId, mode: .progress)
                case .entry(let entry):
                  switch entry.content {
                  case .reply(let reply):
                    if reply.batchId != nil || reply.isSilent {
                      // 语音只是这条消息的输入方式，转成的文字已经作为正文显示，不再单独占一条气泡。
                      let said = reply.userText?.isEmpty == false
                      let attached = Self.userAttachmentIDs(for: reply).compactMap { id in studio.media.first { $0.id == id } }
                        .filter { !($0.kind == .voice && said) }
                      if attached.count > 1 && attached.allSatisfy({
                        [.photo, .screenshot, .video].contains($0.kind)
                          && ($0.text?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                      }) {
                        bundleMessage(entry, items: attached, note: nil, quiet: reply.isSilent, sizes: sizes)
                      } else {
                        ForEach(attached) { item in
                          message(entry, kind: item.kind, text: item.text, item: item, quiet: reply.isSilent, sizes: sizes)
                        }
                      }
                    }
                    if let text = reply.userText, !text.isEmpty {
                      Text(text).padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
                        .padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
                        .contextMenu {
                          Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
                        }
                    }
                    if reply.isSilent {
                      HStack(spacing: 8) {
                        Image(systemName: "checkmark")
                          .font(.caption)
                          .foregroundStyle(.secondary)
                          .accessibilityLabel("已收到")
                        Button("让助手回复") {
                          Task { await studio.answerReply(reply) }
                        }
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Color.card, in: Capsule())
                        .overlay(Capsule().stroke(Color.hairline))
                        .buttonStyle(.plain)
                        .disabled(!studio.online)
                      }
                      .frame(maxWidth: .infinity, alignment: .trailing)
                    } else if !ConversationEntry.isForwardAck(reply) {
                      AssistantReplyRow(reply: reply) { text in prompting = PromptRequest(text: text) }
                    }
                  case .bundle(let items, let note):
                    bundleMessage(entry, items: items, note: note, sizes: sizes)
                  case .pending(let upload):
                    let visual = [MaterialKind.photo, .screenshot, .video]
                    if let children = upload.attachments, !children.isEmpty,
                      children.allSatisfy({ visual.contains($0.kind) }) {
                      pendingMessage(upload: upload, children: children)
                    } else {
                      message(entry, kind: upload.kind, text: upload.text, upload: upload, sizes: sizes)
                    }
                    if studio.online && upload.attachments != nil && upload.failure == nil {
                      ReplyActivity()
                    }
                  case .material(let item):
                    message(entry, kind: item.kind, text: item.text, item: item, sizes: sizes)
                  }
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
            .frame(maxWidth: .infinity, minHeight: chatHeight, alignment: .top)
            .contentShape(Rectangle())
            .gesture(WorksSwipe(open: openWorks))
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { chatHeight = $0 }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .chatScrollTracking(scroll)
        .onTapGesture { typing = false }
        .onChange(of: displayItems.last?.id, initial: true) { old, _ in
          // 初次进入且无聚焦作品时直接停在最新一条，不播跳底动画；有聚焦目标直接定位到卡片。
          if old == nil {
            if studio.focusWork == nil {
              reader.scrollTo("latest", anchor: .bottom)
            }
          } else if scroll.atBottom {
            withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
          }
          scrollToFocus(reader, entries: entries)
        }
        .onChange(of: studio.focusWork, initial: true) { _, _ in
          scrollToFocus(reader, entries: entries)
        }
        .onChange(of: studio.projectReplies) {
          if scroll.atBottom { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: typing) { _, focused in
          guard focused else { return }
          scroll.arriving()
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        // Focus changes before the keyboard has reduced the visible message area.
        .keepsLatestVisible(scroll, typing: typing, reader: reader)
        .refreshable { await studio.refresh(); await studio.drain() }
        .overlay(alignment: .bottomTrailing) {
          ScrollToLatestButton(show: scroll.scrolledUp) {
            scroll.arriving()
            withAnimation(.snappy(duration: 0.3)) { reader.scrollTo("latest", anchor: .bottom) }
          }
          .animation(.snappy(duration: 0.22), value: scroll.scrolledUp)
        }
      }
      }
      MessageComposer(project: project, conversationID: studio.conversationID, typing: $typing, suggestedDraft: $suggestedPrompt, openWorks: openWorks)
    }

    .background(Color.canvas)
    // Leaving the chat (opening a work, swiping to works) must not bring the keyboard back on return.
    .onDisappear { typing = false }
    .mediaViewer($viewer)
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

  /// 制作提议或已开工回执里的 materialIds 是助手挑出的历史素材，不应再画成用户本轮新发气泡。
  nonisolated static func userAttachmentIDs(for reply: ProjectReply) -> [String] {
    if let attachmentIds = reply.attachmentIds { return attachmentIds }
    if reply.brief != nil || reply.workId != nil || reply.proposalId != nil { return [] }
    return reply.materialIds ?? []
  }

  private func bundleMessage(_ entry: ConversationEntry, items: [Material], note: Material?,
    quiet: Bool = false, sizes: [String: MediaSize]) -> some View {
    let columns = items.count == 1 ? 1 : (items.count == 2 || items.count == 4 ? 2 : 3)
    let tileSize: CGFloat = columns == 1 ? 186 : (columns == 2 ? 112 : 76)
    let allIds = items.map(\.id) + (note.map { [$0.id] } ?? [])
    let viewers = items.map { media($0, sizes: sizes) }
    let single = MediaLayout.single(aspect: viewers.first?.aspect, width: tileSize)
    return VStack(alignment: .trailing, spacing: 6) {
      LazyVGrid(
        columns: Array(repeating: GridItem(.fixed(tileSize), spacing: 5), count: columns),
        alignment: .trailing,
        spacing: 5
      ) {
        ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
          let box = columns == 1 ? single : CGSize(width: tileSize, height: tileSize)
          Button { openViewer(viewers, at: index) } label: {
            MessagePreview(kind: item.kind, path: "/api/materials/" + item.id + "/file")
              .frame(width: box.width, height: box.height)
              .overlay(alignment: .bottomTrailing) {
                if item.kind == .video {
                  VideoDurationLabel(media: ViewerMedia(id: item.id, kind: .video,
                    path: "/api/materials/" + item.id + "/file",
                    duration: item.duration ?? sizes[item.id]?.duration,
                    aspect: aspect(item.id, sizes: sizes))).padding(6)
                }
              }
              .clipShape(RoundedRectangle(cornerRadius: 13))
              .contentShape(RoundedRectangle(cornerRadius: 13))
          }.buttonStyle(.plain)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames[item.id] = $0 }
            .accessibilityLabel(item.attachmentName)
            .accessibilityHint("点开全屏查看")
        }
      }
      if let text = note?.text {
        Button { detail = note } label: {
          Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain)
          .contextMenu {
            Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
          }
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

  /// 围绕某部作品的制作消息：归属到作品下，统一为同一位拾帧助手，不再拆出第二个身份。
  private func turnMessage(_ reply: ProjectReply, workId: String) -> some View {
    let workTitle = studio.films.first(where: { $0.id == workId })?.title
    let hasAssistant = !(reply.question ?? "").isEmpty || !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return VStack(alignment: .leading, spacing: 12) {
      if let text = reply.userText, !text.isEmpty {
        Text(text).padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
          .padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
          .contextMenu {
            Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
          }
      }
      if hasAssistant {
        WorkThreadGroup(label: workTitle ?? "作品制作") {
          if let question = reply.question, !question.isEmpty {
            workProseBubble(question)
          }
          if !reply.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            workProseBubble(reply.text)
          }
        }
      }
    }
  }

  /// 版本交付组：同一次修改的说明与版本卡成组，归属到对应作品下。
  @ViewBuilder private func versionGroupView(workId: String, versionN: Int, noteReply: ProjectReply?) -> some View {
    let work = studio.films.first(where: { $0.id == workId })
    let title = work.map { "\($0.title) · v\(versionN)" } ?? "v\(versionN)"
    let summary = noteReply?.text.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    VStack(alignment: .leading, spacing: 12) {
      if let userText = noteReply?.userText, !userText.isEmpty {
        Text(userText).padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
          .padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
          .contextMenu {
            Button { copy(userText) } label: { Label("复制", systemImage: "doc.on.doc") }
          }
      }
      WorkThreadGroup(label: title) {
        if !summary.isEmpty {
          workProseBubble(summary)
        }
        if let work, let version = work.versions.first(where: { $0.n == versionN }) {
          versionCard(work: work, version: version)
        }
      }
    }
  }

  private func workProseBubble(_ text: String) -> some View {
    AssistantText(text)
      .padding(.horizontal, 14).padding(.vertical, 12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.hairline))
      .contextMenu {
        Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
      }
  }

  private func versionCard(work: Work, version: Version) -> some View {
    NavigationLink { WorkDetail(id: work.id, version: version.n) } label: {
      HStack(spacing: 12) {
        WorkCover(
          path: work.path("versions/\(version.n)/cover"),
          duration: version.edit.duration,
          playable: true,
          width: 56,
          height: 72,
          cornerRadius: 10
        )
        VStack(alignment: .leading, spacing: 4) {
          Text("v\(version.n) · \(work.title)")
            .font(.subheadline.bold())
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          Text(version.changeSummary.isEmpty ? "成片已就绪" : version.changeSummary)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(2)
            .multilineTextAlignment(.leading)
          Text(clock(version.edit.duration))
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        }
        Spacer(minLength: 4)
        Text("审片")
          .font(.subheadline.weight(.semibold))
          .foregroundStyle(Color.ink)
          .padding(.horizontal, 12).padding(.vertical, 8)
          .background(Color.wash, in: Capsule())
          .fixedSize()
      }
      .padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
      .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(Color.hairline))
    }.buttonStyle(.plain)
  }

  @ViewBuilder private func workCard(workId: String, mode: WorkCardMode) -> some View {
    if let work = studio.films.first(where: { $0.id == workId }) {
      WorkMessageCard(work: work, mode: mode).id(mode == .progress ? "progress:" + work.id : "work:" + work.id)
    } else {
      AssistantBubble(title: "拾帧助手") {
        Text("作品正在同步，稍后会出现在这个对话里。").foregroundStyle(.secondary)
      }
    }
  }

  /// 从作品库点进来时停在作品卡上；加载完再滚，滚一次就交回用户。
  private func scrollToFocus(_ reader: ScrollViewProxy, entries: [ConversationEntry]) {
    guard let target = studio.focusWork else { return }
    let visible = entries.contains { entry in
      guard case .reply(let reply) = entry.content else { return false }
      return reply.workId == target && reply.isWorkCard
    }
    guard visible else { return }
    // 等这一帧布局完再滚；entries 先到时下一次变化还会再试。
    DispatchQueue.main.async {
      withAnimation(.snappy(duration: 0.22)) { reader.scrollTo("work:" + target, anchor: .center) }
      if studio.focusWork == target { studio.focusWork = nil }
    }
  }

  private func message(_ entry: ConversationEntry, kind: MaterialKind, text: String?,
    upload: Upload? = nil, item: Material? = nil, quiet: Bool = false, sizes: [String: MediaSize]) -> some View {
    let local = upload?.localURL(in: studio.queue.directory)
    let path = item.map { "/api/materials/" + $0.id + "/file" }
    let duration = item?.duration ?? item.flatMap { sizes[$0.id]?.duration }
    let box = MediaLayout.single(aspect: item.flatMap { aspect($0.id, sizes: sizes) }, width: 174)
    let fraction = upload.flatMap { studio.queue.fraction($0.id) }
    let hasVisual = [.photo, .screenshot, .video].contains(kind) && (local != nil || path != nil)
    let caption = text.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
    return VStack(alignment: .trailing, spacing: 5) {
      if let upload { QueuedAttachments(upload: upload) }
      if hasVisual {
        Button {
          if let item {
            openViewer([media(item, sizes: sizes)], at: 0)
          } else if let upload, local != nil {
            openViewer([ViewerMedia(id: upload.id, kind: kind, local: local)], at: 0)
          }
        } label: {
          MessagePreview(kind: kind, local: local, path: path)
            .frame(width: box.width, height: box.height)
            .overlay { if let fraction, fraction < 1 { UploadRing(value: fraction) } }
            .overlay(alignment: .bottomTrailing) {
              if kind == .video {
                VideoDurationLabel(media: ViewerMedia(id: item?.id ?? upload?.id ?? "video", kind: .video,
                  local: local, path: path, duration: duration)).padding(6)
              }
            }
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .contextMenu {
              if let upload, upload.failure != nil {
                Button { retry(upload) } label: { Label("重试", systemImage: "arrow.clockwise") }
              }
            }
        }.buttonStyle(.plain)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: {
            if let item { frames[item.id] = $0 } else if let upload { frames[upload.id] = $0 }
          }
      }
      if let caption {
        Button {
          if let item { detail = item }
        } label: {
          Text(caption).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
        }.buttonStyle(.plain)
          .contextMenu {
            Button { copy(caption) } label: { Label("复制", systemImage: "doc.on.doc") }
            if let upload, upload.failure != nil {
              Button { retry(upload) } label: { Label("重试", systemImage: "arrow.clockwise") }
            }
          }
      } else if !hasVisual {
        if kind == .voice {
          Label("语音消息", systemImage: "waveform").padding(14).background(Color.card, in: Capsule())
        } else if let count = upload?.existingIds?.count, count > 0, upload?.attachments?.isEmpty != false {
          Label("已引用 \(count) 份素材", systemImage: "square.stack")
            .font(.subheadline).padding(.horizontal, 14).padding(.vertical, 10)
            .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
        } else if upload?.attachments?.isEmpty != false {
          Button {
            if let item { openViewer([media(item, sizes: sizes)], at: 0) }
          } label: {
            MessagePreview(kind: kind, local: local, path: path)
              .frame(width: box.width, height: box.height)
              .overlay { if let fraction, fraction < 1 { UploadRing(value: fraction) } }
              .clipShape(RoundedRectangle(cornerRadius: 16))
          }.buttonStyle(.plain)
        }
      }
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
  /// 每张附件有自己的进度环；传失败的标红，点一下只重试那一张。
  private func pendingMessage(upload: Upload, children: [Upload]) -> some View {
    struct Tile: Identifiable {
      let id: String
      let kind: MaterialKind
      let url: URL
    }
    let tiles: [Tile] = children.compactMap { child in
      child.localURL(in: studio.queue.directory).map { Tile(id: child.id, kind: child.kind, url: $0) }
    }
    let media = tiles.map { tile in
      ViewerMedia(id: tile.id, kind: tile.kind, local: tile.url,
        duration: MediaFacts.shared.duration(tile.url.absoluteString),
        aspect: MediaFacts.shared.aspect(tile.url.absoluteString))
    }
    let text = upload.text.flatMap { $0.isEmpty ? nil : $0 }
    let columns = tiles.count == 2 || tiles.count == 4 ? 2 : 3
    let side: CGFloat = tiles.count == 1 ? 174 : (columns == 2 ? 112 : 76)
    let single = MediaLayout.single(aspect: media.first?.aspect, width: side)
    return VStack(alignment: .trailing, spacing: 6) {
      if tiles.count == 1 {
        tile(0, box: single, upload: upload, media: media)
      } else if tiles.count > 1 {
        // 和回复行的排法一致：2 张和 4 张两列，其余三列。
        LazyVGrid(
          columns: Array(repeating: GridItem(.fixed(side), spacing: 5), count: columns),
          alignment: .trailing, spacing: 5
        ) {
          ForEach(Array(tiles.enumerated()), id: \.element.id) { index, _ in
            tile(index, box: CGSize(width: side, height: side), upload: upload, media: media)
          }
        }
      }
      if let text {
        Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
          .padding(.horizontal, 15).padding(.vertical, 11)
          .background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
          .contextMenu {
            Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
            if upload.failure != nil {
              Button { retry(upload) } label: { Label("重试", systemImage: "arrow.clockwise") }
            }
          }
      }
      if upload.failure != nil {
        FailedUpload(item: upload)
      } else {
        Text(studio.queue.status(upload)).font(.caption).foregroundStyle(.secondary)
      }
    }.padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
      .contextMenu {
        if let text, !text.isEmpty {
          Button { copy(text) } label: { Label("复制", systemImage: "doc.on.doc") }
        }
        if upload.failure != nil {
          Button { retry(upload) } label: { Label("重试", systemImage: "arrow.clockwise") }
        }
      }
  }

  private func tile(_ index: Int, box: CGSize, upload: Upload, media: [ViewerMedia]) -> some View {
    let child = upload.attachments?.first { $0.id == media[index].id }
    let failed = child?.failure != nil
    let progress = child.flatMap { studio.queue.fraction($0.id) }
    return Button {
      if let child, child.failure != nil {
        retry(upload, child: child)
      } else {
        openViewer(media, at: index)
      }
    } label: {
      MessagePreview(kind: media[index].kind, local: media[index].local)
        .frame(width: box.width, height: box.height)
        .overlay { if let progress, progress < 1 { UploadRing(value: progress) } }
        .overlay(alignment: .bottomTrailing) {
          if media[index].kind == .video {
            VideoDurationLabel(media: media[index]).padding(4)
          }
        }
        .overlay {
          if failed {
            RoundedRectangle(cornerRadius: 16).stroke(Color.red, lineWidth: 2)
            Image(systemName: "exclamationmark.circle.fill")
              .font(.system(size: 20, weight: .bold)).foregroundStyle(.white, .red)
          }
        }
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .contentShape(RoundedRectangle(cornerRadius: 16))
    }
    .buttonStyle(.plain)
    .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames[media[index].id] = $0 }
    .accessibilityLabel(failed ? "上传失败，点一下重试" : "附件")
    .accessibilityHint(failed ? "只重试这一份" : "点开全屏查看")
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

    func gestureRecognizer(
      _ gestureRecognizer: UIGestureRecognizer,
      shouldRequireFailureOf otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
      guard let scrollView = otherGestureRecognizer.view as? UIScrollView else { return false }
      return scrollView.contentSize.width > scrollView.bounds.width + 1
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
  /// 还没写出字时不画气泡，只留助手名字和思考动效。
  var bare = false
  @ViewBuilder var content: () -> Content

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      AssistantAvatar()
      VStack(alignment: .leading, spacing: 5) {
        Text(title).font(.caption2.weight(.medium)).foregroundStyle(.secondary).padding(.leading, 2)
        if bare {
          content().padding(.leading, 2).padding(.top, 2)
        } else {
          content()
            .padding(.horizontal, 14).padding(.vertical, 12)
            .background(Color.card, in: RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
        }
      }
    }
    .padding(.trailing, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct ReplyActivity: View {
  var activity: String?
  /// 已经有文字时只留一行很淡的小字。
  var compact = false
  var body: some View {
    HStack(spacing: 8) {
      ThinkingDots()
      Text(activity ?? "正在想…")
        .id(activity ?? "")
        .transition(.opacity)
    }
    .font(compact ? .caption : .subheadline)
    .foregroundStyle(compact ? .tertiary : .secondary)
    .animation(.easeInOut(duration: 0.25), value: activity)
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

/// 三个小点依次起伏，代替系统转圈。
private struct ThinkingDots: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  var body: some View {
    TimelineView(.animation(paused: reduceMotion)) { context in
      let t = context.date.timeIntervalSinceReferenceDate
      HStack(spacing: 4) {
        ForEach(0..<3) { i in
          let wave = reduceMotion ? 0.5 : (sin(t * 5 - Double(i) * 0.9) + 1) / 2
          Circle().frame(width: 6, height: 6)
            .opacity(0.25 + 0.75 * wave)
            .offset(y: reduceMotion ? 0 : -2.5 * wave)
        }
      }.foregroundStyle(Color.ink)
    }
    .frame(height: 12)
    .accessibilityHidden(true)
  }
}

private struct AssistantReplyRow: View {
  @Environment(Studio.self) private var studio
  let reply: ProjectReply
  let onRead: (String) -> Void

  /// 提议开工后由作品卡接手，不再重复显示确认块。
  private var started: Bool {
    if case .started = studio.proposals.phase(for: reply, replies: studio.projectReplies) { return true }
    return false
  }

  /// 还没写出可见内容：只显示思考动效，不画空气泡。
  private var thinking: Bool {
    reply.pending && !AssistantText.hasVisibleContent(reply.text, streaming: true)
      && (reply.script ?? "").isEmpty
  }

  var body: some View {
    let streaming = reply.pending || reply.interrupted
    AssistantBubble(title: "拾帧助手", bare: thinking) {
      VStack(alignment: .leading, spacing: thinking ? 0 : 16) {
        if AssistantText.hasVisibleContent(reply.text, streaming: streaming) {
          AssistantText(reply.text, streaming: streaming)
        }
        if reply.pending { ReplyActivity(activity: reply.activity, compact: !thinking) }
        if reply.interrupted {
          VStack(alignment: .leading, spacing: 4) {
            Text(reply.status == "stopped" ? "已停止" : reply.error ?? "回复失败")
              .font(.subheadline).foregroundStyle(.secondary)
            Button {
              if (reply.userText ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Task { await studio.answerReply(reply) }
              } else {
                do {
                  try studio.sendMessage(project: reply.projectId, text: reply.userText ?? "", ids: reply.attachmentIds ?? [])
                } catch { studio.report(error) }
              }
            } label: {
              Label("重试", systemImage: "arrow.clockwise").frame(minHeight: 44)
            }.buttonStyle(.plain)
          }
        }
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
        if let brief = reply.brief, !brief.isEmpty, !started {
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
    .contextMenu {
      if !reply.text.isEmpty {
        Button { UIPasteboard.general.string = reply.text } label: { Label("复制", systemImage: "doc.on.doc") }
      }
    }
  }
}

/// 作品归属分组容器：左细线 + 作品小标，把制作过程消息和版本卡在视觉上明确归属到对应作品。
private struct WorkThreadGroup<Content: View>: View {
  let label: String
  @ViewBuilder var content: () -> Content

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Label(label, systemImage: "film")
        .font(.caption.weight(.medium))
        .foregroundStyle(.secondary)
        .lineLimit(1)
      content()
    }
    .padding(.leading, 12)
    .padding(.vertical, 2)
    .overlay(alignment: .leading) {
      Capsule()
        .fill(Color.ink.opacity(0.16))
        .frame(width: 2)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

struct WorkMessageCard: View {
  @Environment(Studio.self) private var studio
  let work: Work
  var mode: WorkCardMode = .inline

  private var job: Job? { studio.job(work.id) }
  private var activeJob: Job? { job?.active == true ? job : nil }
  private var showLive: Bool { mode == .progress || (mode == .inline && activeJob != nil) }
  private var failed: Bool { mode != .staticCard && job?.outcome != nil }
  private var version: Version? { work.versions.first { $0.n == work.currentVersion } }
  private var question: String? {
    guard showLive,
      let line = activeJob?.log.last(where: { $0.hasPrefix("等你回复：") || $0.hasPrefix("你：") }),
      line.hasPrefix("等你回复：")
    else { return nil }
    let text = String(line.dropFirst("等你回复：".count)).trimmingCharacters(in: .whitespacesAndNewlines)
    return text.isEmpty ? nil : text
  }

  private var showReview: Bool { version != nil && mode != .progress }
  private var showPublish: Bool { showReview && version?.canPublish == true && activeJob == nil }
  private var showRetry: Bool { failed }
  private var hasActions: Bool { showReview || showPublish || showRetry }

  private var cardTitle: String {
    if mode == .progress {
      let nextVersion = (work.versions.last?.n ?? 0) + 1
      return "正在制作 v\(nextVersion) · \(work.title)"
    }
    return work.title
  }

  private var statusText: String {
    if mode == .staticCard, let version {
      return "v\(version.n) · " + (work.preparedVersion == version.n ? "发布包已就绪" : "待审片")
    }
    return studio.status(work)
  }

  private var coverPath: String? {
    if showLive { return activeJob?.previewPath }
    return version.map { work.path("versions/\($0.n)/cover") }
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      NavigationLink(value: work.id) {
        HStack(spacing: 12) {
          WorkCover(
            path: coverPath,
            fit: showLive && activeJob?.previewPath != nil,
            duration: showLive ? nil : version?.edit.duration,
            playable: showReview && !showLive,
            failed: failed && version == nil,
            width: 56,
            height: 72,
            cornerRadius: 11
          )
          VStack(alignment: .leading, spacing: 5) {
            Text(cardTitle)
              .font(.subheadline.bold())
              .lineLimit(2)
              .multilineTextAlignment(.leading)
            Text(statusText)
              .font(.caption)
              .foregroundStyle(failed ? Color.red : question != nil ? Color.ink : Color.secondary)
              .fontWeight(question != nil ? .medium : .regular)
              .lineLimit(2)
            if showLive, let stage = activeJob?.stage {
              ProgressView(value: Double(stage.step), total: Double(stage.total)).tint(.ink)
            }
          }
          Spacer(minLength: 4)
          if !hasActions {
            Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
          }
        }
      }.buttonStyle(.plain)
        .accessibilityHint(version == nil ? "查看制作进度" : "审片")

      if let question {
        AssistantText(question)
          .padding(10)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(Color.wash, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
      }

      if hasActions {
        ViewThatFits(in: .horizontal) {
          HStack(spacing: 8) {
            actionButtons(expand: false)
            Spacer(minLength: 0)
          }
          VStack(alignment: .leading, spacing: 8) {
            actionButtons(expand: true)
          }
        }
      }
    }
    .padding(13)
    .background(Color.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .stroke(question != nil ? Color.ink.opacity(0.28) : Color.hairline, lineWidth: 1)
    )
  }

  @ViewBuilder private func actionButtons(expand: Bool) -> some View {
    if showReview {
      NavigationLink(value: work.id) {
        Label("审片", systemImage: "play.circle")
          .labelStyle(.titleAndIcon)
      }.buttonStyle(Secondary(expand: expand))
    }
    if showPublish {
      NavigationLink { PublishView(work: work) } label: {
        Label("发布包", systemImage: "shippingbox")
      }.buttonStyle(Secondary(expand: expand))
    }
    if showRetry {
      Button {
        Task { await studio.retryFilm(work) }
      } label: {
        Label("重新制作", systemImage: "arrow.clockwise")
      }.buttonStyle(Secondary(expand: expand)).disabled(!studio.online)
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
        // 见过一次原比例就记下来：下次先按它占好位置，加载完不再跳。
        MediaFacts.shared.remember(aspect: CGFloat(frame.width) / CGFloat(max(frame.height, 1)),
          for: path ?? local?.absoluteString)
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

  // 和上面的建议同一种胶囊：点它就拿这个灵感开聊，旁边的小按钮换一个。
  var body: some View {
    HStack(spacing: 6) {
      Button { suggest(idea.0 + "。" + idea.1) } label: {
        HStack(spacing: 6) {
          Image(systemName: "lightbulb").font(.caption.bold())
          Text(idea.0).multilineTextAlignment(.leading).id(idea.0).transition(.opacity)
        }
      }.buttonStyle(Secondary())
        .accessibilityHint(idea.1)
      Button {
        withAnimation(.easeInOut(duration: 0.2)) { idea = deck.draw(after: idea) }
      } label: {
        Image(systemName: "shuffle").font(.caption.bold()).frame(width: 44, height: 44).contentShape(Rectangle())
      }.buttonStyle(.plain).foregroundStyle(.secondary)
        .accessibilityLabel("换一个灵感")
    }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 6)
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
      let brief = FilmBrief(conversationId: studio.chatWork == nil ? studio.conversationID : nil,
        brief: draft, materialIds: ids + uploaded)
      guard let job = await studio.run("/api/projects/\(project)/brief", payload: brief, label: "正在提交…"),
        job.status != "failed" else {
        failure = studio.error ?? "还未提交，请稍后重试。"
        return
      }
      onStarted?()
      dismiss()
    } catch { failure = error.localizedDescription }
  }
}
