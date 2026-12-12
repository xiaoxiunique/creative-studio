import AVKit
import SwiftUI

struct AssetGroup: Decodable, Sendable {
  let title: String
  let items: [Item]

  struct Item: Decodable, Sendable {
    let title: String
    let kind: String
    let text: String?
    let url: String?
    let missing: Bool?
    let cues: [Cue]?
    let voices: [Voice]?

    var icon: String {
      switch kind {
      case "timeline": "film"
      case "image": "photo"
      case "video": "play.rectangle"
      case "audio": "waveform"
      default: "doc.text"
      }
    }
  }

  struct Voice: Decodable, Sendable, Identifiable {
    let id, title: String
  }

  struct Target: Decodable, Sendable {
    let segmentId, action: String
    let overlayIndex: Int?
    let materialId: String?
    var label: String {
      switch action {
      case "shot": "改画面"
      case "add": "配图"
      default: "换图"
      }
    }
  }

  struct Cue: Decodable, Sendable {
    let target: Target?
    let label: String
    let atSec: Double
    let previewSec: Double?
    let detail: String?
  }
}

struct WorkAssets: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  let version: Int
  let jump: (Double) -> Void
  @State private var groups: [AssetGroup]?
  @State private var issue: String?

  var body: some View {
    NavigationStack {
      Group {
        if let groups {
          List {
            ForEach(groups, id: \.title) { group in
              Section(group.title) {
                ForEach(group.items, id: \.title) { item in
                  NavigationLink {
                    AssetPreview(item: item, work: work, version: version, accepted: { dismiss() }) { time in
                      jump(time)
                      dismiss()
                    }
                  } label: {
                    Label(item.title, systemImage: item.icon)
                    Spacer()
                    if item.missing == true {
                      Text("缺失").font(.caption).foregroundStyle(.secondary)
                    } else if let cues = item.cues, !cues.isEmpty {
                      Text(item.kind == "timeline" ? "\(cues.count) 段" : "入镜 \(cues.count) 次")
                        .font(.caption).foregroundStyle(.secondary)
                    }
                  }
                }
              }
            }
          }
        } else if let issue {
          ContentUnavailableView {
            Label("未能读取资产", systemImage: "folder.badge.questionmark")
          } description: { Text(issue) } actions: {
            Button("重试") { Task { await load() } }
          }
        } else {
          ProgressView("正在整理作品资产…")
        }
      }
      .navigationTitle("作品资产 · v\(version)").navigationBarTitleDisplayMode(.inline)
      .toolbar { Button("完成") { dismiss() } }
      .task { await load() }
    }
  }

  private func load() async {
    issue = nil
    do {
      guard let api = studio.api else { throw StudioError.offline }
      groups = try await api.get(work.path("versions/\(version)/assets"))
    } catch {
      issue = error.localizedDescription
    }
  }
}

private struct AssetPreview: View {
  @Environment(Studio.self) private var studio
  let item: AssetGroup.Item
  let work: Work
  let version: Int
  let accepted: () -> Void
  @State private var editing = false
  @State private var cueToEdit: AssetGroup.Cue?
  let jump: (Double) -> Void
  @State private var player: AVPlayer?
  @State private var image: UIImage?
  @State private var failed = false

  var body: some View {
    List {
      if item.missing == true || failed {
        Text("原文件缺失或暂时无法预览。").foregroundStyle(.secondary)
      } else if item.url != nil {
        if let image {
          Image(uiImage: image).resizable().scaledToFit()
        } else if let player {
          VideoPlayer(player: player).frame(height: item.kind == "audio" ? 140 : 360)
        } else {
          ProgressView()
        }
      }
      if let text = item.text, !text.isEmpty {
        Text(text).textSelection(.enabled)
      } else if item.kind == "text" && item.missing != true {
        Text("没有保存脚本。").foregroundStyle(.secondary)
      }
      if version == work.currentVersion, item.voices?.isEmpty == false {
        Button("更换配音") { player?.pause(); editing = true }
      }
      if let cues = item.cues, !cues.isEmpty {
        Section("轻点定位到审片台") {
          ForEach(Array(cues.enumerated()), id: \.offset) { _, cue in
            HStack {
              Button { jump(cue.previewSec ?? cue.atSec) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 14) {
                  Text(clock(cue.atSec)).monospacedDigit().font(.footnote).foregroundStyle(Color.ember)
                  VStack(alignment: .leading, spacing: 5) {
                    Text(cue.label)
                    if let detail = cue.detail {
                      Text(detail).font(.footnote).foregroundStyle(.secondary)
                    }
                  }
                }
              }.buttonStyle(.plain)
              Spacer()
              if version == work.currentVersion, let target = cue.target {
                Button(target.label) {
                  player?.pause()
                  cueToEdit = cue
                  editing = true
                }.buttonStyle(.bordered).controlSize(.small).fixedSize()
              }
            }
          }
        }
      }
    }
    .navigationDestination(isPresented: $editing) {
      AssetEditor(work: work, version: version, cue: cueToEdit, voices: item.voices ?? [], accepted: accepted)
    }
    .navigationTitle(item.title).navigationBarTitleDisplayMode(.inline)
    .task {
      guard let path = item.url, item.missing != true else { return }
      if item.kind == "image" {
        if let data = try? await studio.api?.data(path) { image = UIImage(data: data) }
        failed = image == nil
      } else {
        player = studio.api?.video(path)
        failed = player == nil
      }
    }
    .onDisappear { player?.pause() }
  }
}
