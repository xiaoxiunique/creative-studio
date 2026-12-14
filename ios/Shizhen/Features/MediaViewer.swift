import AVKit
import Photos
import SwiftUI

/// 一条可全屏查看的图片或视频：本机文件、Mac 上的路径，或两者都有。
struct ViewerMedia: Identifiable, Hashable {
  let id: String
  var kind: MaterialKind
  var local: URL?
  var path: String?
  var duration: Double?
  var aspect: CGFloat?
  /// 缩略图、查看器和缓存共用的键。
  var key: String { path ?? local?.absoluteString ?? id }
}

struct ViewerRequest: Identifiable {
  let id = UUID()
  let items: [ViewerMedia]
  let index: Int
  /// 点开的缩略图在屏幕坐标里的位置，用来从它放大、缩回它。
  let origin: CGRect
}

enum MediaLayout {
  static let fallback = CGSize(width: 174, height: 166)

  /// 单张图片/视频的占位：知道原比例就按比例留位置，加载完不会跳。
  static func single(aspect: CGFloat?, width: CGFloat = 186) -> CGSize {
    guard let aspect, aspect.isFinite, aspect > 0 else { return fallback }
    let clamped = min(max(aspect, 0.62), 2.2)
    var height = (width / clamped).rounded()
    if height > 260 { height = 260 }
    return CGSize(width: (height * clamped).rounded(), height: height)
  }

  static func viewerRect(aspect: CGFloat?, in size: CGSize) -> CGRect {
    let inset: CGFloat = 12
    let box = CGSize(width: max(1, size.width - inset * 2), height: max(1, size.height - inset * 2))
    let ratio = aspect.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? 1
    var width = box.width
    var height = width / ratio
    if height > box.height {
      height = box.height
      width = height * ratio
    }
    return CGRect(x: (size.width - width) / 2, y: (size.height - height) / 2, width: width, height: height)
  }

  /// 打开、关闭时在缩略图与全屏之间插值；首尾都缓一下。
  static func halfway(_ from: CGRect, _ to: CGRect, _ progress: CGFloat) -> CGRect {
    let t = min(max(progress, 0), 1)
    let e = t * t * (3 - 2 * t)
    func mix(_ a: CGFloat, _ b: CGFloat) -> CGFloat { a + (b - a) * e }
    return CGRect(x: mix(from.minX, to.minX), y: mix(from.minY, to.minY),
      width: mix(from.width, to.width), height: mix(from.height, to.height))
  }

  /// 左右滑动后停在哪一张。
  static func page(current: Int, translation: CGFloat, width: CGFloat, count: Int) -> Int {
    guard count > 1, width > 0 else { return 0 }
    let steps = Int((translation / width).rounded())
    return min(max(current - steps, 0), count - 1)
  }
}

/// 附件的原比例和时长：Mac 回复里带着、本机文件读得到、加载过一次就记住。
@MainActor @Observable final class MediaFacts {
  static let shared = MediaFacts()
  private static let aspectKey = "media.attachment.aspect"

  private(set) var aspects: [String: Double]
  private(set) var durations: [String: Double] = [:]

  private init() {
    aspects = UserDefaults.standard.dictionary(forKey: Self.aspectKey) as? [String: Double] ?? [:]
  }

  func aspect(_ key: String?) -> CGFloat? {
    guard let value = key.flatMap({ aspects[$0] }), value.isFinite, value > 0 else { return nil }
    return CGFloat(value)
  }

  func duration(_ key: String?) -> Double? { key.flatMap { durations[$0] } }

  func remember(aspect: CGFloat, for key: String?) {
    guard let key, aspect.isFinite, aspect > 0.2, aspect < 5 else { return }
    let rounded = (Double(aspect) * 1000).rounded() / 1000
    guard aspects[key] != rounded else { return }
    aspects[key] = rounded
    UserDefaults.standard.set(aspects, forKey: Self.aspectKey)
  }

  func remember(duration: Double, for key: String?) {
    guard let key, duration.isFinite, duration > 0 else { return }
    durations[key] = duration
  }
}

@MainActor enum MediaCache {
  static let images = NSCache<NSString, UIImage>()
}

@MainActor enum MediaProbe {
  static func asset(_ media: ViewerMedia, api: APIClient?) -> AVURLAsset? {
    if let local = media.local { return AVURLAsset(url: local) }
    if let path = media.path, let api { return api.asset(path) }
    return nil
  }

