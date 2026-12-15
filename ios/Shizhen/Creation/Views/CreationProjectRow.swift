import SwiftUI

/// One conversation in the project list: cover, title, what's happening, time.
struct CreationProjectRow: View {
    let project: CreationProject
    let coverURL: URL?
    let unseen: Bool
    var opsStatus: String? = nil

    var body: some View {
        HStack(spacing: 12) {
            CreationThumbnail(url: coverURL, name: project.name)
                .frame(width: 54, height: 54)
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(project.displayTitle)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                    if let published = project.published, !published.isEmpty {
                        HStack(spacing: 3) {
                            ForEach(published.prefix(4), id: \.self) { p in
                                PlatformBadge(platform: p, size: 18)
                            }
                        }
                    }
                }
                subtitle
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                if let tags = project.tags, !tags.isEmpty {
                    HStack(spacing: 4) {
                        ForEach(tags.prefix(3), id: \.self) { tag in
                            Text("#\(tag)")
                                .font(.caption)
                                .foregroundStyle(CreationTheme.secondaryText)
                        }
                    }
                    .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 5) {
                Text(CreationFormat.relativeTime(project.updatedAt))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                if unseen {
                    Circle().fill(CreationTheme.accent).frame(width: 9, height: 9)
                        .accessibilityLabel("有新版本")
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 13)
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
        } else if let opsStatus {
            Text([project.latest.map { CreationFormat.versionTitle($0.version) }, opsStatus].compactMap { $0 }.joined(separator: " · "))
        } else if let latest = project.latest {
            Text([CreationFormat.versionTitle(latest.version), CreationFormat.durationText(latest.duration)]
                .filter { !$0.isEmpty }.joined(separator: " · "))
        } else {
            Text("还没有版本")
        }
    }
}

extension CreationProject {
    var displayTitle: String {
        title.isEmpty || title == name ? "未命名项目" : title
    }
}
