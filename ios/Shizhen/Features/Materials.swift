import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct MediaFile: Transferable, Sendable {
  let url: URL
  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { file in try copy(file.file) }
    FileRepresentation(importedContentType: .image) { file in try copy(file.file) }
  }
  static func copy(_ file: URL) throws -> MediaFile {
    let dest = URL.temporaryDirectory.appending(path: UUID().uuidString).appendingPathExtension(
      file.pathExtension)
    try FileManager.default.copyItem(at: file, to: dest)
    return MediaFile(url: dest)
  }
}

struct MaterialsSheet: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss

  @State private var selecting = false
  @State private var selected: [String] = []
  @State private var confirming = false
  @State private var deleting = false
  @State private var selection: FilmSelection?
  @State private var started = false
  @State private var detail: Material?
  @State private var notice = ""

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          PendingList()
          if studio.media.isEmpty && studio.pendingUploads.isEmpty {
            ContentUnavailableView("还没有素材", systemImage: "photo.stack",
              description: Text("回到对话，发一张照片或记下一句话。\n素材会按日期和内容分组。"))
            Button("去发素材") { dismiss() }.buttonStyle(Primary())
          } else if !studio.media.isEmpty {
            if !selecting { actions }
            days
          }
        }.frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 18).padding(.vertical, 14)
      }
      .safeAreaInset(edge: .top, spacing: 0) {
        if let progress = studio.busy ?? (studio.organizingMaterials ? "正在按内容整理素材…" : nil) {
          HStack {
            ProgressView()
            Text(progress)
          }.font(.subheadline).frame(maxWidth: .infinity, minHeight: 44).background(.bar)
        } else if !notice.isEmpty {
          Text(notice).font(.subheadline).padding(12).frame(maxWidth: .infinity).background(.bar)
        }
      }
      .safeAreaInset(edge: .bottom) {
        if selecting { selectionBar }
      }
      .background(Color.canvas)
      .refreshable {
        await studio.refresh()
        await studio.drain()
        await studio.loadMaterialGroups(projectId: studio.projectId)
      }
      .navigationTitle(selecting ? "已选 \(selected.count) 份" : "素材")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .topBarLeading) {
          if !studio.media.isEmpty {
            Button(selecting ? "取消" : "选择") {
              selecting.toggle()
              selected = []
              notice = ""
            }.disabled(deleting)
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("完成") { dismiss() }.disabled(deleting)
        }
      }
      .task(id: studio.projectId) { await studio.loadMaterialGroups(projectId: studio.projectId) }
      .sheet(item: $detail) { MaterialDetail(item: $0) }
      .sheet(item: $selection, onDismiss: { if started { dismiss() } }, content: { choice in
        FilmDraft(project: studio.projectId, ids: choice.ids) { started = true }
      })
      .onChange(of: studio.media.map(\.id)) { _, ids in
        selected.removeAll { !ids.contains($0) }
        if ids.isEmpty { selecting = false }
      }
    }.interactiveDismissDisabled(deleting)
  }

  private var actions: some View {
    VStack(spacing: 10) {
      HStack {
        Button {
          notice = ""
          Task {
            let job = await studio.run("/api/projects/" + studio.projectId + "/topics",
              payload: [String: String](), label: "正在找选题…")
            if job?.status != "done" {
              notice = job?.error ?? studio.error ?? "未找到选题，请稍后重试。"
            } else if studio.ideas.isEmpty {
              notice = "暂时没有新选题，试试再补充一些素材。"
            }
          }
        } label: {
          Label("找选题", systemImage: "lightbulb")
        }.buttonStyle(Primary())
        Button {
          notice = ""
          Task { await studio.organizeMaterials(projectId: studio.projectId, force: true) }
        } label: {
          Label("重新整理", systemImage: "sparkles")
        }.buttonStyle(Secondary(expand: true))
      }.disabled(!studio.online || studio.busy != nil || studio.organizingMaterials)
      if !studio.ideas.isEmpty {
        NavigationLink { IdeaPicker() } label: {
          HStack {
            Text("查看选题 · \(studio.ideas.count)")
            Spacer()
            Image(systemName: "chevron.right").font(.caption.bold())
          }
        }.buttonStyle(Secondary(expand: true))
      }
    }
  }

  private var selectionBar: some View {
    HStack(spacing: 14) {
      Button("删除", role: .destructive) { confirming = true }
        .buttonStyle(Secondary()).disabled(!studio.online)
      Button("引用到对话") {
        studio.references[studio.conversationID] = selected
        dismiss()
      }.buttonStyle(Secondary())
      Button(deleting ? "正在删除…" : "制作视频") {
        selection = FilmSelection(ids: selected)
      }.buttonStyle(Primary())
    }
    .disabled(selected.isEmpty || deleting)
    .padding().background(.bar)
    .confirmationDialog("永久删除这 \(selected.count) 份素材？", isPresented: $confirming,
      titleVisibility: .visible) {
      Button("确认删除", role: .destructive) { Task { await deleteSelection() } }
    } message: { Text("已被作品引用的素材可能无法删除。") }
  }

  private func deleteSelection() async {
    guard let api = studio.api, !deleting else { return }
    deleting = true
    defer { deleting = false }
    var problem: String?
    for id in selected {
      do {
        try await api.delete("/api/materials/" + id)
        selected.removeAll { $0 == id }
      } catch {
        problem = error.localizedDescription
        if error is URLError { break }
      }
    }
    await studio.refresh()
    selecting = !selected.isEmpty
    notice = problem.map { "\(selected.count) 份未删除：\($0)" } ?? "已删除所选素材"
  }

  private var materialById: [String: Material] {
    Dictionary(uniqueKeysWithValues: studio.media.map { ($0.id, $0) })
  }

  private var resolvedDays: [MaterialDayGroup] {
    let valid = Set(studio.media.map(\.id))
    let filtered: [MaterialDayGroup] = studio.materialGroups.compactMap { day in
      let categories: [MaterialCategoryGroup] = day.categories.compactMap { cat in
        let ids = cat.materialIds.filter { valid.contains($0) }
        return ids.isEmpty ? nil : MaterialCategoryGroup(name: cat.name, source: cat.source, materialIds: ids)
      }
      return categories.isEmpty ? nil : MaterialDayGroup(date: day.date, categories: categories)
    }
    let covered = Set(filtered.flatMap { $0.categories.flatMap(\.materialIds) })
    let uncovered = studio.media.filter { !covered.contains($0.id) }
    if filtered.isEmpty {
      return MaterialDayGroup.fallback(from: studio.media)
    }
    if uncovered.isEmpty {
      return filtered
    }
    // Merge newly added materials not yet reflected in cached server groups.
    var byDate = Dictionary(uniqueKeysWithValues: filtered.map { ($0.date, $0.categories) })
    for extraDay in MaterialDayGroup.fallback(from: uncovered) {
      var cats = byDate[extraDay.date] ?? []
      for extraCat in extraDay.categories {
        if let idx = cats.firstIndex(where: { $0.name == extraCat.name }) {
          let merged = cats[idx].materialIds + extraCat.materialIds
          cats[idx] = MaterialCategoryGroup(name: cats[idx].name, source: cats[idx].source, materialIds: merged)
        } else {
          cats.append(extraCat)
        }
      }
      byDate[extraDay.date] = cats
    }
    return byDate.keys.sorted { a, b in
      if a == "未知日期" { return false }
      if b == "未知日期" { return true }
      return a > b
    }.map { MaterialDayGroup(date: $0, categories: byDate[$0] ?? []) }
  }

  private var days: some View {
    ForEach(resolvedDays) { day in
      let total = day.categories.reduce(0) { $0 + $1.materialIds.count }
      VStack(alignment: .leading, spacing: 12) {
        HStack(alignment: .firstTextBaseline) {
          Text(MaterialDayGroup.displayTitle(for: day.date)).font(.title3.bold())
          Spacer()
          Text("\(total) 份").font(.caption).foregroundStyle(.secondary)
        }.padding(.top, 4)

        ForEach(day.categories) { category in
          let items = category.materialIds.compactMap { materialById[$0] }
          if !items.isEmpty {
            MaterialCategoryCard(category: category, items: items, selection: selecting ? selected : nil) { item in
              if !selecting {
                detail = item
              } else if let index = selected.firstIndex(of: item.id) {
                selected.remove(at: index)
              } else {
                selected.append(item.id)
              }
            }.disabled(deleting)
          }
        }
      }
    }
  }
}