  static func image(_ media: ViewerMedia, api: APIClient?) async -> UIImage? {
    let key = media.key
    if let cached = MediaCache.images.object(forKey: key as NSString) { return cached }
    let image: UIImage?
    if media.kind == .video {
      image = await poster(media, api: api)
    } else if let local = media.local {
      image = UIImage(contentsOfFile: local.path)
    } else if let path = media.path, let data = try? await api?.data(path) {
      image = UIImage(data: data)
    } else {
      image = nil
    }
    if let image {
      MediaCache.images.setObject(image, forKey: key as NSString)
      MediaFacts.shared.remember(aspect: image.size.width / image.size.height, for: key)
    }
    return image
  }

  static func poster(_ media: ViewerMedia, api: APIClient?) async -> UIImage? {
    guard let asset = asset(media, api: api) else { return nil }
    let generator = AVAssetImageGenerator(asset: asset)
    generator.appliesPreferredTrackTransform = true
    generator.maximumSize = CGSize(width: 1600, height: 1600)
    guard let frame = try? await generator.image(at: .zero).image else { return nil }
    return UIImage(cgImage: frame)
  }

  static func duration(of asset: AVURLAsset) async -> Double? {
    guard let seconds = try? await asset.load(.duration).seconds, seconds.isFinite, seconds > 0 else { return nil }
    return seconds
  }

  static func duration(_ media: ViewerMedia, api: APIClient?) async -> Double? {
    guard media.kind == .video else { return nil }
    if let known = media.duration { return known }
    if let cached = MediaFacts.shared.duration(media.key) { return cached }
    guard let asset = asset(media, api: api), let seconds = await duration(of: asset) else { return nil }
    MediaFacts.shared.remember(duration: seconds, for: media.key)
    return seconds
  }

  static func save(_ media: ViewerMedia, api: APIClient?) async throws {
    let status = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
    guard status == .authorized || status == .limited else {
      throw StudioError.message("请在设置里允许拾帧保存到相册")
    }
    // 相册的修改块在后台队列执行：只把文件地址带进去，UIImage 留在主线程。
    if media.kind == .video {
      let file: URL
      if let local = media.local { file = local }
      else if let path = media.path, let api { file = try await api.download(path, ext: "mp4") }
      else { throw StudioError.message("没有找到这段视频") }
      defer { if file != media.local { try? FileManager.default.removeItem(at: file) } }
      try await PHPhotoLibrary.shared().performChanges { @Sendable in
        PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: file)
      }
      return
    }
    if let local = media.local {
      try await PHPhotoLibrary.shared().performChanges { @Sendable in
        PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: local)
      }
      return
    }
    guard let image = await image(media, api: api), let data = image.jpegData(compressionQuality: 0.95) else {
      throw StudioError.message("没有找到这张图")
    }
    let file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString + ".jpg")
    defer { try? FileManager.default.removeItem(at: file) }
    try data.write(to: file)
    try await PHPhotoLibrary.shared().performChanges { @Sendable in
      PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: file)
    }
  }

  /// 选好附件、还没发出去时读本机文件的原比例和时长。
  static func local(_ take: Take) async {
    let key = take.url.absoluteString
    switch take.kind {
    case .photo, .screenshot:
      guard let source = CGImageSourceCreateWithURL(take.url as CFURL, nil),
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
        let width = props[kCGImagePropertyPixelWidth] as? CGFloat,
        let height = props[kCGImagePropertyPixelHeight] as? CGFloat, height > 0
      else { return }
      MediaFacts.shared.remember(aspect: width / height, for: key)
    case .video:
      guard let seconds = await duration(of: AVURLAsset(url: take.url)) else { return }
      MediaFacts.shared.remember(duration: seconds, for: key)
      if let track = try? await AVURLAsset(url: take.url).loadTracks(withMediaType: .video).first,
        let size = try? await track.load(.naturalSize), size.width > 0, size.height > 0 {
        let transform = try? await track.load(.preferredTransform)
        let upright = transform.map { $0.a == 0 && $0.b != 0 } ?? false
        let aspect = upright ? size.height / size.width : size.width / size.height
        MediaFacts.shared.remember(aspect: aspect, for: key)
      }
    default:
      break
    }
  }
}

