import AVFoundation
import SwiftUI

private struct VoiceCatalog: Decodable {
  struct Voice: Decodable, Identifiable {
    let id, title, summary: String
  }
  let voices: [Voice]
  let defaultVoice, notice: String?
}

private struct VoiceSample: Decodable {
  let audio: Data
  let voice: String
  let notice: String?
}

private struct VideoRequest: Encodable {
  let versionN: Int?
  let direction, voice, script: String
  let images: [String]
  let opening, inserts: [Original]
}

struct MotionSheet: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  @State private var direction: String
  @State private var voice: String
  @State private var images: [String]
  @State private var originals: [Original]
  @State private var editing: Original?
  @State private var catalog: VoiceCatalog?
  @State private var player: AVAudioPlayer?
  @State private var sampling = false
  @State private var sampleNotice: String?
  @State private var error = ""

  init(work: Work, suggestion: String = "") {
    self.work = work
    let prior = work.current?.motion
    _direction = State(initialValue: suggestion.isEmpty ? prior?.direction ?? "" : suggestion)
    _voice = State(initialValue: prior?.voice ?? "")
    _images = State(initialValue: prior?.images ?? [])
    _originals = State(initialValue: work.current?.edit.segments.compactMap(\.original) ?? [])
  }

  private var opening: Binding<[Original]> {
    Binding(get: { originals.filter { $0.sentence == nil } },
      set: { originals = originals.filter { $0.sentence != nil } + $0 })
  }

  var body: some View {
    let photos = studio.materials.filter {
      $0.projectId == work.projectId && $0.file != nil && ($0.kind == .photo || $0.kind == .screenshot)
    }
    let videos = studio.materials.filter { $0.projectId == work.projectId && $0.file != nil && $0.kind == .video }
    let inserts = originals.filter { $0.sentence != nil }
    let references = photos.filter { photo in !originals.contains { $0.materialId == photo.id } }
    let sound = catalog?.voices.first { $0.id == voice }
    let redo = work.current != nil
    NavigationStack {
      Form {
        Section(redo ? "想怎么改？" : "最想让观众记住什么？") {
          TextField("可以留空，让助手根据脚本构思", text: $direction, axis: .vertical)
            .lineLimit(3...8)
          if direction.utf16.count > 800 { Text("请缩短到 800 字以内").foregroundStyle(.red) }
        }
        if !photos.isEmpty || !videos.isEmpty || studio.materials.contains(where: { $0.projectId == work.projectId && $0.kind == .note }) {
          FootageSection(work: work, originals: $originals, editing: $editing)
        }
        if !originals.isEmpty {
          PlacementSection(clips: $originals, lines: work.scriptLines ?? [], editing: $editing)
        }
        if !photos.isEmpty || !videos.isEmpty || !originals.isEmpty {
          OpeningPicker(photos: photos.filter { m in !inserts.contains { $0.materialId == m.id } },
            videos: videos.filter { m in !inserts.contains { $0.materialId == m.id } }, clips: opening, editing: $editing)
        }
        if !references.isEmpty {
          Section {
            PhotoStrip(photos: references, images: $images, limit: 12)
          } header: { Text("仅供参考 · 已选 \(images.count)/12") }
            footer: { Text("助手自行决定是否使用，不保证出现在成片里。") }
        }
        Section("旁白") {
          if let catalog {
            Picker("音色", selection: Binding(get: { voice }, set: {
              player?.stop()
              sampleNotice = nil
              voice = $0
            })) {
              ForEach(catalog.voices) { item in Text(item.title + " · " + item.summary).tag(item.id) }
            }
            .disabled(sampling)
            if voice != "none" {
              Button {
                sampling = true
              } label: {
                if sampling { ProgressView("准备试听…") }
                else { Label("试听音色", systemImage: "play.fill") }
              }
              .disabled(sampling || !studio.online)
              .task(id: sampling) {
                guard sampling else { return }
                defer { sampling = false }
                do {
                  guard let api = studio.api else { throw StudioError.offline }
                  let sample: VoiceSample = try await api.post("/api/motion/voices/" + voice + "/sample", [String: String]())
                  try Task.checkCancellation()
                  voice = sample.voice
                  player = try AVAudioPlayer(data: sample.audio)
                  sampleNotice = player?.play() == true ? sample.notice : "播放失败，请重试。"
                } catch {
                  if !Task.isCancelled { sampleNotice = error.localizedDescription }
                }
              }
            }
            if let notice = sampleNotice ?? ((voice == "xiaoxiao" || sound?.summary == "Fish Audio") ? catalog.notice : nil) {
              Text(notice).font(.footnote).foregroundStyle(.orange)
            }
            if let sound, sound.summary != "Mac 本地配音", voice != "none" {
              Text("试听和旁白文本将发送至 " + sound.summary + " 合成，可能产生费用。").font(.footnote)
            }
          } else if error.isEmpty {
            ProgressView("读取 Mac 上的音色…")
          }
          if !error.isEmpty { Text(error).foregroundStyle(.red) }
        }
        Section {
          Button(redo ? "重做全片" : "制作草稿") {
            let request = VideoRequest(versionN: work.currentVersion, direction: direction, voice: voice, script: work.script, images: images, opening: opening.wrappedValue, inserts: inserts)
            Task {
              if await studio.run(work.path("motion"), payload: request, label: "正在提交给 Mac…") != nil {
                dismiss()
              } else { error = studio.error ?? "提交失败，请稍后重试。" }
            }
          }.disabled(sampling || !studio.online || studio.busy != nil || sound == nil || direction.utf16.count > 800)
        } footer: {
          Text(redo ? "按脚本重新制作画面和声音，原版和批注会保留。" : "Mac 会根据脚本设计分镜并制作草稿，等你看过再定稿。")
        }
      }
      .onChange(of: originals) { _, clips in
        images.removeAll { id in clips.contains { $0.materialId == id } }
      }
      .navigationDestination(item: $editing) { clip in
        OriginalPreview(clip: clip) { originals = $0.placed(in: originals) }
      }
      .onDisappear { player?.stop() }
      .navigationTitle(redo ? "重做全片" : "制作视频").navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } } }
      .task {
        images = images.filter { id in photos.contains { $0.id == id } }
        do {
          guard let api = studio.api else { throw StudioError.offline }
          let result: VoiceCatalog = try await api.get("/api/motion")
          if !result.voices.contains(where: { $0.id == voice }) { voice = result.defaultVoice ?? "mac" }
          catalog = result
        } catch { self.error = error.localizedDescription }
      }
    }
  }
}

