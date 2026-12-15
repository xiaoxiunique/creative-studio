import SwiftUI

/// The user's message: photos and videos it carried, then a message bubble
/// with the text and any quotes under it.
struct MyMessageBubble<Quotes: View>: View {
    let text: String
    var hasQuotes = false
    @ViewBuilder var quotes: () -> Quotes

    @Environment(CreationStore.self) private var creation
    @State private var viewing: SentMedia?

    private var parts: (text: String, files: [SentAttachments.File]) { SentAttachments.split(text) }

    var body: some View {
        let parts = parts
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(parts.files, id: \.self) { file in
                if let url = creation.client?.uploadURL(file.name) {
                    SentMediaTile(file: file, url: url)
                        .onTapGesture { viewing = SentMedia(file: file, url: url) }
                }
            }
            if !parts.text.isEmpty || hasQuotes {
                HStack {
                    Spacer(minLength: 56)
                    VStack(alignment: .leading, spacing: 6) {
                        if !parts.text.isEmpty {
                            Text(parts.text)
                                .font(.subheadline)
                                .foregroundStyle(CreationTheme.onAccent)
                                .textSelection(.enabled)
                        }
                        quotes()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(CreationTheme.myBubble, in: BubbleShape(mine: true))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .fullScreenCover(item: $viewing) { media in
            if media.file.kind == .video {
                FullScreenPlayer(url: media.url)
            } else {
                ImageViewer(url: media.url)
            }
        }
    }
}

private struct SentMedia: Identifiable {
    let file: SentAttachments.File
    let url: URL
    var id: String { file.name }
}

/// A sent photo, or a still of a sent video with a play badge.
private struct SentMediaTile: View {
    let file: SentAttachments.File
    let url: URL

    var body: some View {
        Group {
            if file.kind == .video {
                VideoThumbnail(url: url, name: file.name, at: 0.5)
                    .overlay {
                        Image(systemName: "play.fill")
                            .font(.body)
                            .foregroundStyle(CreationTheme.onAccent)
                            .frame(width: 40, height: 40)
                            .background(.ultraThinMaterial, in: Circle())
                    }
            } else {
                CreationThumbnail(url: url, name: file.name)
            }
        }
        .frame(width: 150, height: 200)
        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
        .contentShape(Rectangle())
        .accessibilityLabel(file.kind == .video ? "发送的视频" : "发送的图片")
        .accessibilityAddTraits(.isButton)
    }
}

/// The agent's plain-text bubble on the left (restatements and replies).
struct AgentBubble: View {
    let text: String

    var body: some View {
        HStack {
            Text(text)
                .font(.subheadline)
                .textSelection(.enabled)
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(CreationTheme.card, in: BubbleShape(mine: false))
            Spacer(minLength: 56)
        }
    }
}

/// A chat bubble: round, with the corner by the speaker tucked in.
struct BubbleShape: Shape {
    let mine: Bool

    func path(in rect: CGRect) -> Path {
        let big: CGFloat = 18, small: CGFloat = 6
        return Path(roundedRect: rect, cornerRadii: RectangleCornerRadii(
            topLeading: big,
            bottomLeading: mine ? big : small,
            bottomTrailing: mine ? small : big,
            topTrailing: big
        ), style: .continuous)
    }
}

/// "对方正在输入" before the restatement arrives.
struct TypingDots: View {
    var body: some View {
        HStack {
            TimelineView(.animation) { context in
                let t = context.date.timeIntervalSinceReferenceDate
                HStack(spacing: 4) {
                    ForEach(0..<3) { i in
                        let phase = sin((t * 2 * .pi / 1.1) - Double(i) * 0.9)
                        Circle()
                            .fill(Color.primary.opacity(0.4))
                            .frame(width: 7, height: 7)
                            .opacity(0.45 + 0.55 * max(0, phase))
                            .offset(y: -3 * max(0, phase))
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 13)
            .background(CreationTheme.card, in: BubbleShape(mine: false))
            .accessibilityLabel("正在输入")
            Spacer()
        }
    }
}

/// An interrupted turn, replaced by the merged one after it.
struct SupersededLine: View {
    var body: some View {
        Text("已打断，按新要求重来")
            .font(.caption)
            .foregroundStyle(.secondary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 2)
    }
}

/// One turn's card. It stays the same view from "正在改" to the result, so the
/// result grows out of the progress card in place.
struct RunCard: View {
    let run: CreationRun
    let projectName: String
    let kind: CreationKind
    let version: CreationVersion?
    let previous: CreationVersion?
    let onQuote: (CreationQuote) -> Void
    let isFinal: Bool
    let isLatestResult: Bool
    /// Where this turn's version has been sent.
    var publications: [CreationPublication] = []
    let mediaURL: (String) -> URL?
    let onSatisfied: (() -> Void)?
    let onContinue: () -> Void
    let onRetry: () -> Void
    let onStop: () -> Void
    let onLog: () -> Void
    /// 「发布」 under the newest result with a video.
    var onPublish: (() -> Void)?

    private var reviewTools: VersionTools? {
        guard let version, let previous, let path = version.outputs.first, let url = mediaURL(path) else { return nil }
        return VersionTools(project: projectName, current: version, previous: previous, url: url, onQuote: onQuote)
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// This card was on screen while the turn was still running, so its
    /// result is news and plays in. Opening the chat later shows it whole.
    @State private var watchedLive = false

    var body: some View {
        Group {
            switch run.status {
            case .starting, .acking:
                HStack {
                    if run.ack.isEmpty { TypingDots() }
                    Spacer()
                    StopRunButton(onStop: onStop)
                }
            case .working, .interrupting:
                card { ProgressContent(run: run, onStop: onStop) }
            case .done:
                // The result on its own, then what changed in a bubble after
                // it. The media's size never depends on the version details,
                // so nothing moves when they arrive.
                VStack(alignment: .leading, spacing: 10) {
                    ResultMedia(
                        kind: kind, version: version, runID: run.id,
                        plays: isLatestResult, mediaURL: mediaURL
                    )
                    .transition(.scale(scale: 0.92, anchor: .topLeading).combined(with: .opacity))
                    card {
                        ResultContent(
                            run: run, isFinal: isFinal, offersActions: isLatestResult,
                            tools: reviewTools, animate: watchedLive, onSatisfied: onSatisfied, onContinue: onContinue
                        )
                    }
                    if let onPublish {
                        Button(action: onPublish) {
                            Label("发布", systemImage: "paperplane.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(CreationTheme.onAccent)
                                .frame(width: 248).frame(minHeight: 44)
                                .background(CreationTheme.accent, in: Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("publish-xhs")
                    }
                    PublicationList(publications: publications)
                        .padding(.leading, 4)
                }
            case .replied:
                AgentBubble(text: run.reply.isEmpty ? "好的。" : run.reply)
            case .failed, .interrupted:
                card { FailureContent(run: run, onRetry: onRetry, onLog: onLog) }
            case .superseded:
                SupersededLine()
            }
        }
        .animation(reduceMotion ? nil : CreationTheme.change, value: run.status)
        .onAppear { if run.status.isActive { watchedLive = true } }
        .onChange(of: run.status) { _, status in if status.isActive { watchedLive = true } }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack {
            content()
                .frame(width: 248, alignment: .leading)
                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            Spacer(minLength: 0)
        }
        .transition(.scale(scale: 0.92, anchor: .topLeading).combined(with: .opacity))
    }
}

private struct StopRunButton: View {
    let onStop: () -> Void
    @State private var confirming = false

    var body: some View {
        Button("停止") { confirming = true }
            .font(.subheadline).buttonStyle(.bordered).controlSize(.small)
            .alert("停止这一轮制作？", isPresented: $confirming) {
                Button("取消", role: .cancel) {}
                Button("停止制作", role: .destructive, action: onStop)
            } message: {
                Text("保留已有版本和对话。停止后，可以重试这一轮或提出新的修改要求。")
            }
    }
}

private struct ProgressContent: View {
    let run: CreationRun
    let onStop: () -> Void
    @State private var interpolator: ProgressInterpolator?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var startedAt: Date { CreationFormat.date(run.startedAt) ?? Date() }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(run.status == .interrupting ? "正在停下" : "正在改")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                if run.status != .interrupting {
                    TimelineView(.periodic(from: .now, by: 1)) { context in
                        Text(CreationFormat.etaText(etaSeconds: run.etaSeconds, startedAt: startedAt, now: context.date))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                    }
                    StopRunButton(onStop: onStop)
                }
            }

            TimelineView(.animation(paused: reduceMotion)) { context in
                let value = interpolator?.value(at: context.date) ?? run.progress
                ProgressBar(value: value, phase: context.date.timeIntervalSinceReferenceDate)
            }
            .frame(height: 6)

            Text(run.stage ?? "正在理解你的要求")
                .font(.footnote)
                .foregroundStyle(CreationTheme.secondaryText)
                .lineLimit(1)
                .id(run.stage ?? "")
                .transition(.push(from: .bottom))
                .animation(reduceMotion ? nil : CreationTheme.change, value: run.stage)
                .frame(minHeight: 18, alignment: .leading)

            Text("可以先去干别的，好了会通知你")
                .font(.caption)
                .foregroundStyle(.tertiary)
        }
        .padding(14)
        .onAppear {
            if interpolator == nil {
                var p = ProgressInterpolator(start: run.progress, at: Date())
                p.target(run.progress, at: Date())
                interpolator = p
            }
        }
        .onChange(of: run.progress) { _, new in
            interpolator?.target(new, at: Date())
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ProgressBar: View {
    let value: Double
    let phase: TimeInterval

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(CreationTheme.fill)
                Capsule()
                    .fill(CreationTheme.accent)
                    .frame(width: geo.size.width * value)
                    .overlay {
                        // The shine sweeping along the filled part.
                        let x = (phase.truncatingRemainder(dividingBy: 1.4) / 1.4) * 2 - 0.5
                        LinearGradient(colors: [.clear, .white.opacity(0.55), .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: geo.size.width * value * 0.5)
                            .offset(x: geo.size.width * value * x)
                    }
                    .clipShape(Capsule())
            }
        }
    }
}

/// A result's video (or images) as its own bubble, with the download menu.
/// Always the same size, before and after the version details load.
private struct ResultMedia: View {
    let kind: CreationKind
    let version: CreationVersion?
    let runID: String
    /// Only the newest result plays by itself; older ones are stills.
    let plays: Bool
    let mediaURL: (String) -> URL?

    var body: some View {
        content
            .frame(width: 248, height: kind == .image ? 250 : 300)
            .background(CreationTheme.mediaBackground)
            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(alignment: .topTrailing) {
                if let version, !version.outputs.isEmpty || !version.images.isEmpty {
                    VersionDownloadMenu(version: version, mediaURL: mediaURL)
                        .padding(8)
                }
            }
    }

    @ViewBuilder
    private var content: some View {
        if kind == .image, let images = version?.images, !images.isEmpty {
            let shown = Array(images.prefix(4))
            let rows = shown.count > 2 ? 2 : 1
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 2), GridItem(.flexible(), spacing: 2)], spacing: 2) {
                ForEach(shown, id: \.self) { path in
                    CreationThumbnail(url: mediaURL(path), name: path)
                        .frame(height: rows == 2 ? 124 : 250)
                        .clipped()
                }
            }
        } else if let output = version?.outputs.first, let url = mediaURL(output) {
            if plays {
                // The cached opening frame covers the player's start-up.
                ZStack {
                    VideoThumbnail(url: url, name: output, at: 0)
                    CreationPlayerView(url: url)
                }
            } else {
                StillPlayer(url: url)
            }
        } else if kind == .image {
            CreationTheme.mediaBackground
        } else {
            Color.clear
        }
    }
}

private struct ResultContent: View {
    let run: CreationRun
    let isFinal: Bool
    let offersActions: Bool
    let tools: VersionTools?
    let animate: Bool
    let onSatisfied: (() -> Void)?
    let onContinue: () -> Void

    @State private var revealed: Int
    @State private var showActions: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(
        run: CreationRun, isFinal: Bool, offersActions: Bool, tools: VersionTools?, animate: Bool,
        onSatisfied: (() -> Void)?, onContinue: @escaping () -> Void
    ) {
        self.run = run
        self.isFinal = isFinal
        self.offersActions = offersActions
        self.tools = tools
        self.animate = animate
        self.onSatisfied = onSatisfied
        self.onContinue = onContinue
        _revealed = State(initialValue: animate ? 0 : run.changes.count)
        _showActions = State(initialValue: !animate)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(run.version.map(CreationFormat.versionTitle) ?? "新版本")
                    .font(.subheadline.weight(.semibold))
                if let delta = CreationFormat.deltaText(run.durationDelta) {
                    Text(delta).font(.caption).foregroundStyle(.secondary)
                }
                if isFinal {
                    Text("已定稿")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(CreationTheme.accent)
                        .padding(.horizontal, 8).padding(.vertical, 2)
                        .background(CreationTheme.fill, in: Capsule())
                        .transition(.scale.combined(with: .opacity))
                }
            }
            if !run.changes.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(run.changes.enumerated()), id: \.offset) { index, change in
                        if index < revealed {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Image(systemName: "checkmark").font(.caption.weight(.bold))
                                    .foregroundStyle(CreationTheme.accent)
                                VersionNote(text: change)
                            }
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                        }
                    }
                }
            }
            if showActions, let tools { tools }
            if showActions && offersActions && !isFinal {
                HStack(spacing: 8) {
                    actionButton("继续改", primary: false, action: onContinue)
                    if let onSatisfied { actionButton("满意", primary: true, action: onSatisfied) }
                }
                .padding(.top, 2)
                .transition(.opacity.combined(with: .move(edge: .bottom)))
            }
        }
        .padding(14)
        .task(id: run.id) { await reveal() }
        .animation(reduceMotion ? nil : CreationTheme.change, value: isFinal)
    }

    private func actionButton(_ title: String, primary: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .foregroundStyle(primary ? CreationTheme.onAccent : .primary)
                .background(primary ? CreationTheme.accent : CreationTheme.fill, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
        }
        .buttonStyle(.plain)
    }

    private func reveal() async {
        guard animate else { return }
        if reduceMotion {
            revealed = run.changes.count
            showActions = true
            return
        }
        try? await Task.sleep(for: .milliseconds(250))
        for _ in run.changes {
            withAnimation(CreationTheme.change) { revealed += 1 }
            try? await Task.sleep(for: .milliseconds(200))
        }
        try? await Task.sleep(for: .milliseconds(max(0, 900 - 200 * run.changes.count)))
        withAnimation(CreationTheme.change) { showActions = true }
    }
}

private struct FailureContent: View {
    let run: CreationRun
    let onRetry: () -> Void
    let onLog: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(run.status == .interrupted ? "制作中断" : "这一轮没做成", systemImage: "exclamationmark.triangle.fill")
                .font(.subheadline)
                .foregroundStyle(.primary)
            if let error = run.error, error.contains("配音") {
                Text("配音没有完成").foregroundStyle(.secondary)
            }
            Button("查看详细记录", action: onLog).frame(minHeight: 44)
            if run.retryable {
                Button(action: onRetry) {
                    Text("重试")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: 44)
                        .foregroundStyle(CreationTheme.onAccent)
                        .background(CreationTheme.accent, in: RoundedRectangle(cornerRadius: 11, style: .continuous))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(14)
    }
}