struct StageBadge: View {
  let item: Material
  var body: some View {
    Text(item.stageLabel).font(.caption2.weight(.medium)).foregroundStyle(.white)
      .padding(.horizontal, 5).padding(.vertical, 3)
      .background(item.failed ? Color.brown : Color.black.opacity(0.65), in: RoundedRectangle(cornerRadius: 5))
      .padding(5)
  }
}

private struct MaterialCategoryCard: View {
  let category: MaterialCategoryGroup
  let items: [Material]
  let selection: [String]?
  let open: (Material) -> Void

  @ViewBuilder private func marker(_ item: Material, selected: [String]) -> some View {
    if let index = selected.firstIndex(of: item.id) {
      Text("\(index + 1)").font(.caption.bold()).foregroundStyle(Color.onInk)
        .frame(width: 26, height: 26).background(Color.ink, in: Circle())
        .overlay(Circle().stroke(Color.onInk, lineWidth: 2))
        .accessibilityLabel("第 \(index + 1) 份")
    } else {
      Circle().fill(.regularMaterial).frame(width: 24, height: 24)
        .overlay(Circle().stroke(Color.secondary)).accessibilityLabel("未选择")
    }
  }

  private var visualItems: [Material] {
    items.filter { [.photo, .screenshot, .video].contains($0.kind) }
  }
  private var textItems: [Material] {
    items.filter { ![.photo, .screenshot, .video].contains($0.kind) }
  }