struct VideoTask: View {
  @Environment(Studio.self) private var studio
  let work: Work
  let job: Job
  @State private var confirm = false
  @State private var cancelling = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job.active {
        ProgressView(cancelling ? "正在取消…" : studio.status(work))
        if job.videoAction != nil {
          Text("可以离开此页，Mac 会继续制作。").font(.footnote).foregroundStyle(.secondary)
        }
        if job.canCancel {
          Button("取消制作", role: .destructive) { confirm = true }
            .disabled(!studio.online || cancelling)
            .confirmationDialog(job.videoAction == "motion-shot" ? "取消重做这一镜？" : "取消本次制作？", isPresented: $confirm, titleVisibility: .visible) {
              Button("取消并删除未完成的版本", role: .destructive) {
                Task {
                  cancelling = true
                  defer { cancelling = false }
                  do {
                    let _: Job? = try await studio.api?.post("/api/jobs/" + job.id + "/cancel", [String: String]())
                  } catch { studio.report(error) }
                  await studio.refresh()
                }
              }
              Button("继续制作", role: .cancel) {}
            } message: { Text("已完成的版本、脚本和批注都会保留。") }
        }
      } else if job.canResume {
        Text(studio.status(work))
        Button(job.resumeFrom == "review" ? "继续质检" : "继续渲染") {
          Task { await studio.run(work.path("resume"), payload: ["jobId": job.id], label: "正在恢复制作…") }
        }.buttonStyle(.bordered).disabled(!studio.online || studio.busy != nil)
      } else if job.status == "failed" {
        Text(studio.status(work)).foregroundStyle(.red)
      } else if job.status == "cancelled" {
        Text("已取消制作，未新增版本。").foregroundStyle(.secondary)
      }
    }
  }
}

