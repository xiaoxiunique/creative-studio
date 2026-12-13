import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

// A form owns its temporary copies until it closes, even while presenting the camera.
@Observable final class ComposerSelection {
  var files: [Take] = []
  deinit { ComposerFiles.clear(&files) }
}

enum ComposerFiles {
  static let limit = 12

  static func kind(_ url: URL) -> MaterialKind {
    guard let type = UTType(filenameExtension: url.pathExtension) else { return .note }
    if type.conforms(to: .audio) { return .voice }
    if type.conforms(to: .movie) { return .video }
    return type.conforms(to: .image) ? .photo : .note
  }

  static func append(_ take: Take, to files: inout [Take]) {
    guard !files.contains(where: { $0.url == take.url }) else { return }
    guard files.count < limit else {
      try? FileManager.default.removeItem(at: take.url)
      return
    }
    files.append(take)
  }

  static func remove(_ take: Take, from files: inout [Take]) {
    guard let index = files.firstIndex(where: { $0.url == take.url }) else { return }
    files.remove(at: index)
    try? FileManager.default.removeItem(at: take.url)
  }

  static func clear(_ files: inout [Take]) {
    for file in files { remove(file, from: &files) }
  }

  static func photo(_ item: PhotosPickerItem) async throws -> Take {
    guard let file = try await item.loadTransferable(type: MediaFile.self) else {
      throw StudioError.message("无法读取所选照片或视频")
    }
    let movie = item.supportedContentTypes.contains { $0.conforms(to: .movie) }
    let screenshot = item.itemIdentifier.flatMap {
      PHAsset.fetchAssets(withLocalIdentifiers: [$0], options: nil).firstObject
    }?.mediaSubtypes.contains(.photoScreenshot) == true
    return Take(kind: movie ? .video : (screenshot ? .screenshot : .photo), url: file.url)
  }

  static func document(_ url: URL) async throws -> Take {
    let scoped = url.startAccessingSecurityScopedResource()
    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
    return Take(kind: kind(url), url: try MediaFile.copy(url).url, displayName: url.lastPathComponent)
  }

  // Online-only forms need receipts before submitting. Reuse each temporary file's
  // UUID across retries so a failed reply never creates another copy on the Mac.
  static func upload(_ files: [Take], project: String, api: APIClient) async throws -> [String] {
    var ids: [String] = []
    for file in files {
      let item = Upload(id: file.url.deletingPathExtension().lastPathComponent,
        projectId: project, kind: file.kind, capturedAt: Date().ISO8601Format(),
        file: file.url.lastPathComponent, workId: nil)
      guard let result = try await api.send(item, directory: file.url.deletingLastPathComponent()),
        result.projectId == project, result.clientId == item.id
      else { throw StudioError.message("未收到对应素材的回执") }
      ids.append(result.id)
    }
    return ids
  }
}

struct AttachmentTray: View {
  let files: [Take]
  var remove: ((Take) -> Void)?

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(Array(files.enumerated()), id: \.element.url) { index, file in
          let title = file.displayName ?? file.kind.label
          MessagePreview(kind: file.kind, local: file.url)
            .frame(width: file.kind == .voice || file.kind == .note ? 98 : 76, height: 76)
            .overlay(alignment: .bottom) {
              if file.kind == .voice || file.kind == .note {
                Text(title).font(.caption2).lineLimit(1).truncationMode(.middle)
                  .padding(.horizontal, 6).padding(.bottom, 5)
              }
            }
            .clipShape(RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .ignore).accessibilityLabel(title)
            .overlay(alignment: .topTrailing) {
              if let remove {
                Button { remove(file) } label: {
                  Image(systemName: "xmark").font(.caption2.bold()).foregroundStyle(.white)
                    .frame(width: 22, height: 22).background(.black.opacity(0.72), in: Circle())
                    .padding(4).frame(width: 44, height: 44, alignment: .topTrailing)
                    .contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("移除第 \(index + 1) 份附件，" + title)
              }
            }
        }
      }
    }
    .scrollIndicators(.hidden)
    .defaultScrollAnchor(remove == nil ? .trailing : .leading, for: .alignment)
  }
}

struct QueuedAttachments: View {
  @Environment(Studio.self) private var studio
  let upload: Upload

  var body: some View {
    let files = (upload.attachments ?? []).compactMap { item in
      item.file.map { Take(kind: item.kind, url: studio.queue.directory.appending(path: $0)) }
    }
    if !files.isEmpty { AttachmentTray(files: files) }
  }
}
