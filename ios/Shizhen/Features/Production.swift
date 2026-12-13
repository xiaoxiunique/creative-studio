import SwiftUI

extension Studio {
  var planningJob: Job? { jobs.first { $0.projectId == projectId && $0.workId == nil } }
}

struct IdeaPicker: View {
  @Environment(Studio.self) private var studio
  @State private var result: String?

  var body: some View {
    ScrollView {
      VStack(spacing: 14) {
        ForEach(studio.ideas) { idea in
          VStack(alignment: .leading, spacing: 9) {
            Text(idea.title).bold()
            Text(idea.why).font(.subheadline).foregroundStyle(.secondary)
            Button("就做这条") {
              Task {
                let job = await studio.run(
                  "/api/topics/" + idea.id + "/work", payload: [String: String](), label: "正在提交…")
                if let id = job?.workId ?? job?.resultWorkId { result = id }
              }
            }.buttonStyle(Primary()).disabled(
              !studio.online || studio.busy != nil || studio.planningJob?.active == true)
          }.card()
        }
      }.padding()
    }.background(Color.canvas)
      .navigationTitle("推荐选题").navigationBarTitleDisplayMode(.inline)
      .toolbar(.visible, for: .navigationBar)
      .navigationDestination(item: $result) { WorkDetail(id: $0) }
  }
}

