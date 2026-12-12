import Photos
import SwiftUI

struct PublishView: View {
  @Environment(Studio.self) var studio
  @Environment(\.dismiss) var dismiss
  let work: Work
  @State private var package: PublishPackage?
  @State private var loading = true
  @State private var message = ""
  @State private var saving = false

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if loading {
            ProgressView("正在整理发布包…").frame(maxWidth: .infinity)
          } else if let package {
            RemoteImage(path: package.coverUrl).aspectRatio(0.75, contentMode: .fit).frame(
              maxHeight: 260
            )
            .clipShape(RoundedRectangle(cornerRadius: 14)).frame(maxWidth: .infinity)
            Text(package.caption).textSelection(.enabled).card()
            Button(saving ? "保存中…" : "把视频和封面存到相册") { Task { await save(package) } }
              .buttonStyle(Primary()).disabled(saving)
            HStack {
              Button("复制文案") {
                UIPasteboard.general.string = package.caption
                message = "已复制标题、正文和话题"
              }
              Spacer()
              if package.destination == "xiaohongshu" {
                Button("去小红书") {
                  Task {
                    if !(await UIApplication.shared.open(URL(string: "xhsdiscover://")!)) {
                      message = "没有找到小红书，请手动打开。"
                    }
                  }
                }
              } else if package.destination == "douyin" || package.destination == "channels" {
                Text(package.destination == "douyin" ? "请到抖音发布" : "请到视频号发布").foregroundStyle(.secondary)
              }
            }
          } else {
            Button("重新生成") { Task { await load(rebuild: true) } }
          }
          Text(message).font(.footnote).foregroundStyle(.secondary)
        }.padding()
      }.background(Color.canvas).navigationTitle("发布包").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("完成") { dismiss() } }
    }.task { await load() }
  }

  private func load(rebuild: Bool = false) async {
    loading = true
    message = ""
    defer { loading = false }
    do {
      guard let api = studio.api, let n = work.currentVersion else { throw StudioError.offline }
      if rebuild || n != work.preparedVersion {
        let job = await studio.run(work.path("publish"), payload: ["versionN": n], label: "正在整理发布包…")
        guard job?.status == "done" else {
          message = job?.error ?? "发布包没有准备好，请稍后再试。"
          return
        }
      }
      let result: PublishPackage = try await api.get(work.path("publish"))
      guard result.videoUrl == work.path("versions/\(n)/video") else {
        throw StudioError.message("版本已经变化，请返回作品查看最新版本。")
      }
      package = result
    } catch { message = error.localizedDescription }
  }
  private func save(_ pkg: PublishPackage) async {
    guard let api = studio.api else { return }
    saving = true
    defer { saving = false }
    guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
      message = "请在设置中允许添加照片。"
      return
    }
    do {
      let video = try await api.download(pkg.videoUrl, ext: "mp4")
      defer { try? FileManager.default.removeItem(at: video) }
      let cover = try await api.download(pkg.coverUrl, ext: "jpg")
      defer { try? FileManager.default.removeItem(at: cover) }
      try await PHPhotoLibrary.shared().performChanges {
        PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: video)
        PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: cover)
      }
      message = "视频和封面已存到相册"
    } catch { message = error.localizedDescription }
  }
}