  private var iconName: String {
    let name = category.name
    if name.contains("人") { return "person.2" }
    if name.contains("风") || name.contains("景") || name.contains("自然") { return "mountain.2" }
    if name.contains("截图") || name.contains("屏幕") || name.contains("文档") { return "rectangle.dashed" }
    if name.contains("语") || name.contains("音") { return "waveform" }
    if name.contains("食") || name.contains("咖啡") || name.contains("餐") { return "cup.and.saucer" }
    if name.contains("宠") || name.contains("动物") || name.contains("猫") || name.contains("狗") { return "pawprint" }
    if name.contains("建筑") || name.contains("街") || name.contains("场景") { return "building.2" }
    if name.contains("链接") { return "link" }
    if name.contains("随记") || name.contains("笔记") { return "text.alignleft" }
    return items.first?.kind.icon ?? "square.stack"
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack(spacing: 8) {
        Image(systemName: iconName)
          .font(.caption.bold())
          .foregroundStyle(Color.ink)
          .frame(width: 26, height: 26)
          .background(Color.wash, in: RoundedRectangle(cornerRadius: 8))
        Text(category.name == "笔记" ? "随记" : category.name).font(.subheadline.bold())
        Text("\(items.count)").font(.caption).foregroundStyle(.secondary)
          .padding(.horizontal, 7).padding(.vertical, 2)
          .background(Color.canvas, in: Capsule())
        Spacer()
        if category.source == "ai" {
          Label("AI 归类", systemImage: "sparkles")
            .font(.caption2).foregroundStyle(Color.ink.opacity(0.85))
        }
      }

      if !visualItems.isEmpty {
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
          ForEach(visualItems) { item in
            Button { open(item) } label: {
              ZStack(alignment: .bottomLeading) {
                if item.kind == .video {
                  MessagePreview(kind: .video, path: "/api/materials/" + item.id + "/file")
                } else {
                  RemoteImage(path: "/api/materials/" + item.id + "/file")
                }
                if item.kind == .screenshot {
                  Text("截图").font(.system(size: 10, weight: .semibold)).foregroundStyle(.white)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(.black.opacity(0.55), in: Capsule())
                    .padding(6)
                }
              }
              .aspectRatio(1, contentMode: .fill)
              .clipShape(RoundedRectangle(cornerRadius: 12))
              .overlay(alignment: .bottomTrailing) {
                if let selection { marker(item, selected: selection).padding(6) } else { StageBadge(item: item) }
              }
            }.buttonStyle(.plain).accessibilityLabel(item.text ?? item.filename ?? item.kind.label)
              .accessibilityValue(item.stageLabel)
              .accessibilityAddTraits(selection?.contains(item.id) == true ? .isSelected : [])
          }
        }
      }

      if !visualItems.isEmpty && !textItems.isEmpty {
        Divider()
      }

