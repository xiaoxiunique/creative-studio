import AVKit
import SwiftUI

struct WorksSheet: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          WorksView(close: { dismiss() })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 18).padding(.vertical, 14)
      }
      .background(Color.canvas)
      .refreshable {
        await studio.refresh()
        await studio.drain()
      }
      .navigationTitle("作品")
      .navigationBarTitleDisplayMode(.inline)
      .navigationDestination(for: String.self) { id in WorkDetail(id: id) }
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
      }
    }.tint(.primary)
  }
}

/// The works list pushed from the chat by swiping left; swipe back returns.
struct WorksPage: View {
  @Environment(Studio.self) private var studio
  var close: () -> Void

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        WorksView(close: close)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 18).padding(.vertical, 14)
    }
    .background(Color.canvas)
    .refreshable {
      await studio.refresh()
      await studio.drain()
    }
    .navigationTitle("作品")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
  }
}

struct WorksView: View {
  @Environment(Studio.self) private var studio
  var close: (() -> Void)? = nil
  var body: some View {
    if studio.films.isEmpty {
      ContentUnavailableView(
        "从一句话到第一条视频", systemImage: "film", description: Text("回到对话发送想法，或从素材中找选题。"))
      Button("去对话") {
        if let close { close() } else { studio.activeSheet = nil }
      }.buttonStyle(Primary())
    }
    ForEach(studio.films) { work in WorkRow(work: work) }
  }
}

struct WorkRow: View {
  @Environment(Studio.self) var studio
  let work: Work
  var body: some View {
    NavigationLink(value: work.id) {
      HStack(spacing: 13) {
        if let v = work.currentVersion {
          RemoteImage(path: work.path("versions/\(v)/cover"))
            .frame(width: 56, height: 74).clipShape(RoundedRectangle(cornerRadius: 10))
        } else {
          Image(systemName: work.current == nil ? "text.quote" : "play.fill")
            .font(.title3).foregroundStyle(Color.ink).frame(width: 56, height: 70).background(
              Color.wash, in: RoundedRectangle(cornerRadius: 12))
        }
        VStack(alignment: .leading, spacing: 6) {
          Text(work.title).font(.headline).lineLimit(2)
          Text(studio.status(work)).font(.subheadline)
            .foregroundStyle(studio.job(work.id)?.status == "failed" ? Color.red : Color.secondary).lineLimit(2)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
      }.card()
    }.buttonStyle(.plain)
  }
}

struct WorkDetail: View {
  @Environment(Studio.self) private var studio
  let id: String
  @State private var selected: Int?
  @Environment(\.dismiss) private var dismiss
  @State private var deleting = false
  @State private var retry = false
  @State private var draft: Upload?
  let start: Double?
  init(id: String, version: Int? = nil, start: Double? = nil) {
    self.id = id
    _selected = State(initialValue: version)
    self.start = start
  }
  var body: some View {
    ScrollView {
      if let work = studio.works.first(where: { $0.id == id }) {
        ForEach(studio.queue.items.filter { $0.workId == id && $0.nextDraft == true }) { item in
          HStack {
            Button("继续下一轮草稿 · " + String((item.text ?? "").prefix(16))) { draft = item }
              .disabled(studio.job(id)?.active == true)
            Button("丢弃", role: .destructive) {
              do { try studio.queue.remove(item) } catch { studio.report(error) }
            }
          }.padding()
        }
        if selected == nil, let job = studio.job(id), job.active, job.videoAction == "film" {
          VStack(alignment: .leading, spacing: 16) {
            Text(work.script).card()
            VideoTask(work: work, job: job).id(job.id).card()
          }.padding()
        } else if let v = work.versions.first(where: { $0.n == selected }) ?? work.current {
          Review(work: work, version: v, selected: $selected, start: selected == v.n ? start : nil)
            .id(v.n)
            .onChange(of: work.currentVersion) { _, _ in selected = nil }
        } else {
          VStack {
            Text(work.script)
            if let job = studio.job(id) { VideoTask(work: work, job: job) }
            Button("继续制作") { retry = true }.buttonStyle(Primary())
          }.padding().sheet(isPresented: $retry) {
            ResponseSheet(work: work, version: nil, at: nil, isNote: false, text: work.script)
          }
        }
      }
    }.background(Color.canvas).toolbar(.visible, for: .navigationBar)
      .navigationTitle("作品").navigationBarTitleDisplayMode(.inline)
      .sheet(item: $draft) { item in
        if let work = studio.works.first(where: { $0.id == id }) {
          ResponseSheet(work: work, version: work.current, at: nil, isNote: false, text: item.text ?? "", draft: item)
        }
      }
      .toolbar {
        NavigationLink("对话") { ConversationView(workID: id) }
        NavigationLink("创作记录") { CreationRecord(workID: id) }
        Menu {
          if studio.projects.first(where: { $0.id == studio.works.first(where: { $0.id == id })?.projectId })?.inspiration != nil {
            Menu("转入项目") {
              ForEach(studio.projects.filter { $0.inspiration == nil }) { p in
                Button(p.name) {
                  Task {
                    do {
                      guard let api = studio.api else { throw StudioError.offline }
                      let _: Work = try await api.post("/api/works/" + id + "/move", ["projectId": p.id])
                      await studio.refresh()
                      dismiss()
                      studio.choose(p.id)
                    } catch { studio.report(error) }
                  }
                }
              }
            }
          }
          Button("删除作品", role: .destructive) { deleting = true }
        } label: { Label("管理作品", systemImage: "ellipsis") }
          .disabled(!studio.online || studio.job(id)?.active == true)
      }
      .confirmationDialog("删除所有版本、对话和本地发布记录？素材会保留。", isPresented: $deleting, titleVisibility: .visible) {
        Button("删除作品", role: .destructive) {
          Task {
            do {
              try await studio.api?.delete("/api/works/" + id)
              await studio.refresh()
              dismiss()
            } catch { studio.report(error) }
          }
        }
      }
  }
}
private struct ConversationView: View {
  @Environment(Studio.self) private var studio
  let workID: String
  @State private var conversation: WorkConversation?
  @State private var issue: String?

