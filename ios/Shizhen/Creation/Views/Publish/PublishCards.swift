import SwiftUI

/// What the user said to a publication, as their own bubble with the
/// account it is for.
struct PublishRequestBubble: View {
    let publication: CreationPublication
    let text: String

    var body: some View {
        HStack {
            Spacer(minLength: 48)
            (Text("\(PublishPlatform.label(publication.platform)) · \(publication.nickname)  ").font(.caption.weight(.semibold)).foregroundColor(CreationTheme.onAccent.opacity(0.55))
                + Text(text).foregroundColor(CreationTheme.onAccent))
                .font(.subheadline)
                .padding(.horizontal, 12).padding(.vertical, 9)
                .background(CreationTheme.myBubble, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

/// A draft a later one replaced: kept, greyed, small.
struct PublishOldDraftCard: View {
    let entry: PublicationEntry
    let number: Int
    var platform = "xiaohongshu"

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 4) {
                PublishCardHeader(platform: platform, nickname: nil, state: "草稿 \(number)", tone: .plain)
                Text(entry.title).font(.footnote.weight(.semibold)).lineLimit(1)
            }
            .padding(12)
            .frame(width: 248, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .opacity(0.45)
            Spacer(minLength: 0)
        }
    }
}

struct PublishCardHeader: View {
    enum Tone { case plain, ok, warn, bad }
    var platform = "xiaohongshu"
    let nickname: String?
    let state: String
    let tone: Tone
    var onAccount: (() -> Void)?

    var body: some View {
        HStack(spacing: 6) {
            PlatformBadge(platform: platform).accessibilityHidden(nickname != nil)
            if let nickname {
                if let onAccount {
                    Button(action: onAccount) {
                        HStack(spacing: 2) {
                            Text("\(PublishPlatform.label(platform)) · \(nickname)")
                            Image(systemName: "chevron.down").font(.caption.weight(.bold))
                        }
                    }
                    .buttonStyle(.plain)
                    .frame(minHeight: 44)
                    .accessibilityLabel("换账号，现在是 \(nickname)")
                } else {
                    Text("\(PublishPlatform.label(platform)) · \(nickname)")
                }
            } else {
                Text(PublishPlatform.label(platform))
            }
            Spacer(minLength: 4)
            Text(state)
                .font(.caption.weight(.medium))
                .padding(.horizontal, 8).padding(.vertical, 1)
                .foregroundStyle(color)
                .background(color.opacity(tone == .plain ? 0.12 : 0.18), in: Capsule())
        }
        .font(.caption)
        .foregroundStyle(CreationTheme.secondaryText)
    }

    private var color: Color {
        switch tone {
        case .plain: .primary.opacity(0.8)
        case .ok: CreationTheme.accent
        case .warn: .warning
        case .bad: .danger
        }
    }
}

/// The publication as it is now. A draft can be edited in place; once
/// confirmed it turns into progress, then into the result that stays here.
struct PublishLiveCard: View {
    let publication: CreationPublication
    let cover: URL?
    /// Title, text, and the tags for a platform that takes them (else nil).
    let onConfirm: (String, String, [String]?) -> Void
    let onRedraft: () -> Void
    let onSwitchAccount: () -> Void
    let onVerify: () -> Void
    let onNotPosted: () -> Void
    let onStop: () -> Void
    let onAnotherAccount: () -> Void
    @Environment(\.openURL) private var openURL

    @State private var title = ""
    @State private var desc = ""
    @State private var confirming = false
    @State private var tagsText = ""

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 0) {
                header
                    .padding(.horizontal, 12).padding(.vertical, 9)
                Divider().overlay(CreationTheme.stroke)
                content
                    .padding(12)
            }
            .frame(maxWidth: 360, alignment: .leading)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(CreationTheme.stroke))
            Spacer(minLength: 0)
        }
        .onAppear(perform: syncDraft)
        .onChange(of: publication.turns.count) { _, _ in syncDraft() }
        .onChange(of: publication.status) { _, _ in syncDraft() }
    }

    private func syncDraft() {
        if publication.status != .publishing {
            title = publication.title
            desc = publication.desc
            tagsText = PublishPlatform.tagsText(publication.tags ?? [], for: publication.platform)
        }
    }

    private var editable: Bool { publication.status == .drafted || publication.status == .failed }

    @ViewBuilder
    private var header: some View {
        let (state, tone): (String, PublishCardHeader.Tone) = switch publication.status {
        case .drafting: ("起草中", .plain)
        case .drafted: ("草稿", .plain)
        case .draftFailed: ("没写出文案", .bad)
        case .publishing: ("发布中", .plain)
        case .published: ("已发布", .ok)
        case .failed: ("没发成", .bad)
        case .unknown: ("结果不明", .warn)
        }
        PublishCardHeader(
            platform: publication.platform, nickname: publication.nickname, state: state, tone: tone,
            onAccount: editable || publication.status == .draftFailed ? onSwitchAccount : nil
        )
    }

    @ViewBuilder
    private var content: some View {
        switch publication.status {
        case .drafting:
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    ProgressView().tint(CreationTheme.accent)
                    Text("AI 正在写标题和正文…").foregroundStyle(CreationTheme.secondaryText)
                }
                .font(.footnote)
                stopButton
            }
        case .draftFailed:
            VStack(alignment: .leading, spacing: 10) {
                note(publication.error ?? "没写出文案")
                button("重写", primary: true, action: onRedraft)
            }
        case .drafted, .failed:
            VStack(alignment: .leading, spacing: 10) {
                if publication.status == .failed {
                    note("上次没发成：\(publication.error ?? "")").foregroundStyle(.danger)
                }
                HStack(alignment: .top, spacing: 10) {
                    coverView
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(alignment: .firstTextBaseline) {
                            TextField(PublishPlatform.titleName(publication.platform), text: $title, axis: .vertical)
                                .font(.subheadline.weight(.semibold))
                                .lineLimit(1...3)
                            Text("\(titleCount)/\(PublishPlatform.titleRange(publication.platform).upperBound)")
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(titleOK ? CreationTheme.secondaryText : .danger)
                        }
                        TextField(PublishPlatform.descName(publication.platform), text: $desc, axis: .vertical)
                            .font(.footnote)
                            .foregroundStyle(CreationTheme.secondaryText)
                            .lineLimit(3...12)
                        if takesTags {
                            HStack(alignment: .firstTextBaseline) {
                                TextField(isYouTube ? "标签，用逗号分开" : "标签，用空格分开", text: $tagsText, axis: .vertical)
                                    .font(.footnote)
                                    .lineLimit(1...3)
                                Text(isYouTube
                                     ? "\(PublishPlatform.youtubeTagsLength(tags))/\(PublishPlatform.youtubeTagsMax)"
                                     : "\(tags.count)/\(PublishPlatform.tagRange.upperBound)")
                                    .font(.caption.monospacedDigit())
                                    .foregroundStyle(PublishPlatform.tagsOK(tags, for: publication.platform) ? CreationTheme.secondaryText : .danger)
                            }
                        }
                    }
                }
                note(audienceNote)
                HStack(spacing: 8) {
                    button("重写", primary: false, action: onRedraft)
                    button(publication.status == .failed ? "重新发布" : "确认发布", primary: true) {
                        confirming = true
                    }
                    .confirmPublication($confirming,
                                        destination: "\(PublishPlatform.label(publication.platform)) · \(publication.nickname)",
                                        when: "立即发布", audience: PublishPlatform.audience(publication)) {
                        onConfirm(title.trimmingCharacters(in: .whitespacesAndNewlines), desc, takesTags ? tags : nil)
                    }
                    .disabled(!titleOK)
                    .opacity(titleOK ? 1 : 0.4)
                }
            }
        case .publishing:
            VStack(alignment: .leading, spacing: 10) {
                summary
                ProgressView().progressViewStyle(.linear).tint(CreationTheme.accent)
                note("· \(publication.stage ?? "准备发布")")
                stopButton
            }
        case .published:
            VStack(alignment: .leading, spacing: 10) {
                summary
                if let url = publication.url.flatMap(URL.init(string:)) {
                    Button { openURL(url) } label: {
                        Label("在\(PublishPlatform.label(publication.platform))打开", systemImage: "arrow.up.right").font(.footnote.weight(.medium))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(CreationTheme.accent)
                }
                button("发到别的账号", primary: false, action: onAnotherAccount)
            }
        case .unknown:
            VStack(alignment: .leading, spacing: 10) {
                note(publication.error ?? "不确定发没发出去")
                note("先去\(PublishPlatform.label(publication.platform)) App 里看一眼，别重复发。")
                HStack(spacing: 8) {
                    button("再核对一次", primary: false, action: onVerify)
                    button("确认没发出去", primary: false, action: onNotPosted)
                }
            }
        }
    }

    /// Drafting or posting can be called off; once pressed it waits for the server to wind down.
    private var stopButton: some View {
        let stopping = publication.stopping == true
        return button(stopping ? "正在停止…" : "停止", primary: false, action: onStop)
            .disabled(stopping)
            .opacity(stopping ? 0.4 : 1)
    }

    private var summary: some View {
        HStack(alignment: .top, spacing: 10) {
            coverView
            VStack(alignment: .leading, spacing: 4) {
                Text(publication.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                Text(publication.status == .published ? "\(audienceNote)\(publishedTime)" : publication.desc)
                    .font(.caption)
                    .foregroundStyle(CreationTheme.secondaryText)
                    .lineLimit(3)
            }
        }
    }

    private var publishedTime: String {
        guard let at = publication.publishedAt.flatMap(CreationFormat.date) else { return "" }
        let took = CreationFormat.took(from: publication.publishStartedAt, to: publication.publishedAt)
        return " · \(at.formatted(date: .omitted, time: .shortened)) 发布" + (took.map { " · \($0)" } ?? "")
    }

    private var coverView: some View {
        CreationThumbnail(url: cover, name: publication.version)
            .frame(width: 54, height: 72)
            .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private var titleCount: Int { title.trimmingCharacters(in: .whitespacesAndNewlines).count }
    private var takesTags: Bool { PublishPlatform.takesTags(publication.platform) }
    private var isYouTube: Bool { publication.platform == "youtube" }
    private var tags: [String] { PublishPlatform.tags(from: tagsText, for: publication.platform) }
    private var titleOK: Bool {
        PublishPlatform.titleRange(publication.platform).contains(titleCount)
            && desc.count <= PublishPlatform.descMax(publication.platform)
            && PublishPlatform.textOK(publication.platform, title: title, desc: desc)
            && (!takesTags || PublishPlatform.tagsOK(tags, for: publication.platform))
    }

    private var audienceNote: String {
        PublishPlatform.audience(publication) == "公开" ? "公开" : "仅自己可见"
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.caption).foregroundStyle(CreationTheme.secondaryText)
    }

    private func button(_ title: String, primary: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(.footnote.weight(primary ? .semibold : .regular))
                .frame(maxWidth: .infinity)
                .frame(minHeight: 44)
                .foregroundStyle(primary ? CreationTheme.onAccent : Color.primary)
                .background(primary ? CreationTheme.accent : Color.primary.opacity(0.12), in: Capsule())
        }
        .buttonStyle(.plain)
    }
}

