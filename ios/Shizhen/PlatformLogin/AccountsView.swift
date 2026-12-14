import SwiftUI

/// 账号管理: the Mac's 薯薯 accounts by platform, with their login state.
/// From here an account is checked, logged in again (视频号 by a WeChat QR
/// code the Mac shows, 抖音 by SMS in a web view on the phone), its auto
/// renew switched and the WeChat that renews it picked; a 视频号 account's
/// unanswered comments are counted and handed to its topic's agent.
struct AccountsView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(\.dynamicTypeSize) private var typeSize
    private var rowLayout: AnyLayout {
        typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 10))
    }

    @State private var accounts: [ShushuAccount]?
    @State private var error: String?
    @State private var platform = "channels"
    @State private var comments: OpsCommentCounts?
    @State private var commentsError: String?
    @State private var replyTarget: ShushuAccount?
    @State private var replying: Set<String> = []
    /// Account id → what is going on for it ("check", "renew").
    @State private var busy: [String: String] = [:]
    @State private var note: String?
    /// Why the last check or switch did not work.
    @State private var failure: String?
    @State private var qrLogin: QRLogin?
    @State private var phoneLogin: PlatformLoginSite?
    @State private var pickingWechat: ShushuAccount?
    @State private var viewingMetrics: ShushuAccount?

    struct QRLogin: Identifiable {
        let platform: String
        let account: ShushuAccount?
        var id: String { account?.accountId ?? "new-\(platform)" }
    }

    private var client: PlatformLoginClient? {
        URL(string: settings.serverURL).map { PlatformLoginClient(baseURL: $0, token: settings.accessToken) }
    }

    /// Platforms with accounts, plus the ones a new account can be logged into from here.
    private var platforms: [String] {
        let have = Set((accounts ?? []).map(\.platform)).union(ShushuAccount.qrPlatforms).union(PlatformLoginSite.allCases.map(\.rawValue))
        return PublishPlatform.all.filter(have.contains) + have.subtracting(PublishPlatform.all).sorted()
    }

    private var shown: [ShushuAccount] { (accounts ?? []).filter { $0.platform == platform } }

    var body: some View {
        List {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(platforms, id: \.self) { p in
                            let n = (accounts ?? []).filter { $0.platform == p }.count
                            Button { platform = p } label: {
                                Text(n > 0 ? "\(PublishPlatform.label(p)) \(n)" : PublishPlatform.label(p))
                                    .font(.subheadline.weight(p == platform ? .semibold : .regular))
                                    .padding(.horizontal, 12).padding(.vertical, 7)
                                    .frame(minHeight: 44)
                                    .foregroundStyle(p == platform ? CreationTheme.onAccent : .primary)
                                    .background(p == platform ? CreationTheme.accent : .clear, in: RoundedRectangle(cornerRadius: 10))
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(p == platform ? .isSelected : [])
                        }
                    }
                    .padding(3)
                    .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 12))
                }
                .listRowInsets(EdgeInsets(top: 6, leading: 12, bottom: 6, trailing: 12))
                .listRowBackground(Color.clear)
            }
            if let failure {
                Section { Text(failure).foregroundStyle(.red).font(.footnote) }
            } else if let note {
                Section { Label(note, systemImage: "checkmark.circle.fill").foregroundStyle(CreationTheme.accent).font(.footnote) }
            }
            if error != nil {
                Section {
                    Text("连不上Mac 上的拾帧").font(.headline).foregroundStyle(.red)
                    Button("重试") { Task { await load() } }
                }
            } else if accounts != nil, shown.isEmpty {
                Section { Text("还没有\(PublishPlatform.label(platform))账号").foregroundStyle(.secondary) }
            }
            ForEach(shown) { account in
                accountSection(account)
            }
            Section {
                if ShushuAccount.qrPlatforms.contains(platform) {
                    Button("＋ 登录\(PublishPlatform.label(platform))账号") { qrLogin = QRLogin(platform: platform, account: nil) }
                }
                if let site = PlatformLoginSite(platform: platform) {
                    Button("＋ 在手机上登录一个\(site.label)号") { phoneLogin = site }
                }
            } footer: {
                Text(footer)
            }
        }
        .overlay { if accounts == nil && error == nil { ProgressView() } }
        .navigationTitle("账号")
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .background(CreationTheme.background)
        .navigationBarTitleDisplayMode(.inline)
        .task { await load() }
        .task { await loadComments() }
        .refreshable {
            await load()
            await loadComments()
        }
        .alert("让运营助手公开回复评论？", isPresented: Binding(
            get: { replyTarget != nil }, set: { if !$0 { replyTarget = nil } }
        ), presenting: replyTarget) { account in
            Button("取消", role: .cancel) {}
            Button("自动回复") {
                if let plan = comments?.accounts[account.accountId]?.plan {
                    Task { await reply(account, plan: plan) }
                }
            }
        } message: { account in
            let count = comments?.accounts[account.accountId]?.unreplied ?? 0
            Text("用「\(account.nickname)」回复 \(count) 条评论中的最多 \(min(count, 20)) 条，政治、引战、广告不回。")
        }
        .sheet(item: $qrLogin) { target in
            if let client {
                RemoteLoginSheet(client: client, platform: target.platform, account: target.account) {
                    Task { await load() }
                }
            }
        }
        .sheet(item: $phoneLogin) { site in
            NavigationStack {
                PlatformLoginWebScreen(site: site, client: client) { account in
                    phoneLogin = nil
                    note = "「\(account.nickname)」已经在电脑上登录好了"
                    Task { await load() }
                }
            }
        }
        .sheet(item: $pickingWechat) { account in
            if let client {
                LoginWechatSheet(client: client, account: account) { Task { await load() } }
            }
        }
        .sheet(item: $viewingMetrics) { account in
            if let client {
                AccountMetricsSheet(client: client, account: account)
            }
        }
    }

    private var footer: String {
        if ShushuAccount.qrPlatforms.contains(platform) {
            return "重新登录：电脑上在后台打开登录页，手机上显示二维码，让要登录的人用微信扫。登的是电脑微信自己的号，可以直接用电脑上的微信一键登录。"
        }
        if PlatformLoginSite(platform: platform) != nil {
            return "账号退出登录时，在手机上用手机号和短信验证码登录（验证码 iOS 会从短信里自动填），登录状态会同步到 Mac 上的拾帧。"
        }
        return "这个平台要在Mac 上的拾帧里重新登录。"
    }

    @ViewBuilder
    private func accountSection(_ a: ShushuAccount) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.nickname).font(.headline)
                    }
                    Spacer()
                    Text(a.label).font(.caption.weight(.semibold))
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .foregroundStyle(a.status == "ok" ? CreationTheme.accent : a.status == "unchecked" ? .secondary : .red)
                        .background((a.status == "ok" ? CreationTheme.accent : a.status == "unchecked" ? Color.secondary : Color.red).opacity(0.15), in: Capsule())
                }
                rowLayout {
                    Text("粉丝 \(a.followers)")
                    Text("作品 \(a.posts)")
                    if !typeSize.isAccessibilitySize { Spacer() }
                    Text(AccountsView.checked(a.lastCheckedAt)).foregroundStyle(.secondary)
                }
                .font(.footnote)
                if let detail = a.lastCheckDetail, !detail.isEmpty {
                    Text(detail).font(.caption).foregroundStyle(.secondary)
                }
            }
            if a.platform == "channels" {
                commentRow(a)
            }
            if let on = a.autoRenew {
                Toggle(isOn: Binding(get: { on }, set: { new in Task { await setRenew(a, new) } })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("自动续登录")
                        Text(a.renewsWithWechat ? "用电脑上的微信续。别人的号（比如家人的）要先在下面选她的微信" : "快过期时自动登录回来")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .disabled(busy[a.accountId] != nil)
            }
            if a.renewsWithWechat {
                Button { pickingWechat = a } label: {
                    HStack {
                        Text("授权用的微信").foregroundStyle(.primary)
                        Spacer()
                        Text(a.loginWechat ?? "不指定").foregroundStyle(.secondary)
                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                    }
                }
            }
            Button { viewingMetrics = a } label: {
                HStack {
                    Text("每日数据").foregroundStyle(.primary)
                    Spacer()
                    Image(systemName: "chart.line.uptrend.xyaxis").foregroundStyle(.secondary)
                    Image(systemName: "chevron.right").font(.caption).foregroundStyle(.tertiary)
                }
            }
            rowLayout {
                Button { Task { await check(a) } } label: {
                    if busy[a.accountId] == "check" {
                        HStack(spacing: 6) { ProgressView(); Text("检测中") }.frame(maxWidth: .infinity)
                    } else {
                        Text("检测登录").frame(maxWidth: .infinity, minHeight: 32)
                    }
                }
                .buttonStyle(.bordered)
                .disabled(busy[a.accountId] != nil)
                if a.logsInByQRCode {
                    Button { qrLogin = QRLogin(platform: a.platform, account: a) } label: { Text("重新登录").frame(maxWidth: .infinity) }
                        .buttonStyle(LoginButtonStyle(primary: a.status != "ok"))
                } else if let site = PlatformLoginSite(platform: a.platform) {
                    Button { phoneLogin = site } label: { Text("在手机上登录").frame(maxWidth: .infinity) }
                        .buttonStyle(LoginButtonStyle(primary: a.status != "ok"))
                }
            }
        }
    }

    @ViewBuilder
    private func commentRow(_ a: ShushuAccount) -> some View {
        if let commentsError {
            Text("未回复评论读不到：\(commentsError)").font(.footnote).foregroundStyle(.secondary)
        } else if let comments, comments.known {
            let c = comments.accounts[a.accountId]
            let n = c?.unreplied ?? 0
            let going = replying.contains(a.accountId) || c?.busy == true
            rowLayout {
                VStack(alignment: .leading, spacing: 2) {
                    (Text("未回复评论 ") + Text("\(n)").bold().foregroundColor(n > 0 ? .red : .primary) + Text(" 条"))
                    Text(n == 0 ? "最近 7 天的都回过了"
                         : c?.plan == nil ? "没绑运营选题，不能自动回"
                         : going ? "运营助手在写回复，写好后隔 40 秒发一条"
                         : "一天最多回 20 条；政治、引战、广告的不回")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if !typeSize.isAccessibilitySize { Spacer() }
                Button(going ? "回复中" : "自动回复") {
                    replyTarget = a
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(CreationTheme.onAccent)
                .controlSize(.large)
                .fixedSize(horizontal: true, vertical: false)
                .disabled(n == 0 || c?.plan == nil || going)
            }
        } else {
            HStack(spacing: 8) {
                ProgressView()
                Text("正在数未回复评论（要半分钟）…").font(.footnote).foregroundStyle(.secondary)
            }
        }
    }

    /// "3 分钟前检测".
    static func checked(_ iso: String?, now: Date = Date()) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let iso, let at = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso) else { return "还没检测过" }
        let m = Int((now.timeIntervalSince(at) / 60).rounded())
        if m < 1 { return "刚刚检测" }
        if m < 60 { return "\(m) 分钟前检测" }
        if m < 1440 { return "\(Int((Double(m) / 60).rounded())) 小时前检测" }
        return "\(Int((Double(m) / 1440).rounded())) 天前检测"
    }

    private func load() async {
        guard let client else {
            error = "还没配置服务器"
            return
        }
        do {
            accounts = try await client.shushuAccounts()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    /// Counting takes 薯薯 about half a minute in the background: while
    /// nothing has been counted yet, ask again every few seconds.
    private func loadComments() async {
        guard let client else { return }
        for _ in 0..<20 {
            do {
                let c = try await client.commentCounts()
                commentsError = nil
                if c.known {
                    comments = c
                    if c.accounts.isEmpty, let first = c.errors.first { commentsError = first }
                    return
                }
            } catch {
                commentsError = error.localizedDescription
                return
            }
            try? await Task.sleep(for: .seconds(6))
            if Task.isCancelled { return }
        }
    }

    private func check(_ a: ShushuAccount) async {
        guard let client else { return }
        busy[a.accountId] = "check"
        defer { busy[a.accountId] = nil }
        failure = nil
        do {
            if let fresh = try await client.checkSession(a) {
                replace(fresh)
                note = "「\(fresh.nickname)」：\(fresh.label)"
            }
        } catch {
            failure = error.localizedDescription
        }
    }

    private func setRenew(_ a: ShushuAccount, _ on: Bool) async {
        guard let client else { return }
        busy[a.accountId] = "renew"
        defer { busy[a.accountId] = nil }
        failure = nil
        do {
            replace(try await client.setAutoRenew(a, on: on))
            note = on ? "「\(a.nickname)」自动续登录已打开" : "「\(a.nickname)」自动续登录已关掉"
        } catch {
            failure = error.localizedDescription
        }
    }

    private func reply(_ a: ShushuAccount, plan: String) async {
        guard let client else { return }
        replying.insert(a.accountId)
        do {
            try await client.replyComments(plan: plan)
            note = "运营助手开始回评论了，发完手机上会收到通知"
        } catch {
            replying.remove(a.accountId)
            commentsError = error.localizedDescription
        }
    }

    private func replace(_ account: ShushuAccount) {
        accounts = accounts?.map { $0.accountId == account.accountId ? account : $0 }
    }
}

/// A login on the Mac driven from here: the WeChat QR code the Mac's login
/// page shows, how the scan is going, and the Mac's own WeChat as a shortcut.
struct RemoteLoginSheet: View {
    let client: PlatformLoginClient
    let platform: String
    let account: ShushuAccount?
    let onDone: () -> Void

    @Environment(\.dismiss) private var dismiss
    /// nil while the Mac opens the login page.
    @State private var step: RemoteLogin.Step?
    @State private var note: String?

    private var title: String {
        account.map { "重新登录「\($0.nickname)」" } ?? "登录\(PublishPlatform.label(platform))账号"
    }

    var body: some View {
        NavigationStack {
            List {
                if let note {
                    Section { Text(note).font(.footnote) }
                }
                switch step {
                case nil:
                    Section { HStack(spacing: 8) { ProgressView(); Text("正在电脑上打开登录页…").foregroundStyle(.secondary) } }
                case .saving:
                    Section { HStack(spacing: 8) { ProgressView(); Text("已授权，正在保存…") } }
                case .done(let nickname):
                    Section {
                        Label("已登录「\(nickname)」", systemImage: "checkmark.circle.fill").foregroundStyle(CreationTheme.accent)
                        Text("登录状态已同步到 Mac 上的拾帧").font(.footnote).foregroundStyle(.secondary)
                    }
                case .failed(let why):
                    Section {
                        Text(why).foregroundStyle(.red)
                        Button("再试一次") { Task { await start() } }
                    }
                case .waiting(let qr, let scan, let quick, let message):
                    waiting(qr: qr, scan: scan, quick: quick, message: message)
                }
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if case .done = step {
                        Button("完成") { dismiss() }
                    } else {
                        Button("取消") {
                            Task { try? await client.loginCancel() }
                            dismiss()
                        }
                    }
                }
            }
        }
        .task {
            await start()
            // Until the login is done or has failed.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                if case .done = step { return }
                if case .failed = step { continue }
                if let s = try? await client.loginStatus() {
                    apply(s)
                }
            }
        }
    }

    @ViewBuilder
    private func waiting(qr: URL?, scan: RemoteLogin.Scan, quick: Bool, message: String?) -> some View {
        Section {
            Text("让要登录的人用微信扫这个码").font(.headline)
            Text("把手机递给对方，用她手机上的微信「扫一扫」扫下面的码，再在她手机上点「允许」。不在身边就保存二维码发给她，在另一块屏幕上打开再扫。")
                .font(.footnote).foregroundStyle(.secondary)
            if let message { Text(message).font(.footnote) }
            ZStack {
                AsyncImage(url: qr) { image in
                    image.resizable().interpolation(.none).scaledToFit()
                } placeholder: {
                    Text("二维码加载中…").foregroundStyle(.secondary)
                }
                .frame(width: 224, height: 224)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 8))
                .opacity(scan == .waiting ? 1 : 0.15)
                switch scan {
                case .scanned: Text("已扫码，等对方在手机微信里点「允许」").bold().foregroundStyle(CreationTheme.accent).multilineTextAlignment(.center)
                case .cancelled: Text("对方在微信里点了取消").bold().foregroundStyle(.orange)
                case .expired: Text("二维码过期了").bold().foregroundStyle(.orange)
                case .waiting: EmptyView()
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            if scan.isStale {
                Button("换一个二维码") { Task { await refresh() } }
            } else if let qr {
                Button("保存二维码到相册") { Task { await save(qr) } }
            }
        }
        if quick {
            Section {
                Button("用电脑上的微信一键登录") { Task { await quickLogin() } }
            } header: {
                Text("登的是电脑微信自己的号？")
            } footer: {
                Text("电脑上的微信开着才行（Mac 不能锁屏）。登录别人的号不要点这个。")
            }
        }
        Section {
            HStack(spacing: 8) { ProgressView(); Text("等登录完成…").font(.footnote).foregroundStyle(.secondary) }
        }
    }

    private func apply(_ s: RemoteLogin) {
        let next = s.step
        if case .done = next, step != next { onDone() }
        step = next
    }

    private func start() async {
        step = nil
        note = nil
        do {
            apply(try await client.loginStart(platform: platform, account: account))
        } catch {
            step = .failed(error.localizedDescription)
        }
    }

    private func refresh() async {
        do { apply(try await client.loginRefresh()) } catch { note = error.localizedDescription }
    }

    private func quickLogin() async {
        do {
            try await client.loginQuick()
            note = "已在电脑上点了快捷登录，等微信授权…"
        } catch {
            note = error.localizedDescription
        }
    }

    private func save(_ qr: URL) async {
        do {
            try await PhotoSaver.save(imageAt: qr)
            note = "二维码已存到相册"
        } catch {
            note = "没存上：\(error.localizedDescription)"
        }
    }
}

