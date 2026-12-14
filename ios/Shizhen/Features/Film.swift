import SwiftUI

struct LiveRequest: Encodable {
  let message: String
  let materialIds: [String]
  let workId: String?
  let batchId: String
  let interrupt: Bool
}

struct FilmBrief: Encodable {
  var conversationId: String?
  let brief: String
  let materialIds: [String]
}

struct FilmMessage: Encodable {
  var batchId, projectId: String?
  var shot: Int?
  let message: String
  let versionN: Int?
  let at: Double?
  let materialIds: [String]
}

struct FilmMaterials: View {
  @Environment(Studio.self) private var studio
  let project: String
  @Binding var ids: [String]

  var body: some View {
    let items = studio.materials.filter { $0.projectId == project }
    if !items.isEmpty {
      Section {
        DisclosureGroup("添加素材 · 已选 \(ids.count) 份") {
          ForEach(items) { item in
            Button {
              if let i = ids.firstIndex(of: item.id) { ids.remove(at: i) }
              else { ids.append(item.id) }
            } label: {
              HStack {
                if [.photo, .screenshot].contains(item.kind) {
                  RemoteImage(fit: true, path: "/api/materials/" + item.id + "/file").frame(width: 42, height: 42).clipped()
                } else {
                  Image(systemName: item.kind.icon)
                }
                VStack(alignment: .leading) {
                  Text(item.attachmentName).lineLimit(2)
                  if (item.text?.count ?? 0) > 60 { Text("已截取").font(.caption) }
                  Text(item.capturedAt.prefix(16)).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if let i = ids.firstIndex(of: item.id) { Text(String(i + 1)).bold() }
              }
            }.buttonStyle(.borderless)
          }
        }
      }
    }
  }
}

struct VideoTask: View {
  @Environment(Studio.self) private var studio
  let work: Work
  let job: Job
  @State private var confirm = false
  @State private var cancelling = false
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job.active {
        let question = job.log.last { $0.hasPrefix("等你回复：") }
        if let question, !cancelling { AssistantText(question).foregroundStyle(Color.ink) }
        HStack(spacing: 6) {
          Text(cancelling ? "正在取消…" : question != nil ? "等你回复" : job.status == "queued" ? "排队中"
            : "制作中" + (job.stage.map { " · " + $0.label } ?? "")).font(.subheadline.bold())
          if let raw = job.createdAt, let start = try? Date(raw, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true)) {
            TimelineView(.periodic(from: .now, by: 1)) { context in
              Text("· 已用 " + clock(context.date.timeIntervalSince(start)))
                .monospacedDigit().font(.subheadline).foregroundStyle(.secondary)
            }
          }
          Spacer(minLength: 0)
          if job.canCancel {
            Button("取消", role: .destructive) { confirm = true }.buttonStyle(.plain).font(.subheadline).foregroundStyle(.secondary).frame(minWidth: 44, minHeight: 44)
              .disabled(!studio.online || cancelling)
              .confirmationDialog("取消本次制作？", isPresented: $confirm, titleVisibility: .visible) {
                Button("取消并删除未完成的版本", role: .destructive) {
                  Task {
                    cancelling = true
                    defer { cancelling = false }
                    do {
                      let _: Job? = try await studio.api?.post("/api/jobs/" + job.id + "/cancel", [String: String]())
                    } catch { studio.report(error) }
                    await studio.refresh()
                  }
                }
                Button("继续制作", role: .cancel) {}
              } message: { Text("已完成的版本、素材和批注都会保留。") }
          }
        }
        if let stage = job.stage {
          ProgressView(value: Double(stage.step), total: Double(stage.total)).tint(.ink)
        }
        if job.status == "running", let path = job.previewPath {
          RemoteImage(path: path).frame(height: 150).clipShape(RoundedRectangle(cornerRadius: 12))
        }
        if job.videoAction == "film" {
          ForEach(studio.queue.items.filter { $0.jobId == job.id && $0.nextDraft != true }) { item in
            QueuedAttachments(upload: item)
            Text(studio.queue.status(item)).font(.caption)
            if item.failure != nil { FailedUpload(item: item) }
          }
        }
      } else if let outcome = job.outcome {
        Text(outcome + (job.finishedLabel.map { " · " + $0 } ?? ""))
          .foregroundStyle(job.status == "failed" ? .red : .secondary)
        Button("重新制作") { Task { await studio.retryFilm(work) } }
          .buttonStyle(Secondary()).disabled(!studio.online)
      }
    }
  }
}
