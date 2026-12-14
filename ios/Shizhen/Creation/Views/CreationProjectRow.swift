import SwiftUI

/// One conversation in the project list: cover, title, what's happening, time.
struct CreationProjectRow: View {
    let project: CreationProject
    let coverURL: URL?
    let unseen: Bool

    var body: some View {
        HStack(spacing: 12) {
            CreationThumbnail(url: coverURL, name: project.name)
                .frame(width: 46, height: 46)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(project.title)
                        .font(.system(size: 15, weight: .semibold))
                        .lineLimit(1)
                    if let published = project.published, !published.isEmpty {
                        HStack(spacing: 3) {
                            ForEach(published.prefix(4), id: \.self) { p in
                                Text(PublishPlatform.badge(p))
                                    .font(.system(size: 9.5, weight: .bold))
                                    .foregroundStyle(.black)
                                    .padding(.horizontal, 4)
                                    .padding(.vertical, 1)
                                    .background(CreationTheme.accent, in: Capsule())
                            }
                        }
                    }
                }
                subtitle
                    .font(.system(size: 13))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if let tags = project.tags, !tags.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(tags.prefix(3), id: \.self) { tag in
                            Text("#\(tag)")
                                .font(.system(size: 10.5))
                                .foregroundStyle(CreationTheme.secondaryText)
                        }
                    }
                    .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 5) {
                Text(CreationFormat.relativeTime(project.updatedAt))
                    .font(.system(size: 11))
                    .foregroundStyle(.tertiary)
                if unseen {
                    Circle().fill(Color.red).frame(width: 9, height: 9)
                        .accessibilityLabel("有新版本")
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .contentShape(Rectangle())
    }

    /// Sent media reads as [图片] / [视频], not as Mac paths.
    static func preview(_ message: String) -> String {
        let parts = SentAttachments.split(message)
        let tags = parts.files.map { $0.kind == .video ? "[视频]" : "[图片]" }
        return (tags + [parts.text]).filter { !$0.isEmpty }.joined(separator: " ")
    }

    @ViewBuilder
    private var subtitle: some View {
        if let run = project.run {
            HStack(spacing: 5) {
                Circle().fill(CreationTheme.accent).frame(width: 7, height: 7)
                Text(run.stage ?? "正在理解你的要求")
            }
        } else if let message = project.lastMessage, !message.isEmpty {
            Text(Self.preview(message))
        } else if let latest = project.latest {
            Text([CreationFormat.versionTitle(latest.version), CreationFormat.seconds(latest.duration)]
                .filter { !$0.isEmpty }.joined(separator: " · "))
        } else {
            Text("还没有版本")
        }
    }
}
