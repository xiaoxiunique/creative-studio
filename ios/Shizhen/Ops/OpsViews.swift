import SwiftUI
import WebKit

/// 运营 on the creation home: every topic at a glance, and a new one.
struct OpsListView: View {
    @Binding var path: [CreationRoute]
    @Environment(CreationStore.self) private var creation
    @Environment(AppSettings.self) private var settings
    @State private var plans: [OpsPlanSummary]?
    @State private var error: String?
    @State private var creating = false
    /// Unanswered comments over every account, once counted.
    @State private var unreplied: Int?

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                Button { path.append(.accounts) } label: {
                    HStack {
                        Image(systemName: "person.2")
                        Text("账号管理").font(.system(size: 14, weight: .medium))
                        Spacer()
                        if let unreplied, unreplied > 0 {
                            Text("\(unreplied) 条评论没回").font(.system(size: 12)).foregroundStyle(.red)
                        }
                        Image(systemName: "chevron.right").font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
                    }
                    .padding(.horizontal, 14).padding(.vertical, 11)
                    .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("ops-accounts")
                if let plans {
                    ForEach(plans) { summary in
                        Button { path.append(.opsPlan(summary.plan.name)) } label: { OpsPlanCard(summary: summary) }
                            .buttonStyle(.plain)
                    }
                    if plans.isEmpty {
                        Text("还没有选题。一个选题 = 每个平台发到一个账号，建好后运营 AI 每天按定位排第二天的视频。")
                            .font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText)
                            .padding(.top, 24).padding(.horizontal, 8)
                    }
                    Button { creating = true } label: {
                        Text("＋ 新选题").font(.system(size: 14, weight: .medium)).frame(maxWidth: .infinity).padding(.vertical, 10)
                            .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("ops-new-topic")
                } else if let error {
                    Text(error).font(.footnote).foregroundStyle(.secondary).padding(.top, 30)
                } else {
                    ProgressView().tint(.white).padding(.top, 30)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .refreshable { await load() }
        .task {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(15))
            }
        }
        .sheet(isPresented: $creating) {
            OpsTopicSheet(plan: nil) { name, fields in
                do {
                    try await creation.createOpsPlan(name: name, fields: fields)
                } catch {
                    return error.localizedDescription
                }
                await load()
                path.append(.opsPlan(name))
                return nil
            }
        }
    }

    private func load() async {
        do {
            plans = try await creation.opsPlans()
            error = nil
        } catch {
            if plans == nil { self.error = error.localizedDescription }
        }
        if let url = URL(string: settings.serverURL),
           let counts = try? await PlatformLoginClient(baseURL: url, token: settings.accessToken).commentCounts(), counts.known {
            unreplied = counts.accounts.values.map(\.unreplied).reduce(0, +)
        }
    }
}

private struct OpsPlanCard: View {
    let summary: OpsPlanSummary

    var body: some View {
        let plan = summary.plan
        let auto = plan.autoPublish == true
        let today = OpsBoard.itemsOn(summary.days, date: OpsCalendar.todayString())
        let posted = OpsBoard.posted(summary.days).count
        let needs = OpsBoard.needsYou(summary.days, auto: auto)
        let accounts = plan.accounts ?? []
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if accounts.isEmpty { XhsLogo() }
                ForEach(accounts, id: \.accountId) { OpsPlatformBadge(platform: $0.platform) }
                Text(plan.product).font(.system(size: 15, weight: .semibold)).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(CreationTheme.secondaryText)
            }
            Text(accounts.isEmpty
                 ? "\(plan.nickname) · 每天 \(plan.postAt) · 已发 \(posted) 条"
                 : "每天 \(max(plan.perDay ?? 1, 1)) 条 · 自动发布\(auto ? "开" : "关") · 已发 \(posted) 条")
                .font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
            HStack(spacing: 6) {
                OpsPill(text: today.isEmpty ? "今天没有排期" : "今天 \(today.count) 条", tone: .muted)
                if needs > 0 { OpsPill(text: "\(needs) 条要你处理", tone: .warn) }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }
}

struct OpsPill: View {
    let text: String
    let tone: OpsCalendar.Tone

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .medium))
            .padding(.horizontal, 8).padding(.vertical, 2)
            .foregroundStyle(OpsCalendar.color(tone))
            .background(OpsCalendar.color(tone).opacity(0.16), in: Capsule())
    }
}

