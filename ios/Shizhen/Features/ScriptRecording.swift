import AVKit
import SwiftUI

extension ParsedScript {
  /// 按每秒约四个字给出试读参考，不改变实际提词速度。
  var readTime: String {
    let seconds = max(1, (template.count + 3) / 4)
    return seconds < 60 ? "约 \(seconds) 秒" : "约 \(clock(Double(seconds)))"
  }
}

/// 重录时保留上一条，直到收到新片；交给输入框后，文件由输入框管理。
struct RecordedClip {
  private(set) var take: Take?

  mutating func replace(with next: Take?) {
    guard let next else { return }
    discard()
    take = Take(kind: .video, url: next.url, displayName: "口播录像")
  }

  mutating func transfer() -> Take? {
    defer { take = nil }
    return take
  }

  mutating func discard() {
    if let file = transfer() { ComposerFiles.discard([file]) }
  }
}

struct ScriptTake: View {
  nonisolated static let defaultMessage = "请把这段口播剪成视频，保留我的原声，配上字幕。"

  @Environment(Studio.self) private var studio
  let script: String
  let project: String
  let completion: (Take?) -> Void
  @State private var shooting = false
  @State private var clip = RecordedClip()
  @State private var message = ScriptTake.defaultMessage
  @State private var saving = false
  @State private var problem = ""
  @State private var discarding = false

  nonisolated static func mergeDraft(message: String, into existing: String) -> String? {
    let trimmed = message.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed != defaultMessage else { return nil }
    if existing.isEmpty { return trimmed }
    if existing.hasSuffix(trimmed) { return existing }
    return existing + "\n" + trimmed
  }

  var body: some View {
    ZStack {
      if shooting {
        CameraView(script: script) { take in
          clip.replace(with: take)
          shooting = false
        }
      } else if let take = clip.take {
        preview(take)
      } else {
        ScriptReader(script: script, record: { shooting = true }, close: { completion(nil) })
      }
    }
    .interactiveDismissDisabled(clip.take != nil)
    .onDisappear { if !saving { clip.discard() } }
  }

  private var instructions: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("想怎么剪？").font(.headline)
      TextField("给助手的要求", text: $message, axis: .vertical)
        .lineLimit(2...6).lineSpacing(4)
      Divider()
      Text(studio.online ? "发送到当前对话。等助手给出提议，再点「开始制作」。" : "先保存在手机上，连回 Mac 后自动发送。")
        .font(.footnote).foregroundStyle(.secondary)
    }.card()
  }

  private func preview(_ take: Take) -> some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          ClipPlayer(url: take.url).id(take.url)
          instructions
          if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
        }.padding(.horizontal, 18).padding(.vertical, 10)
      }
      .scrollDismissesKeyboard(.interactively)
      .background(Color.canvas)
      .safeAreaInset(edge: .bottom) {
        HStack {
          Button {
            problem = ""
            shooting = true
          } label: {
            Label("重录", systemImage: "arrow.counterclockwise")
          }.buttonStyle(Secondary(expand: true))
          Button {
            let key = "ideaDraft." + studio.conversationID
            let existing = UserDefaults.standard.string(forKey: key) ?? ""
            if let merged = Self.mergeDraft(message: message, into: existing) {
              UserDefaults.standard.set(merged, forKey: key)
            }
            completion(clip.transfer())
          } label: {
            Label("只附加录像", systemImage: "plus.bubble")
          }.buttonStyle(Secondary(expand: true))
            .disabled((studio.attachments[studio.conversationID]?.count ?? 0) >= ComposerFiles.limit)
            .accessibilityHint("只添加录像，稍后和其他素材一起发送")
        }.padding(.horizontal, 18).padding(.vertical, 10).background(.bar)
      }
      .navigationTitle("口播回看").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("取消") { discarding = true }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button(saving ? "保存中…" : studio.online ? "发送给助手" : "存入待发") {
            send(take)
          }.disabled(saving)
        }
      }
      .disabled(saving)
      .confirmationDialog("丢弃这段录像？", isPresented: $discarding, titleVisibility: .visible) {
        Button("丢弃并返回口播稿", role: .destructive) { clip.discard() }
        Button("丢弃并关闭", role: .destructive) {
          clip.discard()
          completion(nil)
        }
        Button("继续查看", role: .cancel) {}
      }
    }
  }

  private func send(_ take: Take) {
    guard !saving else { return }
    saving = true
    problem = ""
    Task {
      defer { saving = false }
      do {
        try await studio.queue.enqueueMessage(project: project,
          text: message.trimmingCharacters(in: .whitespacesAndNewlines), files: [take], conversationId: studio.conversationID)
        completion(nil)
        clip.discard()
        Task { await studio.drain() }
      } catch { problem = error.localizedDescription }
    }
  }
}