/// Which account to post to: first time, or when switching. `platform` keeps
/// it to one platform (the user named it).
struct PublishAccountSheet: View {
    var platform: String?
    let onPick: (PublishAccount) -> Void
    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var accounts: [PublishAccount]?
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                Text("发到哪个账号").font(.footnote).foregroundStyle(.secondary)
                if let accounts {
                    ForEach(PublishPlatform.all.filter { platform == nil || $0 == platform }, id: \.self) { p in
                        section(p, accounts.filter { $0.platform == p })
                    }
                } else if let error {
                    Text(error).foregroundStyle(.secondary)
                    Button("重试") { Task { await load() } }
                } else {
                    ProgressView().tint(CreationTheme.accent)
                }
            }
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .topLeading)
        }
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        .task { await load() }
    }

    @ViewBuilder
    private func section(_ p: String, _ list: [PublishAccount]) -> some View {
        HStack(spacing: 6) {
            PlatformBadge(platform: p).accessibilityHidden(true)
            Text(PublishPlatform.label(p)).font(.headline)
        }
        .padding(.top, 6)
        ForEach(list) { a in
            Button {
                dismiss()
                onPick(a)
            } label: {
                HStack {
                    Text(a.nickname).font(.subheadline.weight(.medium))
                    Spacer()
                    if !a.selectable {
                        Text(a.statusLabel).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .padding(12)
                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(!a.selectable)
            .opacity(a.selectable ? 1 : 0.4)
        }
        if list.isEmpty { Text("Mac 上还没有\(PublishPlatform.label(p))账号").font(.footnote).foregroundStyle(.secondary) }
    }

    private func load() async {
        do {
            accounts = try await creation.publishAccounts()
            error = nil
        } catch {
            self.error = "没读到账号"
        }
    }
}

extension View {
    func confirmPublication(_ presented: Binding<Bool>, destination: String, when: String,
                            audience: String = "公开", publish: @escaping () -> Void) -> some View {
        alert("发布到\(destination)？", isPresented: presented) {
            Button("取消", role: .cancel) {}
            Button("发布", action: publish)
        } message: {
            Text("\(audience) · \(when)")
        }
    }
}