/// 视频缩略图角上的时长。
struct DurationBadge: View {
  let seconds: Double?
  var body: some View {
    if let seconds, seconds > 0 {
      Text(clock(seconds))
        .font(.system(size: 10, weight: .semibold).monospacedDigit())
        .foregroundStyle(.white)
        .padding(.horizontal, 5).padding(.vertical, 2)
        .background(.black.opacity(0.55), in: Capsule())
        .accessibilityHidden(true)
    }
  }
}

/// 缩略图左下角/中间的小时长角标：放在任何角落里都不需要改父视图的布局。
struct VideoDurationLabel: View {
  @Environment(Studio.self) private var studio
  let media: ViewerMedia
  @State private var seconds: Double?

  var body: some View {
    DurationBadge(seconds: seconds ?? media.duration ?? MediaFacts.shared.duration(media.key))
      .task(id: media.key) {
        seconds = await MediaProbe.duration(media, api: studio.api)
      }
  }
}

/// 上传中的细进度环。
struct UploadRing: View {
  let value: Double
  var body: some View {
    ZStack {
      Circle().stroke(.white.opacity(0.35), lineWidth: 2.5)
      Circle()
        .trim(from: 0, to: min(max(value, 0.02), 1))
        .stroke(.white, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
        .rotationEffect(.degrees(-90))
    }
    .padding(7)
    .shadow(color: .black.opacity(0.25), radius: 2)
    .allowsHitTesting(false)
    .accessibilityHidden(true)
  }
}

extension View {
  func mediaViewer(_ request: Binding<ViewerRequest?>) -> some View {
    fullScreenCover(item: request) { shown in
      MediaViewer(request: shown) { request.wrappedValue = nil }
        .presentationBackground(.clear)
    }
  }
}

/// 全屏看图、看视频：从缩略图放大，下滑跟手关闭，左右翻同一条消息里的附件，可以存到相册。
struct MediaViewer: View {
  @Environment(Studio.self) private var studio
  let request: ViewerRequest
  let close: () -> Void

  private enum Phase { case opening, open, closing }
  private enum SaveState: Equatable { case idle, saving, saved, failed }

  @State private var phase = Phase.opening
  @State private var index: Int
  @State private var openProgress: CGFloat = 0
  @State private var closeProgress: CGFloat = 0
  @State private var closeFrom: CGRect = .zero
  @State private var closeTo: CGRect = .zero
  @State private var drag: CGSize = .zero
  @State private var axis: Axis?
  @State private var player: AVPlayer?
  @State private var paused = false
  @State private var saveState = SaveState.idle

  init(request: ViewerRequest, close: @escaping () -> Void) {
    self.request = request
    self.close = close
    _index = State(initialValue: min(max(request.index, 0), max(0, request.items.count - 1)))
  }

  private var item: ViewerMedia { request.items[min(index, request.items.count - 1)] }

  private func aspect(_ item: ViewerMedia) -> CGFloat? {
    item.aspect ?? MediaFacts.shared.aspect(item.key)
  }

  private var dim: CGFloat {
    switch phase {
    case .opening: return openProgress
    case .closing: return 1 - closeProgress
    case .open: return 1 - min(0.65, max(0, drag.height) / 420)
    }
  }

  var body: some View {
    GeometryReader { geo in
      let origin = CGRect(
        x: request.origin.minX - geo.frame(in: .global).minX,
        y: request.origin.minY - geo.frame(in: .global).minY,
        width: request.origin.width, height: request.origin.height)
      let target = MediaLayout.viewerRect(aspect: aspect(item), in: geo.size)
      // 没拿到缩略图位置（比如从通知或深层页面打开）就从屏幕中间淡入。
      let start = origin.width > 1 && origin.height > 1 ? origin
        : CGRect(x: target.midX - 24, y: target.midY - 24, width: 48, height: 48)
      ZStack {
        Color.black.opacity(Double(dim))
          .ignoresSafeArea()
          .onTapGesture { if phase == .open { beginClose(from: target, to: closeTarget(origin: origin, target: target), dragged: 0) } }
        switch phase {
        case .opening:
          hero(MediaLayout.halfway(start, target, openProgress), item: item, playing: false)
        case .open:
          pager(size: geo.size)
        case .closing:
          hero(MediaLayout.halfway(closeFrom, closeTo, closeProgress), item: item, playing: false)
            .opacity(Double(1 - closeProgress * 0.4))
        }
        if phase == .open { chrome(origin: origin, target: target) }
        if saveState == .saved || saveState == .failed { notice }
      }
      .frame(width: geo.size.width, height: geo.size.height)
      .contentShape(Rectangle())
      .gesture(swipe(size: geo.size, origin: origin, target: target), isEnabled: phase == .open)
    }
    .task {
      // 等系统把全屏页放稳，再从这里放大；系统自带的弹出动画就被藏在这段空白里。
      try? await Task.sleep(for: .milliseconds(260))
      withAnimation(.snappy(duration: 0.3)) { openProgress = 1 } completion: {
        phase = .open
        loadPlayer()
      }
    }
    .onDisappear { player?.pause() }
    .statusBarHidden()
  }