struct CreationRecord: View {
  @Environment(Studio.self) private var studio
  let workID: String
  @State private var showPack = false
  @State private var turns: [WorkConversation.Turn] = []
  @State private var selectedSource: Material?
  private var film: Work? { studio.works.first { $0.id == workID } }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        if let film {
          Text(film.title).font(.title2.bold())
          history(film)
          ForEach(turns) { turn in
            if let lines = turn.steps, !lines.isEmpty {
              DisclosureGroup(turn.message) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                  if line.hasPrefix("preview:") {
                    RemoteImage(fit: true, path: film.path("previews/" + line.dropFirst(8))).frame(height: 170).clipped()
                  } else { AssistantText(line).font(.footnote).frame(maxWidth: .infinity, alignment: .leading) }
                }
              }.card()
            }
          }
        }
      }.frame(maxWidth: .infinity, alignment: .leading).padding(18)
    }.background(Color.canvas)
      .task(id: workID) {
        if let film, let data: WorkConversation = try? await studio.api?.get(film.path("conversation")) {
          turns = data.turns
        }
      }
      .navigationTitle("创作记录").navigationBarTitleDisplayMode(.inline)
      .toolbar(.visible, for: .navigationBar)
      .sheet(isPresented: $showPack) { if let film { PublishView(work: film) } }
      .sheet(item: $selectedSource) { MaterialDetail(item: $0) }
  }

  @ViewBuilder private func motionReport(_ version: Version) -> some View {
    if let motion = version.motion {
      VStack(alignment: .leading, spacing: 8) {
        Text(motion.draft ? "草稿 · 画面检查" : "正式版 · 画面检查").font(.headline)
        if let concept = motion.concept { Text(concept) }
        if !motion.direction.isEmpty { Text("创作要求：" + motion.direction) }
        Text(motion.report.joined(separator: " · ")).font(.subheadline).foregroundStyle(.secondary)
      }.card()
    }
  }

  @ViewBuilder private func history(_ work: Work) -> some View {
    let topic = studio.topics.first { $0.id == work.topicId }
    let overlays = work.current?.edit.segments.flatMap { $0.overlays.map(\.materialId) } ?? []
    let refs = work.current?.materialIds ?? work.current?.motion?.images ?? work.materialIds ?? []
    let originals = work.current?.edit.segments.compactMap { $0.original?.materialId } ?? []
    let used = Set((topic?.materialIds ?? []) + refs + overlays + originals)
    let sources = studio.media.filter { used.contains($0.id) }
    if let topic, topic.title != work.title {
      VStack(alignment: .leading, spacing: 8) {
        Text("最初的想法").font(.headline)
        Text(topic.title).lineSpacing(4)
      }.card()
    }
    if !sources.isEmpty {
      Text("引用素材 · \(sources.count)").font(.headline)
      ScrollView(.horizontal, showsIndicators: false) {
        HStack(spacing: 10) {
          ForEach(sources) { m in
            Button {
              selectedSource = m
            } label: {
              VStack(alignment: .leading, spacing: 6) {
                if m.kind == .screenshot || m.kind == .photo {
                  RemoteImage(fit: true, path: "/api/materials/" + m.id + "/file")
                } else {
                  Text(m.text ?? m.kind.label).lineLimit(4).padding(10).frame(
                    maxWidth: .infinity, maxHeight: .infinity)
                }
              }.frame(width: 106, height: 124).background(.white).clipShape(
                RoundedRectangle(cornerRadius: 12))
            }.buttonStyle(.plain).accessibilityLabel(m.text ?? m.kind.label)
          }
        }
      }
    }
    VStack(alignment: .leading, spacing: 10) {
      Text("创作需求").font(.headline)
      Text(work.script).lineSpacing(4).textSelection(.enabled)

    }.card()
    if let version = work.current {
      motionReport(version)
      Text("分镜 v\(version.n) · 点片段看画面").font(.headline)
      VStack(spacing: 12) {
        ForEach(Array(version.edit.segments.enumerated()), id: \.element.id) { i, shot in
          let at = version.edit.offsets[i]
          if i != 0 { Divider() }
          NavigationLink {
            WorkDetail(id: work.id, version: version.n, start: at)
          } label: {
            HStack(alignment: .firstTextBaseline) {
              Text(clock(at)).monospacedDigit().foregroundStyle(Color.ember)
              VStack(alignment: .leading, spacing: 4) {
                Text(shot.original != nil && shot.original?.sentence == nil ? "片头原始素材" : shot.caption.isEmpty ? "无字幕" : shot.caption)
                if let motion = version.motion, motion.visuals.indices.contains(i) {
                  Text(motion.visuals[i]).font(.caption).foregroundStyle(.secondary)
                } else {
                  Text(shot.by.label + (shot.overlays.isEmpty ? "" : " · 叠加素材")).font(.caption)
                    .foregroundStyle(.secondary)
                }
              }
              Spacer()
              Image(systemName: "play.fill").font(.caption)
            }
          }.buttonStyle(.plain)
          if let original = shot.original { OriginalLink(clip: original) }
        }
      }.card()
      Text("修改记录").font(.headline)
      ForEach(work.versions.reversed()) { v in
        VStack(alignment: .leading, spacing: 12) {
          NavigationLink {
            WorkDetail(id: work.id, version: v.n)
          } label: {
            HStack {
              Text("v\(v.n) · " + v.note).bold()
              Spacer()
              Image(systemName: "chevron.right").font(.caption)
            }
          }
          Text(v.by.label).font(.footnote).foregroundStyle(.secondary)
          if let parent = work.versions.first(where: { $0.n == v.parent }) {
            ForEach(Array(v.edit.segments.enumerated()), id: \.element.id) { i, shot in
              if v.changedSegmentIds.contains(shot.id),
                let before = parent.edit.segments.first(where: { $0.id == shot.id }),
                before.caption != shot.caption
              {
                NavigationLink {
                  WorkDetail(id: work.id, version: v.n, start: v.edit.offsets[i])
                } label: {
                  VStack(alignment: .leading, spacing: 6) {
                    Text("第 \(i+1) 段 · 内容").font(.caption.bold()).foregroundStyle(Color.ember)
                    Text(before.caption.isEmpty ? "无字幕" : before.caption).strikethrough()
                      .foregroundStyle(.secondary)
                    Text(shot.caption.isEmpty ? "无字幕" : shot.caption)
                  }.font(.subheadline)
                }.buttonStyle(.plain)
              }
            }
          }
          ForEach(work.comments.filter { $0.versionN == v.n }) { c in
            NavigationLink("批注 \(clock(c.atSec)) · \(c.text)") {
              WorkDetail(id: work.id, version: v.n, start: c.atSec)
            }
          }
        }.card()
      }
      if work.preparedVersion == version.n {
        Button("查看 v\(version.n) 发布包") { showPack = true }.buttonStyle(Primary()).disabled(
          !studio.online)
      }
    }
  }
}
