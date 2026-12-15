import SwiftUI

/// One project's conversation (option A): what you asked, what the agent
/// understood, a single card that moves from progress to the result.
struct CreationChatView: View {
    let name: String

    @Environment(ServerStore.self) private var store
    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var composer = ComposerModel()
    /// Off until the first load lands: opening a chat should just be at the
    /// newest message, with no scrolling or pop-in on the way.
    @State private var settled = false
    @State private var limit = ChatLayout.pageSize
    @State private var showingBrief = false
    @State private var showingLog = false
    @State private var detailFailed = false
    @State private var confirmDelete = false
    @State private var pickerKind: PickerRequest?
    @State private var frameSource: FrameRequest?
    @State private var accountPick: AccountPick?
    @State private var inspecting: OpsWork?
    private var work: OpsWork? { creation.review.byProject[name] }
    private var managed: Bool { work != nil || detail?.opsDay != nil }
    private var finalVersion: String? {
        if let work { return work.item.confirmedVersion }
        if let ref = detail?.opsDay { return ref.day.confirmedVersion }
        return project?.finalVersion
    }
    /// A draft the user closed the 「正在改」 chip on: messages go back to the video.
    @State private var leftDraft: String?
    @FocusState private var composerFocused: Bool

    private var project: CreationProject? { creation.project(name) }
    private var detail: CreationProjectDetail? { creation.details[name] }
    private var runs: [CreationRun] {
        let runs = creation.runs(name)
        return ChatLayout.merged(runs, built: ChatLayout.builtElsewhere(detail?.versionList ?? [], runs: runs))
    }
    private var activeRun: CreationRun? { runs.last(where: { $0.status.isActive }) }
    private var publications: [CreationPublication] { detail?.publications ?? [] }

    /// Publications from the oldest run shown on, so paging stays in order.
    private func visiblePublications(_ shown: ArraySlice<CreationRun>) -> [CreationPublication] {
        guard runs.count > shown.count, let first = shown.first?.startedAt else { return publications }
        return publications.filter { ($0.turns.last?.at ?? $0.createdAt) >= first }
    }

    private var timeline: [ChatRow] {
        let shown = ChatLayout.visibleRuns(runs, limit: limit)
        return ChatLayout.rows(for: Array(shown), publications: visiblePublications(shown))
    }