/// Which of the Mac's WeChats renews an account: with a family member's
/// WeChat open beside the user's, renewing with the wrong one would log
/// the user's own account out.
struct LoginWechatSheet: View {
    let client: PlatformLoginClient
    let account: ShushuAccount
    let onDone: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var wechats: [OpenWechat]?
    @State private var error: String?
    @State private var saving = false

    private var options: [String] {
        let open = (wechats ?? []).map(\.wechat)
        return open + (account.loginWechat.map { open.contains($0) ? [] : [$0] } ?? [])
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    row("不指定（用电脑上开着的那个）", value: "")
                    ForEach(options, id: \.self) { w in
                        row(wechats?.contains { $0.wechat == w } == false ? "\(w)（现在没开）" : w, value: w)
                    }
                    if wechats == nil && error == nil {
                        HStack(spacing: 8) { ProgressView(); Text("正在看电脑上开着哪些微信…").foregroundStyle(.secondary) }
                    }
                } footer: {
                    Text("电脑上开着几个微信（比如微信副本登着家人的号）时，选这个账号主人的微信，续登录就只找它。只开一个微信时选「不指定」。")
                }
                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                }
            }
            .navigationTitle("「\(account.nickname)」用哪个微信")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
            }
        }
        .task {
            do { wechats = try await client.openWechats() } catch { self.error = error.localizedDescription }
        }
    }

    private func row(_ label: String, value: String) -> some View {
        Button {
            Task { await save(value) }
        } label: {
            HStack {
                Text(label).foregroundStyle(.primary)
                Spacer()
                if (account.loginWechat ?? "") == value { Image(systemName: "checkmark").foregroundStyle(CreationTheme.accent) }
            }
        }
        .disabled(saving)
    }

    private func save(_ wechat: String) async {
        saving = true
        defer { saving = false }
        do {
            try await client.setLoginWechat(account, wechat: wechat)
            onDone()
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Daily account metrics from 薯薯 `get_account`.
struct AccountMetricsSheet: View {
    let client: PlatformLoginClient
    let account: ShushuAccount

    @Environment(\.dismiss) private var dismiss
    @State private var detail: ShushuAccountDetail?
    @State private var error: String?

    var body: some View {
        NavigationStack {
            List {
                if let error {
                    Section { Text(error).foregroundStyle(.red).font(.footnote) }
                } else if let detail {
                    let days = detail.sortedDays
                    if days.isEmpty {
                        Section { Text("暂无按日记录").foregroundStyle(.secondary) }
                    } else {
                        Section("最近 \(min(days.count, 30)) 天") {
                            ForEach(days.prefix(30), id: \.day) { item in
                                HStack {
                                    Text(OpsCalendar.shortDate(item.day))
                                        .font(.subheadline.monospacedDigit())
                                    Spacer()
                                    Text(metricSummary(item.metrics))
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                        }
                    }
                } else {
                    Section {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("正在读取每日数据…").foregroundStyle(.secondary)
                        }
                    }
                }
            }
            .navigationTitle("「\(account.nickname)」每日数据")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("关闭") { dismiss() } }
            }
        }
        .task {
            do {
                detail = try await client.accountDetail(account)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func metricSummary(_ m: [String: Double]) -> String {
        var parts: [String] = []
        if let f = m["followers"] { parts.append("粉丝 \(Int(f))") }
        if let p = m["posts"] { parts.append("作品 \(Int(p))") }
        if let v = m["views"] { parts.append("播放 \(Int(v))") }
        if let l = m["likes"] { parts.append("赞 \(Int(l))") }
        if parts.isEmpty {
            parts = m.keys.sorted().prefix(3).compactMap { k in
                m[k].map { "\(k) \(Int($0))" }
            }
        }
        return parts.isEmpty ? "—" : parts.joined(separator: " · ")
    }
}

private struct LoginButtonStyle: ButtonStyle {
    let primary: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(minHeight: 44)
            .foregroundStyle(primary ? CreationTheme.onAccent : .primary)
            .background(primary ? CreationTheme.accent : CreationTheme.fill, in: Capsule())
            .opacity(configuration.isPressed ? 0.6 : 1)
    }
}
