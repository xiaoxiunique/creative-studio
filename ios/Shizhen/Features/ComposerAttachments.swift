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

/// 一个已选附件：可能还没上传、正在传、传完了或者传失败了。
struct TrayAttachment: Identifiable {
  let id: String
  let take: Take
  var progress: Double?
  var failed = false

  @MainActor var media: ViewerMedia {
    ViewerMedia(id: id, kind: take.kind, local: take.url,
      duration: MediaFacts.shared.duration(take.url.absoluteString),
      aspect: MediaFacts.shared.aspect(take.url.absoluteString))
  }

  var visual: Bool { [.photo, .screenshot, .video].contains(take.kind) }
}

/// 已选附件用胶囊占位：类型图标 + 名称 + 移除，不铺缩略图。
struct AttachmentTray: View {
  let files: [TrayAttachment]
  var remove: ((Take) -> Void)?
  var retry: ((TrayAttachment) -> Void)?
  @State private var viewer: ViewerRequest?
  @State private var frames: [String: CGRect] = [:]

  init(files: [Take], remove: ((Take) -> Void)? = nil, retry: ((TrayAttachment) -> Void)? = nil) {
    self.files = files.map { TrayAttachment(id: $0.url.absoluteString, take: $0) }
    self.remove = remove
    self.retry = retry
  }

  init(entries: [TrayAttachment], remove: ((Take) -> Void)? = nil, retry: ((TrayAttachment) -> Void)? = nil) {
    self.files = entries
    self.remove = remove
    self.retry = retry
  }

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 6) {
        ForEach(Array(files.enumerated()), id: \.element.id) { index, file in
          let name = file.take.displayName ?? file.take.kind.label
          let total = files.filter { ($0.take.displayName ?? $0.take.kind.label) == name }.count
          let order = files.prefix(index + 1).filter { ($0.take.displayName ?? $0.take.kind.label) == name }.count
          chip(file, title: total > 1 ? "\(name) \(order)" : name, index: index)
        }
      }
      .padding(.horizontal, 1)
    }
    .scrollIndicators(.hidden)
    .defaultScrollAnchor(remove == nil ? .trailing : .leading, for: .alignment)
    .mediaViewer($viewer)
    // 选完就先读一遍本机文件，缩略图的时长和全屏时的比例不用等到发送。
    .task(id: files.map(\.id).joined(separator: ",")) {
      for file in files where file.visual { await MediaProbe.local(file.take) }
    }
  }

  @ViewBuilder private func chip(_ file: TrayAttachment, title: String, index: Int) -> some View {
    if file.visual {
      // 照片和视频直接给缩略图，和系统信息、ChatGPT 的附件一样一眼认出是哪张。
      MessagePreview(kind: file.take.kind, local: file.take.url)
        .frame(width: 54, height: 54)
        .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(Color.hairline))
        .overlay(alignment: .bottomTrailing) {
          if file.take.kind == .video {
            VideoDurationLabel(media: file.media).padding(3)
          }
        }
        .overlay { progressOverlay(file) }
        .overlay { failureBorder(file) }
        .overlay(alignment: .topTrailing) { removeBadge(file, title: title, index: index) }
        .padding(.top, remove == nil ? 0 : 6).padding(.trailing, remove == nil ? 0 : 6)
        .contentShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frames[file.id] = $0 }
        .onTapGesture { open(file) }
        .accessibilityElement(children: .contain).accessibilityLabel(title)
        .accessibilityHint(file.failed ? "上传失败，点一下重试" : "点开全屏查看")
    } else {
      HStack(spacing: 5) {
        Image(systemName: file.take.kind.icon).font(.system(size: 11, weight: .semibold))
        Text(title).font(.system(size: 12, weight: .medium))
          .lineLimit(1).truncationMode(.middle).frame(maxWidth: 132, alignment: .leading)
        if let progress = file.progress, progress < 1 {
          ProgressView().controlSize(.mini).tint(Color.primary)
        }
      }
      .foregroundStyle(file.failed ? Color.red : .primary)
      .padding(.horizontal, 10)
      .frame(height: 30)
      .background(Color.primary.opacity(0.06), in: Capsule())
      .overlay(Capsule().stroke(file.failed ? Color.red : .clear, lineWidth: 1))
      .overlay(alignment: .topTrailing) { removeBadge(file, title: title, index: index) }
      .padding(.top, remove == nil ? 0 : 6).padding(.trailing, remove == nil ? 0 : 6)
      .contentShape(Capsule())
      .onTapGesture { if file.failed { retry?(file) } }
      .accessibilityLabel(file.failed ? title + "，上传失败" : title)
    }
  }

  @ViewBuilder private func progressOverlay(_ file: TrayAttachment) -> some View {
    if let progress = file.progress, progress < 1 {
      ZStack {
        Color.black.opacity(0.25)
        UploadRing(value: progress).frame(width: 34, height: 34)
      }
      .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
      .allowsHitTesting(false)
    }
  }

  @ViewBuilder private func failureBorder(_ file: TrayAttachment) -> some View {
    if file.failed {
      ZStack(alignment: .bottomLeading) {
        RoundedRectangle(cornerRadius: 11, style: .continuous).stroke(Color.red, lineWidth: 2)
        Image(systemName: "exclamationmark.circle.fill")
          .font(.system(size: 13, weight: .bold)).foregroundStyle(.white, .red)
          .padding(4)
      }
      .allowsHitTesting(false)
    }
  }

  /// 右上角的小圆叉：看起来小，点击区域按 44pt 算。
  @ViewBuilder private func removeBadge(_ file: TrayAttachment, title: String, index: Int) -> some View {
    if let remove {
      Button { remove(file.take) } label: {
        Image(systemName: "xmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(Color.onInk)
          .frame(width: 18, height: 18).background(Color.ink, in: Circle())
          .overlay(Circle().stroke(Color.card, lineWidth: 1.5))
          .frame(width: 32, height: 32).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .offset(x: 13, y: -13)
      .accessibilityLabel("移除第 \(index + 1) 份附件，" + title)
    }
  }

  private func open(_ file: TrayAttachment) {
    if file.failed {
      retry?(file)
      return
    }
    let visuals = files.filter(\.visual)
    guard let index = visuals.firstIndex(where: { $0.id == file.id }) else { return }
    viewer = ViewerRequest(items: visuals.map(\.media), index: index, origin: frames[file.id] ?? .zero)
  }
}

struct QueuedAttachments: View {
  @Environment(Studio.self) private var studio
  let upload: Upload

  var body: some View {
    let children = upload.attachments ?? []
    let entries = children.compactMap { child -> TrayAttachment? in
      guard let name = child.file else { return nil }
      return TrayAttachment(id: child.id,
        take: Take(kind: child.kind, url: studio.queue.directory.appending(path: name)),
        progress: studio.queue.fraction(child.id), failed: child.failure != nil)
    }
    if !entries.isEmpty {
      AttachmentTray(entries: entries, retry: { entry in
        guard let child = children.first(where: { $0.id == entry.id }) else { return }
        do {
          try studio.queue.retry(upload, child: child)
          Task { await studio.drain() }
        } catch { studio.report(error) }
      })
    }
  }
}