private struct ClipPlayer: View {
  let url: URL
  @State private var player: AVPlayer?
  @State private var length = ""
  @State private var playing = false

  var body: some View {
    VStack(spacing: 8) {
      Color.black.aspectRatio(9 / 16, contentMode: .fit)
        .overlay { VideoPlayer(player: player) }
        .clipShape(RoundedRectangle(cornerRadius: 18))
        .frame(maxHeight: 370)
      HStack {
        Text("原片 · " + length).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
        Spacer()
        Button {
          guard let player else { return }
          if playing { player.pause() } else {
            if let duration = player.currentItem?.duration, player.currentTime() >= duration { player.seek(to: .zero) }
            player.play()
          }
        } label: {
          Label(playing ? "暂停" : "播放", systemImage: playing ? "pause.fill" : "play.fill")
        }.buttonStyle(Secondary())
      }.padding(.horizontal, 4)
    }
    .task {
      let video = AVPlayer(url: url)
      player = video
      if let asset = video.currentItem?.asset, let duration = try? await asset.load(.duration) {
        length = clock(duration.seconds)
      }
      for await state in video.publisher(for: \.timeControlStatus).values { playing = state == .playing }
    }
    .onDisappear { player?.pause() }
  }
}

private struct ScriptReader: View {
  let script: String
  let record: () -> Void
  let close: () -> Void
  @AppStorage("prompter.size") private var size = 24.0
  @State private var copied = false

  var body: some View {
    let parsed = ParsedScript(script)
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          HStack {
            Label("\(parsed.template.count) 字 · \(parsed.readTime)", systemImage: "clock")
              .font(.subheadline).foregroundStyle(.secondary)
            Spacer()
            Button {
              UIPasteboard.general.string = script
              copied = true
            } label: {
              Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
            }.buttonStyle(Secondary())
          }
          Text(script).font(.system(size: size, weight: .medium))
            .lineSpacing(size * 0.42).textSelection(.enabled)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
        }.padding(.horizontal, 24).padding(.vertical, 16)
      }
      .background(Color.canvas)
      .safeAreaInset(edge: .bottom) {
        VStack(spacing: 14) {
          HStack {
            Text("提词字号").font(.subheadline.weight(.medium))
            Spacer()
            fontButton("textformat.size.smaller", by: -2)
            Text("\(Int(size))").font(.headline.monospacedDigit()).frame(minWidth: 36)
            fontButton("textformat.size.larger", by: 2)
          }
          Button(action: record) {
            Label("打开提词器", systemImage: "video.fill")
          }.buttonStyle(Primary())
          Text("进入相机后点红色按钮开录，录完可回看、重录。")
            .font(.footnote).foregroundStyle(.secondary)
        }.padding(.horizontal, 20).padding(.vertical, 14).background(.bar)
      }
      .navigationTitle("口播稿").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .confirmationAction) { Button("完成", action: close) }
      }
    }
  }

  private func fontButton(_ symbol: String, by delta: Double) -> some View {
    Button { size += delta } label: {
      Image(systemName: symbol).frame(width: 44, height: 44).background(Color.wash, in: Circle())
    }.disabled(!(16...40).contains(size + delta)).accessibilityLabel(delta < 0 ? "缩小字号" : "放大字号")
  }
}
