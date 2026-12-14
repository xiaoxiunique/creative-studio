import AVKit
import SwiftUI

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
    ForEach(studio.films) { work in
      // 打开它所在的对话，滚到作品卡；切换对话时 StudioTabs 会收掉这一页。
      WorkRow(work: work) {
        studio.openConversation(work.conversationId ?? work.id, focus: work.id)
      }
    }
  }
}

struct WorkRow: View {
  @Environment(Studio.self) var studio
  let work: Work
  let open: () -> Void
  var body: some View {
    let job = studio.job(work.id)
    Button(action: open) {
      HStack(spacing: 13) {
        if job?.status == "running", let path = job?.previewPath {
          RemoteImage(fit: true, path: path)
            .frame(width: 56, height: 74).clipShape(RoundedRectangle(cornerRadius: 10))
        } else if let v = work.currentVersion {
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
            .foregroundStyle(job?.status == "failed" ? Color.red : Color.secondary).lineLimit(2)
          if let stage = job?.stage, job?.active == true {
            ProgressView(value: Double(stage.step), total: Double(stage.total)).tint(.ink)
          }
        }
        Spacer(minLength: 4)
        if let job, job.outcome != nil {
          Button("重新制作") { Task { await studio.retryFilm(work) } }
            .font(.caption.bold()).buttonStyle(.borderless).disabled(!studio.online)
        } else {
          Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
        }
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
  let startVersion: Int?
  let start: Double?
  init(id: String, version: Int? = nil, start: Double? = nil) {
    self.id = id
    startVersion = version
    _selected = State(initialValue: version)
    self.start = start
  }
  private var drafts: [Upload] { studio.queue.items.filter { $0.workId == id && $0.nextDraft == true } }
  @State private var discardDraft: Upload?

  var body: some View {
    Group {
      if let work = studio.works.first(where: { $0.id == id }) {
        if selected == nil, let job = studio.job(id), job.active, job.videoAction == "film" {
          ScrollView {
            VStack(alignment: .leading, spacing: 16) {
              VideoTask(work: work, job: job).id(job.id).card()
              DisclosureGroup("创作要求") { Text(work.script) }.card()
            }.padding()
          }
        } else if let v = work.versions.first(where: { $0.n == selected }) ?? work.current {
          Review(work: work, version: v, selected: $selected, start: startVersion == v.n ? start : nil)
            .id(v.n)
            .onChange(of: work.currentVersion) { _, _ in selected = nil }
        } else {
          ScrollView {
            VStack(alignment: .leading, spacing: 16) {
              Text(work.script).card()
              if let job = studio.job(id) { VideoTask(work: work, job: job) }
            }.padding()
          }.safeAreaInset(edge: .bottom) {
            ResultBar {
              Button("继续制作") { retry = true }.buttonStyle(ResultControl(primary: true))
                .disabled(!studio.online || studio.job(id)?.active == true)
            }
          }.sheet(isPresented: $retry) {
            ResponseSheet(work: work, version: nil, at: nil, isNote: false, text: work.script)
          }
        }
      } else {
        ContentUnavailableView {
          Label("尚未同步到这条作品", systemImage: "film")
        } description: {
          Text("请检查 Mac 连接，或确认作品是否已被删除。")
        } actions: {
          ReconnectButton().buttonStyle(Secondary())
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
        if !drafts.isEmpty {
          Menu("草稿") {
            ForEach(drafts) { item in
              Section(String((item.text ?? "").prefix(20))) {
                Button("继续草稿") { draft = item }.disabled(studio.job(id)?.active == true)
                Button("丢弃草稿", role: .destructive) { discardDraft = item }
              }
            }
          }
        }
        Button("作品对话") { backToConversation() }
        Menu {
          NavigationLink("创作记录") { CreationRecord(workID: id) }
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
          .disabled(!studio.online || studio.job(id)?.active == true || !studio.works.contains { $0.id == id })
      }
      .confirmationDialog("丢弃这条未发送的草稿？",
        isPresented: Binding(get: { discardDraft != nil }, set: { if !$0 { discardDraft = nil } }),
        titleVisibility: .visible, presenting: discardDraft) { item in
        Button("丢弃草稿", role: .destructive) {
          do { try studio.queue.remove(item) } catch { studio.report(error) }
        }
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

  private func backToConversation() {
    studio.activeSheet = nil
    let conversation = studio.works.first { $0.id == id }?.conversationId ?? id
    studio.openConversation(conversation, popToRoot: true, focus: id)
  }
}
private struct ReviewSheet: Identifiable {
  enum Kind { case note, revise, compare, assets, splice, details }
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
  @State private var aspect: CGFloat = 9 / 16
  @State private var switching = false
  @State private var action: ReviewSheet?
  @State private var showingNotes = false
  @State private var previewIndex: Int?
  @State private var publishing = false
  var active: Int { version.edit.index(at: min(position, version.edit.duration)) ?? 0 }
  var current: Bool { work.currentVersion == version.n }
  var parent: Version? { work.versions.first { $0.n == version.parent } }
  var processing: Bool { switching || studio.job(work.id)?.active == true || studio.busy != nil }
  var videoPath: String { work.path("versions/\(version.n)/video") }

  private var notes: [Comment] {
    work.comments.filter { $0.versionN == version.n }.sorted { $0.atSec < $1.atSec }
  }

  private var chapters: some View {
    ScrollViewReader { reader in
      ScrollView {
        LazyVStack(spacing: 6) {
          ForEach(Array(version.edit.segments.enumerated()), id: \.element.id) { index, shot in
            chapter(index, shot: shot).id(index)
          }
        }.padding(.vertical, 4)
      }
      .onChange(of: active, initial: true) { _, index in
        reader.scrollTo(index, anchor: .center)
      }
    }
  }

  private func chapter(_ index: Int, shot: Segment) -> some View {
    let highlighted = index == active
    let unchecked = version.uncheckedSegmentIds?.contains(shot.id)
      ?? (parent != nil && version.materialIds != nil && version.frameChecked != true)
    return HStack(spacing: 0) {
      Button { jump(version.edit.offsets[index]) } label: {
        HStack(spacing: 12) {
          Text(String(format: "%02d", index + 1)).font(.subheadline.monospacedDigit().bold())
            .foregroundStyle(highlighted ? Color.onInk : Color.ink)
            .frame(width: 36, height: 36).background(highlighted ? Color.ink : Color.wash, in: Circle())
          VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
              Text(clock(version.edit.offsets[index])).monospacedDigit()
              if unchecked {
                Text("待核对").foregroundStyle(.orange)
              } else if version.changedSegmentIds.contains(shot.id) {
                Text("有变化").bold()
              }
            }.font(.caption).foregroundStyle(.secondary)
            Text(shot.reviewSummary).lineLimit(2).font(.callout).multilineTextAlignment(.leading)
          }
          Spacer(minLength: 0)
        }.padding(.leading, 12).padding(.vertical, 10).contentShape(Rectangle())
      }.accessibilityLabel("第 \(index + 1) 段，\(shot.reviewSummary)")
        .accessibilityAddTraits(highlighted ? .isSelected : [])
      Button {
        if !highlighted { jump(version.edit.offsets[index]) }
        open(.details)
      } label: {
        Image(systemName: "info.circle").foregroundStyle(.secondary)
          .frame(width: 44, height: 52).contentShape(Rectangle())
      }.accessibilityLabel("第 \(index + 1) 段详情")
    }
    .buttonStyle(.plain)
    .background(Color.card, in: RoundedRectangle(cornerRadius: 16))
    .overlay(RoundedRectangle(cornerRadius: 16).stroke(highlighted ? Color.ink : .hairline))
    .padding(.horizontal, 1)
  }

  private func playSegment() {
    if previewIndex != nil {
      player?.pause()
      endPreview()
      return
    }
    guard let player, version.edit.segments.indices.contains(active) else { return }
    let index = active
    let interval = version.edit.previewRange(index)
    jump(interval.lowerBound)
    previewIndex = index
    player.currentItem?.forwardPlaybackEndTime = CMTime(seconds: interval.upperBound, preferredTimescale: 1000)
    player.play()
  }

  private func endPreview() {
    player?.currentItem?.forwardPlaybackEndTime = .invalid
    previewIndex = nil
  }
  func jump(_ t: Double) {
    player?.pause()
    endPreview()
    position = t
    player?.seek(
      to: CMTime(seconds: t, preferredTimescale: 1000), toleranceBefore: .zero,
      toleranceAfter: .zero)
  }
  func open(_ type: ReviewSheet.Kind, note: String = "") {
    player?.pause()
    endPreview()
    action = ReviewSheet(kind: type, index: active, time: position, instruction: note)
  }
  private var heading: some View {
    HStack {
      VStack(alignment: .leading, spacing: 4) {
        Text(work.title).font(.headline).lineLimit(2)
        if !version.changeSummary.isEmpty {
          Text(version.changeSummary).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
        }
      }
      Spacer(minLength: 6)
      Menu {
        Button("作品资产 · v\(version.n)", systemImage: "folder") { open(.assets) }
        if let parent {
          Button("对比 v\(parent.n) 和 v\(version.n)", systemImage: "rectangle.split.2x1") { open(.compare) }
        }
        if current, version.shotBased == true, version.edit.segments.count > 1,
          work.versions.contains(where: { $0.n != version.n && $0.shotBased == true }) {
          Button("挑段拼版", systemImage: "rectangle.split.3x1") { open(.splice) }
            .disabled(processing || !studio.online)
        }
        Section("切换版本") {
          ForEach(work.versions.reversed()) { item in
            Button {
              selected = item.n
            } label: {
              Text("v\(item.n) · \(item.by.label) \(item.n == work.currentVersion ? "（当前）" : "")")
              if item.n == version.n { Image(systemName: "checkmark") }
            }
          }
        }
      } label: {
        HStack(spacing: 5) {
          Text("v\(version.n)").monospacedDigit()
          Image(systemName: "chevron.down").font(.caption.bold())
        }.font(.subheadline.bold()).padding(.horizontal, 14).frame(minHeight: 44)
          .background(Color.wash, in: Capsule()).contentShape(Rectangle())
      }.accessibilityLabel("版本 v\(version.n) 和作品资产")
    }
  }

  private var footer: some View {
    ResultBar {
      if current {
        Button("添加批注") { open(.note) }
        if version.canPublish {
          Button(work.preparedVersion == version.n ? "发布包" : "准备发布") {
            player?.pause()
            endPreview()
            publishing = true
          }
        }
        Button(version.edit.segments.isEmpty ? "继续创作" : "改第 \(active + 1) 段") { open(.revise) }
          .buttonStyle(ResultControl(primary: true))
      } else {
        Button("回到当前版") { selected = nil }
        Button(switching ? "正在切换…" : "用这一版") {
          switching = true
          Task {
            defer { switching = false }
            do {
              let _: Work? = try await studio.api?.post(work.path("current"), ["versionN": version.n])
              await studio.refresh()
            } catch { studio.report(error) }
          }
        }.buttonStyle(ResultControl(primary: true)).disabled(processing || !studio.online)
      }
    }.disabled(current && (!studio.online || processing))
  }

  private var comments: some View {
    ScrollView {
      if notes.isEmpty {
        Text("还没有批注。停在要标记的画面，点下方「添加批注」。")
          .font(.subheadline).foregroundStyle(.secondary).padding()
      }
      ForEach(notes) { comment in
        HStack {
          Button { jump(comment.atSec) } label: {
            HStack {
              Text(clock(comment.atSec)).font(.footnote.monospacedDigit().bold())
              Text(comment.text).multilineTextAlignment(.leading)
            }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
          }
          if current {
            Button("按这条改") {
              jump(comment.atSec)
              open(.revise, note: comment.text)
            }.buttonStyle(Secondary()).fixedSize().disabled(processing || !studio.online)
          }
        }.font(.subheadline).card()
      }
    }
  }

  private var navigator: some View {
    HStack(spacing: 10) {
      Picker("审片内容", selection: $showingNotes) {
        Text("分段 \(version.edit.segments.count)").tag(false)
        Text("批注 \(notes.count)").tag(true)
      }.pickerStyle(.segmented)
      Button(action: playSegment) {
        Label(previewIndex == nil ? "播本段" : "暂停", systemImage: previewIndex == nil ? "play.fill" : "pause.fill")
          .frame(minWidth: 66)
      }.buttonStyle(Secondary()).disabled(player == nil || version.edit.segments.isEmpty)
    }
  }

  var body: some View {
    GeometryReader { space in
      VStack(spacing: 10) {
        heading
        if current, let job = studio.job(work.id), job.status != "done" {
          VideoTask(work: work, job: job).id(job.id)
        }
        if let player {
          Color.black.aspectRatio(aspect, contentMode: .fit)
            .overlay { VideoPlayer(player: player) }
            .clipShape(RoundedRectangle(cornerRadius: 18))
            .frame(maxWidth: .infinity, maxHeight: space.size.height * 0.50)
            .layoutPriority(1)
            .onReceive(player.publisher(for: \.currentItem?.presentationSize)) { size in
              if let size, size.width > 0, size.height > 0 { aspect = size.width / size.height }
            }
            .onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime,
              object: player.currentItem)) { _ in
              if let index = previewIndex { jump(version.edit.offsets[index]) }
            }
        }
        if !studio.online { Text("电脑离线 · 连接后可修改").font(.footnote).foregroundStyle(.secondary) }
        navigator
        if showingNotes { comments } else { chapters }
      }.padding(.horizontal, 16).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }
    .safeAreaInset(edge: .bottom, spacing: 0) { footer }
      .task {
        if player == nil {
          player = studio.api?.video(videoPath)
          if let start {
            jump(start)
          } else if let index = version.changedIndex {
            jump(version.edit.offsets[index])
          }
        }
        while !Task.isCancelled {
          if let time = player?.currentTime().seconds, time.isFinite, action == nil {
            if let index = previewIndex, !version.edit.previewRange(index).contains(time) {
              if player?.timeControlStatus == .paused { jump(version.edit.offsets[index]) }
            } else { position = time }
          }
          try? await Task.sleep(for: .milliseconds(170))
        }
      }.onDisappear {
        player?.pause()
        endPreview()
      }
      .sheet(item: $action) { sheet in
        switch sheet.kind {
        case .note, .revise:
          ResponseSheet(work: work, version: version, at: sheet.time,
            isNote: sheet.kind == .note, text: sheet.instruction)
        case .details:
          if version.edit.segments.indices.contains(sheet.index) {
            let shot = version.edit.segments[sheet.index]
            NavigationStack {
              ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                  SpokenLine(shot: shot, previous: parent?.edit.segments)
                  if !shot.caption.isEmpty && shot.caption != shot.subtitle && shot.caption != shot.narration {
                    Text("字幕：\(shot.caption)")
                  }
                  if let original = shot.original { OriginalLink(clip: original).buttonStyle(Secondary()) }
                  Text(version.pickedFrom?.enumerated().first(where: { $0.offset == sheet.index })
                    .map { "来自 v\($0.element)" } ?? shot.by.label).font(.caption).foregroundStyle(.secondary)
                }.frame(maxWidth: .infinity, alignment: .leading).padding()
              }
              .navigationTitle("第 \(sheet.index + 1) 段").navigationBarTitleDisplayMode(.inline)
              .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { action = nil } } }
            }.presentationDetents([.medium, .large])
          }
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

extension Edit {
  func previewRange(_ index: Int) -> Range<Double> {
    let start = offsets[index]
    return start..<(index + 1 < segments.count ? offsets[index + 1] : duration)
  }
}

extension Segment {
  var reviewSummary: String {
    if speechPending == true { return "正在转写…" }
    if let speech, !speech.isEmpty { return speech }
    if !caption.isEmpty { return "字幕 · " + caption }
    return speech == nil ? "暂无转写，点播本段核对" : "未识别到语音"
  }
}

struct ResponseSheet: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  let version: Version?
  let at: Double?
  let isNote: Bool
  @State var text: String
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
        if let version, let at, let index = version.edit.index(at: at), isNote || includeFrame {
          HStack(spacing: 12) {
            let frame = version.edit.referenceFrame(at: at)
            RemoteImage(fit: true, path: work.path("versions/\(version.n)/frames/\(frame)"))
              .frame(width: 54, height: 82).clipShape(RoundedRectangle(cornerRadius: 8))
              .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 8) {
              Text("v\(version.n) · 第 \(index + 1) 段 · \(clock(at))")
                .font(.subheadline.bold()).monospacedDigit()
              Text(version.edit.segments[index].reviewSummary).font(.callout).lineLimit(3)
            }
          }
        }
        Section {
          ComposerInput(text: $text, files: $selection.files,
            placeholder: isNote ? "写下批注" : "说说想怎么做…",
            sendLabel: isNote ? "保存批注" : "发送并制作", formAction: true,
            selectedCount: ids.count + draftCount, requiresText: isNote,
            canSubmit: studio.online && studio.busy == nil, sending: saving
          ) { Task { await submit() } }
          .listRowBackground(Color.clear).listRowInsets(EdgeInsets())
        } footer: {
          if isNote && !selection.files.isEmpty {
            Text("批注只保存文字，附件将另存到项目素材。")
          } else if !isNote { Text("发送后在 Mac 上制作，保留已有版本。") }
        }
        if !isNote {
          if let at {
            Toggle("引用当前画面 · " + clock(at), isOn: $includeFrame)
              .tint(Color.control).disabled(saving)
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
      .navigationTitle(isNote ? "添加批注" : at != nil && includeFrame ? "修改本段" : "继续创作")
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
      var selected = ids
      if var draft, draft.uploadedIds == nil {
        draft.existingIds = ids
        do {
          selected = try await draft.receipts { child in
            try await api.send(child, directory: studio.queue.directory)
          }
        } catch { failure = error.localizedDescription; return }
      }
      let shot = includeFrame ? at.flatMap { version?.edit.index(at: $0) }.map { $0 + 1 } : nil
      let payload = FilmMessage(shot: shot, message: text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "请参考补充素材" : text,
        versionN: version?.n, at: includeFrame ? at : nil, materialIds: selected + uploaded)
      let job = await studio.run(work.path("chat"), payload: payload, label: "正在提交…")
      if let reason = Self.submissionFailure(for: job, studioError: studio.error) {
        failure = reason
        return
      }
      if let draft {
        do { try studio.queue.remove(draft) } catch { studio.report(error) }
      }
      dismiss()
    }
  }

  nonisolated static func submissionFailure(for job: Job?, studioError: String?) -> String? {
    guard let job, job.status != "failed" else {
      return job?.error ?? studioError ?? "还未提交，请稍后重试。"
    }
    return nil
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
  @State private var playing = false
  @State private var started = false
  var body: some View {
    NavigationStack {
      VStack {
        HStack {
          HStack(spacing: 4) {
            Text("v\(before.n) · 原版")
            Label("已静音", systemImage: "speaker.slash.fill")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
          Spacer()
          Text("v\(after.n) · 新版")
        }
        GeometryReader { geo in
          let x = geo.size.width * split
          ZStack(alignment: .leading) {
            PlayerLayer(player: b)
            PlayerLayer(player: a).mask(alignment: .leading) { Rectangle().frame(width: x) }
            Rectangle().fill(.white).frame(width: 2)
              .shadow(color: .black.opacity(0.35), radius: 2)
              .position(x: x, y: geo.size.height / 2)
            Image(systemName: "arrow.left.and.right.circle.fill")
              .font(.title)
              .foregroundStyle(.black, .white)
              .shadow(color: .black.opacity(0.3), radius: 3, y: 1)
              .position(x: x, y: geo.size.height / 2)
          }.contentShape(Rectangle()).gesture(
            DragGesture(minimumDistance: 0).onChanged {
              split = max(0.04, min(0.96, $0.location.x / geo.size.width))
            })
        }.background(.black).clipShape(RoundedRectangle(cornerRadius: 16))
        Text(after.note).font(.footnote).foregroundStyle(.secondary)
      }.padding().navigationTitle("对比改动").navigationBarTitleDisplayMode(.inline)
        .safeAreaInset(edge: .bottom) {
          ResultBar {
            if started {
              Button("重播") { seek(play: true) }
            }
            Button(playing ? "暂停" : started ? "继续播放" : "同步播放") { togglePlayback() }
              .buttonStyle(ResultControl(primary: true))
          }
        }
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
    }.onAppear {
      a = api.video(work.path("versions/\(before.n)/video"))
      b = api.video(work.path("versions/\(after.n)/video"))
      a?.isMuted = true
      seek(play: false)
    }.onReceive(NotificationCenter.default.publisher(for: .AVPlayerItemDidPlayToEndTime)) { note in
      guard let item = note.object as? AVPlayerItem, item === b?.currentItem else { return }
      pause()
      started = false
    }.onDisappear {
      pause()
    }
  }
  private func togglePlayback() {
    if playing {
      pause()
    } else if started {
      a?.play()
      b?.play()
      playing = true
    } else {
      seek(play: true)
    }
  }
  private func pause() {
    a?.pause()
    b?.pause()
    playing = false
  }
  func seek(play: Bool) {
    let i = after.changedIndex ?? 0
    for (player, edit) in [(a, before.edit), (b, after.edit)] {
      guard !edit.segments.isEmpty else {
        if play { player?.seek(to: .zero); player?.play() }
        continue
      }
      let n = min(i, edit.segments.count - 1)
      let t = play ? edit.offsets[n] : edit.midpoint(n)
      player?.seek(
        to: CMTime(seconds: t, preferredTimescale: 600), toleranceBefore: .zero,
        toleranceAfter: .zero)
      if play { player?.play() }
    }
    playing = play
    started = play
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
