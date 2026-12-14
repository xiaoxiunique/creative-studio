import SwiftUI

/// The cut as coloured blocks sized by duration: grey unchanged, orange
/// changed in this version, green new. Tapping a block picks that segment.
struct SegmentTimeline: View {
    let segments: [CreationSegment]
    var highlighted: Set<String> = []
    var onTap: ((CreationSegment) -> Void)?

    static func color(for change: String) -> Color {
        switch change {
        case "changed": Color(red: 1, green: 0.62, blue: 0.04)
        case "new": Color(red: 0.2, green: 0.78, blue: 0.35)
        default: Color(red: 0.78, green: 0.78, blue: 0.8)
        }
    }

    var body: some View {
        GeometryReader { geo in
            let blocks = MaterialRef.timelineBlocks(segments)
            let gap: CGFloat = 2
            let width = max(0, geo.size.width - gap * CGFloat(max(0, blocks.count - 1)))
            HStack(spacing: gap) {
                ForEach(blocks, id: \.id) { block in
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .fill(highlighted.isEmpty || highlighted.contains(block.id)
                              ? (highlighted.contains(block.id) ? CreationTheme.accent : Self.color(for: block.change))
                              : Self.color(for: block.change).opacity(0.35))
                        .frame(width: width * block.fraction)
                        .onTapGesture {
                            if let s = segments.first(where: { $0.id == block.id }) { onTap?(s) }
                        }
                        .accessibilityLabel(block.id)
                }
            }
        }
        .frame(height: 22)
    }
}

struct SegmentLegend: View {
    var body: some View {
        HStack(spacing: 10) {
            item("本版改动", "changed")
            item("新增", "new")
            item("未变", "same")
        }
        .font(.system(size: 11))
        .foregroundStyle(.secondary)
    }

    private func item(_ title: String, _ change: String) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 2).fill(SegmentTimeline.color(for: change)).frame(width: 9, height: 9)
            Text(title)
        }
    }
}