struct XhsLogo: View {
    var body: some View {
        Text("书").font(.system(size: 11, weight: .bold)).foregroundStyle(.white)
            .frame(width: 22, height: 22)
            .background(Color(red: 1, green: 0.14, blue: 0.26), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

/// One message in a plan's agent conversation.
struct OpsBubble: View {
    let message: OpsMessage

    var body: some View {
        let m = message
        if m.isMine {
            HStack {
                Spacer(minLength: 48)
                Text(m.text).font(.system(size: 14)).foregroundStyle(.black)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(CreationTheme.myBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
        } else {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Agent").font(.system(size: 10.5)).foregroundStyle(CreationTheme.secondaryText)
                    if m.status == "working" && m.text.isEmpty {
                        HStack(spacing: 6) { ProgressView().controlSize(.small).tint(.white); Text("在干活…").foregroundStyle(CreationTheme.secondaryText) }
                    } else {
                        // Its replies are Markdown: keep the line breaks, render the inline marks.
                        Text((try? AttributedString(markdown: m.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(m.text))
                            .foregroundStyle(m.status == "failed" ? .red : .white)
                    }
                }
                .font(.system(size: 14))
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                Spacer(minLength: 40)
            }
        }
    }
}

// MARK: - Journal and reports

/// The journal, or (with an empty path) the newest report and the others.
struct OpsDocView: View {
    let name: String
    let path: String
    @Environment(CreationStore.self) private var creation
    @State private var reports: [String] = []
    @State private var shown: String?

    var body: some View {
        VStack(spacing: 0) {
            if path.isEmpty, reports.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(reports, id: \.self) { r in
                            Button((r as NSString).lastPathComponent.replacingOccurrences(of: ".md", with: "")) { shown = r }
                                .font(.system(size: 12, weight: .medium))
                                .padding(.horizontal, 10).padding(.vertical, 5)
                                .background(r == shown ? CreationTheme.accent.opacity(0.25) : Color.white.opacity(0.08), in: Capsule())
                                .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 6)
                }
            }
            if let shown, let url = creation.client?.opsDocURL(name, path: shown) {
                OpsWebView(url: url)
            } else if path.isEmpty {
                ContentUnavailableView("还没有周报", systemImage: "chart.bar.doc.horizontal", description: Text("每 7 天它会写一份"))
            } else {
                ProgressView().tint(.white)
            }
        }
        .background(CreationTheme.background.ignoresSafeArea())
        .navigationTitle(path.isEmpty ? "周报" : "工作日志")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .task {
            if path.isEmpty {
                reports = (try? await creation.client?.opsDocs(name).reports) ?? []
                shown = reports.first
            } else {
                shown = path
            }
        }
    }
}

private struct OpsWebView: UIViewRepresentable {
    let url: URL

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView()
        view.isOpaque = false
        view.backgroundColor = .clear
        view.load(URLRequest(url: url))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        if view.url != url { view.load(URLRequest(url: url)) }
    }
}

// MARK: - Confirming a day, in its project's chat

/// Under a 运营 day's newest result: the copy to post and the searches that
/// should find it, then 确认.
struct OpsConfirmCard: View {
    let ref: OpsDayRef
    let latestVersion: String?
    let onConfirm: (String, String) async -> String?

    @State private var confirming = false
    // Match the copy edited by OpsDay.confirmCopy, including legacy days.
    private var platform: String? {
        ref.day.platforms.first { ref.day.copy[$0]?.title == ref.day.title }
            ?? ref.day.platforms.first ?? ref.day.posts.keys.sorted().first
    }

    private var destination: String {
        let labels = Set(ref.day.platforms).union(ref.day.posts.keys).sorted().map(PublishPlatform.label)
        return [labels.joined(separator: "、"), ref.nickname].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var schedule: String {
        "\(OpsCalendar.shortDate(OpsBoard.dayOf(ref.day))) \(ref.day.postTime ?? ref.postAt)"
    }

    @State private var title = ""
    @State private var desc = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    if let platform { OpsPlatformBadge(platform: platform) }
                    Text("\(schedule) · \(destination)")
                        .font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
                    Spacer(minLength: 4)
                    OpsPill(text: OpsCalendar.label(ref.day.status).0, tone: OpsCalendar.label(ref.day.status).1)
                }
                if ref.day.status == .review || ref.day.status == .failed {
                    editor
                } else {
                    Text(ref.day.title).font(.system(size: 15, weight: .semibold))
                    queries
                    Text(statusLine).font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
                }
            }
            .padding(12)
            .frame(width: 300, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CreationTheme.accent.opacity(0.35)))
            Spacer(minLength: 0)
        }
        .onAppear { title = ref.day.title; desc = ref.day.desc }
        .onChange(of: ref.day.title) { _, t in title = t }
    }

    private var statusLine: String {
        switch ref.day.status {
        case .confirmed: "已确认，\(OpsCalendar.shortDate(ref.day.date)) \(ref.postAt) 自动公开发布"
        case .posting: "正在发布…"
        case .posted: "已发布"
        case .skipped: "这天没发（到 23:00 还没确认）"
        case .unclear: "发布结果不明，不会自动重发；去\(platform.map(PublishPlatform.label) ?? "平台")看一眼"
        default: "视频还在做"
        }
    }

    private var titleOK: Bool {
        let n = title.trimmingCharacters(in: .whitespacesAndNewlines).count
        return PublishPlatform.titleRange(platform ?? "").contains(n) && desc.count <= PublishPlatform.descMax(platform ?? "")
    }

    @ViewBuilder
    private var editor: some View {
        HStack(alignment: .firstTextBaseline) {
            TextField("标题", text: $title, axis: .vertical).font(.system(size: 15, weight: .semibold)).lineLimit(1...3)
            Text("\(title.trimmingCharacters(in: .whitespacesAndNewlines).count)/\(PublishPlatform.titleRange(platform ?? "").upperBound)")
                .font(.system(size: 11).monospacedDigit())
                .foregroundStyle(titleOK ? CreationTheme.secondaryText : .red)
        }
        if !ref.day.titleWhy.isEmpty {
            Text("💡 \(ref.day.titleWhy)").font(.system(size: 11)).foregroundStyle(CreationTheme.secondaryText)
        }
        queries
        TextField("正文", text: $desc, axis: .vertical).font(.system(size: 13)).foregroundStyle(CreationTheme.secondaryText).lineLimit(3...10)
        if let error { Text(error).font(.footnote).foregroundStyle(.red) }
        Button { confirming = true } label: {
            Group {
                if busy { ProgressView().tint(.black) } else { Text("确认 \(OpsCalendar.shortDate(ref.day.date)) 发布").bold() }
            }
            .font(.system(size: 13)).frame(maxWidth: .infinity).padding(.vertical, 8)
            .foregroundStyle(.black).background(CreationTheme.accent.opacity(titleOK && latestVersion != nil ? 1 : 0.4), in: Capsule())
        }
        .buttonStyle(.plain)
        .disabled(!titleOK || busy || latestVersion == nil)
        .accessibilityIdentifier("ops-confirm")
        .confirmPublication($confirming, destination: destination, when: schedule) {
            Task {
                busy = true
                error = await onConfirm(title.trimmingCharacters(in: .whitespacesAndNewlines), desc)
                busy = false
            }
        }
    }

    @ViewBuilder
    private var queries: some View {
        if !ref.day.queries.isEmpty {
            VStack(alignment: .leading, spacing: 3) {
                Text("搜这些能找到它").font(.system(size: 11.5, weight: .semibold))
                ForEach(ref.day.queries, id: \.q) { q in
                    HStack(spacing: 6) {
                        Text(q.q).font(.system(size: 11)).lineLimit(1)
                        Spacer(minLength: 4)
                        if let r = q.suggestRank { Text("联想 #\(r)").font(.system(size: 10.5)).foregroundStyle(CreationTheme.secondaryText) }
                        if !q.competition.isEmpty { Text(q.competition).font(.system(size: 10.5)).foregroundStyle(CreationTheme.secondaryText).lineLimit(1) }
                        Text(hit(q)).font(.system(size: 10.5)).foregroundStyle(q.inTitle ? CreationTheme.accent : .orange)
                    }
                }
            }
            .padding(8)
            .background(Color.white.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private func hit(_ q: OpsQuery) -> String {
        if let rank = q.ourRank { return "我们第 \(rank)" }
        if q.inTitle { return "标题 ✓" }
        return q.inDesc ? "只在正文" : "没用上"
    }
}