    /// The draft a typed message revises, while its chip is on.
    private var editingDraft: CreationPublication? {
        guard let p = publications.first(where: { $0.public != true && [.drafted, .draftFailed, .failed, .drafting].contains($0.status) }),
              p.id != leftDraft
        else { return nil }
        return p
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 10) {
                    if runs.count > limit {
                        Button("查看更早的消息") { limit += ChatLayout.pageSize }
                            .font(.footnote)
                            .padding(.vertical, 4)
                    }
                    ForEach(timeline) { row in
                        rowView(row)
                            .id(row.id)
                            .transition(.asymmetric(
                                insertion: .scale(scale: 0.85, anchor: row.isMine ? .bottomTrailing : .bottomLeading)
                                    .combined(with: .opacity),
                                removal: .opacity
                            ))
                    }
                    if let work, !work.plan.postingAccounts.isEmpty || work.auto || work.action == .retry || work.action == .redo {
                        OpsReviewCard(work: work, latest: detail?.versionList.first?.version, busy: activeRun != nil) {
                            inspecting = work
                        }
                        .id("ops-card")
                    } else if let ref = detail?.opsDay, work != nil, ref.day.status != .planned, ref.day.status != .generating {
                        // Older single-account plans have the original one-pair copy form.
                        OpsConfirmCard(ref: ref, latestVersion: detail?.versionList.first?.version) { title, desc in
                            guard let v = detail?.versionList.first?.version else { return "还没有视频" }
                            do {
                                try await creation.confirmOpsDay(ref.plan, day: ref.day, version: v, title: title, desc: desc)
                                await loadDetail()
                                await creation.refreshReview()
                                return nil
                            } catch {
                                return "未能确认发布，请核对排期"
                            }
                        }
                        .id("ops-card")
                    }
                    Color.clear.frame(height: 1).id("bottom")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: ChatLayout.columnWidth)
                .frame(maxWidth: .infinity)
                .animation(settled && !reduceMotion ? CreationTheme.pop : nil, value: timeline.map(\.id))
            }
            // Opens at the newest message and stays there while cards settle.
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            // An operations card can already be present before lazy video cards
            // arrive. Once the first batch is laid out, anchor the newest one.
            .onChange(of: settled) { _, ready in
                if ready { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: runs) { _, _ in
                guard settled else { return }
                withAnimation(reduceMotion ? nil : CreationTheme.change) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onChange(of: publications.map { "\($0.id)\($0.turns.count)\($0.status)" }) { _, _ in
                guard settled else { return }
                withAnimation(reduceMotion ? nil : CreationTheme.change) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .onAppear {
                takePendingQuotes()
                creation.viewing = name
            }
            .onDisappear {
                if creation.viewing == name { creation.viewing = nil }
            }
            .task {
                await creation.loadMessages(name)
                await loadDetail()
                if !Task.isCancelled { settled = true }
            }
        }
        .background(CreationTheme.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) {
            CreationComposerBar(model: composer, focused: $composerFocused, onSend: send) {
                if let draft = editingDraft {
                    HStack(spacing: 6) {
                        Text("正在改：\(PublishPlatform.label(draft.platform))草稿")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10).padding(.vertical, 4)
                            .foregroundStyle(CreationTheme.onAccent)
                            .background(CreationTheme.accent, in: Capsule())
                        Button { leftDraft = draft.id } label: {
                            Image(systemName: "xmark").font(.caption.weight(.bold))
                                .frame(width: 44, height: 44)
                                .background(Color.primary.opacity(0.12), in: Circle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("不改草稿了")
                        Spacer()
                    }
                }
                QuoteCardStack(model: composer, name: name, versions: detail?.versionList ?? [])
                QuoteChipBar(
                    model: composer,
                    versions: detail?.versionList ?? [],
                    onPick: { pickerKind = PickerRequest(kind: $0) },
                    onFrame: openFrame,
                    onBrief: {
                        composer.add(CreationQuote(kind: .doc, version: pickerVersion, label: "项目说明", file: "brief.md"))
                    }
                )
                if store.connectionState != "live" {
                    Label(connectionStatus(for: store.connectionState).title, systemImage: "wifi.slash")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                if detailFailed {
                    HStack {
                        Text("没读到项目详情")
                        Button("重试") { Task { await loadDetail() } }.frame(minHeight: 44)
                    }
                }
                if let error = composer.error {
                    HStack {
                        Text(error).foregroundStyle(.danger)
                        Spacer()
                        if composer.canSend && error == ComposerModel.sendFailure {
                            Button("重试", action: send).frame(minHeight: 44)
                        }
                        Button { composer.error = nil } label: {
                            Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .accessibilityLabel("关闭")
                    }
                    .font(.footnote)
                    .padding(.leading, 12)
                    .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12))
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbarBackground(CreationTheme.background, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(project?.displayTitle ?? "项目").font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(activeRun?.status == .working ? CreationTheme.accent : .secondary)
                        .contentTransition(.opacity)
                        .animation(.easeOut(duration: 0.3), value: subtitle)
                }
            }
            ToolbarItemGroup(placement: .topBarTrailing) {
                NavigationLink(value: CreationRoute.materials(name)) {
                    Image(systemName: "film.stack")
                }
                .accessibilityLabel("素材")
                Menu {
                    Menu("最近项目", systemImage: "clock") {
                        ForEach(CreationRecentBar.recent(creation.state.projects)) { project in
                            Button(project.displayTitle) { creation.path = [.project(project.name)] }
                        }
                    }
                    Button("项目说明", systemImage: "doc.text") { showingBrief = true }
                    Button("详细记录", systemImage: "list.bullet.rectangle") { showingLog = true }
                    Button("删除项目", systemImage: "trash", role: .destructive) { confirmDelete = true }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("更多")
            }
        }
        .onChange(of: runs.last?.status) { _, status in
            if status == .done { Task { await loadDetail() } }
        }
        .sheet(item: $pickerKind) { request in
            MaterialPickerSheet(
                name: name, versions: detail?.versionList ?? [], version: pickerVersion,
                kind: request.kind, model: composer
            )
            .presentationDetents([.medium, .large])
        }
        .fullScreenCover(item: $frameSource) { source in
            FrameQuoteView(url: source.url, path: source.path, version: source.version) { composer.add($0) }
        }
        .sheet(item: $inspecting, onDismiss: { Task { await loadDetail() } }) { work in
            OpsReviewSheet(work: work) { _ in inspecting = nil }
        }
        .onChange(of: work?.item.latestVersion) { _, version in
            if let version, version != detail?.versionList.first?.version { Task { await loadDetail() } }
        }
        .sheet(item: $accountPick) { pick in
            PublishAccountSheet(platform: pick.platform) { picked($0, for: pick) }
        }
        .sheet(isPresented: $showingBrief) {
            TextSheet(title: "项目说明", text: detail?.brief ?? "")
        }
        .sheet(isPresented: $showingLog) {
            TextSheet(title: "详细记录", text: runs.map(\.logEntry).joined(separator: "\n\n———\n\n"))
        }
        .confirmationDialog("移到废纸篓？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("移到废纸篓", role: .destructive) {
                Task {
                    do {
                        try await creation.delete(name)
                        dismiss()
                    } catch {
                        composer.error = "没删掉，请稍后再试"
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func rowView(_ row: ChatRow) -> some View {
        switch row {
        case .mine(let run):
            MyMessageBubble(text: run.text, hasQuotes: !run.quotes.isEmpty) {
                SentQuotes(quotes: run.quotes, name: name, versions: detail?.versionList ?? []) { q in
                    creation.materialsFocus[name] = q
                    creation.pendingOpenMaterials = name
                }
            }
        case .ack(let run):
            AgentBubble(text: run.ack)
        case .superseded:
            SupersededLine()
        case .pubRequest(let p, let i):
            PublishRequestBubble(publication: p, text: p.turns[i].text)
        case .pubOld(let p, let i):
            PublishOldDraftCard(entry: p.turns[i], number: p.turns[...i].filter(\.isDraft).count, platform: p.platform)
        case .pubLive(let p):
            PublishLiveCard(
                publication: p,
                cover: coverURL(p.version),
                onConfirm: { title, desc, tags in act { try await creation.confirmPublish(name, id: p.id, title: title, desc: desc, tags: tags) } },
                onRedraft: { act { try await creation.redraft(name, id: p.id) } },
                onSwitchAccount: { accountPick = .switchAccount(p.id) },
                onVerify: { act { try await creation.verifyPublication(name, id: p.id) } },
                onNotPosted: { act { try await creation.markNotPosted(name, id: p.id) } },
                onStop: { act { try await creation.stopPublication(name, id: p.id) } },
                onAnotherAccount: { accountPick = .start(version: p.version, request: "也发到另一个账号", platform: nil) }
            )
        case .card(let run):
            RunCard(
                run: run,
                projectName: name,
                kind: project?.kind ?? .video,
                version: detail?.versionList.first { $0.version == run.version },
                previous: previousVideo(before: run.version),
                onQuote: { composer.add($0); composerFocused = true },
                isFinal: run.version != nil && finalVersion == run.version,
                isLatestResult: ChatLayout.latestResultID(runs) == run.id,
                publications: detail?.publications.filter { $0.version == run.version && run.version != nil } ?? [],
                mediaURL: { creation.client?.mediaURL(name, path: $0) },
                onSatisfied: managed ? nil : { satisfied(run) },
                onContinue: { composerFocused = true },
                onRetry: {
                    Task {
                        do {
                            try await creation.retry(name, runId: run.id)
                            composer.error = nil
                        } catch { composer.error = "重试没成功，请稍后再试" }
                    }
                },
                onStop: {
                    Task {
                        do {
                            try await creation.stopRun(name, runId: run.id)
                            composer.error = nil
                        } catch { composer.error = "没能停止，请检查这一轮的状态" }
                    }
                },
                onLog: { showingLog = true },
                onPublish: ChatLayout.latestResultID(runs) == run.id
                    && !managed
                    && detail?.versionList.first(where: { $0.version == run.version })?.outputs.isEmpty == false
                    ? { if let v = run.version { startPublish(version: v, request: "发布\(CreationFormat.versionTitle(v))") } }
                    : nil
            )
            .onAppear {
                if run.status == .done, let v = run.version { creation.markSeen(name, version: v) }
            }
        }
    }

    private var subtitle: String {
        if let run = activeRun {
            switch run.status {
            case .starting, .acking: return "正在输入…"
            case .interrupting: return "正在停下上一轮…"
            default:
                let started = CreationFormat.date(run.startedAt) ?? Date()
                let eta = CreationFormat.etaText(etaSeconds: run.etaSeconds, startedAt: started)
                return eta.isEmpty ? "正在改" : "正在改 · \(eta)"
            }
        }
        guard let latest = project?.latest else { return "还没有版本" }
        return [CreationFormat.versionTitle(latest.version), CreationFormat.durationText(latest.duration)]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private func send() {
        if managed, editingDraft == nil, composer.quotes.isEmpty, composer.attachments.isEmpty, PublishIntent.matches(composer.text) {
            composer.error = "这条作品按运营排期发布，请在排期里核对"
            return
        }
        composerFocused = false
        CreationNotifications.shared.requestIfNeeded()
        let draft = editingDraft
        Task {
            _ = await composer.send { text, quotes in
                if let draft, quotes.isEmpty {
                    // The chip is on: this is about the copy, not the video.
                    _ = try await creation.redraft(name, id: draft.id, instruction: text)
                } else if quotes.isEmpty, PublishIntent.matches(text), let version = latestVideoVersion {
                    startPublish(version: version, request: text)
                } else {
                    try await creation.send(name, text: text, quotes: quotes)
                }
            }
        }
    }

    // MARK: Publishing

    enum AccountPick: Identifiable {
        case start(version: String, request: String, platform: String?)
        case switchAccount(String)
        var id: String {
            switch self {
            case .start(let v, let r, _): "start-\(v)-\(r)"
            case .switchAccount(let id): "switch-\(id)"
            }
        }
        /// The platform the user named, if any.
        var platform: String? {
            if case .start(_, _, let p) = self { return p }
            return nil
        }
    }

    private func previousVideo(before version: String?) -> CreationVersion? {
        guard let versions = detail?.versionList, let index = versions.firstIndex(where: { $0.version == version }) else { return nil }
        return versions.dropFirst(index + 1).first { !$0.outputs.isEmpty }
    }

    private var latestVideoVersion: String? {
        detail?.versionList.first(where: { !$0.outputs.isEmpty })?.version
    }

    private func coverURL(_ version: String) -> URL? {
        guard let v = detail?.versionList.first(where: { $0.version == version }) else { return nil }
        let path = VersionCover.paths(of: v).first ?? v.images.first
        return path.flatMap { creation.client?.mediaURL(name, path: $0) }
    }

    /// Straight to a draft when the last account (on the platform the user
    /// named, if any) is still usable, or it is the only one; otherwise ask.
    private func startPublish(version: String, request: String) {
        guard !managed else { return }
        // Every post asks which account: none is remembered or assumed.
        accountPick = .start(version: version, request: request, platform: PublishIntent.platform(in: request))
    }

    private func begin(version: String, request: String, account: PublishAccount) {
        guard !managed else { return }
        leftDraft = nil
        act { try await creation.startDraft(name, version: version, account: account, request: request) }
    }

    private func picked(_ account: PublishAccount, for pick: AccountPick) {
        switch pick {
        case .start(let version, let request, _):
            begin(version: version, request: request, account: account)
        case .switchAccount(let id):
            act { try await creation.setPublishAccount(name, id: id, account: account) }
        }
    }

    /// Runs a publication call; a failure shows like any other send error.
    private func act(_ call: @escaping () async throws -> CreationPublication) {
        Task {
            do {
                _ = try await call()
                composer.error = nil
            } catch { composer.error = "发布操作没成功，请核对发布状态" }
        }
    }

    private struct PickerRequest: Identifiable { let kind: QuoteKind; var id: String { kind.rawValue } }
    private struct FrameRequest: Identifiable { let url: URL; let path: String; let version: String; var id: URL { url } }

    private var pickerVersion: String {
        composer.pickerVersion ?? detail?.versionList.first?.version ?? ""
    }

    /// 📍 opens the first output of the version being browsed.
    private func openFrame() {
        guard let v = detail?.versionList.first(where: { $0.version == pickerVersion }) ?? detail?.versionList.first,
              let path = v.outputs.first, let url = creation.client?.mediaURL(name, path: path)
        else {
            composer.error = "这一版没有视频可以截帧"
            return
        }
        frameSource = FrameRequest(url: url, path: path, version: v.version)
    }

    /// Quotes picked on the materials page wait in the store for this chat.
    private func takePendingQuotes() {
        guard let quotes = creation.pendingQuotes[name], !quotes.isEmpty else { return }
        creation.pendingQuotes[name] = nil
        for q in quotes where !composer.quotes.contains(q) { composer.quotes.append(q) }
        composerFocused = true
    }

    private func satisfied(_ run: CreationRun) {
        guard !managed, let version = run.version else { return }
        Task {
            do {
                try await creation.setFinal(name, version: version)
            } catch {
                composer.error = "没定稿成功，再试一次"
            }
        }
    }

    private func loadDetail() async {
        guard let client = creation.client, let d = try? await client.project(name) else {
            if !Task.isCancelled { detailFailed = true }
            return
        }
        detailFailed = false
        if creation.details[name] != d { creation.details[name] = d }
        if composer.pickerVersion == nil { composer.pickerVersion = d.versionList.first?.version }
    }
}

private extension ChatRow {
    var isMine: Bool {
        switch self {
        case .mine, .pubRequest: true
        default: false
        }
    }
}

extension CreationRun {
    /// One run as the "详细记录" sheet shows it: everything, raw.
    var logEntry: String {
        var lines = ["我：\(text)"]
        if !ack.isEmpty { lines.append("复述：\(ack)") }
        if let version { lines.append("版本：\(CreationFormat.versionTitle(version))") }
        if !changes.isEmpty { lines.append("改动：\n" + changes.map { "· \($0)" }.joined(separator: "\n")) }
        if !reply.isEmpty { lines.append("回复：\n\(reply)") }
        if let error { lines.append("错误：\(error)") }
        let state = switch status {
        case .done: "已完成"
        case .failed: "制作失败"
        case .interrupted, .interrupting, .superseded: "已中断"
        case .replied: "已回复"
        default: "制作中"
        }
        lines.append("状态：\(state) · \(CreationFormat.dateText(startedAt))")
        return lines.joined(separator: "\n")
    }
}

/// A read-only text page (brief, raw log).
struct TextSheet: View {
    let title: String
    let text: String
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                Text((try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(text))
                    .font(.subheadline)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(16)
            }
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
                ToolbarItem(placement: .topBarLeading) {
                    Button("复制") { UIPasteboard.general.string = text }
                }
            }
        }
    }
}
