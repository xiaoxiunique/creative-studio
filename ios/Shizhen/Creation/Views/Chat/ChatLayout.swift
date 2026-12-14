import Foundation

/// One row of the project chat. Every run shows the user's message, then the
/// agent's restatement if any, then either its card (progress → result) or,
/// when a later message interrupted it, a one-line note.
enum ChatRow: Identifiable, Equatable {
    case mine(CreationRun)
    case ack(CreationRun)
    case card(CreationRun)
    case superseded(CreationRun)
    /// What the user said to a publication (its `entries[index]`).
    case pubRequest(CreationPublication, Int)
    /// A draft that a later one replaced, greyed.
    case pubOld(CreationPublication, Int)
    /// The publication's card as it is now: draft, progress or result.
    case pubLive(CreationPublication)

    var id: String {
        switch self {
        case .mine(let r): "mine-\(r.id)"
        case .ack(let r): "ack-\(r.id)"
        case .card(let r): "card-\(r.id)"
        case .superseded(let r): "superseded-\(r.id)"
        case .pubRequest(let p, let i): "pub-request-\(p.id)-\(i)"
        case .pubOld(let p, let i): "pub-old-\(p.id)-\(i)"
        case .pubLive(let p): "pub-live-\(p.id)"
        }
    }
}

enum ChatLayout {
    static let pageSize = 50
    /// The conversation and its composer stay this wide on an iPad, centred.
    static let columnWidth: CGFloat = 720

    static func rows(for runs: [CreationRun]) -> [ChatRow] {
        rows(for: runs, publications: [])
    }

    /// Runs and publications in one timeline, by when each turn happened.
    /// A run's rows stay together; a publication's turns each find their place.
    static func rows(for runs: [CreationRun], publications: [CreationPublication]) -> [ChatRow] {
        var chunks: [(at: String, order: Int, rows: [ChatRow])] = []
        for run in runs {
            // A version built outside the app has no message of the user's.
            var rows: [ChatRow] = run.text.isEmpty && run.quotes.isEmpty ? [] : [.mine(run)]
            if !run.ack.isEmpty { rows.append(.ack(run)) }
            rows.append(run.status == .superseded ? .superseded(run) : .card(run))
            chunks.append((run.startedAt, chunks.count, rows))
        }
        for p in publications {
            let turns = p.turns
            // The live card is the newest draft only while nothing was asked
            // after it; once a revision is asked, that draft is history.
            let live = turns.last?.isDraft == true ? turns.count - 1 : nil
            for (i, turn) in turns.enumerated() where i != live {
                chunks.append((turn.at, chunks.count, [turn.isDraft ? .pubOld(p, i) : .pubRequest(p, i)]))
            }
            chunks.append((turns.last?.at ?? p.createdAt, chunks.count, [.pubLive(p)]))
        }
        return chunks
            .sorted { ($0.at, $0.order) < ($1.at, $1.order) }
            .flatMap(\.rows)
    }

    /// Versions no run of the app's made (an agent on the computer built
    /// them), as finished turns so they show like any other result. A
    /// manifest's `created` is the Mac's local time; runs carry UTC ISO.
    static func builtElsewhere(_ versions: [CreationVersion], runs: [CreationRun], timeZone: TimeZone = .current) -> [CreationRun] {
        let made = Set(runs.compactMap(\.version))
        let local = DateFormatter()
        local.locale = Locale(identifier: "en_US_POSIX")
        local.timeZone = timeZone
        local.dateFormat = "yyyy-MM-dd HH:mm:ss"
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return versions.filter { !made.contains($0.version) }.map { v in
            let at = local.date(from: v.created).map(iso.string(from:)) ?? v.created
            return CreationRun(
                id: "built-\(v.version)", kind: .feedback, text: "", quotes: [], mergedFrom: [], status: .done, ack: "",
                stage: nil, progress: 1, etaSeconds: nil, changes: v.note.isEmpty ? [] : [v.note], reply: "",
                version: v.version, durationDelta: nil, error: nil, retryable: false, startedAt: at, endedAt: at
            )
        }
    }

    /// The app's runs and the versions built elsewhere, oldest first.
    static func merged(_ runs: [CreationRun], built: [CreationRun]) -> [CreationRun] {
        guard !built.isEmpty else { return runs }
        return (runs + built).enumerated()
            .sorted { ($0.element.startedAt, $0.offset) < ($1.element.startedAt, $1.offset) }
            .map(\.element)
    }

    /// The result card that still offers 继续改 / 满意: only the newest one.
    static func latestResultID(_ runs: [CreationRun]) -> String? {
        runs.last(where: { $0.status == .done })?.id
    }

    /// The newest `limit` runs; older ones load as the user scrolls up.
    static func visibleRuns(_ runs: [CreationRun], limit: Int) -> ArraySlice<CreationRun> {
        runs.suffix(limit)
    }
}