  var body: some View {
    Group {
      if let issue {
        ContentUnavailableView {
          Label("未能读取对话", systemImage: "bubble.left.and.exclamationmark.bubble.right")
        } description: { Text(issue) } actions: {
          Button("重试") { Task { await load() } }
        }
      } else if let conversation {
        if conversation.brief == nil && conversation.turns.isEmpty {
          ContentUnavailableView("这条作品还没有对话", systemImage: "bubble.left.and.bubble.right")
        } else {
          List {
            if let brief = conversation.brief {
              Section("最初的想法") { Text(brief) }
            }
            ForEach(conversation.turns) { turn in
              Section(turn.versionN.map { "审片 · v\($0)" } ?? "创作") {
                VStack(alignment: .leading, spacing: 6) {
                  if let question = turn.question, !question.isEmpty {
                    AssistantText(question).foregroundStyle(.secondary)
                  }
                  if let shot = turn.shot {
                    Text("第 \(shot) 段" + (turn.at.map { " · " + clock($0) } ?? ""))
                      .font(.caption).foregroundStyle(.secondary)
                  } else if let mentions = turn.mentions {
                    ForEach(mentions.indices, id: \.self) { i in
                      Text("@" + mentions[i].name).font(.caption).foregroundStyle(.secondary)
                        .accessibilityHint(mentions[i].detail ?? "")
                    }
                  }
                  if !turn.message.isEmpty { Text(turn.message) }
                }
                if !turn.reply.isEmpty {
                  Label { AssistantText(turn.reply) } icon: { Image(systemName: "sparkles") }
                }
              }
            }
          }.textSelection(.enabled).refreshable { await load() }
        }
      } else {
        ProgressView("正在读取对话…")
      }
    }
    .navigationTitle("创作对话").navigationBarTitleDisplayMode(.inline)
    .task { await load() }
  }

