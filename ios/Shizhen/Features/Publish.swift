import Photos
import SwiftUI

private struct AccountsPayload: Decodable {
  struct Bridge: Decodable {
    let available: Bool
    let reason: String?
  }
  let accounts: [Account]
  let bridge: Bridge
}
private struct PublishRequest: Encodable {
  let versionN: Int
  let accountIds: [String]
  let retryUncertain: Bool
  let snapshot: String?
}
private struct PublishResponse: Decodable {
  let publications: [Publication]
}

struct PublishView: View {
  @Environment(Studio.self) var studio
  @Environment(\.dismiss) var dismiss
  let work: Work
  @State private var package: PublishPackage?
  @State private var accounts: [Account] = []
  @State private var publications: [Publication] = []
  @State private var bridgeReason: String?
  @State private var selected = Set<String>()
  @State private var defaulted = false
  @State private var loading = true
  @State private var message = ""
  @State private var saving = false
  @State private var publishing = false
  @State private var retry: PublishRequest?
  @State private var title = ""
  @State private var copy = ""
  @State private var tags = ""
  private var dirty: Bool {
    title != package?.title || copy != package?.body || tags != package?.tags.joined(separator: " ")
  }

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          if loading {
            ProgressView("正在整理发布包…").frame(maxWidth: .infinity)
          } else if let package {
            if let summary = work.versions.first(where: { $0.n == package.versionN })?.changeSummary, !summary.isEmpty {
              Label(summary, systemImage: "eye").font(.footnote).foregroundStyle(Color.ember)
            }
            if work.versions.first(where: { $0.n == work.currentVersion })?.inheritedPublish == true {
              Label("沿用了拼版前的文案，请按新剪辑核对标题、正文和话题。", systemImage: "text.badge.checkmark")
                .font(.callout).foregroundStyle(.orange)
            }
            RemoteImage(fit: true, path: package.coverUrl).aspectRatio(package.coverAspect, contentMode: .fit).frame(
              maxHeight: 220
            )
            .clipShape(RoundedRectangle(cornerRadius: 14)).frame(maxWidth: .infinity)
            VStack(alignment: .leading, spacing: 8) {
              Text("标题").font(.caption.bold()).foregroundStyle(.secondary)
              TextField("标题", text: $title)
              Text("正文").font(.caption.bold()).foregroundStyle(.secondary)
              TextField("正文", text: $copy, axis: .vertical)
              Text("话题 · 用空格隔开").font(.caption.bold()).foregroundStyle(.secondary)
              TextField("话题，用空格隔开", text: $tags, axis: .vertical)
              Button("保存文案") { Task { await saveCopy(package) } }
                .buttonStyle(.bordered).controlSize(.large)
                .disabled(!dirty || saving || publishing || title.isEmpty)
            }.textFieldStyle(.roundedBorder).card().disabled(saving || publishing)
            Button(saving ? "保存中…" : "保存视频和封面到相册") { Task { await save(package) } }
              .buttonStyle(Primary()).disabled(saving)
            publishSection
            if !publications.isEmpty { publicationList }
          } else {
            Button("重新生成") { Task { await load(rebuild: true) } }
          }
          Text(message).font(.footnote).foregroundStyle(.secondary)
        }.padding()
      }.background(Color.canvas).navigationTitle("发布包").navigationBarTitleDisplayMode(.inline)
        .toolbar { Button("完成") { dismiss() } }
    }.task { await load() }
  }

  private var publishable: [Account] {
    accounts.filter { $0.canPublish }
  }

  @ViewBuilder private var publishSection: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("选择发布账号").font(.headline)
      ForEach(accounts.filter { !$0.canPublish }) { account in
        Text(account.nickname + " · " + account.statusLabel).foregroundStyle(.secondary)
      }
      if let bridgeReason {
        Text(bridgeReason).font(.footnote).foregroundStyle(.orange)
      } else if publishable.isEmpty {
        Text("还没有有效账号。到「我」页查看登录状态，登录只能在 Mac 上做。")
          .font(.footnote).foregroundStyle(.secondary)
      } else {
        ForEach(publishable) { account in
          Toggle(isOn: Binding(
            get: { selected.contains(account.id) },
            set: { on in
              retry = nil
              if on { selected.insert(account.id) } else { selected.remove(account.id) }
            })) {
              VStack(alignment: .leading, spacing: 2) {
                Text("\(account.nickname) · \(account.platformLabel)")
                Text(account.statusLabel).font(.caption).foregroundStyle(.secondary)
              }
            }.tint(Color.ember)
        }
        Button(publishing ? "发布中…" : "发布到已选账号") { Task { await publish(retryUncertain: false) } }
          .buttonStyle(Primary()).disabled(dirty || saving || publishing || selected.isEmpty)
        if retry != nil {
          Button("我已到平台核对，继续重试") { Task { await publish(retryUncertain: true) } }
            .buttonStyle(.bordered).disabled(dirty || saving || publishing)
        }
      }
      Text("保存到相册不会发布。选择账号并确认发布后，Mac 才会上传。")
        .font(.caption).foregroundStyle(.secondary)
    }
  }

  @ViewBuilder private var publicationList: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("发布记录").font(.headline)
      ForEach(publications) { p in
        HStack(alignment: .top) {
          VStack(alignment: .leading, spacing: 3) {
            Text("\(platformLabel(p.platform)) · \(p.statusLabel)").font(.subheadline)
            if let error = p.error, p.status != "success" {
              Text(error).font(.caption).foregroundStyle(.secondary)
            }
          }
          Spacer()
          if let url = p.url, let link = URL(string: url) {
            Link("打开", destination: link).font(.subheadline)
          }
        }.card()
      }
    }
  }

  private func platformLabel(_ platform: String) -> String {
    ["xiaohongshu": "小红书", "douyin": "抖音", "channels": "视频号", "kuaishou": "快手", "weibo": "微博",
     "bilibili": "哔哩哔哩"][platform] ?? platform
  }

  private func saveCopy(_ pkg: PublishPackage) async {
    struct Edit: Encodable {
      let title, body: String
      let tags: [String]
      let versionN: Int?
      let destination, snapshot: String?
    }
    guard let api = studio.api else { return }
    saving = true
    defer { saving = false }
    do {
      try await api.patch(work.path("publish"), Edit(title: title, body: copy,
        tags: tags.split { $0.isWhitespace || ",，#".contains($0) }.map(String.init),
        versionN: pkg.versionN, destination: pkg.destination, snapshot: pkg.snapshot))
      await load()
    } catch { message = error.localizedDescription }
  }

  private func load(rebuild: Bool = false) async {
    loading = true
    message = ""
    defer { loading = false }
    do {
      guard let api = studio.api, let n = work.currentVersion else { throw StudioError.offline }
      if rebuild || (package == nil && n != work.preparedVersion) {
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
      title = result.title
      copy = result.body
      tags = result.tags.joined(separator: " ")
      await loadAccounts(api, destination: result.destination)
      await loadPublications(api, versionN: n)
    } catch { message = error.localizedDescription }
  }

  private func loadAccounts(_ api: APIClient, destination: String?) async {
    do {
      let payload: AccountsPayload = try await api.get("/api/accounts")
      accounts = payload.accounts
      bridgeReason = payload.bridge.available ? nil : (payload.bridge.reason ?? "发布需要打开桌面客户端")
      selected.formIntersection(publishable.map(\.id))
      if !defaulted {
        selected = Set(payload.accounts.filter {
          $0.platform == destination && $0.canPublish
        }.map(\.id))
        defaulted = true
      }
    } catch {
      bridgeReason = error.localizedDescription
    }
  }

  private func loadPublications(_ api: APIClient, versionN: Int) async {
    do {
      let all: [Publication] = try await api.get("/api/works/\(work.id)/publications")
      publications = all.filter { $0.versionN == versionN }
    } catch { /* the message above already tells the user what failed */ }
  }

  private func publish(retryUncertain: Bool) async {
    guard let api = studio.api, let n = work.currentVersion else { return }
    let request = PublishRequest(versionN: n, accountIds: selected.sorted(),
      retryUncertain: retryUncertain, snapshot: package?.snapshot)
    if retryUncertain && (dirty || retry?.accountIds != request.accountIds ||
        retry?.snapshot != request.snapshot || retry?.versionN != n) {
      message = "账号或发布包有变，请重新确认"
      retry = nil
      return
    }
    publishing = true
    retry = nil
    message = ""
    defer { publishing = false }
    do {
      let response: PublishResponse = try await api.post(work.path("publish-to"), request)
      message = "已提交 \(response.publications.count) 个平台的发布"
      await loadPublications(api, versionN: n)
      for _ in 0..<60 {
        if !publications.contains(where: { $0.status == "queued" || $0.status == "publishing" }) { break }
        try? await Task.sleep(for: .seconds(2))
        await loadPublications(api, versionN: n)
      }
    } catch {
      message = error.localizedDescription
      if message.contains("不确定") { retry = request }
    }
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
      try await Self.saveToLibrary(video: video, cover: cover)
      message = "视频和封面已存到相册"
    } catch { message = error.localizedDescription }
  }

  // PhotoKit runs this block on its own queue, not the view's MainActor.
  private nonisolated static func saveToLibrary(video: URL, cover: URL) async throws {
    try await PHPhotoLibrary.shared().performChanges { @Sendable in
      PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: video)
      PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: cover)
    }
  }
}
