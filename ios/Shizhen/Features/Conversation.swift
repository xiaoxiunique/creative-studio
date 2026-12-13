import AVFoundation
import SwiftUI

struct ConversationEntry: Identifiable {
  enum Content {
    case pending(Upload)
    case material(Material)
    case work(Work)
  }
  let id: String
  let time: Date
  let content: Content

  static func timeline(media: [Material], uploads: [Upload], works: [Work]) -> [Self] {
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    func date(_ value: String) -> Date {
      (try? precise.parse(value)) ?? (try? Date.ISO8601FormatStyle().parse(value)) ?? .distantPast
    }
    let received = Set(media.compactMap(\.clientId))
    var entries = media.map {
      Self(id: $0.clientId ?? $0.id, time: date($0.capturedAt), content: .material($0))
    }
    for item in uploads where item.workId == nil && !received.contains(item.id) {
      entries.append(Self(id: item.id, time: date(item.capturedAt), content: .pending(item)))
    }
    for work in works {
      let stamp = work.current?.createdAt ?? work.createdAt ?? ""
      entries.append(Self(id: work.id, time: date(stamp), content: .work(work)))
    }
    return entries.sorted { ($0.time, $0.id) < ($1.time, $1.id) }
  }
}

struct Conversation: View {
  @Environment(Studio.self) private var studio
  let project: String
  @State private var detail: Material?
  @State private var making = false
  @State private var idea = ""
  @State private var chosen: [String] = []
  @FocusState private var typing: Bool

  var body: some View {
    let entries = ConversationEntry.timeline(media: studio.media, uploads: studio.pendingUploads, works: studio.films)
    VStack(spacing: 0) {
      ScrollViewReader { reader in
        ScrollView {
          LazyVStack(spacing: 13) {
            if entries.isEmpty && studio.current?.inspiration == nil {
              VStack(spacing: 10) {
                FrameArt(symbol: "bubble.left.fill").padding(.bottom, 12)
                Text("从一句话开始").font(.title2.bold())
                Text("想法、照片、视频都可以发到这里。\n随时选择素材，告诉我想做什么视频。")
                  .font(.subheadline).multilineTextAlignment(.center).foregroundStyle(.secondary).lineSpacing(4)
              }.padding(.top, 80)
            }
            ForEach(entries) { entry in
              switch entry.content {
              case .work(let work):
                NavigationLink(value: work.id) {
                  HStack(spacing: 12) {
                    Image(systemName: work.current == nil ? "text.quote" : "play.fill")
                      .foregroundStyle(.white).frame(width: 38, height: 38).background(Color.ember, in: Circle())
                    VStack(alignment: .leading, spacing: 5) {
                      Text(work.title).font(.subheadline.bold()).lineLimit(2)
                      Text(studio.status(work)).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                    Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
                  }.padding(13).background(.white, in: RoundedRectangle(cornerRadius: 19))
                }.buttonStyle(.plain).padding(.trailing, 38).frame(maxWidth: .infinity, alignment: .leading)
              case .pending(let upload):
                message(entry, kind: upload.kind, text: upload.text, upload: upload)
              case .material(let item):
                message(entry, kind: item.kind, text: item.text, item: item)
              }
            }
            if !studio.ideas.isEmpty {
              NavigationLink { IdeaPicker() } label: {
                Label("挑选 \(studio.ideas.count) 个推荐选题", systemImage: "lightbulb")
                  .font(.subheadline).padding(12).background(.white, in: Capsule())
              }.frame(maxWidth: .infinity, alignment: .leading)
            }
            if let deck = studio.current?.inspiration {
              SparkCard(deck: deck, project: project)
            }
            Color.clear.frame(height: 1).id("latest")
          }.padding(.horizontal, 16).padding(.top, 12)
        }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .onTapGesture { typing = false }
        .onChange(of: entries.last?.id) { _, _ in
          withAnimation { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: typing) { _, focused in
          if focused { withAnimation { reader.scrollTo("latest", anchor: .bottom) } }
        }
        .refreshable { await studio.refresh(); await studio.drain() }
      }
      MessageComposer(project: project, typing: $typing)
    }
    .toolbar {
      Button("制作视频") { idea = ""; chosen = []; making = true }
    }
    .sheet(isPresented: $making) { SparkDraft(project: project, draft: idea, ids: chosen) }
    .background(Color.canvas)
    .sheet(item: $detail) { MaterialDetail(item: $0) }
  }

  private func message(_ entry: ConversationEntry, kind: MaterialKind, text: String?,
    upload: Upload? = nil, item: Material? = nil) -> some View {
    let local = upload?.file.map { studio.queue.directory.appending(path: $0) }
    let path = item.map { "/api/materials/" + $0.id + "/file" }
    return VStack(alignment: .trailing, spacing: 5) {
      Button {
        detail = item
      } label: {
        if let text {
          Text(text).lineLimit(8).multilineTextAlignment(.leading).lineSpacing(3)
            .padding(.horizontal, 15).padding(.vertical, 11)
            .background(Color(red: 1, green: 0.89, blue: 0.82), in: RoundedRectangle(cornerRadius: 19))
        } else if kind == .voice {
          Label("语音消息", systemImage: "waveform").padding(14).background(.white, in: Capsule())
        } else {
          MessagePreview(kind: kind, local: local, path: path)
            .frame(width: 174, height: 166).clipShape(RoundedRectangle(cornerRadius: 18))
        }
      }.buttonStyle(.plain).disabled(item == nil)
      HStack(spacing: 7) {
        if let upload {
          if upload.failure != nil {
            Button("同步失败 · 重试") { Task { await studio.refresh(); await studio.drain() } }
              .foregroundStyle(.red)
          } else {
            Text(studio.queue.status(upload))
          }
        } else {
          if let item {
            Button("用它制作视频") {
              typing = false
              idea = kind == .note ? text ?? "" : ""
              chosen = [item.id]
              making = true
            }
          }
          Text(entry.time, format: .dateTime.month().day().hour().minute())
          Image(systemName: "checkmark").accessibilityLabel("已同步")
        }
      }.font(.caption).foregroundStyle(.secondary)
    }.padding(.leading, 54).frame(maxWidth: .infinity, alignment: .trailing)
  }
}

struct MessagePreview: View {
  @Environment(Studio.self) private var studio
  let kind: MaterialKind
  var local: URL?
  var path: String?
  @State private var image: UIImage?

  var body: some View {
    GeometryReader { size in
      ZStack {
        Color.black.opacity(0.06)
        if let image {
          Image(uiImage: image).resizable().scaledToFill()
            .frame(width: size.size.width, height: size.size.height).clipped()
        } else {
          Image(systemName: kind.icon).font(.title2).foregroundStyle(.secondary)
        }
        if kind == .video {
          Image(systemName: "play.fill").foregroundStyle(.white).padding(9).background(.black.opacity(0.48), in: Circle())
        }
      }
    }.task(id: path ?? local?.absoluteString) {
      if let frame = await Self.thumbnail(api: studio.api, kind: kind, local: local, path: path) {
        image = UIImage(cgImage: frame)
      }
    }
  }

  private nonisolated static func thumbnail(api: APIClient?, kind: MaterialKind, local: URL?, path: String?) async -> CGImage? {
    if kind == .video {
      guard let asset = local.map({ AVURLAsset(url: $0) }) ?? path.flatMap({ api?.asset($0) }) else { return nil }
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 540, height: 540)
      return try? await generator.image(at: .zero).image
    }
    let source: CGImageSource?
    if kind == .voice { return nil }
    if let local { source = CGImageSourceCreateWithURL(local as CFURL, nil) }
    else if let path, let data = try? await api?.data(path) { source = CGImageSourceCreateWithData(data as CFData, nil) }
    else { return nil }
    guard let source else { return nil }
    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 540,
    ] as CFDictionary)
  }
}

