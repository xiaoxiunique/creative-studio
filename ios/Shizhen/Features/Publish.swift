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
  @State private var confirming = false
  @State private var retry: PublishRequest?
  @State private var title = ""
  @State private var copy = ""
  @State private var tags = ""
  private var dirty: Bool {
    title != package?.title || copy != package?.body || tags != package?.tags.joined(separator: " ")
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        if loading {
          HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text("正在整理发布包…").foregroundStyle(.secondary)
          }.frame(maxWidth: .infinity, minHeight: 140)
        } else if let package {
          cover(package)
          copySection
          publishSection
            .disabled(saving || publishing)
          if !publications.isEmpty { publicationList }
        } else {
          VStack(alignment: .leading, spacing: 12) {
            Text("发布包还没准备好。").font(.subheadline)
          }.card()
        }
      }.padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 28)
    }
    .scrollDismissesKeyboard(.interactively)
    .background(Color.canvas)
    .safeAreaInset(edge: .bottom, spacing: 0) {
      if !loading {
        VStack(spacing: 0) {
          if !message.isEmpty {
            Text(message).font(.footnote).padding(10)
          }
          actions
        }.background(.bar)
      }
    }
    .navigationTitle("发布")
    .navigationBarTitleDisplayMode(.inline)
    .toolbar(.visible, for: .navigationBar)
    .task { await load() }
  }

  private var actions: some View {
    ResultBar {
      if let package {
        if dirty {
          Button("还原文案") { restore(package) }
          Button(saving ? "保存中…" : "保存文案") { Task { await saveCopy(package) } }
            .buttonStyle(ResultControl(primary: true))
            .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } else if bridgeReason == nil && !publishable.isEmpty {
          Button(saving ? "保存中…" : "存到相册") { Task { await save(package) } }
          Button(publishing ? "发布中…" : retry != nil ? "核对后重试" :
            selected.isEmpty ? "请选择账号" : "发布到 \(selected.count) 个账号") { confirming = true }
            .buttonStyle(ResultControl(primary: true)).disabled(selected.isEmpty)
            .confirmationDialog("确认由 Mac 发布到以下账号？", isPresented: $confirming, titleVisibility: .visible) {
              Button(retry == nil ? "确认发布" : "我已到平台核对，继续重试") {
                Task { await publish(retryUncertain: retry != nil) }
              }
              Button("取消", role: .cancel) {}
            } message: {
              Text(publishable.filter { selected.contains($0.id) }
                .map { "\($0.platformLabel) · \($0.nickname)" }.joined(separator: "\n"))
            }
        } else {
          Button("复制文案") {
            UIPasteboard.general.string = package.caption
            message = "文案已复制"
          }
          Button(saving ? "保存中…" : "存到相册") { Task { await save(package) } }
            .buttonStyle(ResultControl(primary: true)).accessibilityHint("保存视频和封面，不会发布")
        }
      } else {
        Button("重新生成") { Task { await load(rebuild: true) } }.buttonStyle(ResultControl(primary: true))
      }
    }.disabled(saving || publishing)
  }

  private func restore(_ pkg: PublishPackage) {
    title = pkg.title
    copy = pkg.body
    tags = pkg.tags.joined(separator: " ")
    message = ""
  }

  /// 封面先给看一眼：发出去的就是这一帧，标题和正文在它下面改。
  private func cover(_ pkg: PublishPackage) -> some View {
    let aspect = max(CGFloat(pkg.coverAspect), 0.1)
    return VStack(alignment: .leading, spacing: 10) {
      RemoteImage(fit: true, path: pkg.coverUrl)
        .aspectRatio(aspect, contentMode: .fit)
        .frame(maxHeight: 300)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
        .frame(maxWidth: .infinity)
      HStack(spacing: 8) {
        if let n = pkg.versionN {
          Text("v\(n)").font(.caption.bold()).foregroundStyle(Color.onInk)
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(Color.ink, in: Capsule())
        }
        if let summary = work.versions.first(where: { $0.n == pkg.versionN })?.changeSummary, !summary.isEmpty {
          Text(summary).font(.caption).foregroundStyle(.secondary).lineLimit(2)
        }
        Spacer(minLength: 0)
      }
      if work.versions.first(where: { $0.n == work.currentVersion })?.inheritedPublish == true {
        Label("沿用了拼版前的文案，请按新剪辑核对标题、正文和话题。", systemImage: "text.badge.checkmark")
          .font(.footnote).foregroundStyle(.orange)
      }
    }
  }

  private var copySection: some View {
    VStack(alignment: .leading, spacing: 14) {
      field("标题", $title, lines: 1...3)
      field("正文", $copy, lines: 4...14)
      field("话题 · 用空格隔开", $tags)
      if dirty { Text("有改动，还没保存").font(.caption).foregroundStyle(.secondary) }
    }.card().disabled(saving || publishing)
  }

  private func field(_ label: String, _ text: Binding<String>, lines: ClosedRange<Int>? = nil) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      Text(label).font(.caption).foregroundStyle(.secondary)
      Group {
        if let lines {
          TextField("", text: text, axis: .vertical).lineLimit(lines)
        } else {
          TextField("", text: text).lineLimit(1)
        }
      }
      .textFieldStyle(.plain)
      .padding(.horizontal, 14).padding(.vertical, 11)
      .background(Color.wash, in: RoundedRectangle(cornerRadius: 12))
    }
  }

  private var publishable: [Account] {
    accounts.filter { $0.canPublish }
  }

  @ViewBuilder private var publishSection: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("发布账号").font(.headline)
      ForEach(accounts.filter { !$0.canPublish }) { account in
        HStack(spacing: 6) {
          Image(systemName: "person.crop.circle.badge.exclamationmark").font(.caption)
            .foregroundStyle(.secondary)
          Text("\(account.nickname) · \(account.statusLabel)").font(.footnote)
            .foregroundStyle(.secondary)
        }
      }
      if let bridgeReason {
        Text(bridgeReason).font(.footnote).foregroundStyle(.orange)
      } else if publishable.isEmpty {
        Text("还没有有效账号。到「我」页查看登录状态，登录只能在 Mac 上做。")
          .font(.footnote).foregroundStyle(.secondary)
      } else {
        VStack(spacing: 0) {
          ForEach(publishable) { account in
            Toggle(isOn: Binding(
              get: { selected.contains(account.id) },
              set: { on in
                retry = nil
                if on { selected.insert(account.id) } else { selected.remove(account.id) }
              })) {
                HStack(spacing: 8) {
                  Text(account.nickname).font(.subheadline)
                  Text(account.platformLabel).font(.caption).foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(Color.wash, in: Capsule())
                  Spacer(minLength: 0)
                }
              }.tint(Color.control)
              .padding(.vertical, 8)
            if account.id != publishable.last?.id {
              Rectangle().fill(Color.hairline).frame(height: 0.5)
            }
          }
        }
      }
      Text("存到相册只保存视频和封面。选择账号并确认发布后，Mac 才会上传。")
        .font(.caption).foregroundStyle(.secondary)
    }.card()
  }

  @ViewBuilder private var publicationList: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("发布记录").font(.headline)
      VStack(spacing: 0) {
        ForEach(publications) { p in
          HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
              HStack(spacing: 6) {
                Text(platformLabel(p.platform)).font(.subheadline.weight(.medium))
                Text(p.statusLabel).font(.caption).foregroundStyle(.secondary)
              }
              if let error = p.error, p.status != "success" {
                Text(error).font(.caption).foregroundStyle(.secondary)
              }
            }
            Spacer(minLength: 0)
            if let url = p.url, let link = URL(string: url) {
              Link("打开", destination: link).buttonStyle(Secondary())
            }
          }.padding(.vertical, 9)
          if p.id != publications.last?.id {
            Rectangle().fill(Color.hairline).frame(height: 0.5)
          }
        }
      }
    }.card()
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
    message = ""
    defer { saving = false }
    do {
      try await api.patch(work.path("publish"), Edit(title: title, body: copy,
        tags: tags.split { $0.isWhitespace || ",，#".contains($0) }.map(String.init),
        versionN: pkg.versionN, destination: pkg.destination, snapshot: pkg.snapshot))
      let updated: PublishPackage = try await api.get(work.path("publish"))
      package = updated
      retry = nil
      restore(updated)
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
      retry = nil
      restore(result)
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