      if !textItems.isEmpty {
        VStack(spacing: 10) {
          ForEach(Array(textItems.enumerated()), id: \.element.id) { idx, item in
            if idx != 0 { Divider() }
            Button { open(item) } label: {
              HStack(spacing: 10) {
                Image(systemName: item.kind.icon).font(.subheadline).foregroundStyle(Color.ink)
                  .frame(width: 34, height: 34)
                  .background(Color.wash, in: RoundedRectangle(cornerRadius: 10))
                VStack(alignment: .leading, spacing: 3) {
                  Text(item.text?.isEmpty == false ? item.text! : item.kind.label)
                    .font(.subheadline).lineLimit(2).multilineTextAlignment(.leading)
                  HStack(spacing: 5) {
                    Text(timeLabel(for: item))
                    if (item.text?.count ?? 0) > 60 { Text("已截取") }
                    Text(item.stageLabel)
                  }.font(.caption2).foregroundStyle(.secondary)
                }
                Spacer()
                if let selection {
                  marker(item, selected: selection)
                } else {
                  Image(systemName: "chevron.right").font(.caption2).foregroundStyle(.tertiary)
                }
              }.frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain)
          }
        }
      }
    }.card()
  }

  private func timeLabel(for item: Material) -> String {
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let basic = Date.ISO8601FormatStyle()
    if let date = (try? precise.parse(item.capturedAt)) ?? (try? basic.parse(item.capturedAt)) {
      return item.kind.label + " · " + date.formatted(date: .omitted, time: .shortened)
    }
    return item.kind.label
  }
}
struct FailedUpload: View {
  @Environment(Studio.self) private var studio
  let item: Upload
  @State private var text = ""
  @State private var editing = false
  @State private var deleting = false

  private func retry(_ revision: String? = nil) {
    do {
      try studio.queue.retry(item, text: revision)
      Task { await studio.drain() }
    } catch { studio.report(error) }
  }