private struct SparkCard: View {
  let deck: Inspiration
  let project: String
  @State private var idea: (String, String)
  @State private var editing = false

  init(deck: Inspiration, project: String) {
    self.deck = deck
    self.project = project
    _idea = State(initialValue: deck.draw())
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack {
        Label("随机灵感", systemImage: "sparkles").font(.subheadline.bold())
        Spacer()
        Button {
          withAnimation(.easeInOut(duration: 0.2)) { idea = deck.draw(after: idea) }
        } label: {
          Label("换一个", systemImage: "shuffle").font(.subheadline)
        }
      }.foregroundStyle(Color(red: 0.65, green: 0.25, blue: 0.12))
      VStack(alignment: .leading, spacing: 6) {
        Text(idea.0).font(.title2.bold())
        Text(idea.1).lineSpacing(3).foregroundStyle(.secondary)
      }.id(idea.0).transition(.opacity)
      Button("用这个想法") {
        editing = true
      }.font(.subheadline.bold()).foregroundStyle(.white).padding(.horizontal, 17)
        .padding(.vertical, 11).background(.black.opacity(0.88), in: Capsule())
    }.padding(20).background(
      LinearGradient(colors: [Color(red: 1, green: 0.95, blue: 0.87), Color(red: 1, green: 0.87, blue: 0.82)],
        startPoint: .topLeading, endPoint: .bottomTrailing), in: RoundedRectangle(cornerRadius: 23))
      .sheet(isPresented: $editing) {
        SparkDraft(project: project, draft: idea.0 + "。" + idea.1)
          .presentationDetents([.medium, .large])
      }
  }
}

private struct SparkDraft: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let project: String
  @State var draft: String
  @State var ids: [String] = []

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("写下你的想法", text: $draft, axis: .vertical).lineLimit(3...8)
        } footer: {
          Text("可以说说比例、配音和配乐偏好，也可以交给助手决定。")
        }
        FilmMaterials(project: project, ids: $ids)
        Button("制作视频") {
          Task {
            if await studio.run("/api/projects/\(project)/brief", payload: FilmBrief(brief: draft, materialIds: ids),
              label: "正在提交…") != nil { dismiss() }
          }
        }.disabled(!studio.online || studio.busy != nil || studio.planningJob?.active == true ||
          draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || draft.utf16.count > 2000)
      }.navigationTitle("制作视频").navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("返回") { dismiss() } } }
    }
  }
}
