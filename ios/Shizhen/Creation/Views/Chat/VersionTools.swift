import SwiftUI

extension CreationVersion {
    var changedSegments: [CreationSegment] {
        segments.filter {
            ($0.change == "changed" || $0.change == "new") && $0.t0 >= 0 && $0.dur > 0 && ($0.t0 + $0.dur).isFinite
        }.sorted { $0.t0 < $1.t0 }
    }

    /// Find the next changed part on the original timeline. Frame references never use a clipped time.
    static func changePosition(in changes: [CreationSegment], at time: Double, duration: Double) -> Double? {
        guard let next = changes.first(where: { $0.t0 < duration && time < $0.t0 + $0.dur }) else { return nil }
        return max(time, next.t0)
    }
}

struct VersionTools: View {
    let project: String
    let current: CreationVersion
    let previous: CreationVersion
    let url: URL
    let onQuote: (CreationQuote) -> Void

    @State private var comparing = false
    @State private var reviewing = false

    var body: some View {
        HStack(spacing: 12) {
            if !current.changedSegments.isEmpty {
                Button { reviewing = true } label: {
                    Label("只看改动", systemImage: "play.fill").frame(maxWidth: .infinity, minHeight: 44)
                }
                .accessibilityIdentifier("creation-changes")
            }
            Button { comparing = true } label: {
                Label("版本对比", systemImage: "rectangle.split.2x1").frame(maxWidth: .infinity, minHeight: 44)
            }
            .accessibilityIdentifier("creation-compare")
        }
        .buttonStyle(.plain)
        .font(.footnote.weight(.semibold))
        .fullScreenCover(isPresented: $comparing) {
            VersionCompareView(name: project, a: previous, b: current)
        }
        .fullScreenCover(isPresented: $reviewing) {
            if let path = current.outputs.first {
                FrameQuoteView(url: url, path: path, version: current.version, changes: current.changedSegments, onQuote: onQuote)
            }
        }
    }
}