  // MARK: 页面

  private func pager(size: CGSize) -> some View {
    HStack(spacing: 0) {
      ForEach(Array(request.items.enumerated()), id: \.element.id) { position, media in
        page(media, isCurrent: position == index, size: size)
          .frame(width: size.width, height: size.height)
      }
    }
    .frame(width: size.width * CGFloat(max(1, request.items.count)), height: size.height, alignment: .leading)
    .offset(x: -CGFloat(index) * size.width + drag.width, y: drag.height)
    .frame(width: size.width, height: size.height, alignment: .leading)
    .clipped()
    .scaleEffect(max(0.82, 1 - max(0, drag.height) / size.height * 0.3), anchor: .center)
    .opacity(Double(1 - min(0.45, max(0, drag.height) / 520)))
  }

  @ViewBuilder private func page(_ media: ViewerMedia, isCurrent: Bool, size: CGSize) -> some View {
    ZStack {
      Color.black
      if media.kind == .video {
        if isCurrent, let player {
          ViewerVideo(player: player)
            .aspectRatio(aspect(media) ?? 16 / 9, contentMode: .fit)
            .contentShape(Rectangle())
            .onTapGesture { togglePlayback() }
        } else {
          MediaPoster(media: media)
        }
        if !isCurrent || player == nil || paused {
          Image(systemName: "play.fill").font(.title2).foregroundStyle(.white)
            .padding(12).background(.black.opacity(0.45), in: Circle())
            .allowsHitTesting(false)
        }
      } else {
        MediaPoster(media: media, fit: true)
      }
    }
    .clipShape(RoundedRectangle(cornerRadius: 0))
  }

  private func hero(_ rect: CGRect, item: ViewerMedia, playing: Bool) -> some View {
    ZStack {
      Color.black
      MediaPoster(media: item)
    }
    .frame(width: max(rect.width, 1), height: max(rect.height, 1))
    .clipShape(RoundedRectangle(cornerRadius: 14 * (1 - openProgress), style: .continuous))
    .position(x: rect.midX, y: rect.midY)
    .shadow(color: .black.opacity(0.2), radius: 12)
  }

  private func chrome(origin: CGRect, target: CGRect) -> some View {
    VStack {
      HStack(spacing: 8) {
        Button { beginClose(from: target, to: closeTarget(origin: origin, target: target), dragged: 0) } label: {
          Image(systemName: "chevron.down").font(.system(size: 17, weight: .semibold))
            .foregroundStyle(.white).frame(width: 44, height: 44)
            .background(.black.opacity(0.3), in: Circle())
        }
        .accessibilityLabel("关闭")
        Spacer(minLength: 4)
        if request.items.count > 1 {
          Text("\(index + 1)/\(request.items.count)")
            .font(.subheadline.weight(.semibold).monospacedDigit()).foregroundStyle(.white)
            .padding(.horizontal, 10).frame(minHeight: 32)
            .background(.black.opacity(0.3), in: Capsule())
            .accessibilityLabel("第 \(index + 1) 张，共 \(request.items.count) 张")
        }
        Spacer(minLength: 4)
        Button { save() } label: {
          Group {
            if saveState == .saving { ProgressView().tint(.white) }
            else { Image(systemName: saveState == .saved ? "checkmark" : "arrow.down.to.line").font(.system(size: 16, weight: .semibold)) }
          }
          .foregroundStyle(.white).frame(width: 44, height: 44)
          .background(.black.opacity(0.3), in: Circle())
        }
        .disabled(saveState == .saving)
        .accessibilityLabel(saveState == .saved ? "已保存到相册" : "保存到相册")
      }
      .padding(.horizontal, 10)
      Spacer()
    }
    .padding(.top, 4)
  }

