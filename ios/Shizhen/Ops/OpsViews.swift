import SwiftUI
import WebKit

/// 运营 on the creation home: every topic at a glance, and a new one.
struct OpsListView: View {
    @Binding var path: [CreationRoute]
    @Environment(CreationStore.self) private var creation
    @State private var plans: [OpsPlanSummary]?
    @State private var error: String?
    @State private var creating = false
    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                Button { path.append(.opsAssistant) } label: { OpsAssistantEntry() }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("ops-assistant-entry")
                if let plans {
                    ForEach(plans) { summary in
                        Button { path.append(.opsPlan(summary.plan.name)) } label: { OpsPlanCard(summary: summary) }
                            .buttonStyle(.plain)
                    }
                    if plans.isEmpty {
                        Text("还没有选题。一个选题 = 每个平台发到一个账号，建好后运营助手 每天按定位排第二天的视频。")
                            .font(.footnote).foregroundStyle(CreationTheme.secondaryText)
                            .padding(.top, 24).padding(.horizontal, 8)
                    }
                    Button { creating = true } label: {
                        Text("＋ 新选题").font(.subheadline.weight(.medium)).frame(maxWidth: .infinity).padding(.vertical, 10)
                            .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("ops-new-topic")
                } else if error != nil {
                    LoadFailure(title: "没读到选题", retry: load)
                } else {
                    ProgressView().tint(CreationTheme.accent).padding(.top, 30)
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
    }
}

/// The top of 运营: ask the assistant that sees every topic.
private struct OpsAssistantEntry: View {
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "sparkles")
                .font(.body.weight(.semibold))
                .foregroundStyle(CreationTheme.onAccent)
                .frame(width: 40, height: 40)
                .background(CreationTheme.accent, in: Circle())
            VStack(alignment: .leading, spacing: 2) {
                Text("问运营助手").font(.subheadline.weight(.semibold))
                Text("看所有选题的情况，帮你建选题、改排期、给选题传话")
                    .font(.caption).foregroundStyle(CreationTheme.secondaryText).lineLimit(2)
            }
            Spacer(minLength: 4)
            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CreationTheme.secondaryText)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CreationTheme.accent.opacity(0.35)))
        .contentShape(Rectangle())
    }
}

private struct OpsPlanCard: View {
    let summary: OpsPlanSummary

