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

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          MaterialsView(close: { dismiss() })
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 18).padding(.vertical, 14)
      }
      .background(Color.canvas)
      .refreshable {
        await studio.refresh()
        await studio.drain()
        await studio.loadMaterialGroups(projectId: studio.projectId)
      }
      .navigationTitle("素材")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
        ToolbarItem(placement: .primaryAction) {
          if studio.organizingMaterials {
            ProgressView()
          } else if !studio.media.isEmpty {
            Button {
              Task { await studio.organizeMaterials(projectId: studio.projectId, force: true) }
            } label: {
              Label("重新整理", systemImage: "sparkles")
            }
            .disabled(!studio.online)
            .accessibilityLabel("AI 重新整理素材")
          }
        }
      }
      .task(id: studio.projectId) {
        let id = studio.projectId
        guard !id.isEmpty else { return }
        // 只读分组，不自动调用模型整理；需要时由列表顶部那颗按钮触发。
        await studio.loadMaterialGroups(projectId: id)
      }
    }.tint(.primary)
  }
}

struct MaterialsView: View {
  @Environment(Studio.self) var studio
  var close: (() -> Void)? = nil
  @State private var detail: Material?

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

  var body: some View {
    PendingList()
    if studio.organizingMaterials {
      HStack(spacing: 9) {
        ProgressView().controlSize(.small).tint(Color.ink)
        Text("正在按内容整理素材…").font(.caption).foregroundStyle(.secondary)
      }
      .padding(.horizontal, 14).padding(.vertical, 10)
      .background(Color.card, in: Capsule())
      .overlay(Capsule().stroke(Color.hairline))
    }
    if studio.media.isEmpty && studio.pendingUploads.isEmpty {
      ContentUnavailableView(
        "还没有素材", systemImage: "photo.stack",
        description: Text("回到对话，发一张照片或记下一句话。\n素材会按日期和内容分组。"))
      Button("去发素材") {
        if let close { close() } else { studio.activeSheet = nil }
      }.buttonStyle(Primary())
    }
    if !studio.media.isEmpty { TopicButton() }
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
            MaterialCategoryCard(category: category, items: items) { detail = $0 }
          }
        }
      }
    }
    .sheet(item: $detail) { MaterialDetail(item: $0) }
  }
}

struct StageBadge: View {
  let item: Material
  var body: some View {
    Group {
      if item.analyzing {
        ProgressView().controlSize(.mini).tint(.white)
          .frame(width: 19, height: 19)
          .background(.black.opacity(0.45), in: Circle())
      } else if item.failed {
        Image(systemName: "exclamationmark.triangle.fill")
          .font(.system(size: 9, weight: .bold)).foregroundStyle(.white)
          .frame(width: 19, height: 19)
          .background(Color.orange, in: Circle())
      } else if item.processed {
        Image(systemName: "checkmark")
          .font(.system(size: 9, weight: .bold)).foregroundStyle(Color.onInk)
          .frame(width: 19, height: 19)
          .background(Color.ink.opacity(0.7), in: Circle())
      }
    }
    .padding(5)
    .accessibilityLabel(item.analyzing ? "正在识别" : item.failed ? "识别失败" : "已识别")
  }
}

private struct MaterialCategoryCard: View {
  let category: MaterialCategoryGroup
  let items: [Material]
  let open: (Material) -> Void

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
        Text(category.name).font(.subheadline.bold())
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
              .overlay(alignment: .bottomTrailing) { StageBadge(item: item) }
            }.buttonStyle(.plain).accessibilityLabel(item.text ?? item.filename ?? item.kind.label)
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
                    if item.kind == .voice {
                      if item.analyzing {
                        ProgressView().controlSize(.mini)
                      } else if item.processed {
                        Image(systemName: "checkmark.circle.fill")
                      }
                    }
                  }.font(.caption2).foregroundStyle(.secondary)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.caption2).foregroundStyle(.tertiary)
              }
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
      Text(item.failure ?? "").foregroundStyle(.red)
      HStack {
        if item.rejected != true { Button("重试") { retry() } }
        if item.attachments != nil {
          Button("编辑") { text = item.text ?? ""; editing = true }
        }
        Button("删除", role: .destructive) { deleting = true }
      }
    }
    .alert("修改后重新发送", isPresented: $editing) {
      TextField("消息", text: $text)
      Button("取消", role: .cancel) {}
      Button("发送") { retry(text.trimmingCharacters(in: .whitespacesAndNewlines)) }
    }
    .confirmationDialog("删除待发消息？已上传的素材仍会保留。", isPresented: $deleting, titleVisibility: .visible) {
      Button("删除", role: .destructive) {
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
          Text(item.kind.label + " · " + item.capturedAt.prefix(10)).font(.caption).foregroundStyle(
            .secondary)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
      }.card()
    }.buttonStyle(.plain).sheet(isPresented: $detail) { MaterialDetail(item: item) }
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
    }.task(id: path) {
      let key = path as NSString
      if let cached = RemoteImageCache.shared.object(forKey: key) { image = cached; return }
      guard let data = try? await studio.api?.image(path), let decoded = UIImage(data: data) else { return }
      RemoteImageCache.shared.setObject(decoded, forKey: key)
      image = decoded
    }
  }
}
