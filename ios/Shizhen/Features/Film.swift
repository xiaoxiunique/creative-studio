import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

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

  private func send(interrupt: Bool, draft: Bool = false) {
    do {
      try studio.queue.enqueueMessage(project: work.projectId, text: message, files: files, ids: attachments,
        workId: work.id, jobId: job.id, interrupt: interrupt, nextDraft: draft)
      for file in files { try? FileManager.default.removeItem(at: file.url) }
      files = []
      message = ""
      attachments = []
      if !draft { Task { await studio.drain() } }
    } catch { studio.report(error) }
  }
  @State private var message = ""
  @State private var sending = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job.active {
        if !cancelling && job.label.hasPrefix("等你回复：") {
          AssistantText(job.label).font(.headline).foregroundStyle(Color.ember)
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
            FilmMaterials(project: work.projectId, ids: $attachments).disabled(sending)
            LiveAttachments(files: $files, busy: $sending)
            if !files.isEmpty {
              Button("移除新选的 \(files.count) 份附件") {
                for file in files { try? FileManager.default.removeItem(at: file.url) }
                files = []
              }
            }
            Text("发送后，助手最晚在本轮结束时查看。打断会停止制作，未交付的样片会丢弃。")
              .font(.caption).foregroundStyle(.secondary)
            TextField("回复或补充要求", text: $message, axis: .vertical).textFieldStyle(.roundedBorder).disabled(sending)
            HStack {
              Button(studio.online ? "发送" : "保存到待发") { send(interrupt: false) }
                .buttonStyle(.borderedProminent).tint(Color.ember)
              if studio.online && !job.label.hasPrefix("等你回复：") {
                Button("打断并发送") { send(interrupt: true) }
              }
            }.buttonStyle(.bordered).controlSize(.large).disabled(sending || message.utf16.count > 2000 ||
              (files.isEmpty && attachments.isEmpty && message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
          }
          ForEach(studio.queue.items.filter { $0.jobId == job.id && $0.nextDraft != true }) { item in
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
    .onDisappear { saveDraft() }
  }

  private func saveDraft() {
    if !message.isEmpty || !attachments.isEmpty || !files.isEmpty {
      send(interrupt: false, draft: true)
    }
  }
}

struct LiveAttachments: View {
  @Environment(Studio.self) private var studio
  @Binding var files: [Take]
  @Binding var busy: Bool
  @State private var choosing = false
  @State private var photos: [PhotosPickerItem] = []

  static func kind(_ url: URL) -> MaterialKind {
    guard let type = UTType(filenameExtension: url.pathExtension) else { return .note }
    if type.conforms(to: .audio) { return .voice }
    if type.conforms(to: .movie) { return .video }
    return type.conforms(to: .image) ? .photo : .note
  }

  var body: some View {
    HStack {
      PhotosPicker(selection: $photos, matching: .any(of: [.images, .videos])) {
        Label("照片或视频", systemImage: "photo")
      }
      Button { choosing = true } label: { Label("语音或文件", systemImage: "paperclip") }
      if busy { ProgressView() }
    }
    .buttonStyle(.borderless).font(.footnote).disabled(busy)
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
      busy = true
      Task {
        defer { busy = false }
        do {
          for url in try result.get() {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            files.append(Take(kind: Self.kind(url), url: try MediaFile.copy(url).url))
          }
        } catch { studio.report(error) }
      }
    }
    .onChange(of: photos) { _, items in
      guard !items.isEmpty else { return }
      busy = true
      Task {
        defer { busy = false; photos = [] }
        do {
          for item in items {
            guard let file = try await item.loadTransferable(type: MediaFile.self)
            else { throw StudioError.message("无法读取所选照片或视频") }
            files.append(Take(kind: Self.kind(file.url), url: file.url))
          }
        } catch { studio.report(error) }
      }
    }
  }
}
