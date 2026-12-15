import SwiftUI

/// One item opened: why it was picked, each platform's title and text
/// (editable until it is confirmed), how each post went, and along the
/// bottom 重做视频 / 换个题 / 保存文案 / 确认发布.
struct OpsItemSheet: View {
    let name: String
    let item: OpsDay
    let plan: OpsPlan
    let auto: Bool
    var startRedo = false
    let act: @MainActor (@escaping @MainActor () async throws -> Void) async -> Void
    /// Opens the item's creation project, where its video plays.
    let openProject: (String) -> Void

    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var copy: [String: OpsCopy] = [:]
    @State private var tab = ""
    @State private var more: More?
    @State private var why = ""
    @State private var confirming = false
    @State private var reviewedVersion: String?
    @State private var reviewedAccounts: [OpsAccount] = []
    @State private var reviewedSchedule: String?
    @State private var reviewedProject: String?
    private var schedule: String { OpsBoard.dayOf(item) + "T" + (item.postTime ?? plan.postAt) }
    private var reviewWarning: String? {
        if reviewedVersion == nil || reviewedVersion != item.latestVersion || reviewedProject != item.project {
            return "成片版本已变化，请关闭后重新查看。"
        }
        if plan.postingAccounts.isEmpty { return "请先在运营中选择发布账号。" }
        if reviewedSchedule != schedule || reviewedAccounts != plan.postingAccounts {
            return "发布账号或排期已变化，请关闭后重新核对。"
        }
        return nil
    }
    @State private var busy = false

    enum More { case redo, swap }

