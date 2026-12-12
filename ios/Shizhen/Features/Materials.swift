import AVFoundation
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

@MainActor @Observable final class VoiceMemo {
  private var recorder: AVAudioRecorder?
  var recording = false
  func start() async throws {
    guard await AVAudioApplication.requestRecordPermission() else {
      throw StudioError.message("请在系统设置里打开麦克风权限")
    }
    let audio = AVAudioSession.sharedInstance()
    try audio.setCategory(.record)
    try audio.setActive(true)
    let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
    recorder = try AVAudioRecorder(
      url: url,
      settings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 44100, AVNumberOfChannelsKey: 1,
      ])
    recording = recorder?.record() == true
    if !recording {
      cancel()
      throw StudioError.message("录音启动失败")
    }
  }
  func stop() throws -> URL {
    guard let url = recorder?.url else { throw StudioError.message("没有录音") }
    recorder?.stop()
    recorder = nil
    recording = false
    try? AVAudioSession.sharedInstance().setActive(false)
    return url
  }
  func cancel() {
    guard recorder != nil else { return }
    if let url = try? stop() { try? FileManager.default.removeItem(at: url) }
  }
}

struct MaterialsView: View {
  @Environment(Studio.self) var studio
  var body: some View {
    SectionTitle(label: "素材库", action: "添加") { studio.tab = 0 }
    PendingList()
    if studio.media.isEmpty && studio.pendingUploads.isEmpty {
      ContentUnavailableView(
        "还没有素材", systemImage: "photo.stack", description: Text("在「随记」发一条消息，图片和视频也可以。"))
    }
    if !studio.media.isEmpty { TopicButton() }
    ForEach(studio.media) { item in MaterialRow(item: item) }
  }
}
struct PendingList: View {
  @Environment(Studio.self) var studio
  var body: some View {
    ForEach(studio.pendingUploads) { item in
      HStack {
        Image(systemName: item.kind.icon)
        VStack(alignment: .leading) {
          Text(item.text ?? (item.workId == nil ? item.kind.label : "口播视频")).lineLimit(2)
          Text(studio.queue.status(item)).font(.caption)
            .foregroundStyle(item.failure == nil ? Color.secondary : .orange)
        }
        Spacer()
        if studio.queue.sending == item.id {
          ProgressView()
        } else if item.failure != nil {
          Button("重试") {
            Task {
              await studio.refresh()
              await studio.drain()
            }
          }.disabled(!studio.online || studio.queue.sending != nil)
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
          Image(systemName: item.kind.icon).foregroundStyle(Color.ember).frame(
            width: 46, height: 46
          ).background(Color.ember.opacity(0.09), in: RoundedRectangle(cornerRadius: 13))
        }
        VStack(alignment: .leading, spacing: 5) {
          Text(item.text ?? item.kind.label).lineLimit(2).font(.body.weight(.medium))
          Text(item.kind.label + " · " + item.capturedAt.prefix(10)).font(.caption).foregroundStyle(
            .secondary)
        }
        Spacer()
        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
      }.card()
    }.buttonStyle(.plain).sheet(isPresented: $detail) { MaterialDetail(item: item) }
  }
}
struct RemoteImage: View {
  @Environment(Studio.self) var studio
  let path: String
  @State private var image: UIImage?
  var body: some View {
    GeometryReader { geo in
      if let image {
        Image(uiImage: image).resizable().scaledToFill().frame(
          width: geo.size.width, height: geo.size.height
        ).clipped()
      } else {
        Color.black.opacity(0.04).overlay { Image(systemName: "photo").foregroundStyle(.secondary) }
      }
    }.task(id: path) {
      if let data = try? await studio.api?.data(path) { image = UIImage(data: data) }
    }
  }
}
