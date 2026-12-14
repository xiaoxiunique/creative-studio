import SwiftUI

/// One topic: its auto switch and settings on top, then four tabs as on the
/// desktop — 概览 (accounts, today, next days), 排期, 已发, and 聊天 with its
/// agent. Tapping an item opens it to edit, confirm, send again or redo.
struct OpsPlanView: View {
    let name: String
    @Binding var path: [CreationRoute]
    @Environment(CreationStore.self) private var creation
    @State private var detail: OpsPlanDetail?
    @State private var error: String?
    @State private var tab = Tab.overview
    @State private var open: String?
    @State private var showingSettings = false
    @State private var askTick = false
    @State private var askAuto: Bool?
    /// 已发: what this topic posted, or everything on its accounts.
    @State private var allPosts = false
    @State private var accountPosts: OpsAccountPosts?
    @State private var postsError: String?

    enum Tab: Hashable { case overview, schedule, published, chat }

    var body: some View {
        Group {
            if let detail {
                VStack(spacing: 0) {
                    header(detail)
                    Picker("", selection: $tab) {
                        Text("概览").tag(Tab.overview)
                        let n = OpsBoard.needsYou(detail.days, auto: detail.autoPublish)
                        Text(n > 0 ? "排期 \(n)" : "排期").tag(Tab.schedule)
                        Text("已发").tag(Tab.published)
                        Text(detail.agentBusy ? "聊天 •" : "聊天").tag(Tab.chat)
                    }
                    .pickerStyle(.segmented)
                    .padding(.horizontal, 12).padding(.bottom, 6)
                    if let error {
                        Text(error).font(.footnote).foregroundStyle(.red).frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14).padding(.bottom, 4)
                    }
                    if tab == .chat {
                        OpsChatView(name: name, detail: detail, act: act)
                    } else {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 12) {
                                switch tab {
                                case .overview: OpsOverview(detail: detail, open: { open = $0 }, path: $path)
                                case .schedule: schedule(detail)
                                default: published(detail)
                                }
                            }
                            .padding(.horizontal, 12).padding(.vertical, 8)
                        }
                        .refreshable { await load() }
                    }
                }
            } else if let error {
                Text(error).foregroundStyle(.secondary).frame(maxHeight: .infinity)
            } else {
                ProgressView().tint(.white).frame(maxHeight: .infinity)
            }
        }
        .frame(maxWidth: .infinity)
        .background(CreationTheme.background.ignoresSafeArea())
        .navigationTitle(detail?.plan.product ?? name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            if detail != nil {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    Button("现在跑一次") { askTick = true }
                        .alert("现在运行运营任务？", isPresented: $askTick) {
                            Button("取消", role: .cancel) {}
                            Button("运行") { Task { await act { try await creation.opsTick() } } }
                        } message: {
                            Text("将检查所有选题，可能会制作视频或发布到期的作品。")
                        }
                    Button { showingSettings = true } label: { Image(systemName: "slider.horizontal.3") }
                        .accessibilityLabel("设置")
                }
            }
        }
        .sheet(item: Binding(get: { open.flatMap { id in detail?.days.first { $0.id == id } } }, set: { open = $0?.id })) { day in
            if let detail {
                OpsItemSheet(name: name, item: day, plan: detail.plan, auto: detail.autoPublish, act: act) { project in
                    open = nil
                    path.append(.project(project))
                }
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
            }
        }
        .sheet(isPresented: $showingSettings) {
            if let plan = detail?.plan {
                OpsTopicSheet(plan: plan) { _, fields in
                    await act { try await creation.updateOpsPlan(name, fields: fields) }
                    return error
                }
            }
        }
        .alert(askAuto == true ? "打开自动发布？" : "关掉自动发布？", isPresented: Binding(get: { askAuto != nil }, set: { if !$0 { askAuto = nil } })) {
            Button("取消", role: .cancel) {}
            Button(askAuto == true ? "打开" : "关掉") {
                let on = askAuto == true
                Task { await act { try await creation.setOpsAuto(name, on: on) } }
            }
        } message: {
            Text(autoMessage)
        }
        .task {
            // While the agent works or videos are being made, keep up.
            while !Task.isCancelled {
                await load()
                let busy = detail?.agentBusy == true || detail?.generating == true
                try? await Task.sleep(for: .seconds(busy ? 3 : 15))
            }
        }
    }

    private var autoMessage: String {
        if askAuto == true { return "以后做好的视频不等你确认，到点直接发。" }
        let confirmed = detail?.days.filter { $0.status == .confirmed }.count ?? 0
        return confirmed > 0 ? "已确认的 \(confirmed) 条会退回待确认，要你再点一次确认才会发。" : "以后做好的视频要你确认才会发。"
    }

    private func load() async {
        do {
            detail = try await creation.opsPlan(name)
        } catch {
            if detail == nil { self.error = error.localizedDescription }
        }
    }

    /// Runs one change, shows why it failed, then reloads.
    private func act(_ change: @escaping @MainActor () async throws -> Void) async {
        do {
            try await change()
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
        await load()
    }

    private func header(_ detail: OpsPlanDetail) -> some View {
        let plan = detail.plan
        let platforms = (plan.accounts ?? []).map { PublishPlatform.label($0.platform) }
        var line = (platforms.isEmpty ? ["还没选账号"] : platforms).joined(separator: " · ") + " · 每天 \(max(plan.perDay ?? 1, 1)) 条"
        if detail.generating { line += " · 正在做视频" }
        if detail.agentBusy { line += " · 运营 AI 在干活" }
        return VStack(alignment: .leading, spacing: 6) {
            Text(line).font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
            Toggle(isOn: Binding(get: { detail.autoPublish }, set: { askAuto = $0 })) {
                Text(detail.autoPublish ? "自动发布：做完按时发" : "自动发布：关，做好后等你确认").font(.system(size: 13))
            }
            .tint(CreationTheme.accent)
        }
        .padding(12)
        .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .padding(.horizontal, 12).padding(.vertical, 8)
    }

    @ViewBuilder
    private func schedule(_ detail: OpsPlanDetail) -> some View {
        // From yesterday: what went out then still shows how it did.
        let yesterday = OpsCalendar.todayString(Date().addingTimeInterval(-86_400))
        let days = OpsBoard.schedule(detail.days, from: yesterday)
        if days.isEmpty {
            Text("还没有排期（运营 AI 每天 \(detail.plan.planAt ?? "18:00") 排第二天）").font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText).padding(.top, 20)
        }
        ForEach(days, id: \.date) { day in
            OpsDayHeader(date: day.date)
            ForEach(day.items) { item in
                OpsItemRow(item: item, auto: detail.autoPublish) { open = item.id }
            }
        }
    }

    @ViewBuilder
    private func published(_ detail: OpsPlanDetail) -> some View {
        Picker("", selection: $allPosts) {
            Text("这个选题发的").tag(false)
            Text("账号上的作品").tag(true)
        }
        .pickerStyle(.segmented)
        if allPosts {
            OpsAccountPostsList(posts: accountPosts, error: postsError)
                .task {
                    do {
                        accountPosts = try await creation.opsPosts(name)
                        postsError = nil
                    } catch {
                        postsError = error.localizedDescription
                    }
                }
        } else {
            postedItems(detail)
        }
    }

    @ViewBuilder
    private func postedItems(_ detail: OpsPlanDetail) -> some View {
        let items = OpsBoard.posted(detail.days)
        let limited = Set(detail.limits.map { "\($0.itemId)|\($0.platform)" })
        if items.isEmpty {
            Text("还没有发出去的").font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText).padding(.top, 20)
        }
        ForEach(items) { item in
            Button { open = item.id } label: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(item.title.isEmpty ? item.topic : item.title).font(.system(size: 14, weight: .semibold)).lineLimit(2)
                    Text([OpsCalendar.shortDate(OpsBoard.dayOf(item)), item.category].filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(.system(size: 11)).foregroundStyle(CreationTheme.secondaryText)
                    ForEach(item.posts.keys.sorted(), id: \.self) { p in
                        if let post = item.posts[p] {
                            OpsPostLine(platform: p, post: post, limited: limited.contains("\(item.id)|\(p)"),
                                        retry: OpsBoard.retryable(item).contains(p)
                                            ? { Task { await act { try await creation.retryOps(name, id: item.id, platform: p) } } } : nil)
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
        }
    }
}

/// Each platform account's newest posts as 薯薯 last read them, with the
/// category the agent filed each under and how it is doing.
private struct OpsAccountPostsList: View {
    let posts: OpsAccountPosts?
    let error: String?

    var body: some View {
        if let posts {
            let platforms = posts.platforms.keys.sorted { (PublishPlatform.all.firstIndex(of: $0) ?? 99, $0) < (PublishPlatform.all.firstIndex(of: $1) ?? 99, $1) }
            if platforms.isEmpty {
                note("这个选题还没绑账号")
            }
            ForEach(platforms, id: \.self) { p in
                let list = posts.platforms[p]?.posts ?? []
                HStack(spacing: 6) {
                    OpsPlatformBadge(platform: p)
                    Text("\(PublishPlatform.label(p)) · \(list.count) 条").font(.system(size: 15, weight: .semibold))
                    Spacer()
                    if let day = posts.platforms[p]?.day { Text("\(day) 读的").font(.system(size: 11)).foregroundStyle(CreationTheme.secondaryText) }
                }
                .padding(.top, 6)
                if list.isEmpty { note("还没读到作品（每天检测一次）") }
                ForEach(list.prefix(50)) { post in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(post.title.isEmpty ? "（没有标题）" : post.title).font(.system(size: 14, weight: .semibold)).lineLimit(2)
                        Text(line(post)).font(.system(size: 11)).foregroundStyle(CreationTheme.secondaryText)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        } else if let error {
            note(error)
        } else {
            ProgressView().tint(.white).frame(maxWidth: .infinity).padding(.top, 20)
        }
    }

    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "M月d日 HH:mm"
        return f
    }()

    private func line(_ post: OpsAccountPost) -> String {
        var parts: [String] = []
        if let d = post.published { parts.append(Self.time.string(from: d)) }
        if let c = post.category, !c.isEmpty { parts.append(c) }
        parts.append("播放 \(post.views) · 赞 \(post.likes) · 收藏 \(post.collects)")
        if !post.isPublic { parts.append("仅自己可见") }
        return parts.joined(separator: " · ")
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText).padding(.top, 12)
    }
}

/// 概览: suspected limits first, then each account's week, today's
/// direction and items, and the next five days.
private struct OpsOverview: View {
    let detail: OpsPlanDetail
    let open: (String) -> Void
    @Binding var path: [CreationRoute]
    @State private var showsDirection = false

    var body: some View {
        let today = OpsCalendar.todayString()
        let todays = OpsBoard.itemsOn(detail.days, date: today)
        let next = OpsBoard.schedule(detail.days, from: OpsCalendar.todayString(Date().addingTimeInterval(86_400))).prefix(5)
        ForEach(detail.limits, id: \.itemId) { l in
            Button { open(l.itemId) } label: {
                Text("疑似限流 · \(PublishPlatform.label(l.platform))「\(l.title)」发出后播放远低于平时")
                    .font(.system(size: 13)).foregroundStyle(.red).multilineTextAlignment(.leading)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.red.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
        }
        ForEach(detail.plan.accounts ?? [], id: \.accountId) { a in
            OpsAccountCard(account: a, stats: detail.stats[a.platform])
        }
        if !detail.best.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("最近最好的 3 条").font(.system(size: 13, weight: .semibold))
                ForEach(detail.best, id: \.title) { b in
                    HStack(spacing: 6) {
                        OpsPlatformBadge(platform: b.platform)
                        Text(b.title).font(.system(size: 12.5)).lineLimit(1)
                        Spacer(minLength: 4)
                        Text(b.views.formatted()).font(.system(size: 12.5, weight: .semibold).monospacedDigit())
                    }
                }
            }
            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }

        Text("今天 · \(todays.count) 条").font(.system(size: 15, weight: .semibold)).padding(.top, 6)
        Button { showsDirection.toggle() } label: {
            Group {
                if detail.direction.isEmpty {
                    Text("运营 AI 还没写今天的方向（每天 \(detail.plan.planAt ?? "18:00") 排第二天）").foregroundStyle(CreationTheme.secondaryText)
                } else if showsDirection {
                    Text("今天的方向\n").bold() + Text(detail.direction)
                } else {
                    Text("今天的方向 ").bold() + Text(detail.direction.split(separator: "\n").first.map(String.init) ?? "").foregroundColor(CreationTheme.secondaryText)
                        + Text(" 展开").foregroundColor(CreationTheme.accent)
                }
            }
            .font(.system(size: 12.5)).multilineTextAlignment(.leading).lineLimit(showsDirection ? nil : 2)
            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
        ForEach(todays) { item in OpsItemRow(item: item, auto: detail.autoPublish) { open(item.id) } }

        Text("接下来").font(.system(size: 15, weight: .semibold)).padding(.top, 6)
        if next.isEmpty {
            Text("还没有排期").font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText)
        }
        ForEach(Array(next), id: \.date) { day in
            OpsDayHeader(date: day.date)
            ForEach(day.items) { item in OpsItemRow(item: item, auto: detail.autoPublish) { open(item.id) } }
        }

        HStack(spacing: 8) {
            docButton("📓 工作日志", .opsDoc(detail.plan.name, "journal.md"))
            docButton("📊 周报", .opsDoc(detail.plan.name, ""))
        }
        .padding(.top, 6)
    }

    private func docButton(_ title: String, _ route: CreationRoute) -> some View {
        Button { path.append(route) } label: {
            Text(title).font(.system(size: 12.5)).frame(maxWidth: .infinity).padding(.vertical, 8)
                .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}

/// One account's last seven days: totals and a bar a day.
private struct OpsAccountCard: View {
    let account: OpsAccount
    let stats: OpsStats?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                OpsPlatformBadge(platform: account.platform)
                Text("\(PublishPlatform.label(account.platform)) · \(account.nickname)").font(.system(size: 13, weight: .semibold))
            }
            if let stats {
                let total = stats.views7d.reduce(0, +)
                HStack {
                    kpi("近 7 天播放", total >= 10_000 ? String(format: "%.1f万", Double(total) / 10_000) : total.formatted())
                    kpi("30 天中位", stats.median30d.formatted())
                    kpi("7 天收藏率", String(format: "%.1f%%", stats.collectRate7d * 100))
                }
                let top = max(stats.views7d.max() ?? 1, 1)
                HStack(alignment: .bottom, spacing: 5) {
                    ForEach(Array(stats.views7d.enumerated()), id: \.offset) { _, v in
                        RoundedRectangle(cornerRadius: 3)
                            .fill(PublishPlatform.color(account.platform))
                            .frame(height: max(3, 44 * CGFloat(v) / CGFloat(top)))
                            .frame(maxWidth: .infinity)
                    }
                }
                .frame(height: 44, alignment: .bottom)
            } else {
                Text("还没有数据（发出去后下一次检测会有）").font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
            }
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    private func kpi(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.system(size: 10.5)).foregroundStyle(CreationTheme.secondaryText)
            Text(value).font(.system(size: 17, weight: .semibold).monospacedDigit())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct OpsDayHeader: View {
    let date: String

    var body: some View {
        let today = OpsCalendar.todayString()
        let tomorrow = OpsCalendar.todayString(Date().addingTimeInterval(86_400))
        let yesterday = OpsCalendar.todayString(Date().addingTimeInterval(-86_400))
        let word = date == today ? " · 今天" : date == tomorrow ? " · 明天" : date == yesterday ? " · 昨天" : ""
        Text(OpsCalendar.shortDate(date) + word)
            .font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText).padding(.top, 4)
    }
}

/// The small coloured letter of a platform.
struct OpsPlatformBadge: View {
    let platform: String

    var body: some View {
        Text(PublishPlatform.badge(platform)).font(.system(size: 10, weight: .bold)).foregroundStyle(.white)
            .frame(width: 18, height: 18)
            .background(PublishPlatform.color(platform), in: RoundedRectangle(cornerRadius: 5, style: .continuous))
    }
}

/// One item in a list: time, cover, title, platforms, status.
struct OpsItemRow: View {
    let item: OpsDay
    let auto: Bool
    let onTap: () -> Void
    @Environment(CreationStore.self) private var creation

    /// The cover of the item's video (its project's latest version), once one is made.
    private var cover: URL? {
        guard let name = item.project,
              let path = creation.state.projects.first(where: { $0.name == name })?.latest?.cover else { return nil }
        return creation.client?.mediaURL(name, path: path)
    }

    var body: some View {
        Button(action: onTap) {
            HStack(alignment: .top, spacing: 10) {
                Text(item.postTime ?? "—").font(.system(size: 13, weight: .semibold).monospacedDigit()).frame(width: 42, alignment: .leading)
                if let cover, let name = item.project {
                    CreationThumbnail(url: cover, name: name)
                        .frame(width: 39, height: 52)
                        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(item.title.isEmpty ? item.topic : item.title).font(.system(size: 13.5, weight: .semibold)).lineLimit(2)
                        .multilineTextAlignment(.leading)
                    HStack(spacing: 4) {
                        ForEach(item.copy.keys.sorted(), id: \.self) { OpsPlatformBadge(platform: $0) }
                        if !item.category.isEmpty {
                            Text(item.category).font(.system(size: 10.5)).foregroundStyle(CreationTheme.secondaryText)
                                .padding(.horizontal, 6).padding(.vertical, 1).background(CreationTheme.fill, in: Capsule())
                        }
                    }
                }
                Spacer(minLength: 4)
                OpsPill(text: OpsBoard.statusLabel(item, auto: auto), tone: OpsBoard.tone(item, auto: auto))
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}

/// How one platform's post went: when it went out, a link, or 重发.
struct OpsPostLine: View {
    let platform: String
    let post: OpsPost
    var limited = false
    let retry: (() -> Void)?
    @State private var askRetry = false

    var body: some View {
        HStack(spacing: 6) {
            OpsPlatformBadge(platform: platform)
            switch post.status {
            case .posted:
                Text("已发 \(post.due.map { String($0.dropFirst(11).prefix(5)) } ?? "")").foregroundStyle(CreationTheme.secondaryText)
            case .failed: Text("没发成").foregroundStyle(.red)
            case .unclear: Text("结果不明").foregroundStyle(.orange)
            default: Text(OpsCalendar.label(post.status).0).foregroundStyle(CreationTheme.secondaryText)
            }
            if limited { OpsPill(text: "疑似限流", tone: .bad) }
            if let retries = post.retries, retries > 0, post.status != .posted {
                Text("已重试 \(retries) 次").foregroundStyle(.orange)
            }
            Spacer(minLength: 4)
            if let url = post.url.flatMap(URL.init(string:)) {
                Link("打开 ↗", destination: url).foregroundStyle(CreationTheme.accent)
            }
            if let retry {
                Button { askRetry = true } label: {
                    Text("重发\(PublishPlatform.label(platform))").frame(minHeight: 44)
                }
                .buttonStyle(.bordered)
                .alert("重新发布到\(PublishPlatform.label(platform))？", isPresented: $askRetry) {
                    Button("取消", role: .cancel) {}
                    Button("重发", action: retry)
                } message: {
                    Text("如果上次已经发出，会重复发布。")
                }
            }
        }
        .font(.system(size: 12))
    }
}

/// 聊天: talk to the topic's agent; its replies, then the composer, which
/// waits while it works.
private struct OpsChatView: View {
    let name: String
    let detail: OpsPlanDetail
    let act: @MainActor (@escaping @MainActor () async throws -> Void) async -> Void
    @Environment(CreationStore.self) private var creation
    @State private var text = ""

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if detail.messages.isEmpty {
                        Text("跟它说「明天多做点经济」「今天别做战争」，它会改排期。").font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText)
                    }
                    ForEach(detail.messages) { OpsBubble(message: $0) }
                    if detail.agentBusy {
                        Text("运营 AI 在干活…").font(.footnote).foregroundStyle(CreationTheme.secondaryText)
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(12)
            }
            .onAppear { proxy.scrollTo("end", anchor: .bottom) }
            .onChange(of: detail.messages.count) { _, _ in withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
        }
        .safeAreaInset(edge: .bottom) {
            HStack(alignment: .bottom, spacing: 8) {
                TextField(detail.agentBusy ? "它在干活，等它说完" : "跟运营说…", text: $text, axis: .vertical)
                    .lineLimit(1...5).font(.system(size: 15))
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                Button {
                    let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
                    text = ""
                    Task { await act { try await creation.sayOps(name, text: t) } }
                } label: {
                    Image(systemName: "arrow.up.circle.fill").font(.system(size: 30))
                }
                .tint(CreationTheme.accent)
                .disabled(detail.agentBusy || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                .accessibilityLabel("发送")
            }
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(CreationTheme.background)
        }
    }
}
