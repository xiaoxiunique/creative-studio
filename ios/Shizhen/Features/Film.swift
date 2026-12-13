import SwiftUI

struct LiveRequest: Encodable {
  let message: String
  let materialIds: [String]
  let workId: String?
  let batchId: String
  let interrupt: Bool
}

struct FilmBrief: Encodable {
  let brief: String
  let materialIds: [String]
}

struct FilmMessage: Encodable {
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
                  Text(item.text ?? item.filename ?? item.kind.label).lineLimit(2)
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
  @State private var attachments: [String] = []
  @State private var files: [Take] = []
  @State private var camera = false

  private func send(interrupt: Bool, draft: Bool = false) {
    let text = message, pending = files, ids = attachments
    files = []
    message = ""
    attachments = []
    Task {
      do {
        try await studio.queue.enqueueMessage(project: work.projectId, text: text, files: pending, ids: ids,
          workId: work.id, jobId: job.id, interrupt: interrupt, nextDraft: draft)
        ComposerFiles.discard(pending)
        if !draft { await studio.drain() }
      } catch { studio.report(error) }
    }
  }
  @State private var message = ""

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job.active {
        if !cancelling && job.label.hasPrefix("等你回复：") {
          AssistantText(job.label).font(.headline).foregroundStyle(Color.ink)
        } else {
          ProgressView { AssistantText(cancelling ? "正在取消…" : studio.status(work)) }
        }
        if job.videoAction == "film" {
          if let line = job.log.last(where: { $0.hasPrefix("preview:") }) {
              RemoteImage(fit: true, path: work.path("previews/" + line.dropFirst(8))).frame(height: 168).clipped()
                .clipShape(RoundedRectangle(cornerRadius: 12))
          }
          ForEach(Array(job.log.enumerated().suffix(6)), id: \.offset) { _, line in
            if line != job.label && !line.hasPrefix("preview:") {
              AssistantText(line).font(.footnote).foregroundStyle(.secondary)
            }
          }
          if job.canInterject == true {
            FilmMaterials(project: work.projectId, ids: $attachments)
            Text("发送后，助手最晚在本轮结束时查看。打断会停止制作，未交付的样片会丢弃。")
              .font(.caption).foregroundStyle(.secondary)
            ComposerInput(text: $message, files: $files, placeholder: "回复或补充要求",
              sendLabel: studio.online ? "发送" : "保存到待发", selectedCount: attachments.count,
              cameraPresented: $camera,
              interrupt: studio.online && !job.label.hasPrefix("等你回复：") ? { send(interrupt: true) } : nil
            ) { send(interrupt: false) }
          }
          ForEach(studio.queue.items.filter { $0.jobId == job.id && $0.nextDraft != true }) { item in
            QueuedAttachments(upload: item)
            Text(studio.queue.status(item)).font(.caption)
            if item.failure != nil { FailedUpload(item: item) }
          }
        }
        if job.videoAction != nil {
          Text("可以离开此页，Mac 会继续制作。").font(.footnote).foregroundStyle(.secondary)
        }
        if job.canCancel {
          Button("取消制作", role: .destructive) { confirm = true }.buttonStyle(.bordered).controlSize(.large)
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
      } else if job.status == "failed" {
        Text(studio.status(work)).foregroundStyle(.red)
      } else if job.status == "cancelled" {
        Text("已取消制作，未新增版本。").foregroundStyle(.secondary)
      }
    }
    .onChange(of: job.canInterject) { _, value in
      if value != true { saveDraft() }
    }
    // Presenting the full-screen camera is not leaving the conversation.
    .onDisappear { if !camera { saveDraft() } }
  }

  private func saveDraft() {
    if !message.isEmpty || !attachments.isEmpty || !files.isEmpty {
      send(interrupt: false, draft: true)
    }
  }
}