struct PhotoStrip: View {
  let photos: [Material]
  @Binding var images: [String]
  let limit: Int
  var body: some View {
    ScrollView(.horizontal) {
      LazyHStack {
        ForEach(photos) { photo in
          let index = images.firstIndex(of: photo.id)
          Button {
            if let index { images.remove(at: index) } else { images.append(photo.id) }
          } label: {
            RemoteImage(path: "/api/materials/" + photo.id + "/file")
              .frame(width: 86, height: 100).clipShape(RoundedRectangle(cornerRadius: 12))
              .overlay(alignment: .topTrailing) {
                if let index {
                  Text(String(index + 1)).font(.caption.bold()).foregroundStyle(.white)
                    .frame(width: 24, height: 24).background(Color.ember, in: Circle()).padding(4)
                }
              }
          }.buttonStyle(.plain).disabled(index == nil && images.count >= limit)
            .accessibilityLabel(photo.kind.label + photo.capturedAt)
        }
      }
    }
  }
}

struct MakingView: View {
  let work: Work
  let job: Job
  @State private var selected = 0

  var body: some View {
    VStack(alignment: .leading, spacing: 18) {
      Text(work.title).font(.title2.bold())
      VideoTask(work: work, job: job)
      if let plan = job.preview, !plan.shots.isEmpty {
        let i = min(selected, plan.shots.count - 1)
        let shot = plan.shots[i]
        let path = "/api/jobs/\(job.id)/preview/\(i)/"
        let ready = plan.shots.filter(\.frame).count
        HStack {
          Text("分镜预览").font(.headline)
          Spacer()
          Text(ready == 0 ? "共 \(plan.shots.count) 镜" : "\(ready) / \(plan.shots.count) 张画面可看")
            .font(.footnote).foregroundStyle(.secondary)
        }
        VStack(alignment: .leading, spacing: 10) {
          if shot.frame {
            RemoteImage(path: path + "frame").id(path).aspectRatio(9.0 / 16.0, contentMode: .fit)
              .frame(maxHeight: 310).clipShape(RoundedRectangle(cornerRadius: 12))
              .frame(maxWidth: .infinity)
          }
          Text("第 \(i + 1) 镜").font(.caption).foregroundStyle(.secondary)
          Text(shot.caption).font(.headline)
          Text(shot.visual).font(.subheadline).foregroundStyle(.secondary).lineSpacing(4)
          if shot.voice { ListenToShot(path: path + "voice").id(path) }
        }.card()
        ScrollView(.horizontal, showsIndicators: false) {
          HStack {
            ForEach(plan.shots.indices, id: \.self) { n in
              Button {
                selected = n
              } label: {
                VStack(alignment: .leading, spacing: 5) {
                  Text("第 \(n + 1) 镜").font(.caption).foregroundStyle(.secondary)
                  Text(plan.shots[n].caption).font(.subheadline).lineLimit(2, reservesSpace: true)
                }.padding(12).frame(width: 128, alignment: .leading)
                  .background(.white, in: RoundedRectangle(cornerRadius: 14))
                  .overlay(RoundedRectangle(cornerRadius: 14).stroke(i == n ? Color.ember : .clear))
              }.buttonStyle(.plain)
            }
          }.padding(1)
        }
        if !plan.concept.isEmpty {
          Text("创作构思").font(.headline)
          Text(plan.concept).lineSpacing(4).foregroundStyle(.secondary)
        }
      } else {
        Text("视频脚本").font(.headline)
        Text(work.script).textSelection(.enabled).lineSpacing(7).card()
      }
    }.frame(maxWidth: .infinity, alignment: .leading).padding()
  }
}

private struct ListenToShot: View {
  @Environment(Studio.self) private var studio
  let path: String
  @State private var player: AVAudioPlayer?
  @State private var request: UUID?
  @State private var error = false

  var body: some View {
    Button {
      request = UUID()
    } label: {
      Label(error ? "重新试听" : "试听这句旁白", systemImage: "play.fill")
    }.buttonStyle(.bordered).disabled(!studio.online)
      .task(id: request) {
        guard request != nil, let api = studio.api else { return }
        do {
          error = false
          let data = try await api.data(path)
          try Task.checkCancellation()
          player = try AVAudioPlayer(data: data)
          error = player?.play() != true
        } catch { if !Task.isCancelled { self.error = true } }
      }
      .onDisappear { player?.stop(); request = nil }
  }
}