  private func load() async {
    issue = nil
    do {
      guard let api = studio.api else { throw StudioError.offline }
      conversation = try await api.get("/api/works/\(workID)/conversation")
    } catch { issue = error.localizedDescription }
  }
}

private struct ReviewSheet: Identifiable {
  enum Kind { case note, revise, compare, assets, splice }
  let id = UUID()
  let kind: Kind
  let index: Int
  let time: Double
  let instruction: String
}
private struct Review: View {
  @Environment(Studio.self) var studio
  let work: Work
  let version: Version
  @Binding var selected: Int?
  let start: Double?
  @State private var player: AVPlayer?
  @State private var position = 0.0
  @State private var action: ReviewSheet?
  @State private var referenceFrame: Int?
  @State private var publishing = false
  var active: Int { version.edit.index(at: min(position, version.edit.duration)) ?? 0 }
  var current: Bool { work.currentVersion == version.n }
  var parent: Version? { work.versions.first { $0.n == version.parent } }
  var processing: Bool { studio.job(work.id)?.active == true || studio.busy != nil }
  var videoPath: String { work.path("versions/\(version.n)/video") }

  func jump(_ t: Double) {
    player?.pause()
    position = t
    player?.seek(
      to: CMTime(seconds: t, preferredTimescale: 1000), toleranceBefore: .zero,
      toleranceAfter: .zero)
  }
  func open(_ type: ReviewSheet.Kind, note: String = "") {
    player?.pause()
    action = ReviewSheet(kind: type, index: active, time: position, instruction: note)
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Text(work.title).font(.headline).lineLimit(2)
        Spacer()
        Button { open(.assets) } label: {
          Label("资产", systemImage: "folder").font(.subheadline).fixedSize()
            .frame(minHeight: 44).accessibilityLabel("作品资产")
        }
        Menu {
          ForEach(work.versions.reversed()) { v in
            Button("v\(v.n) · \(v.by.label) \(v.n == work.currentVersion ? "（当前）" : "")") {
              selected = v.n
            }
          }
        } label: {
          Label("v\(version.n)", systemImage: "clock.arrow.circlepath").fixedSize()
        }
      }
      if !version.changeSummary.isEmpty {
        Label(version.changeSummary, systemImage: "eye").font(.footnote).foregroundStyle(Color.ink)
      }
      if current, let job = studio.job(work.id), job.status != "done" {
        VideoTask(work: work, job: job).id(job.id)
      }
      if let player {
        VideoPlayer(player: player).frame(height: 280).frame(maxWidth: .infinity)
          .background(.black).clipShape(RoundedRectangle(cornerRadius: 16))
      }
      GeometryReader { geo in
        HStack(spacing: 4) {
          ForEach(Array(version.edit.segments.enumerated()), id: \.element.id) { i, segment in
            Button {
              jump(version.edit.offsets[i])
            } label: {
              Capsule().fill(i == active ? Color.ink : Color.primary.opacity(0.15))
                .frame(height: 7)
                .overlay {
                  if version.changedSegmentIds.contains(segment.id) {
                    Capsule().stroke(Color.ink, lineWidth: 1.5).padding(-2)
                  }
                }
                .frame(height: 44).contentShape(Rectangle())
            }.frame(
              width: max(
                1,
                (geo.size.width - CGFloat(version.edit.segments.count - 1) * 4) * segment.duration
                  / max(version.edit.duration, 0.001))
            )
            .accessibilityLabel("第 \(i+1) 段")
          }
        }
      }.frame(height: 44)
      if version.edit.segments.indices.contains(active) {
        let shot = version.edit.segments[active]
        VStack(alignment: .leading, spacing: 7) {
          HStack {
            Text("第 \(active+1) 段 · \(clock(position))").font(.subheadline.bold())
            Spacer()
            Text(version.pickedFrom?.enumerated().first(where: { $0.offset == active }).map { "来自 v\($0.element)" } ?? shot.by.label).lineLimit(1).font(.caption).foregroundStyle(.secondary)
          }
          if let parent {
            if version.uncheckedSegmentIds?.contains(shot.id) ?? (version.materialIds != nil && version.frameChecked != true) {
              Label("本段无法核实，请回看", systemImage: "eye").foregroundStyle(.orange)
            } else if version.changedSegmentIds.contains(shot.id) {
              Text("本段有变化 · 对比 v\(parent.n)").font(.caption).changeBadge()
            }
          }
          SpokenLine(shot: shot, previous: parent?.edit.segments)
          if (shot.original == nil || !shot.caption.isEmpty), shot.caption != shot.narration, shot.caption != shot.subtitle {
            Text(shot.caption.isEmpty ? "无字幕" : shot.caption).lineLimit(4)
          }
          if let original = shot.original { OriginalLink(clip: original) { player?.pause() } }
          if current {
              if let frame = referenceFrame {
                FrameReference(work: work, version: version, frame: frame) { referenceFrame = nil }
              } else {
                Button {
                  player?.pause()
                  if let time = player?.currentTime().seconds, time.isFinite { position = time }
                  referenceFrame = version.edit.referenceFrame(at: position)
                } label: {
                  Label("引用当前画面", systemImage: "photo.badge.plus")
                }.font(.subheadline).buttonStyle(.bordered).controlSize(.large)
                .disabled(processing || !studio.online || player == nil)
              }
            HStack {
              Button("添加批注") { open(.note) }.buttonStyle(.bordered)
              Spacer()
              Button("继续创作") { open(.revise) }.buttonStyle(.borderedProminent).tint(Color.control)
            }.controlSize(.large).disabled(!studio.online || processing)
          }
        }.card()
      }
      if !studio.online && studio.job(work.id)?.active != true {
        Text(studio.status(work)).font(.callout).foregroundStyle(.secondary)
      }
      if let parent {
        Button { open(.compare) } label: {
          Text("对比 v\(parent.n) 和 v\(version.n)").frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
        }
      }
      if current {
        if version.shotBased == true, version.edit.segments.count > 1,
          work.versions.contains(where: { $0.n != version.n && $0.shotBased == true }) {
          Button { open(.splice) } label: {
            Label("挑段拼版", systemImage: "rectangle.split.3x1").frame(maxWidth: .infinity)
          }.buttonStyle(.bordered).controlSize(.large).disabled(processing || !studio.online)
        }
        if version.canPublish {
          Button(work.preparedVersion == version.n ? "查看发布包" : "准备发布") {
            player?.pause()
            publishing = true
          }
            .buttonStyle(Primary()).disabled(processing || !studio.online)
        }
      } else {
        Button("用这一版") {
          Task {
            do {
              let _: Work? = try await studio.api?.post(
                work.path("current"), ["versionN": version.n])
              await studio.refresh()
            } catch { studio.report(error) }
          }
        }.buttonStyle(Primary()).disabled(processing || !studio.online)
      }
      ForEach(work.comments.filter { $0.versionN == version.n }) { c in
        HStack {
          Button {
            jump(c.atSec)
          } label: {
            Text(clock(c.atSec)).monospacedDigit().foregroundStyle(Color.ink)
            Text(c.text).multilineTextAlignment(.leading)
          }
          Spacer()
          if current {
            Button("按这条改") {
              jump(c.atSec)
              referenceFrame = nil
              open(.revise, note: c.text)
            }.fixedSize().disabled(processing || !studio.online)
          }
        }.font(.subheadline).card()
      }
    }.padding(.horizontal, 16).padding(.bottom, 24)
      .task {
        player = studio.api?.video(videoPath)
        if let start {
          jump(start)
        } else if let i = version.changedIndex {
          jump(version.edit.offsets[i])
        }
        while !Task.isCancelled {
          if let time = player?.currentTime().seconds, time.isFinite, action == nil {
            position = time
          }
          try? await Task.sleep(for: .milliseconds(170))
        }
      }.onDisappear { player?.pause() }
      .sheet(item: $action) { sheet in
        switch sheet.kind {
        case .note, .revise:
          ResponseSheet(work: work, version: version, at: sheet.time,
            isNote: sheet.kind == .note, text: sheet.instruction,
            frame: sheet.kind == .note ? nil : referenceFrame)
        case .compare:
          if let parent, let api = studio.api {
            Compare(work: work, before: parent, after: version, api: api)
          }
        case .splice: SpliceView(work: work, base: version)
        case .assets: WorkAssets(work: work, version: version.n, jump: jump)
        }
      }
      .navigationDestination(isPresented: $publishing) { PublishView(work: work) }
  }
}

