import SwiftUI

struct FootageResult: Decodable {
  struct Pick: Decodable {
    let clip: Original
    let quote, evidence: String
    let time: Double
    let sentence: Int?
    let visual: Bool?
    var proposed: Original {
      var result = clip
      result.sentence = sentence
      return result
    }
  }
  struct Note: Decodable {
    let materialId, evidence: String
  }
  let matches: [Pick]
  let note: Note?
  let scanned, skipped: Int
}

struct FootageSection: View {
  @Environment(Studio.self) private var studio
  let work: Work
  @Binding var originals: [Original]
  @Binding var editing: Original?
  @State private var result: FootageResult?
  @State private var loading = false
  @State private var index = 0
  @State private var query = ""
  @State private var searched = ""
  @State private var error = ""

  var body: some View {
    Section {
      if loading {
        ProgressView("Mac 正在对照脚本查找素材…")
      } else if let result {
        if result.matches.indices.contains(index) {
          let item = result.matches[index]
          let chosen = originals.first { $0.materialId == item.clip.materialId }
          let replacing = originals.contains { $0.sentence == item.sentence }
          let full = !replacing && item.sentence != nil && originals.filter { $0.sentence != nil }.count >= 12
          HStack {
            Text(item.sentence.map { "建议配给第 \($0 + 1) 句" } ?? "匹配画面").font(.headline)
            Spacer()
            if result.matches.count > 1 {
              Button("换一个 · \(index + 1)/\(result.matches.count)") {
                index = (index + 1) % result.matches.count
              }.font(.subheadline)
            }
          }
          HStack {
            if item.clip.kind == "image" {
              NavigationLink {
                OriginalPreview(clip: item.clip)
              } label: {
                RemoteImage(path: "/api/materials/" + item.clip.materialId + "/file")
                  .id(item.clip.materialId).frame(width: 62, height: 80)
                  .clipShape(RoundedRectangle(cornerRadius: 8))
                evidence(item)
              }.accessibilityHint("查看原图")
            } else {
              Button { editing = chosen ?? item.proposed } label: {
                VStack(alignment: .leading, spacing: 6) {
                  evidence(item).foregroundStyle(.primary)
                  Label("试看并截取 · " + (chosen ?? item.clip).rangeLabel, systemImage: "play.circle").font(.subheadline)
                }
              }
            }
          }
          .disabled(full && item.clip.kind == "video")
          if chosen != nil {
            Button("已选 · 移除") { originals.removeAll { $0.materialId == item.clip.materialId } }
          } else if full {
            Text("正文已配满 12 份，请先移除一份。").font(.footnote)
          } else {
            let title = item.sentence == nil ? (replacing ? "替换片头" : "用作片头") : (replacing ? "替换这句画面" : "配给这句")
            Button(title) { originals = item.proposed.placed(in: originals) }
          }
        } else {
          Text(result.scanned == 0 ? "还没有可识别的画面。" : "没找到匹配的画面，可换个关键词或手选。")
            .font(.subheadline)
        }
        if let note = result.note,
          let text = studio.materials.first(where: { $0.id == note.materialId && $0.projectId == work.projectId })?.text {
          DisclosureGroup("相关笔记 · " + note.evidence) { Text(text) }.font(.subheadline)
        }
        HStack {
          TextField("物品或画面文字", text: $query)
            .submitLabel(.search).onSubmit { Task { await search() } }
          Button("再找") { Task { await search() } }.buttonStyle(.borderless)
        }.font(.subheadline)
      } else {
        if !error.isEmpty { Text(error).font(.footnote).foregroundStyle(.secondary) }
        Button { Task { await search() } } label: {
          Label(error.isEmpty ? "按脚本找画面" : "重新查找", systemImage: "text.viewfinder")
        }
      }
    } footer: {
      if let result, !loading {
        Text("本机识别 · 最近 24 份中已检查 \(result.scanned) 份" +
          (result.skipped > 0 ? "，跳过 \(result.skipped) 份不可读素材" : ""))
      }
    }
    .task {
      if work.current == nil && result == nil && error.isEmpty { await search() }
    }
  }

  private func evidence(_ pick: FootageResult.Pick) -> some View {
    let source = pick.clip.kind == "video" ? String(format: "原片 %.2f 秒", pick.time) : "图片"
    return VStack(alignment: .leading, spacing: 4) {
      Text((searched.isEmpty ? "脚本" : "关键词") + "「" + pick.quote + "」").font(.subheadline)
      Text(source + (pick.visual == true ? "中可能有「" : "中读到「") + pick.evidence + "」").font(.footnote).foregroundStyle(.secondary)
    }
  }

  private func search() async {
    guard !loading else { return }
    loading = true
    defer { loading = false }
    result = nil
    error = ""
    index = 0
    searched = query.trimmingCharacters(in: .whitespacesAndNewlines)
    do {
      guard let api = studio.api else { throw StudioError.offline }
      result = try await api.post(work.path("footage"), ["query": searched, "script": work.script])
    } catch {
      if !Task.isCancelled { self.error = error.localizedDescription }
    }
  }
}
