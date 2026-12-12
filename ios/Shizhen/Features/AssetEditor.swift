import AVKit
import PhotosUI
import SwiftUI

struct AssetEditor: View {
  @Environment(Studio.self) private var studio
  let work: Work
  let version: Int
  let cue: AssetGroup.Cue?
  let voices: [AssetGroup.Voice]
  let accepted: () -> Void
  @State private var choice = ""
  @State private var photo: PhotosPickerItem?
  @State private var issue: String?
  @State private var sending = false
  @State private var importing = false
  @State private var previewID = UUID()
  @State private var previewFile: URL?
  @State private var player: AVPlayer?
  @State private var previewError: String?

  private var target: AssetGroup.Target? { cue?.target }
  private var shot: Bool { target?.action == "shot" }
  private var images: [Material] {
    studio.materials.filter {
      $0.projectId == work.projectId && $0.id != target?.materialId &&
        $0.file != nil && ($0.kind == .photo || $0.kind == .screenshot)
    }
  }

  var body: some View {
    Form {
      if let cue {
        Section("仅修改这一处 · \(clock(cue.atSec))") { Text(cue.label) }
        if shot {
          Section("希望画面怎么改？") {
            TextField("例如：突出界面上的保存按钮", text: $choice, axis: .vertical)
              .lineLimit(3...8)
          }
        } else {
          Section("项目中的图片") {
            PhotosPicker(selection: $photo, matching: .images) { [importing] in
              Label(importing ? "正在导入…" : "从相册添加到素材库", systemImage: "photo.badge.plus")
            }.disabled(importing)
            if images.isEmpty {
              Text("添加图片并同步到 Mac 后，在这里选择。").font(.footnote).foregroundStyle(.secondary)
            } else {
              LazyVGrid(columns: [GridItem(.adaptive(minimum: 85))], spacing: 8) {
                ForEach(images) { m in
                  Button { select(m.id) } label: {
                    RemoteImage(path: "/api/materials/\(m.id)/file")
                      .frame(height: 96).clipShape(RoundedRectangle(cornerRadius: 10))
                      .overlay {
                        if choice == m.id {
                          RoundedRectangle(cornerRadius: 10).stroke(Color.ember, lineWidth: 3)
                        }
                      }
                  }.buttonStyle(.plain).accessibilityLabel(m.kind.label + " " + m.capturedAt)
                }
              }
            }
          }
        }
      } else {
        Section("Mac 本地配音") {
          ForEach(voices) { voice in
            Button { select(voice.id) } label: {
              HStack {
                Text(voice.title)
                Spacer()
                if choice == voice.id { Image(systemName: "checkmark") }
                else { Label("试听", systemImage: "play.fill").font(.subheadline).foregroundStyle(Color.ember) }
              }
            }.buttonStyle(.plain)
          }
        }
      }
      if !shot && !choice.isEmpty {
        Section(target == nil ? "用本片开头试听 · 最多 10 秒" : "片段预览") {
          sample
        }
      }
      Section {
        Button {
          player?.pause()
          sending = true
          Task { await submit() }
        } label: {
          HStack {
            if sending { ProgressView() }
            Text(sending ? "正在提交…" : shot ? "生成新版本" : "确认并生成新版本")
          }
        }
        .disabled(sending || importing || (!shot && player == nil) || studio.busy != nil || !studio.online ||
          studio.job(work.id)?.active == true || choice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        if let issue { Text(issue).foregroundStyle(.red) }
      } footer: {
        Text((target != nil ? "其他镜头和声音不变。" : work.current?.motion != nil
          ? "沿用分镜，按新旁白调整时长，生成小样。" : "按原始口播稿配音，保留剪辑和字幕。") + "保留 v\(version)。")
      }
    }
    .navigationTitle(target?.label ?? "更换全片配音")
    .task(id: previewID) { await loadPreview(previewID) }
    .onDisappear { clearPreview() }
    .onChange(of: photo) { _, item in
      guard let item else { return }
      importing = true
      Task {
        defer { importing = false; photo = nil }
        do {
          guard let file = try await item.loadTransferable(type: MediaFile.self) else {
            throw StudioError.message("请换一张图片")
          }
          defer { try? FileManager.default.removeItem(at: file.url) }
          try studio.save(kind: .photo, project: work.projectId, file: file.url)
          issue = nil
        } catch { issue = error.localizedDescription }
      }
    }
  }

  private struct Request: Encodable {
    let versionN: Int
    let segmentId: String?
    let overlayIndex: Int?
    let instruction, materialId, voice: String?
  }

  private var payload: Request {
    Request(versionN: version, segmentId: target?.segmentId, overlayIndex: target?.overlayIndex,
      instruction: shot ? choice : nil, materialId: target != nil && !shot ? choice : nil,
      voice: target == nil ? choice : nil)
  }

  @ViewBuilder private var sample: some View {
    if let previewError {
      Text(previewError).foregroundStyle(.secondary)
      Button("重试") { select(choice) }
    } else if let player {
      if target != nil {
        VideoPlayer(player: player).frame(height: 280)
      } else {
        TimelineView(.periodic(from: .now, by: 0.25)) { _ in
          let playing = player.timeControlStatus == .playing
          let end = player.currentItem?.duration.seconds ?? 0
          let now = player.currentTime().seconds
          HStack {
            Button {
              if playing { player.pause() }
              else {
                if now >= end - 0.05 { player.seek(to: .zero) }
                player.play()
              }
            } label: {
              Image(systemName: playing ? "pause.fill" : "play.fill").frame(width: 36, height: 40)
            }.buttonStyle(.plain).accessibilityLabel(playing ? "暂停" : "播放试听")
            if end.isFinite && end > 0 && now.isFinite {
              ProgressView(value: min(max(now, 0), end), total: end)
              Text(clock(end)).font(.caption.monospacedDigit())
            }
          }
        }
      }
    } else {
      HStack {
        ProgressView()
        Text(target == nil ? "正在准备试听…" : "正在合成这一段…").foregroundStyle(.secondary)
      }
    }
  }

  private func clearPreview() {
    player?.pause()
    player = nil
    if let previewFile { try? FileManager.default.removeItem(at: previewFile) }
    previewFile = nil
  }

  private func select(_ id: String) {
    clearPreview()
    issue = nil
    previewError = nil
    choice = id
    previewID = UUID()
  }

  private func loadPreview(_ id: UUID) async {
    guard !choice.isEmpty, !shot else { return }
    do {
      guard let api = studio.api else { throw StudioError.offline }
      let url = try await api.preview(work.path("versions/\(version)/assets/preview"), payload)
      defer { if previewFile != url { try? FileManager.default.removeItem(at: url) } }
      let asset = AVURLAsset(url: url)
      guard try await asset.load(.isPlayable) else { throw StudioError.message("无法播放预览，请重试") }
      guard id == previewID, !Task.isCancelled else { return }
      previewFile = url
      let preview = AVPlayer(playerItem: AVPlayerItem(asset: asset))
      player = preview
      preview.play()
    } catch {
      if !Task.isCancelled && id == previewID { previewError = error.localizedDescription }
    }
  }

  private func submit() async {
    let path = work.path(shot ? "motion-shot" : "versions/\(version)/assets/edit")
    if await studio.run(path, payload: payload, label: "正在提交修改…") != nil {
      accepted()
    } else {
      issue = studio.error ?? "请检查 Mac 连接后再试"
      sending = false
    }
  }
}
