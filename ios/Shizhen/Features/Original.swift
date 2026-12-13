import AVKit
import SwiftUI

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
          if save != nil {
            HStack {
              point("起点", time: $clip.start)
              point("终点", time: $clip.end)
            }
            Text(clip.sentence == nil ? "截取 0.5–15 秒，保留原声。确认后替换已选片头。" : "截取 0.5–15 秒，自动变速适配本句，保留旁白。").font(.footnote).foregroundStyle(.secondary)
          } else {
            Text("成片使用了 " + clip.rangeLabel)
          }
          Button("播放选段") { seek(clip.start, preview: true) }
            .buttonStyle(.bordered).disabled(!clip.valid(for: duration))
        } else { ProgressView("读取原件…") }
      }.padding()
    }.navigationTitle(save != nil ? "截取视频" : clip.kind == "video" ? "查看原片" : "查看原图")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar {
        if let save {
          ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
          ToolbarItem(placement: .confirmationAction) {
            Button("使用") { player?.pause(); save(clip); dismiss() }.disabled(!clip.valid(for: duration))
          }
        } else {
          ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
        }
      }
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