private struct FrameReference: View {
  let work: Work
  let version: Version
  let frame: Int
  let remove: () -> Void

  var body: some View {
    let seconds = Double(frame) / 30
    let index = version.edit.index(at: seconds + 0.001) ?? 0
    HStack(spacing: 12) {
      RemoteImage(path: work.path("versions/\(version.n)/frames/\(frame)"))
        .id(frame).frame(width: 45, height: 80).clipShape(RoundedRectangle(cornerRadius: 6))
      VStack(alignment: .leading, spacing: 4) {
        Text("参考第 \(index + 1) 镜 · \(seconds, specifier: "%.2f") 秒").font(.subheadline.bold())
        Text("发送时可附上这帧画面").font(.caption).foregroundStyle(.secondary)
      }
      Spacer()
      Button("移除", action: remove).buttonStyle(.borderless).font(.subheadline)
    }
  }
}

private struct ResponseSheet: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  let version: Version?
  let at: Double?
  let isNote: Bool
  @State var text: String
  var frame: Int? = nil
  var draft: Upload? = nil
  @State private var ids: [String] = []
  @State private var includeFrame = true
  @State private var saving = false
  @State private var failure = ""
  @State private var selection = ComposerSelection()

  private var draftCount: Int {
    draft?.uploadedIds == nil ? draft?.attachments?.count ?? 0 : 0
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          ComposerInput(text: $text, files: $selection.files,
            placeholder: isNote ? "写下批注" : "说说想怎么做…",
            sendLabel: isNote ? "保存批注" : "发送并制作",
            selectedCount: ids.count + draftCount, requiresText: isNote,
            canSubmit: studio.online && studio.busy == nil, sending: saving
          ) { Task { await submit() } }
          .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        } header: {
          if isNote, let at { Text("批注位置 · " + clock(at)) }
        } footer: {
          if isNote && !selection.files.isEmpty {
            Text("批注只保存文字，附件将另存到项目素材。")
          } else if !isNote { Text("发送后在 Mac 上制作，保留已有版本。") }
        }
        if !isNote {
          if let at {
            Toggle("引用画面 · " + clock(frame.map { Double($0) / 30 } ?? at), isOn: $includeFrame)
              .disabled(saving)
          }
          FilmMaterials(project: work.projectId, ids: $ids).disabled(saving)
        }
        if let draft, draftCount > 0 {
          QueuedAttachments(upload: draft)
          Text("发送时一并上传 \(draftCount) 份草稿附件")
        }
        if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
      }
      .task { if let draft { ids = draft.uploadedIds ?? draft.existingIds ?? [] } }
      .navigationTitle(isNote ? "添加批注" : "继续创作")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(saving) } }
    }
    .interactiveDismissDisabled(saving)
  }

  private func submit() async {
    guard let api = studio.api, !saving else { return }
    saving = true
    failure = ""
    defer { saving = false }
    let uploaded: [String]
    do {
      uploaded = try await ComposerFiles.upload(selection.files, project: work.projectId, api: api)
    } catch { failure = error.localizedDescription; return }
    if isNote, let version, let at {
      do {
        let _: Comment = try await api.post(work.path("comments"), Feedback(versionN: version.n, atSec: at, text: text))
        await studio.refresh()
        dismiss()
      } catch { failure = error.localizedDescription }
    } else {
      let position = frame.map { Double($0) / 30 } ?? at
      var selected = ids
      if var draft, draft.uploadedIds == nil {
        draft.existingIds = ids
        do {
          selected = try await draft.receipts { child in
            try await api.send(child, directory: studio.queue.directory)
          }
        } catch { failure = error.localizedDescription; return }
      }
      let payload = FilmMessage(message: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "请参考补充素材" : text,
        versionN: version?.n, at: includeFrame ? position : nil, materialIds: selected + uploaded)
      if await studio.run(work.path("chat"), payload: payload, label: "正在提交…") != nil {
        if let draft {
          do { try studio.queue.remove(draft) } catch { studio.report(error) }
        }
        dismiss()
      }
    }
  }
}