    private var editable: Bool { [.planned, .generating, .review, .failed].contains(item.status) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 6) {
                        OpsPill(text: OpsBoard.statusLabel(item, auto: auto), tone: OpsBoard.tone(item, auto: auto))
                        if plan.isShort(item) {
                            OpsPill(text: "短视频", tone: .blue)
                        }
                        Text("\(OpsCalendar.shortDate(OpsBoard.dayOf(item))) \(item.postTime ?? plan.postAt) 发" + (item.category.isEmpty ? "" : " · \(item.category)"))
                            .font(.caption).foregroundStyle(CreationTheme.secondaryText)
                    }
                    if let project = item.project {
                        Button { openProject(project) } label: {
                            Label(item.latestVersion.map { "看视频 · \(CreationFormat.versionTitle($0))" } ?? "看视频",
                                  systemImage: "play.rectangle").frame(minHeight: 44)
                        }
                        .tint(CreationTheme.accent)
                    }
                    let version = OpsBoard.versionLine(item)
                    if !version.isEmpty { Text(version).font(.caption).foregroundStyle(CreationTheme.secondaryText) }
                    if !item.titleWhy.isEmpty { field("为什么选这个", item.titleWhy) }
                    if item.error != nil { field("出了什么问题", OpsBoard.statusLabel(item, auto: auto), color: .danger) }
                    platforms
                    editor
                    if !item.queries.isEmpty {
                        DisclosureGroup("搜索词与选词依据（\(item.queries.count)）") {
                            VStack(alignment: .leading, spacing: 6) {
                                ForEach(item.queries, id: \.q) { q in
                                    HStack(spacing: 6) {
                                        Text(q.q).font(.footnote.weight(.medium)).foregroundStyle(.primary)
                                        Spacer()
                                        if let rank = q.suggestRank {
                                            Text("联想 #\(rank)").font(.caption).foregroundStyle(CreationTheme.secondaryText)
                                        }
                                        if !q.competition.isEmpty {
                                            Text(q.competition).font(.caption).foregroundStyle(CreationTheme.secondaryText)
                                        }
                                        if q.inTitle {
                                            Text("含标题").font(.caption).foregroundStyle(CreationTheme.accent)
                                        }
                                    }
                                }
                            }
                            .padding(.top, 4)
                        }
                        .font(.caption.weight(.semibold)).tint(CreationTheme.secondaryText)
                    }
                    if !item.brief.isEmpty {
                        DisclosureGroup("给做视频的说明") {
                            Text(item.brief).font(.footnote).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
                        }
                        .font(.caption.weight(.semibold)).tint(CreationTheme.secondaryText)
                    }
                }
                .padding(16)
            }
            .safeAreaInset(edge: .bottom) { bottomBar }
            .background(CreationTheme.background.ignoresSafeArea())
            .navigationTitle(item.title.isEmpty ? item.topic : item.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("关闭") { dismiss() } }
        }
        .onAppear {
            reviewedVersion = item.latestVersion
            reviewedProject = item.project
            reviewedSchedule = schedule
            reviewedAccounts = plan.postingAccounts
            if startRedo && OpsBoard.canRedo(item) { more = .redo }
            tab = OpsBoard.retryable(item).first ?? ""
            reset()
        }
        .onChange(of: reviewWarning) { _, _ in confirming = false }
        .onChange(of: plan.postingAccounts) { _, _ in reset() }
        // Edited elsewhere (its agent, the desktop): take that in.
        .onChange(of: item.copy) { _, _ in reset() }
        .onChange(of: item.status) { _, _ in
            more = nil
            reset()
        }
    }

    private func reset() {
        copy = OpsBoard.copyForm(item, accounts: plan.postingAccounts)
        if copy[tab] == nil { tab = copy.keys.sorted().first ?? "" }
    }

    private func field(_ label: String, _ text: String, color: Color = .primary) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(CreationTheme.secondaryText)
            Text(text).font(.footnote).foregroundStyle(color).textSelection(.enabled)
        }
    }

    private var platforms: some View {
        let bad = OpsBoard.badTitles(copy)
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(copy.keys.sorted(), id: \.self) { p in
                    let status = item.posts[p].map { " · " + OpsCalendar.label($0.status).0 } ?? ""
                    Button { tab = p } label: {
                        HStack(spacing: 5) {
                            PlatformBadge(platform: p, size: 18).accessibilityHidden(true)
                            Text(PublishPlatform.label(p) + status)
                                .font(.footnote.weight(p == tab ? .semibold : .regular))
                                .foregroundStyle(p == tab ? CreationTheme.onAccent : bad.contains(p) ? .danger : .primary)
                        }
                        .padding(.horizontal, 12).frame(minHeight: 44)
                        .background(p == tab ? Color.primary : CreationTheme.fill, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(p == tab ? .isSelected : [])
                }
            }
        }
    }

    @ViewBuilder
    private var editor: some View {
        if copy[tab] != nil {
            let range = PublishPlatform.titleRange(tab)
            let n = (copy[tab]?.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).count
            VStack(alignment: .leading, spacing: 6) {
                Text(PublishPlatform.titleName(tab)).font(.caption.weight(.semibold)).foregroundStyle(CreationTheme.secondaryText)
                TextField("标题", text: binding(\.title), axis: .vertical)
                    .font(.subheadline.weight(.semibold)).lineLimit(1...3).disabled(!editable)
                    .padding(10).background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                Text("\(n)/\(range.upperBound)" + (n < range.lowerBound ? " · 至少 \(range.lowerBound) 个字" : ""))
                    .font(.caption.monospacedDigit()).foregroundStyle(range.contains(n) ? CreationTheme.secondaryText : .danger)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                Text("文案").font(.caption.weight(.semibold)).foregroundStyle(CreationTheme.secondaryText)
                TextField("文案", text: binding(\.desc), axis: .vertical)
                    .font(.subheadline).lineLimit(4...12).disabled(!editable)
                    .padding(10).background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                if let post = item.posts[tab] {
                    OpsPostLine(platform: tab, post: post, retry: OpsBoard.retryable(item).contains(tab)
                        ? { run { try await creation.retryOps(name, id: item.id, platform: tab) } } : nil)
                    if let e = post.error, post.status != .posted { Text(e).font(.footnote).foregroundStyle(.danger) }
                }
            }
        }
    }

    private func binding(_ key: WritableKeyPath<OpsCopy, String>) -> Binding<String> {
        Binding(get: { copy[tab]?[keyPath: key] ?? "" }, set: { copy[tab]?[keyPath: key] = $0 })
    }

    private func run(_ change: @escaping @MainActor () async throws -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            await act(change)
            busy = false
        }
    }

    private var destinations: String {
        copy.keys.sorted().map { platform in
            let nickname = plan.postingAccounts.first { $0.platform == platform }?.nickname ?? plan.nickname
            return [PublishPlatform.label(platform), nickname].filter { !$0.isEmpty }.joined(separator: " · ")
        }.joined(separator: "、")
    }

    private var bottomBar: some View {
        let bad = OpsBoard.badTitles(copy)
        let action = OpsBoard.nextAction(item, auto: auto)
        return VStack(spacing: 8) {
            if let more, more == .redo ? OpsBoard.canRedo(item) : OpsBoard.canSwap(item, today: OpsCalendar.todayString()) {
                HStack(spacing: 8) {
                    TextField(more == .redo ? "哪里不满意、要怎么改" : "为什么换（可不填）", text: $why)
                        .font(.subheadline).padding(.horizontal, 10).padding(.vertical, 8)
                        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    Button(more == .redo ? "提交重做" : "换个题") {
                        let reason = why
                        run {
                            if more == .redo {
                                try await creation.redoOps(name, id: item.id, why: reason)
                            } else {
                                try await creation.swapOps(name, id: item.id, why: reason)
                            }
                        }
                        why = ""
                        self.more = nil
                    }
                    .buttonStyle(.borderedProminent).tint(CreationTheme.accent).foregroundStyle(CreationTheme.onAccent)
                    .disabled(busy)
                }
            }
            if OpsBoard.canRedo(item) || OpsBoard.canSwap(item, today: OpsCalendar.todayString()) || (editable && item.status != .review) {
                Menu {
                    if OpsBoard.canRedo(item) {
                        Button("重做视频") { more = more == .redo ? nil : .redo }
                    }
                    if OpsBoard.canSwap(item, today: OpsCalendar.todayString()) {
                        Button("换个题") { more = more == .swap ? nil : .swap }
                    }
                    if editable && item.status != .review {
                        Button("保存文案") { let c = copy; run { try await creation.setOpsCopy(name, id: item.id, copy: c) } }
                    }
                } label: {
                    Label("更多", systemImage: "ellipsis.circle").frame(maxWidth: .infinity, minHeight: 44)
                }
                .disabled(busy)
            }
            if action == .confirm, let warning = reviewWarning {
                Text(warning).font(.footnote).foregroundStyle(.warning)
            } else if action == .confirm {
                Text(bad.isEmpty
                     ? "确认后 \(OpsCalendar.shortDate(OpsBoard.dayOf(item))) \(item.postTime ?? plan.postAt) 发到 \(copy.keys.sorted().map(PublishPlatform.label).joined(separator: "、"))"
                     : "\(bad.map(PublishPlatform.label).joined(separator: "、"))的标题字数不对，改好再确认")
                    .font(.body).foregroundStyle(bad.isEmpty ? CreationTheme.secondaryText : .danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { confirming = true } label: {
                    Group {
                        if busy { ProgressView() } else { Text("确认发布").bold() }
                    }.frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .foregroundStyle(CreationTheme.onAccent)
                .disabled(busy || !bad.isEmpty || item.latestVersion == nil)
                .accessibilityIdentifier("ops-item-confirm")
                .confirmPublication($confirming, destination: destinations,
                                    when: "\(OpsCalendar.shortDate(OpsBoard.dayOf(item))) \(item.postTime ?? plan.postAt)") {
                    let c = copy
                    guard let version = reviewedVersion, reviewWarning == nil else { return }
                    run { try await creation.confirmOpsItem(name, id: item.id, version: version, copy: c) }
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(CreationTheme.background)
    }
}