  var body: some View {
    VStack(alignment: .trailing) {
      if let reason = item.failure { Text(reason).font(.footnote).foregroundStyle(.red) }
      HStack {
        if item.failure != nil && item.rejected != true { Button("重试") { retry() } }
        if item.failure != nil && item.attachments != nil {
          Button("编辑") { text = item.text ?? ""; editing = true }
        }
        Button("删除", role: .destructive) { deleting = true }
      }.buttonStyle(Secondary())
    }
    .alert("修改后重新发送", isPresented: $editing) {
      TextField("消息", text: $text)
      Button("取消", role: .cancel) {}
      Button("发送") { retry(text.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }
    .confirmationDialog("删除待发消息？已上传的素材仍会保留。", isPresented: $deleting, titleVisibility: .visible) {
      Button("删除", role: .destructive) {
        guard !studio.queue.inFlight(item) else { return }
        do { try studio.queue.remove(item); Task { await studio.drain() } }
        catch { studio.report(error) }
      }
    }
  }
}

struct PendingList: View {
  @Environment(Studio.self) var studio
  var body: some View {
    ForEach(studio.pendingUploads) { item in
      HStack {
        Image(systemName: item.kind.icon)
        VStack(alignment: .leading) {
          Text(item.text ?? item.kind.label).lineLimit(2)
          if (item.text?.count ?? 0) > 60 { Text("已截取").font(.caption) }
          Text(studio.queue.status(item)).font(.caption)
            .foregroundStyle(item.failure == nil ? Color.secondary : .orange)
        }
        Spacer()
        if studio.queue.sending == item.id {
          ProgressView()
        } else if item.failure != nil {
          FailedUpload(item: item)
        }
      }.card()
    }
  }
}
struct MaterialRow: View {
  @Environment(Studio.self) var studio
  let item: Material
  @State private var detail = false
  var body: some View {
    Button {
      detail = true
    } label: {
      HStack(spacing: 12) {
        if [.photo, .screenshot].contains(item.kind) {
          RemoteImage(path: "/api/materials/" + item.id + "/file").frame(width: 58, height: 58)
            .clipShape(RoundedRectangle(cornerRadius: 11))
        } else {
          Image(systemName: item.kind.icon).foregroundStyle(Color.ink).frame(
            width: 46, height: 46
          ).background(Color.wash, in: RoundedRectangle(cornerRadius: 13))
        }
        VStack(alignment: .leading, spacing: 5) {
          Text(item.text ?? item.kind.label).lineLimit(2).font(.body.weight(.medium))
          if (item.text?.count ?? 0) > 60 { Text("已截取").font(.caption) }
          let subtitle = [item.kind.label, Material.localTimestamp(item.capturedAt), item.stageLabel]
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
          Text(subtitle).font(.caption).foregroundStyle(.secondary)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
      }.card()
    }.buttonStyle(.plain).sheet(isPresented: $detail) { MaterialDetail(item: item) }
  }
}

extension Material {
  static func localTimestamp(_ raw: String, timeZone: TimeZone = .current) -> String {
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let basic = Date.ISO8601FormatStyle()
    guard let date = (try? precise.parse(raw)) ?? (try? basic.parse(raw)) else {
      return String(raw.prefix(16)).replacingOccurrences(of: "T", with: " ")
    }
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = timeZone
    let c = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
    guard let y = c.year, let m = c.month, let d = c.day, let h = c.hour, let min = c.minute else {
      return date.formatted(date: .numeric, time: .shortened)
    }
    return String(format: "%04d-%02d-%02d %02d:%02d", y, m, d, h, min)
  }
}
@MainActor private enum RemoteImageCache {
  static let shared = NSCache<NSString, UIImage>()
}

struct RemoteImage: View {
  var fit = false
  @Environment(Studio.self) var studio
  let path: String
  @State private var image: UIImage?
  var body: some View {
    GeometryReader { geo in
      if let image {
        Image(uiImage: image).resizable().aspectRatio(contentMode: fit ? .fit : .fill).frame(
          width: geo.size.width, height: geo.size.height
        ).clipped()
      } else {
        Color.primary.opacity(0.05).overlay { Image(systemName: "photo").foregroundStyle(.secondary) }
      }
    }.task(id: "\(path)|\(studio.api?.pairing.base.absoluteString ?? "")|\(studio.online)") {
      let key = path as NSString
      if let cached = RemoteImageCache.shared.object(forKey: key) { image = cached; return }
      guard let data = try? await studio.api?.image(path), let decoded = UIImage(data: data) else { return }
      RemoteImageCache.shared.setObject(decoded, forKey: key)
      image = decoded
    }
  }
}

/// 统一的作品封面/预览缩略图：未生成或加载失败时显示柔和渐变胶片占位，不露纯色块或破图。
struct WorkCover: View {
  @Environment(Studio.self) private var studio
  var path: String?
  var fit = false
  var duration: Double? = nil
  var playable = false
  var failed = false
  var width: CGFloat = 56
  var height: CGFloat = 72
  var cornerRadius: CGFloat = 11
  @State private var image: UIImage?

  var body: some View {
    ZStack {
      placeholder
      if let image {
        Image(uiImage: image)
          .resizable()
          .aspectRatio(contentMode: fit ? .fit : .fill)
          .frame(width: width, height: height)
          .clipped()
      }
      if playable && image != nil {
        Image(systemName: "play.fill")
          .font(.system(size: 11, weight: .bold))
          .foregroundStyle(.white)
          .padding(7)
          .background(.black.opacity(0.42), in: Circle())
          .accessibilityHidden(true)
      }
    }
    .frame(width: width, height: height)
    .clipShape(RoundedRectangle(cornerRadius: cornerRadius, style: .continuous))
    .overlay(
      RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
        .stroke(failed && image == nil ? Color.red.opacity(0.28) : Color.hairline, lineWidth: 1)
    )
    .overlay(alignment: .bottomTrailing) {
      if let duration, duration > 0 {
        Text(clock(duration))
          .font(.caption2.monospacedDigit().bold())
          .foregroundStyle(.white)
          .padding(.horizontal, 5).padding(.vertical, 2)
          .background(.black.opacity(0.58), in: Capsule())
          .padding(4)
          .dynamicTypeSize(...DynamicTypeSize.large)
      }
    }
    .task(id: "\(path ?? "")|\(studio.api?.pairing.base.absoluteString ?? "")|\(studio.online)") {
      guard let path else { image = nil; return }
      let key = path as NSString
      if let cached = RemoteImageCache.shared.object(forKey: key) { image = cached; return }
      image = nil
      guard let data = try? await studio.api?.image(path), let decoded = UIImage(data: data) else { return }
      RemoteImageCache.shared.setObject(decoded, forKey: key)
      image = decoded
    }
  }

  private var placeholder: some View {
    ZStack {
      LinearGradient(
        colors: failed
          ? [Color.red.opacity(0.08), Color.red.opacity(0.16)]
          : [Color.wash, Color.primary.opacity(0.09)],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
      )
      Image(systemName: failed ? "exclamationmark.triangle.fill" : "film")
        .font(.system(size: min(width, height) * 0.34, weight: .medium))
        .foregroundStyle(failed ? Color.red : Color.secondary.opacity(0.85))
    }
    .accessibilityHidden(true)
  }
}
