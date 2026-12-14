import SwiftUI

/// The cut as coloured blocks sized by duration: darker for newer edits. Tapping a block picks that segment.
struct SegmentTimeline: View {
    let segments: [CreationSegment]
    var highlighted: Set<String> = []
    var onTap: ((CreationSegment) -> Void)?

    static func color(for change: String) -> Color {
        switch change {
        case "changed": CreationTheme.accent.opacity(0.55)
        case "new": CreationTheme.accent
        default: CreationTheme.accent.opacity(0.18)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let blocks = MaterialRef.timelineBlocks(segments)
            let gap: CGFloat = 2
            let width = max(0, geo.size.width - gap * CGFloat(max(0, blocks.count - 1)))
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: gap) {
                    ForEach(Array(blocks.enumerated()), id: \.element.id) { index, block in
                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                            .fill(highlighted.isEmpty || highlighted.contains(block.id)
                                  ? (highlighted.contains(block.id) ? CreationTheme.accent : Self.color(for: block.change))
                                  : Self.color(for: block.change).opacity(0.35))
                            .frame(width: max(44, width * block.fraction), height: 18)
                            .frame(height: 44).contentShape(Rectangle())
                            .onTapGesture {
                                if let s = segments.first(where: { $0.id == block.id }) { onTap?(s) }
                            }
                            .accessibilityLabel("第 \(index + 1) 段")
                    }
                }
            }
        }
        .frame(height: 44)
    }
}

struct SegmentLegend: View {
    var body: some View {
        HStack(spacing: 10) {
            item("本版改动", "changed")
            item("新增", "new")
            item("未变", "same")
        }
        .font(.caption)
        .foregroundStyle(.secondary)
    }

    private func item(_ title: String, _ change: String) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 2).fill(SegmentTimeline.color(for: change)).frame(width: 9, height: 9)
            Text(title)
        }
    }
}
