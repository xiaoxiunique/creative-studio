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
    var raw: [Self] = media.filter { !selected.contains($0.id) }.map {
      Self(id: $0.clientId ?? $0.id, time: date($0.capturedAt), content: .material($0))
    }
    for item in uploads where item.workId == nil && !received.contains(item.id) && !replies.contains(where: { $0.batchId == item.id }) {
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
  private func makeVideo(_ ids: [String]) {
    typing = false
    do { try studio.sendMessage(project: project, text: "请用这些素材制作视频", ids: ids) }
    catch { studio.report(error) }
  }
  @State private var suggestedPrompt = ""
  @FocusState private var typing: Bool

  private var hasUserChat: Bool {
    !studio.media.isEmpty || !studio.pendingUploads.isEmpty || !studio.projectReplies.isEmpty
  }

  private var greetingText: String {
    if studio.current?.inspiration != nil {
      return "嗨，我是拾帧助手。直接发几张照片、视频或一句话给我，我会自动按日期和内容整理好，也可以随时帮你做成短片。"
    }
    let name = studio.current?.name ?? "这个项目"
    return "嗨，我是拾帧助手。把「\(name)」的素材或想法直接发在这里，我会帮你按日期和内容归类整理，随时可以挑素材开剪。"
  }

  private var quickPrompts: [String] {
    [
      "帮我把刚拍的照片做成 15 秒短片",
      "今天有个想法，想先聊聊脚本",
      "帮我从最近的素材里挑个选题",
    ]
  }

  var body: some View {
    let entries = ConversationEntry.timeline(
      media: studio.media,
      uploads: studio.pendingUploads,
      works: studio.films,
      replies: studio.projectReplies)
    VStack(spacing: 0) {
      ScrollViewReader { reader in
        ScrollView {
          VStack(spacing: 14) {
            AssistantBubble(title: "拾帧助手") {
              VStack(alignment: .leading, spacing: 10) {
                Text(greetingText).font(.subheadline).lineSpacing(4)
                if !hasUserChat {
                  VStack(alignment: .leading, spacing: 7) {
                    ForEach(quickPrompts, id: \.self) { prompt in
                      Button {
                        suggestedPrompt = prompt
                        typing = true
                      } label: {
                        HStack(spacing: 6) {
                          Image(systemName: "arrow.up.right.circle.fill")
                            .font(.caption).foregroundStyle(Color.ink)
                          Text(prompt).font(.caption).foregroundStyle(.primary)
                        }
                        .padding(.horizontal, 11).padding(.vertical, 7)
                        .background(Color.canvas, in: Capsule())
                      }.buttonStyle(.plain)
                    }
                  }
                }
              }
            }

            ForEach(entries) { entry in
              switch entry.content {
              case .work(let work):
                WorkMessageRow(work: work)
              case .reply(let reply):
                if reply.batchId != nil {
                  let attached = (reply.materialIds ?? []).compactMap { id in studio.media.first { $0.id == id } }
                  if attached.count > 1 && attached.allSatisfy({ [.photo, .screenshot, .video].contains($0.kind) }) {
                    bundleMessage(entry, items: attached, note: nil)
                  } else {
                    ForEach(attached) { item in
                      message(entry, kind: item.kind, text: item.text, item: item)
                    }
                  }
                }
                if let text = reply.userText, !text.isEmpty {
                  Text(text).padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
                    .padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
                }
                AssistantReplyRow(reply: reply, makeVideo: makeVideo)
              case .bundle(let items, let note):
                bundleMessage(entry, items: items, note: note)
              case .pending(let upload):
                let count = upload.attachments?.count ?? 0
                message(entry, kind: upload.kind, text: upload.text == "" ? "已选 \(count) 份素材" : upload.text, upload: upload)
              case .material(let item):
                message(entry, kind: item.kind, text: item.text, item: item)
              }
            }

            if studio.thinking {
              AssistantBubble(title: "拾帧助手") {
                HStack(spacing: 8) {
                  ProgressView().controlSize(.small).tint(Color.ink)
                  Text("正在看你的消息和素材…").font(.subheadline).foregroundStyle(.secondary)
                }
              }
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

            if !studio.ideas.isEmpty {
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
              SparkBubble(deck: deck, project: project)
            }

            Color.clear.frame(height: 1).id("latest")
          }.padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 12)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(.bottom, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onTapGesture { typing = false }
        .onChange(of: entries.last?.id) { _, _ in
          withAnimation { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: studio.thinking) { _, thinking in
          if thinking { withAnimation { reader.scrollTo("latest", anchor: .bottom) } }
        }
        .onChange(of: typing) { _, focused in
          if focused { reader.scrollTo("latest", anchor: .bottom) }
        }
        // Focus changes before the keyboard has reduced the visible message area.
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { old, new in
          if typing && new < old { reader.scrollTo("latest", anchor: .bottom) }
        }
        .refreshable { await studio.refresh(); await studio.drain() }
        // Swipe left on the messages to open the works list, like pushing a page.
        .simultaneousGesture(
          DragGesture(minimumDistance: 24).onEnded { v in
            if Conversation.isWorksSwipe(v.translation) { openWorks() }
          })
      }
      MessageComposer(project: project, typing: $typing, suggestedDraft: $suggestedPrompt)
    }

    .background(Color.canvas)
    // Leaving the chat (opening a work, swiping to works) must not bring the keyboard back on return.
    .onDisappear { typing = false }
    .sheet(item: $detail) { MaterialDetail(item: $0) }
  }

  static func isWorksSwipe(_ t: CGSize) -> Bool {
    t.width < -80 && abs(t.height) < abs(t.width) / 2
  }

  private func bundleMessage(_ entry: ConversationEntry, items: [Material], note: Material?) -> some View {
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
      HStack(spacing: 7) {
        Button("用这组素材做视频") {
          makeVideo(allIds)
        }
        Text(entry.time, format: .dateTime.hour().minute())
        Image(systemName: "checkmark").accessibilityLabel("已同步")
      }.font(.caption).foregroundStyle(.secondary)
    }.padding(.leading, 48).frame(maxWidth: .infinity, alignment: .trailing)
  }

  private func message(_ entry: ConversationEntry, kind: MaterialKind, text: String?,
    upload: Upload? = nil, item: Material? = nil) -> some View {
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
          Label("语音消息", systemImage: "waveform").padding(14).background(.white, in: Capsule())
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
        } else {
          if let item {
            Button("用它制作视频") {
              makeVideo([item.id])
            }
          }
          Text(entry.time, format: .dateTime.month().day().hour().minute())
          Image(systemName: "checkmark").accessibilityLabel("已同步")
        }
      }.font(.caption).foregroundStyle(.secondary)
    }.padding(.leading, 54).frame(maxWidth: .infinity, alignment: .trailing)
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

private struct AssistantBubble<Content: View>: View {
  let title: String
  @ViewBuilder var content: () -> Content

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      AssistantAvatar()
      VStack(alignment: .leading, spacing: 5) {
        Text(title).font(.caption2.weight(.medium)).foregroundStyle(.secondary).padding(.leading, 2)
        content()
          .padding(.horizontal, 14).padding(.vertical, 12)
          .background(.white, in: RoundedRectangle(cornerRadius: 16))
          .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
      }
    }
    .padding(.trailing, 32)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct AssistantReplyRow: View {
  @Environment(Studio.self) private var studio
  let reply: ProjectReply
  let makeVideo: ([String]) -> Void

  var body: some View {
    AssistantBubble(title: "拾帧助手") {
      VStack(alignment: .leading, spacing: 10) {
        AssistantText(reply.text).font(.subheadline).lineSpacing(4)
        if reply.workId == nil, let ids = reply.materialIds, !ids.isEmpty {
          HStack(spacing: 8) {
            Button {
              studio.activeSheet = .materials
            } label: {
              Label("查看已整理素材", systemImage: "square.stack")
                .font(.caption.weight(.medium))
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Color.canvas, in: Capsule())
            }.buttonStyle(.plain)

            Button {
              makeVideo(ids)
            } label: {
              Label("做成视频", systemImage: "film")
                .font(.caption.weight(.medium)).foregroundStyle(Color.ink)
                .padding(.horizontal, 10).padding(.vertical, 6)
                .background(Color.wash, in: Capsule())
            }.buttonStyle(.plain)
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
    .background(.white, in: RoundedRectangle(cornerRadius: 16))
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
        .font(.headline).foregroundStyle(.white)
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
        Color.black.opacity(0.06)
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
  let project: String
  @State private var idea: (String, String)
  @State private var editing = false

  init(deck: Inspiration, project: String) {
    self.deck = deck
    self.project = project
    _idea = State(initialValue: deck.draw())
  }

  var body: some View {
    HStack(alignment: .top, spacing: 9) {
      AssistantAvatar()
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text("没想好聊什么？试试这个灵感").font(.caption.weight(.medium))
            .foregroundStyle(Color.ink)
          Spacer()
          Button {
            withAnimation(.easeInOut(duration: 0.2)) { idea = deck.draw(after: idea) }
          } label: {
            Label("换一个", systemImage: "shuffle").font(.caption)
              .foregroundStyle(Color.ink)
          }
        }
        VStack(alignment: .leading, spacing: 4) {
          Text(idea.0).font(.headline)
          Text(idea.1).font(.subheadline).lineSpacing(3).foregroundStyle(.secondary)
        }.id(idea.0).transition(.opacity)
        Button("用这个想法聊聊") {
          editing = true
        }.font(.caption.bold()).foregroundStyle(.white).padding(.horizontal, 14)
          .padding(.vertical, 8).background(Color.ink, in: Capsule())
      }
      .padding(16)
      .background(.white, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
    }
    .padding(.trailing, 24)
    .frame(maxWidth: .infinity, alignment: .leading)
    .sheet(isPresented: $editing) {
      SparkDraft(project: project, draft: idea.0 + "。" + idea.1)
        .presentationDetents([.medium, .large])
    }
  }
}

private struct SparkDraft: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let project: String
  @State var draft: String
  @State var ids: [String] = []

  @State private var selection = ComposerSelection()
  @State private var submitting = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ComposerInput(text: $draft, files: $selection.files, placeholder: "写下你的想法",
            sendLabel: "制作视频", selectedCount: ids.count, requiresText: true,
            canSubmit: studio.online && studio.busy == nil && studio.planningJob?.active != true,
            sending: submitting
          ) { Task { await submit() } }
          .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        } footer: {
          Text("可以说说比例、配音和配乐偏好，也可以交给助手决定。")
        }
        FilmMaterials(project: project, ids: $ids).disabled(submitting)
      }.navigationTitle("制作视频").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() }.disabled(submitting) } }
    }
    .interactiveDismissDisabled(submitting)
  }

  private func submit() async {
    guard let api = studio.api, !submitting else { return }
    submitting = true
    defer { submitting = false }
    do {
      let uploaded = try await ComposerFiles.upload(selection.files, project: project, api: api)
      let brief = FilmBrief(brief: draft, materialIds: ids + uploaded)
      if await studio.run("/api/projects/\(project)/brief", payload: brief, label: "正在提交…") != nil {
        dismiss()
      }
    } catch { studio.report(error) }
  }
}
