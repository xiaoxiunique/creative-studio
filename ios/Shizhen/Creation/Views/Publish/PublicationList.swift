import SwiftUI

/// Where a version has been sent: one line per account, a published one
/// opening the post when it has a web page.
struct PublicationList: View {
    let publications: [CreationPublication]
    @Environment(\.openURL) private var openURL

    nonisolated static func label(for status: CreationPublication.Status) -> String {
        switch status {
        case .drafting: "起草中"
        case .drafted: "待确认"
        case .draftFailed: "没写出文案"
        case .publishing: "发布中"
        case .published: "已发布"
        case .failed: "没发成"
        case .unknown: "结果不明"
        }
    }

    var body: some View {
        if !publications.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(publications) { p in
                    row(p)
                }
            }
        }
    }

    @ViewBuilder
    private func row(_ p: CreationPublication) -> some View {
        let text = HStack(spacing: 6) {
            if p.status.isActive {
                ProgressView().controlSize(.mini).tint(CreationTheme.accent)
            } else {
                Image(systemName: icon(p.status)).font(.caption.weight(.semibold))
                    .foregroundStyle(color(p.status))
            }
            PlatformBadge(platform: p.platform, size: 16).accessibilityHidden(true)
            Text("\(PublishPlatform.label(p.platform)) · \(p.nickname) · \(Self.label(for: p.status))\(p.status == .published ? "（\(PublishPlatform.audience(p))）" : "")\(p.status == .published ? CreationFormat.took(from: p.publishStartedAt, to: p.publishedAt).map { " · \($0)" } ?? "" : "")")
                .font(.caption)
                .foregroundStyle(CreationTheme.secondaryText)
            if p.status == .published {
                Image(systemName: "arrow.up.right").font(.caption.weight(.semibold))
                    .foregroundStyle(CreationTheme.secondaryText)
            }
        }
        if let url = p.url.flatMap(URL.init(string:)), p.status == .published {
            Button { openURL(url) } label: { text }
                .buttonStyle(.plain)
                .accessibilityHint("在\(PublishPlatform.label(p.platform))打开")
        } else {
            text
        }
    }

    private func icon(_ s: CreationPublication.Status) -> String {
        switch s {
        case .published: "checkmark.circle.fill"
        case .failed, .draftFailed: "xmark.circle.fill"
        case .unknown: "questionmark.circle.fill"
        default: "circle"
        }
    }

    private func color(_ s: CreationPublication.Status) -> Color {
        switch s {
        case .published: CreationTheme.accent
        case .failed, .draftFailed: .danger
        case .unknown: .warning
        default: CreationTheme.secondaryText
        }
    }
}
