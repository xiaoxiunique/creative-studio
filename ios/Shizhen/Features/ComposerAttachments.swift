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

  /// 队列把文件拷进自己的目录之后才调用；只删临时件，不动界面里的列表。
  static func discard(_ files: [Take]) {
    for file in files { try? FileManager.default.removeItem(at: file.url) }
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

/// 已选附件用胶囊占位：类型图标 + 名称 + 移除，不铺缩略图。
struct AttachmentTray: View {
  let files: [Take]
  var remove: ((Take) -> Void)?

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 6) {
        ForEach(Array(files.enumerated()), id: \.element.url) { index, file in
          let name = file.displayName ?? file.kind.label
          let total = files.filter { ($0.displayName ?? $0.kind.label) == name }.count
          let order = files.prefix(index + 1).filter { ($0.displayName ?? $0.kind.label) == name }.count
          chip(file, title: total > 1 ? "\(name) \(order)" : name, index: index)
        }
      }
      .padding(.horizontal, 1)
    }
    .scrollIndicators(.hidden)
    .defaultScrollAnchor(remove == nil ? .trailing : .leading, for: .alignment)
  }

  @ViewBuilder private func chip(_ file: Take, title: String, index: Int) -> some View {
    if file.kind == .photo || file.kind == .screenshot || file.kind == .video {
      // 照片和视频直接给缩略图，和系统信息、ChatGPT 的附件一样一眼认出是哪张。
      MessagePreview(kind: file.kind, local: file.url)
        .frame(width: 54, height: 54)
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(Color.hairline))
        .overlay(alignment: .topTrailing) { removeBadge(file, title: title, index: index) }
        .padding(.top, remove == nil ? 0 : 6).padding(.trailing, remove == nil ? 0 : 6)
        .accessibilityElement(children: .contain).accessibilityLabel(title)
    } else {
      HStack(spacing: 5) {
        Image(systemName: file.kind.icon).font(.system(size: 11, weight: .semibold))
        Text(title).font(.system(size: 12, weight: .medium))
          .lineLimit(1).truncationMode(.middle).frame(maxWidth: 132, alignment: .leading)
      }
      .foregroundStyle(.primary)
      .padding(.horizontal, 10)
      .frame(height: 30)
      .background(Color.primary.opacity(0.06), in: Capsule())
      .overlay(alignment: .topTrailing) { removeBadge(file, title: title, index: index) }
      .padding(.top, remove == nil ? 0 : 6).padding(.trailing, remove == nil ? 0 : 6)
    }
  }

  /// 右上角的小圆叉：看起来小，点击区域按 44pt 算。
  @ViewBuilder private func removeBadge(_ file: Take, title: String, index: Int) -> some View {
    if let remove {
      Button { remove(file) } label: {
        Image(systemName: "xmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(Color.onInk)
          .frame(width: 18, height: 18).background(Color.ink, in: Circle())
          .overlay(Circle().stroke(Color.card, lineWidth: 1.5))
          .frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .offset(x: 19, y: -19)
      .accessibilityLabel("移除第 \(index + 1) 份附件，" + title)
    }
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