  private var notice: some View {
    VStack {
      Spacer()
      Text(saveState == .saved ? "已保存到相册" : "没能保存，请再试一次")
        .font(.subheadline.weight(.medium)).foregroundStyle(.white)
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(.black.opacity(0.6), in: Capsule())
        .padding(.bottom, 24)
    }
    .allowsHitTesting(false)
    .transition(.opacity)
  }

  // MARK: 手势

  private func swipe(size: CGSize, origin: CGRect, target: CGRect) -> some Gesture {
    DragGesture(minimumDistance: 6)
      .onChanged { value in
        guard phase == .open else { return }
        if axis == nil {
          axis = abs(value.translation.height) > abs(value.translation.width) ? .vertical : .horizontal
        }
        if axis == .vertical {
          drag = CGSize(width: 0, height: max(-40, value.translation.height))
        } else if request.items.count > 1 {
          drag = CGSize(width: value.translation.width, height: 0)
        }
      }
      .onEnded { value in
        guard phase == .open else { return }
        let projected = value.predictedEndTranslation
        if axis == .vertical {
          let pulled = max(0, value.translation.height)
          if pulled > 120 || (projected.height > 600 && pulled > 24) {
            beginClose(from: target, to: closeTarget(origin: origin, target: target), dragged: pulled)
          } else {
            withAnimation(.snappy(duration: 0.26)) { drag = .zero }
          }
        } else {
          let next = MediaLayout.page(current: index, translation: projected.width, width: size.width, count: request.items.count)
          withAnimation(.snappy(duration: 0.28)) {
            index = next
            drag = .zero
          }
          loadPlayer()
        }
        axis = nil
      }
  }

  /// 松开后缩回原来的缩略图；翻到别的附件时没有它的缩略图位置，就缩向中间。
  private func closeTarget(origin: CGRect, target: CGRect) -> CGRect {
    index == request.index ? origin : target.insetBy(dx: target.width * 0.2, dy: target.height * 0.2)
  }

  private func beginClose(from target: CGRect, to origin: CGRect, dragged: CGFloat) {
    guard phase == .open else { return }
    phase = .closing
    closeFrom = target.offsetBy(dx: 0, dy: dragged)
    closeTo = origin
    closeProgress = 0
    player?.pause()
    withAnimation(.snappy(duration: 0.28)) { closeProgress = 1 } completion: { close() }
  }

  private func loadPlayer() {
    player?.pause()
    player = nil
    paused = false
    guard item.kind == .video else { return }
    if let local = item.local { player = AVPlayer(url: local) }
    else if let path = item.path, let api = studio.api { player = api.video(path) }
    player?.play()
  }

  private func togglePlayback() {
    guard let player else { return }
    if player.timeControlStatus == .playing {
      player.pause()
      paused = true
    } else {
      player.play()
      paused = false
    }
  }

  private func save() {
    guard saveState != .saving else { return }
    saveState = .saving
    let current = item
    Task {
      do {
        try await MediaProbe.save(current, api: studio.api)
        saveState = .saved
      } catch {
        saveState = .failed
      }
      try? await Task.sleep(for: .seconds(1.6))
      if saveState != .saving { saveState = .idle }
    }
  }
}

/// 大图或视频封面；加载完成后把原比例记下来，下次先占好位置。
struct MediaPoster: View {
  @Environment(Studio.self) private var studio
  let media: ViewerMedia
  var fit = false
  @State private var image: UIImage?

  var body: some View {
    GeometryReader { geo in
      ZStack {
        Color.black
        if let image {
          Image(uiImage: image).resizable()
            .aspectRatio(contentMode: fit ? .fit : .fill)
            .frame(width: geo.size.width, height: geo.size.height)
            .clipped()
        } else {
          ProgressView().tint(.white.opacity(0.6))
        }
      }
    }
    .task(id: media.key) {
      image = await MediaProbe.image(media, api: studio.api)
    }
  }
}


/// 只负责播放，不叠加系统播放器那套控件：全屏查看时顶部按钮和进度条要留给查看器自己。
private struct ViewerVideo: UIViewRepresentable {
  let player: AVPlayer
  final class Canvas: UIView {
    override class var layerClass: AnyClass { AVPlayerLayer.self }
  }
  func makeUIView(context: Context) -> Canvas {
    let view = Canvas()
    (view.layer as? AVPlayerLayer)?.videoGravity = .resizeAspect
    return view
  }
  func updateUIView(_ view: Canvas, context: Context) {
    (view.layer as? AVPlayerLayer)?.player = player
  }
}
