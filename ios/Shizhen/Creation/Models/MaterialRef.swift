import Foundation

/// A piece of one version the user can look at, save or quote.
struct MaterialRef: Hashable, Identifiable {
    var kind: QuoteKind
    var version: String
    /// Project-relative file path.
    var path: String
    var segment: CreationSegment?
    var label: String

    var id: String { "\(kind.rawValue)|\(version)|\(path)" }

    /// The quote handed to the agent. Segments point at their source file
    /// (`segments/<id>.mjs`) so the agent can go straight to it; `at` turns an
    /// output into a single frame.
    func quote(at time: Double? = nil) -> CreationQuote {
        if let time {
            return CreationQuote(kind: .frame, version: version, label: "成片 \(String(format: "%.1fs", time)) · \(version)", at: time, file: path)
        }
        switch kind {
        case .segment:
            let id = segment?.id ?? label
            let t0 = segment?.t0 ?? 0
            return CreationQuote(
                kind: .segment, version: version, label: "\(id) · \(version)", segment: id,
                t0: t0, t1: t0 + (segment?.dur ?? 0), file: "segments/\(id).mjs"
            )
        case .output, .frame:
            let name = label == "成片" ? "成片" : "成片 \(label)"
            return CreationQuote(kind: .output, version: version, label: "\(name) · \(version)", file: path)
        case .image:
            return CreationQuote(kind: .image, version: version, label: "图片 \(fileName) · \(version)", file: path)
        case .doc:
            return CreationQuote(kind: .doc, version: version, label: "文案 \(fileName) · \(version)", file: path)
        }
    }

    var fileName: String { (path as NSString).lastPathComponent }

    /// Each segment's share of the timeline, in order.
    static func timelineBlocks(_ segments: [CreationSegment]) -> [(id: String, fraction: Double, change: String)] {
        let total = segments.reduce(0) { $0 + max(0, $1.dur) }
        guard total > 0 else { return [] }
        return segments.map { ($0.id, max(0, $0.dur) / total, $0.change) }
    }

    /// "3:4", "无配音", "16:9 无配音" or "成片" from an output's file name.
    static func outputLabel(_ path: String) -> String {
        let stem = ((path as NSString).lastPathComponent as NSString).deletingPathExtension
        var parts: [String] = []
        if let range = stem.range(of: #"_(\d+)x(\d+)"#, options: .regularExpression) {
            let size = stem[range].dropFirst().split(separator: "x")
            parts.append("\(size[0]):\(size[1])")
        }
        if stem.hasSuffix("_music") { parts.append("无配音") }
        return parts.isEmpty ? "成片" : parts.joined(separator: " ")
    }

    static func outputs(of v: CreationVersion) -> [MaterialRef] {
        v.outputs.map { MaterialRef(kind: .output, version: v.version, path: $0, segment: nil, label: outputLabel($0)) }
    }

    static func segments(of v: CreationVersion) -> [MaterialRef] {
        v.segments.compactMap { s in
            s.file.map { MaterialRef(kind: .segment, version: v.version, path: $0, segment: s, label: s.id) }
        }
    }

    static func images(of v: CreationVersion) -> [MaterialRef] {
        v.images.map { MaterialRef(kind: .image, version: v.version, path: $0, segment: nil, label: ($0 as NSString).lastPathComponent) }
    }

    static func docs(of v: CreationVersion) -> [MaterialRef] {
        v.docs.map { MaterialRef(kind: .doc, version: v.version, path: $0, segment: nil, label: ($0 as NSString).lastPathComponent) }
    }
}