private struct Compare: View {
  @Environment(\.dismiss) var dismiss
  let work: Work
  let before, after: Version
  let api: APIClient
  @State private var a: AVPlayer?
  @State private var b: AVPlayer?
  @State private var split = 0.5
  var body: some View {
    NavigationStack {
      VStack {
        HStack {
          Text("v\(before.n) · 原版")
          Spacer()
          Text("v\(after.n) · 新版")
        }
        GeometryReader { geo in
          let x = geo.size.width * split
          ZStack(alignment: .leading) {
            PlayerLayer(player: b)
            PlayerLayer(player: a).mask(alignment: .leading) { Rectangle().frame(width: x) }
            Rectangle().fill(.white).frame(width: 2).offset(x: x)
            Image(systemName: "arrow.left.and.right.circle.fill").font(.title).foregroundStyle(
              .primary, .white
            ).offset(x: x - 15)
          }.contentShape(Rectangle()).gesture(
            DragGesture(minimumDistance: 0).onChanged {
              split = max(0.04, min(0.96, $0.location.x / geo.size.width))
            })
        }.background(.black).clipShape(RoundedRectangle(cornerRadius: 16))
        Text(after.note).font(.footnote).foregroundStyle(.secondary)
        Button("同步播放") { seek(play: true) }.buttonStyle(Primary())
      }.padding().navigationTitle("对比改动").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("完成") { dismiss() } }
    }.onAppear {
      a = api.video(work.path("versions/\(before.n)/video"))
      b = api.video(work.path("versions/\(after.n)/video"))
      a?.isMuted = true
      seek(play: false)
    }.onDisappear {
      a?.pause()
      b?.pause()
    }
  }
  func seek(play: Bool) {
    let i = after.changedIndex ?? 0
    for (player, edit) in [(a, before.edit), (b, after.edit)] {
      let n = min(i, edit.segments.count - 1)
      let t = play ? edit.offsets[n] : edit.midpoint(n)
      player?.seek(
        to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero,
        toleranceAfter: .zero)
      if play { player?.play() }
    }
  }
}
private struct PlayerLayer: UIViewRepresentable {
  var player: AVPlayer?
  final class Canvas: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
  }
  func makeUIView(context: Context) -> Canvas { Canvas() }
  func updateUIView(_ uiView: Canvas, context: Context) {
    (uiView.layer as? AVPlayerLayer)?.player = player
  }
}

private struct SpokenLine: View {
  let shot: Segment
  let previous: [Segment]?

  var body: some View {
    let old = shot.match(in: previous ?? [])
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text("成片转写").font(.caption.bold())
        if shot.speechPending != true, previous != nil, old?.speech == nil || shot.speech == nil {
          Text("无法与上一版逐句对照").font(.caption).foregroundStyle(.secondary)
        }
      }
      if let before = old?.speech, let after = shot.speech, before != after {
        Text(before.isEmpty ? "未识别到语音" : before).strikethrough().foregroundStyle(.secondary)
      }
      Text(shot.speechPending == true ? "转写中…" : shot.speech.map { $0.isEmpty ? "未识别到语音" : $0 } ?? "暂无转写，请听原片")
      if shot.narration != nil || shot.subtitle != nil {
        Text("助手标注 · 请听原片核对").font(.caption.bold()).foregroundStyle(.secondary)
        if let line = shot.narration, !line.isEmpty { Text(AttributedString("旁白：") + shot.marked(line)) }
        if let line = shot.subtitle, !line.isEmpty { Text(AttributedString("字幕：") + shot.marked(line)) }
      }
    }.font(.subheadline)
  }
}
