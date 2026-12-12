import AVKit
import SwiftUI

struct OpeningPicker: View {
  let photos: [Material]
  let videos: [Material]
  @Binding var clips: [Original]
  @Binding var editing: Original?

  private func captured(_ item: Material) -> String {
    let date = (try? Date(item.capturedAt, strategy: .iso8601.time(includingFractionalSeconds: true)))
      ?? (try? Date(item.capturedAt, strategy: .iso8601))
    return date?.formatted(date: .abbreviated, time: .shortened) ?? item.capturedAt
  }

  private var selectedImages: Binding<[String]> {
    Binding(get: { clips.map(\.materialId) }) { ids in
      clips = ids.map { Original(materialId: $0, kind: "image", start: 0, end: 2) }
    }
  }

  var body: some View {
    Section {
      if let video = clips.first, video.kind == "video" {
        Button { editing = video } label: {
          Label("原片 · " + video.rangeLabel + "　调整", systemImage: "scissors")
        }
      } else if !photos.isEmpty {
        PhotoStrip(photos: photos, images: selectedImages, limit: 2)
      }
      if !videos.isEmpty {
        Menu {
          ForEach(Array(videos.enumerated()), id: \.element.id) { i, item in
            Button("视频 \(i + 1) · " + captured(item)) {
              editing = Original(materialId: item.id, kind: "video", start: 0, end: 0)
            }
          }
        } label: { Label("从项目视频截取片段", systemImage: "film") }
      }
      if !clips.isEmpty { Button("清除片头") { clips = [] }.foregroundStyle(.secondary) }
    } header: { Text("手选画面 · 可选") }
      footer: { Text("选后可指定配给哪句。默认放片头：一段视频保留原声，或 1–2 张图片，每张 2 秒。") }

  }
}

struct OriginalLink: View {
  let clip: Original
  var pause: () -> Void = {}
  @State private var showing = false
  var body: some View {
    Button {
      pause()
      showing = true
    } label: {
      Label(clip.kind == "video" ? "回看原片 · " + clip.rangeLabel : "查看原图", systemImage: "arrow.up.right.square")
        .font(.subheadline)
    }.sheet(isPresented: $showing) { NavigationStack { OriginalPreview(clip: clip) } }
  }
}

struct OriginalPreview: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  @State var clip: Original
  var save: ((Original) -> Void)?
  @State private var player: AVPlayer?
  @State private var image: UIImage?
  @State private var duration = 0.0
  @State private var failed = false

  private func seek(_ position: Double, preview: Bool = false) {
    guard let player, position.isFinite else { return }
    player.pause()
    player.currentItem?.forwardPlaybackEndTime = preview || save == nil
      ? CMTime(seconds: clip.end, preferredTimescale: 600) : .invalid
    player.seek(to: CMTime(seconds: position, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
    if preview { player.play() }
  }

  var body: some View {
    ScrollView {
      VStack(spacing: 16) {
        if failed {
          ContentUnavailableView("原件缺失或无法播放", systemImage: "exclamationmark.triangle")
        } else if let image {
          Image(uiImage: image).resizable().scaledToFit()
        } else if let player {
          VideoPlayer(player: player).frame(height: 330).clipShape(RoundedRectangle(cornerRadius: 16))
          if let save {
            HStack {
              point("起点", time: $clip.start)
              point("终点", time: $clip.end)
            }
            Text(clip.sentence == nil ? "截取 0.5–15 秒，保留原声。确认后替换已选片头。" : "截取 0.5–15 秒，自动变速适配本句，保留旁白。").font(.footnote).foregroundStyle(.secondary)
            Button(clip.sentence.map { "配给第 \($0 + 1) 句" } ?? "用作片头") { player.pause(); save(clip); dismiss() }
              .buttonStyle(Primary()).disabled(!clip.valid(for: duration))
          } else {
            Text("成片使用了 " + clip.rangeLabel)
          }
          Button("播放选段") { seek(clip.start, preview: true) }
            .buttonStyle(.bordered).disabled(!clip.valid(for: duration))
        } else { ProgressView("读取原件…") }
      }.padding()
    }.navigationTitle(save != nil ? "截取视频" : clip.kind == "video" ? "查看原片" : "查看原图")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { if save == nil { Button("关闭") { dismiss() } } }
    .task {
      guard let api = studio.api else { failed = true; return }
      let path = "/api/materials/" + clip.materialId + "/file"
      do {
        if clip.kind == "image" {
          image = UIImage(data: try await api.data(path))
          failed = image == nil
        } else {
          let video = api.video(path)
          guard let asset = video.currentItem?.asset else { failed = true; return }
          duration = try await asset.load(.duration).seconds
          guard duration.isFinite && duration > 0 else { failed = true; return }
          if clip.end == 0 { clip.end = min(5, floor(duration * 100) / 100) }
          player = video
          seek(clip.start)
        }
      } catch { failed = true }
    }.onDisappear { player?.pause() }
  }

  private func point(_ title: String, time: Binding<Double>) -> some View {
    VStack(alignment: .leading) {
      Text(title + "（秒）").font(.footnote)
      TextField(title, value: time, format: .number.precision(.fractionLength(0...2)))
        .keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
        .onChange(of: time.wrappedValue) { _, value in seek(value) }
      Button("设为当前时间") {
        if let value = player?.currentTime().seconds, value.isFinite { time.wrappedValue = floor(value * 100) / 100 }
      }.font(.caption)
    }
  }
}

struct PlacementSection: View {
  @Binding var clips: [Original]
  let lines: [String]
  @Binding var editing: Original?

  var body: some View {
    let opening = clips.filter { $0.sentence == nil }
    let count = clips.count - opening.count
    Section {
      ForEach(clips) { clip in
        VStack(alignment: .leading, spacing: 8) {
          HStack {
            if clip.kind == "image" {
              RemoteImage(path: "/api/materials/" + clip.id + "/file")
                .frame(width: 38, height: 48).clipShape(RoundedRectangle(cornerRadius: 6))
              OriginalLink(clip: clip)
            } else {
              Button("调整 · " + clip.rangeLabel) { editing = clip }
            }
            Spacer()
            Button("移除") { clips.removeAll { $0.id == clip.id } }.foregroundStyle(.secondary)
          }.buttonStyle(.borderless)
          Picker("位置", selection: Binding(get: { clip.sentence }, set: { value in
            if let i = clips.firstIndex(where: { $0.id == clip.id }) { clips[i].sentence = value }
          })) {
            if clip.sentence == nil || opening.isEmpty || (clip.kind == "image" && opening.count == 1 && opening.first?.kind == "image") {
              Text("片头 · 旁白之前").tag(nil as Int?)
            }
            ForEach(lines.indices, id: \.self) { i in
              if clip.sentence == i || ((clip.sentence != nil || count < 12) && !clips.contains(where: { $0.sentence == i })) {
                Text("第 \(i + 1) 句 · " + lines[i]).tag(Optional(i))
              }
            }
          }.pickerStyle(.menu)
        }
      }
    } header: { Text("已选画面 · \(clips.count)") }
      footer: {
        if count > 0 { Text("正文素材随句子展示，视频自动变速，保留旁白和配乐。") }
      }
  }
}
