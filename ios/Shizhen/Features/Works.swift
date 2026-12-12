import AVKit
import SwiftUI

struct WorksView: View {
  @Environment(Studio.self) private var studio
  var body: some View {
    Text("作品").font(.largeTitle.bold())
    if studio.films.isEmpty {
      ContentUnavailableView(
        "从一句话到第一条视频", systemImage: "film", description: Text("在「随记」发送想法，或从手机素材中找选题。"))
      Button("去随记") { studio.tab = 0 }.buttonStyle(Primary())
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
        if let v = work.preparedVersion, v == work.currentVersion {
          RemoteImage(path: work.path("versions/\(v)/cover")).frame(width: 56, height: 74).clipShape(
            RoundedRectangle(cornerRadius: 10))
        } else {
          Image(systemName: work.current == nil ? "text.quote" : "play.fill")
            .font(.title3).foregroundStyle(Color.ember).frame(width: 56, height: 70).background(
              Color.ember.opacity(0.10), in: RoundedRectangle(cornerRadius: 12))
        }
        VStack(alignment: .leading, spacing: 6) {
          Text(work.title).font(.headline).lineLimit(2)
          Text(studio.status(work)).font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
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
  let start: Double?
  init(id: String, version: Int? = nil, start: Double? = nil) {
    self.id = id
    _selected = State(initialValue: version)
    self.start = start
  }
  var body: some View {
    ScrollView {
      if let work = studio.works.first(where: { $0.id == id }) {
        if selected == nil, let job = studio.job(id), job.active, job.videoAction == "motion" {
          MakingView(work: work, job: job).id(job.id)
        } else if let v = work.versions.first(where: { $0.n == selected }) ?? work.current {
          Review(work: work, version: v, selected: $selected, start: selected == v.n ? start : nil)
            .id(v.n)
            .onChange(of: work.currentVersion) { _, _ in selected = nil }
        } else {
          RecordView(work: work).padding()
        }
      }
    }.background(Color.canvas).toolbar(.visible, for: .navigationBar)
      .navigationTitle("作品").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        NavigationLink("对话") { ConversationView(workID: id) }
        NavigationLink("创作记录") { CreationRecord(workID: id) }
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
                  if let shot = turn.shot {
                    Text("第 \(shot) 段" + (turn.at.map { " · " + clock($0) } ?? ""))
                      .font(.caption).foregroundStyle(.secondary)
                  } else if let mentions = turn.mentions {
                    ForEach(mentions.indices, id: \.self) { i in
                      Text("@" + mentions[i].name).font(.caption).foregroundStyle(.secondary)
                        .accessibilityHint(mentions[i].detail ?? "")
                    }
                  }
                  Text(turn.message)
                }
                Label(turn.reply, systemImage: "sparkles")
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
  enum Kind { case note, revise, compare, publish, style, motion, assets }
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
      if let motion = version.motion {
        VStack(alignment: .leading, spacing: 4) {
          Text(motion.draft ? "视频草稿" : "正式版").font(.subheadline.bold())
          Text(motion.report.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary)
          if !motion.passed { Text("画面检查未通过，请修改对应镜头或重做全片。").foregroundStyle(.red) }
        }.card()
      }
      if current, let job = studio.job(work.id), job.status != "done" {
        VideoTask(work: work, job: job).id(job.id)
      }
      if current && version.motion == nil {
        Button { open(.style) } label: {
          HStack {
            Label("全片风格", systemImage: "paintpalette.fill").font(.subheadline.bold())
            Spacer()
            Text(version.edit.style?.name ?? "原始风格").font(.subheadline).foregroundStyle(.secondary)
            Image(systemName: "chevron.right").font(.caption).foregroundStyle(.secondary)
          }.padding(13).background(.white, in: RoundedRectangle(cornerRadius: 14))
        }.disabled(!studio.online || processing)
      }
      if let player {
        VideoPlayer(player: player).frame(height: 340).frame(maxWidth: .infinity)
          .background(.black).clipShape(RoundedRectangle(cornerRadius: 18))
      }
      GeometryReader { geo in
        HStack(spacing: 4) {
          ForEach(Array(version.edit.segments.enumerated()), id: \.element.id) { i, segment in
            Button {
              jump(version.edit.offsets[i])
            } label: {
              Capsule().fill(i == active ? Color.ember : Color.secondary.opacity(0.28)).frame(
                height: 7
              )
              .frame(height: 24).contentShape(Rectangle())
            }.frame(
              width: max(
                1,
                (geo.size.width - CGFloat(version.edit.segments.count - 1) * 4) * segment.duration
                  / max(version.edit.duration, 0.001))
            )
            .accessibilityLabel("第 \(i+1) 段")
          }
        }
      }.frame(height: 24)
      if version.edit.segments.indices.contains(active) {
        let shot = version.edit.segments[active]
        VStack(alignment: .leading, spacing: 9) {
          HStack {
            Text("第 \(active+1) 段 · \(clock(position))").font(.subheadline.bold())
            Spacer()
            Text(shot.by.label).lineLimit(1).font(.caption).foregroundStyle(.secondary)
          }
          if shot.original == nil || !shot.caption.isEmpty {
            Text(shot.caption.isEmpty ? "无字幕" : shot.caption).lineLimit(4)
          }
          if let original = shot.original { OriginalLink(clip: original) { player?.pause() } }
          if current {
            if version.motion != nil {
              if let frame = referenceFrame {
                FrameReference(work: work, version: version, frame: frame) { referenceFrame = nil }
              } else {
                Button {
                  player?.pause()
                  if let time = player?.currentTime().seconds, time.isFinite { position = time }
                  referenceFrame = version.edit.referenceFrame(at: position)
                } label: {
                  Label("引用当前画面", systemImage: "photo.badge.plus")
                }.font(.subheadline).disabled(processing || !studio.online || player == nil)
              }
            }
            HStack {
              Button("在这里批注") { open(.note) }.buttonStyle(.bordered)
              Spacer()
              if version.motion == nil || shot.original == nil {
                Button(version.motion == nil ? "重做这一段" : "只改这一镜") { open(.revise) }.buttonStyle(.borderedProminent).tint(.black)
              }
            }.disabled(!studio.online || processing)
            if version.motion != nil && shot.original != nil {
              Text("这是指定的原始素材。要替换它，请在「重做全片」里调整。").font(.footnote).foregroundStyle(.secondary)
            }
          }
        }.card()
      }
      if !studio.online && studio.job(work.id)?.active != true {
        Text(studio.status(work)).font(.callout).foregroundStyle(.secondary)
      }
      if let parent {
        Button("对比 v\(parent.n) 和 v\(version.n)") { open(.compare) }
          .frame(maxWidth: .infinity).padding(.vertical, 6)
      }
      if current {
        Button("重做全片") { open(.motion) }.buttonStyle(.bordered)
          .disabled(processing || !studio.online)
        if version.canFinalize {
          Button("确认定稿") {
            player?.pause()
            Task {
              await studio.run(work.path("motion-final"), payload: ["versionN": version.n], label: "正在提交定稿…")
            }
          }.buttonStyle(Primary()).disabled(processing || !studio.online)
        } else if version.canPublish {
          Button(work.preparedVersion == version.n ? "查看发布包" : "准备发布") { open(.publish) }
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
            Text(clock(c.atSec)).monospacedDigit().foregroundStyle(Color.ember)
            Text(c.text).multilineTextAlignment(.leading)
          }
          Spacer()
          if current {
            Button("按这条改") {
              jump(c.atSec)
              open(version.motion == nil || version.edit.segments[active].original == nil ? .revise : .motion, note: c.text)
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
          ResponseSheet(
            work: work, version: version, index: sheet.index, at: sheet.time,
            isNote: sheet.kind == .note, text: sheet.instruction, referenceFrame: $referenceFrame)
        case .compare:
          if let parent, let api = studio.api {
            Compare(work: work, before: parent, after: version, api: api)
          }
        case .style: StylePicker(work: work, version: version, index: sheet.index)
        case .motion: MotionSheet(work: work, suggestion: sheet.instruction)
        case .assets: WorkAssets(work: work, version: version.n, jump: jump)
        case .publish: PublishView(work: work)
        }
      }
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
        Text("仅用于单镜修改").font(.caption).foregroundStyle(.secondary)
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
  let version: Version
  let index: Int
  let at: Double
  let isNote: Bool
  private var single: Bool { !isNote && version.motion != nil }
  private var layered: Bool { version.motion?.separateCaptions == true }
  @State private var lockCaptions = true
  @State var text: String
  @Binding var referenceFrame: Int?
  private var suggestions: [String] {
    referenceFrame == nil
      ? ["突出主体", "减少画面元素", layered && lockCaptions ? "简化背景" : "放大字幕"]
      : ["参考配色", "参考构图", "参考留白"]
  }
  @State private var choice = Maker(agent: "claude")
  @State private var saving = false
  @State private var failure = ""
  var body: some View {
    NavigationStack {
      Form {
        Section("第 \(index + 1) \(single ? "镜" : "段") · \(clock(at))") {
          if single, let frame = referenceFrame {
            FrameReference(work: work, version: version, frame: frame) { referenceFrame = nil }
          }
          Text(version.edit.segments[index].caption).foregroundStyle(.secondary)
          if single {
            Text("保留时长、台词和声音，其他镜头不变。").font(.footnote).foregroundStyle(.secondary)
          }
          TextField(isNote ? "在这里说一句…" : single ? (referenceFrame == nil ? "比如：放大关键数字，淡化背景" : "比如：沿用参考图的配色和留白") : "想让它怎么改？", text: $text, axis: .vertical).lineLimit(3...6)
        }
        if single {
          if layered {
            Section {
              Toggle("锁定字幕样式", isOn: $lockCaptions)
            } footer: {
              Text(lockCaptions ? "沿用原来的字体、颜色、位置和动效。" : "可以调整这一镜的字幕样式，台词不变。")
            }
          } else {
            Text("旧版字幕已和画面合并，重做可能改变字幕样式。").font(.footnote).foregroundStyle(.secondary)
          }
          Section("交给 " + choice.label) {
            ForEach(suggestions, id: \.self) { line in
              Button(line) { text = line }
            }
            if text.utf16.count > 800 { Text("修改意见限 800 字").foregroundStyle(.red) }
          }
        } else if !isNote {
          Section {
            ForEach(["这里不像我", "太像广告了", "太长了", "换个画面"], id: \.self) { line in
              Button(line) { text = line }
            }
          }
          Section("只重做这一段") { AgentFields(choice: $choice) }
        }
        if !failure.isEmpty { Text(failure).foregroundStyle(.red) }
      }
      .navigationTitle(isNote ? "添加批注" : single ? "只改这一镜" : "局部重做").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button(isNote ? "保存" : "重做") { submit() }
            .disabled(
              saving || !studio.online || (single && text.utf16.count > 800)
                || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
      }
    }.onAppear { choice = studio.current?.settings.production ?? choice }
  }
  private func submit() {
    guard let api = studio.api else { return }
    saving = true
    if isNote {
      Task {
        do {
          let _: Comment = try await api.post(
            work.path("comments"), Feedback(versionN: version.n, atSec: at, text: text))
          await studio.refresh()
          dismiss()
        } catch {
          failure = error.localizedDescription
          saving = false
          studio.report(error)
        }
      }
    } else if single {
      struct ShotRequest: Encodable {
        let versionN: Int
        let segmentId, instruction: String
        let lockCaptions: Bool?
        let referenceFrame: Int?
      }
      let payload = ShotRequest(versionN: version.n, segmentId: version.edit.segments[index].id,
        instruction: text, lockCaptions: layered ? lockCaptions : nil, referenceFrame: referenceFrame)
      Task { await studio.run(work.path("motion-shot"), payload: payload, label: "正在重做这一镜…") }
      dismiss()
    } else {
      let payload = Revision(
        versionN: version.n, segmentIds: [version.edit.segments[index].id], instruction: text,
        agent: choice)
      Task {
        await studio.run(work.path("revise"), payload: payload, label: "重做中 · " + choice.label)
      }
      dismiss()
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

private struct StylePicker: View {
  private struct Request: Encodable {
    let versionN, index: Int
    let style: FilmStyle
    let instruction: String?
  }
  private struct Preview: Decodable {
    let style: FilmStyle
    let jpeg: Data
  }

  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  let version: Version
  @State var index: Int
  @State private var choices: [FilmStyle] = []
  @State private var selected: FilmStyle?
  @State private var frame: UIImage?
  @State private var instruction = ""
  @State private var loading = false
  @State private var problem = ""
  private var count: Int { version.edit.segments.count }
  private var custom: String { instruction.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 16) {
          Text("保留原声、文案和节奏，生成新版本。").font(.subheadline).foregroundStyle(.secondary)
          Group {
            if let frame {
              Image(uiImage: frame).resizable().scaledToFit()
            } else if loading {
              ProgressView("正在预览…")
            } else {
              Text("暂无预览").foregroundStyle(.secondary)
            }
          }.frame(width: 162, height: 288).background(.white, in: RoundedRectangle(cornerRadius: 15))
            .clipShape(RoundedRectangle(cornerRadius: 15))
          HStack(spacing: 30) {
            Button("上一段", systemImage: "chevron.left") { move(-1) }.disabled(index == 0)
            Text("第 \(index + 1) / \(count) 段").font(.subheadline).monospacedDigit()
            Button("下一段", systemImage: "chevron.right") { move(1) }.disabled(index + 1 >= count)
          }.labelStyle(.iconOnly).disabled(loading || selected == nil)
          HStack {
            ForEach(choices, id: \.layout) { style in
              Button {
                instruction = ""
                Task { await preview(style) }
              } label: {
                Text(style.name).font(.subheadline.bold()).lineLimit(1).minimumScaleFactor(0.75)
                  .frame(maxWidth: .infinity).padding(.vertical, 12)
                  .foregroundStyle(style == selected ? Color.white : .primary)
                  .background(style == selected ? Color.black : .white, in: Capsule())
              }
            }
          }.disabled(loading)
          VStack(spacing: 12) {
            TextField("比如：深蓝底，浅金字，电影感", text: $instruction, axis: .vertical).lineLimit(1...3)
            Button("用项目助手预览自定义风格") {
              if let selected { Task { await preview(selected, prompt: custom) } }
            }.font(.subheadline.bold()).disabled(custom.isEmpty || selected == nil || loading)
          }.card()
          if let selected, !choices.contains(selected) { Text("自定义 · " + selected.name).font(.footnote) }
          if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(.red) }
        }.padding(18)
      }.scrollDismissesKeyboard(.interactively).background(Color.canvas)
        .safeAreaInset(edge: .bottom) {
          Button("应用到全片 · \(count) 段") {
            guard let selected else { return }
            dismiss()
            Task {
              await studio.run(work.path("style"),
                payload: Request(versionN: version.n, index: index, style: selected, instruction: nil),
                label: "正在替换全片风格…")
            }
          }.buttonStyle(Primary()).padding(.horizontal, 18).padding(.vertical, 8).background(.regularMaterial)
            .disabled(frame == nil || !custom.isEmpty || selected == version.edit.style || !studio.online || studio.busy != nil)
        }
        .navigationTitle("全片风格").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } } }
        .task {
          guard let api = studio.api else { return }
          do {
            choices = try await api.get("/api/styles")
            if let first = choices.first(where: { $0 != version.edit.style }) {
              await preview(first)
            }
          } catch { problem = error.localizedDescription }
        }
    }
  }

  private func move(_ delta: Int) {
    guard let selected else { return }
    index += delta
    Task { await preview(selected) }
  }

  private func preview(_ style: FilmStyle, prompt: String? = nil) async {
    guard let api = studio.api, !loading else { return }
    selected = style
    loading = true
    frame = nil
    problem = ""
    defer { loading = false }
    do {
      let result: Preview = try await api.post(work.path("style-preview"),
        Request(versionN: version.n, index: index, style: style, instruction: prompt))
      selected = result.style
      frame = UIImage(data: result.jpeg)
      if custom == prompt { instruction = "" }
    } catch { problem = error.localizedDescription }
  }
}
