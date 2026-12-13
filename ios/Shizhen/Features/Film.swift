import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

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
  var filesOnly = false

  var body: some View {
    let items = studio.materials.filter { $0.projectId == project && (!filesOnly || $0.file != nil) }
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
          FilmMaterials(project: work.projectId, ids: $attachments, filesOnly: true).disabled(sending)
          LiveAttachments(project: work.projectId, ids: $attachments, busy: $sending)
          HStack {
            TextField("回复或补充要求", text: $message, axis: .vertical).textFieldStyle(.roundedBorder).disabled(sending)
            Button("发送") {
              guard let api = studio.api else { return }
              sending = true
              Task {
                defer { sending = false }
                do {
                  let _: [String: Bool] = try await api.post("/api/jobs/" + job.id + "/message", FilmMessage(message: message, versionN: nil, at: nil, materialIds: attachments))
                  message = ""
                  attachments = []
                  await studio.refresh()
                } catch { studio.report(error) }
              }
            }.disabled(sending || !studio.online || message.utf16.count > 2000 || (attachments.isEmpty && message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
          }
        }
        if job.videoAction != nil {
          Text("可以离开此页，Mac 会继续制作。").font(.footnote).foregroundStyle(.secondary)
        }
        if job.canCancel {
          Button("取消制作", role: .destructive) { confirm = true }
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
  }
}


struct LiveAttachments: View {
  @Environment(Studio.self) private var studio
  let project: String
  @Binding var ids: [String]
  @Binding var busy: Bool
  @State private var choosing = false
  @State private var photos: [PhotosPickerItem] = []

  static func kind(_ url: URL) -> MaterialKind {
    guard let type = UTType(filenameExtension: url.pathExtension) else { return .note }
    if type.conforms(to: .audio) { return .voice }
    if type.conforms(to: .movie) { return .video }
    return type.conforms(to: .image) ? .photo : .note
  }

  private func upload(_ file: URL) async throws {
    guard let api = studio.api else { throw StudioError.message("请先连接 Mac") }
    let item = Upload(id: UUID().uuidString, projectId: project, kind: Self.kind(file),
      capturedAt: Date().ISO8601Format(), file: file.lastPathComponent, workId: nil)
    guard let material = try await api.send(item, directory: file.deletingLastPathComponent()),
      material.projectId == project, material.clientId == item.id
    else { throw StudioError.message("未收到对应素材的回执") }
    ids.append(material.id)
    await studio.refresh()
  }

  var body: some View {
    HStack {
      PhotosPicker(selection: $photos, matching: .any(of: [.images, .videos])) {
        Label("照片或视频", systemImage: "photo")
      }
      Button { choosing = true } label: { Label("语音或文件", systemImage: "paperclip") }
      if busy { ProgressView() }
    }
    .buttonStyle(.borderless).font(.footnote).disabled(busy || !studio.online)
    .fileImporter(isPresented: $choosing, allowedContentTypes: [.data], allowsMultipleSelection: true) { result in
      busy = true
      Task {
        defer { busy = false }
        do {
          for url in try result.get() {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            try await upload(url)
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
            defer { try? FileManager.default.removeItem(at: file.url) }
            try await upload(file.url)
          }
        } catch { studio.report(error) }
      }
    }
  }
}