    var body: some View {
        let plan = summary.plan
        let auto = plan.autoPublish == true
        let today = OpsBoard.itemsOn(summary.days, date: OpsCalendar.todayString())
        let needs = OpsBoard.needsYou(summary.days, auto: auto)
        let accounts = plan.postingAccounts
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                if accounts.isEmpty { Image(systemName: "calendar") }
                ForEach(accounts, id: \.accountId) { PlatformBadge(platform: $0.platform) }
                Text(plan.product).font(.subheadline.weight(.semibold)).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(CreationTheme.secondaryText)
            }
            Text(plan.accounts?.isEmpty != false
                 ? "\(plan.nickname) · 每天 \(plan.postAt)"
                 : "每天 \(max(plan.perDay ?? 1, 1)) 条 · 自动发布\(auto ? "开" : "关")")
                .font(.caption).foregroundStyle(CreationTheme.secondaryText)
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
            .font(.caption.weight(.medium))
            .padding(.horizontal, 8).padding(.vertical, 2)
            .foregroundStyle((tone == .blue ? CreationTheme.accent : OpsCalendar.color(tone)))
            .background((tone == .blue ? CreationTheme.accent : OpsCalendar.color(tone)).opacity(0.16), in: Capsule())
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
                Text(m.text).font(.subheadline).foregroundStyle(CreationTheme.onAccent)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(CreationTheme.myBubble, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            }
        } else {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("运营助手").font(.caption).foregroundStyle(CreationTheme.secondaryText)
                    if m.status == "working" && m.text.isEmpty {
                        HStack(spacing: 6) { ProgressView().controlSize(.small).tint(CreationTheme.accent); Text("在干活…").foregroundStyle(CreationTheme.secondaryText) }
                    } else {
                        // Its replies are Markdown: keep the line breaks, render the inline marks.
                        Text((try? AttributedString(markdown: m.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(m.text))
                            .foregroundStyle(m.status == "failed" ? .danger : .primary)
                    }
                }
                .font(.subheadline)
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
                                .font(.caption.weight(.medium))
                                .padding(.horizontal, 10).padding(.vertical, 5)
                                .background(r == shown ? CreationTheme.accent.opacity(0.25) : Color.primary.opacity(0.08), in: Capsule())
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
                ProgressView().tint(CreationTheme.accent)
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
        let platforms = Set(ref.day.platforms).union(ref.day.posts.keys).sorted()
        if platforms.isEmpty { return ref.nickname }
        return platforms.map { p in
            let name = ref.day.posts[p]?.nickname ?? (platforms.count == 1 ? ref.nickname : "")
            return [PublishPlatform.label(p), name].filter { !$0.isEmpty }.joined(separator: " · ")
        }.joined(separator: "、")
    }

    private var schedule: String {
        // Project details can carry just HH:mm. The original topic day is
        // not necessarily the day this post was rescheduled to.
        if let due = platform.flatMap({ ref.day.posts[$0]?.due }), due.count >= 16 {
            return "\(OpsCalendar.shortDate(String(due.prefix(10)))) \(due.dropFirst(11).prefix(5))"
        }
        if let time = ref.day.postTime {
            return "\(OpsCalendar.shortDate(OpsBoard.dayOf(ref.day))) \(time)"
        }
        return "按排期 \(ref.postAt)"
    }

    @State private var title = ""
    @State private var desc = ""
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    if let platform { PlatformBadge(platform: platform) }
                    Text("\(schedule) · \(destination)")
                        .font(.caption).foregroundStyle(CreationTheme.secondaryText)
                    Spacer(minLength: 4)
                    OpsPill(text: OpsCalendar.label(ref.day.status).0, tone: OpsCalendar.label(ref.day.status).1)
                }
                if ref.day.status == .review || ref.day.status == .failed {
                    editor
                } else {
                    Text(ref.day.title).font(.subheadline.weight(.semibold))
                    queries
                    Text(statusLine).font(.caption).foregroundStyle(CreationTheme.secondaryText)
                }
            }
            .padding(12)
            .frame(maxWidth: 360, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CreationTheme.accent.opacity(0.35)))
            Spacer(minLength: 0)
        }
        .onAppear { title = ref.day.title; desc = ref.day.desc }
        .onChange(of: ref.day.title) { _, t in title = t }
    }

    private var statusLine: String {
        switch ref.day.status {
        case .confirmed: "已确认，\(schedule) 自动公开发布"
        case .posting: "正在发布…"
        case .posted: "已发布"
        case .skipped: "这天没发（到 23:00 还没确认）"
        case .unclear: "发布结果不明，不会自动重发；去\(platform.map(PublishPlatform.label) ?? "平台")看一眼"
        default: "视频还在做"
        }
    }

    private var titleRange: ClosedRange<Int> { PublishPlatform.titleRange(platform ?? "") }

    private var titleOK: Bool {
        let n = title.trimmingCharacters(in: .whitespacesAndNewlines).count
        return titleRange.contains(n) && desc.count <= PublishPlatform.descMax(platform ?? "")
    }

    @ViewBuilder
    private var editor: some View {
        HStack(alignment: .firstTextBaseline) {
            TextField(PublishPlatform.titleName(platform ?? ""), text: $title, axis: .vertical).font(.subheadline.weight(.semibold)).lineLimit(1...3)
            Text("\(title.trimmingCharacters(in: .whitespacesAndNewlines).count) / \(titleRange.lowerBound)–\(titleRange.upperBound) 字")
                .font(.caption.monospacedDigit())
                .foregroundStyle(titleOK ? CreationTheme.secondaryText : .danger)
        }
        if !ref.day.titleWhy.isEmpty {
            Text(ref.day.titleWhy).font(.caption).foregroundStyle(CreationTheme.secondaryText)
        }
        queries
        TextField("正文", text: $desc, axis: .vertical).font(.footnote).foregroundStyle(CreationTheme.secondaryText).lineLimit(3...10)
        if let error { Text(error).font(.footnote).foregroundStyle(.danger) }
        Button { confirming = true } label: {
            Group {
                if busy { ProgressView().tint(CreationTheme.onAccent) } else { Text("确认发布").bold() }
            }
            .font(.footnote).frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(CreationTheme.onAccent).background(CreationTheme.accent.opacity(titleOK && latestVersion != nil ? 1 : 0.4), in: Capsule())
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
                Text("搜这些能找到它").font(.caption.weight(.semibold))
                ForEach(ref.day.queries, id: \.q) { q in
                    HStack(spacing: 6) {
                        Text(q.q).font(.caption).lineLimit(1)
                        Spacer(minLength: 4)
                        if let r = q.suggestRank { Text("联想 #\(r)").font(.caption).foregroundStyle(CreationTheme.secondaryText) }
                        if !q.competition.isEmpty { Text(q.competition).font(.caption).foregroundStyle(CreationTheme.secondaryText).lineLimit(1) }
                        Text(hit(q)).font(.caption).foregroundStyle(q.inTitle ? CreationTheme.accent : .warning)
                    }
                }
            }
            .padding(8)
            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private func hit(_ q: OpsQuery) -> String {
        if let rank = q.ourRank { return "我们第 \(rank)" }
        if q.inTitle { return "标题 ✓" }
        return q.inDesc ? "只在正文" : "没用上"
    }
}
