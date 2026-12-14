import Foundation

enum CreationConnection: Equatable, Sendable {
    case connecting, live, offline
}

struct CreationState: Equatable {
    var projects: [CreationProject] = []
    var runsByProject: [String: [CreationRun]] = [:]
    var connection: CreationConnection = .connecting
}

/// Folds the server's events into `CreationState`. The server owns every
/// run's state; this only mirrors it.
enum CreationReducer {
    static func apply(_ event: CreationEvent, to state: inout CreationState) {
        switch event {
        case .hello(let projects):
            state.projects = sortedProjects(projects)
            for project in projects {
                if let run = project.run {
                    upsert(run, in: project.name, state: &state)
                }
            }
        case .run(let name, let run):
            upsert(run, in: name, state: &state)
            if let i = state.projects.firstIndex(where: { $0.name == name }) {
                state.projects[i].run = run.status.isActive ? run : nil
                state.projects[i].lastMessage = run.text
                state.projects = sortedProjects(state.projects)
            }
        case .ack(let name, let runId, let delta):
            guard var runs = state.runsByProject[name],
                  let i = runs.firstIndex(where: { $0.id == runId }),
                  runs[i].status == .starting || runs[i].status == .acking
            else { return }
            runs[i].ack += delta
            runs[i].status = .acking
            state.runsByProject[name] = runs
        case .publication, .unknown:
            break
        }
    }

    /// Projects with a turn in progress first, then the most recently active.
    static func sortedProjects(_ projects: [CreationProject]) -> [CreationProject] {
        projects.sorted { a, b in
            let (aBusy, bBusy) = (a.run != nil, b.run != nil)
            if aBusy != bBusy { return aBusy }
            return a.updatedAt > b.updatedAt
        }
    }

    /// The list from `GET …/messages`, which may be older than what the
    /// socket already streamed.
    static func replaceRuns(in name: String, with fetched: [CreationRun], state: inout CreationState) {
        let cached = Dictionary((state.runsByProject[name] ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        state.runsByProject[name] = fetched.map { keepingStreamedAck($0, cached: cached[$0.id]) }
    }

    /// Projects whose cached turn was still going but which the server now
    /// reports idle (or busy with another turn): the end happened while we
    /// weren't listening, so their messages need a reload.
    static func projectsToReload(after hello: [CreationProject], cached state: CreationState) -> [String] {
        hello.compactMap { project in
            guard let last = state.runsByProject[project.name]?.last, last.status.isActive,
                  project.run?.id != last.id
            else { return nil }
            return project.name
        }
    }

    /// A restatement only grows within a run, so the longer text is the newer.
    private static func keepingStreamedAck(_ run: CreationRun, cached: CreationRun?) -> CreationRun {
        guard let cached, cached.ack.count > run.ack.count else { return run }
        var run = run
        run.ack = cached.ack
        return run
    }

    private static func upsert(_ run: CreationRun, in name: String, state: inout CreationState) {
        var runs = state.runsByProject[name] ?? []
        if let i = runs.firstIndex(where: { $0.id == run.id }) {
            runs[i] = keepingStreamedAck(run, cached: runs[i])
        } else {
            runs.append(run)
        }
        state.runsByProject[name] = runs
    }
}

/// The last version the user has seen per project, for the list's red dot.
final class SeenVersions {
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private func key(_ name: String) -> String { "creation.lastSeen.\(name)" }

    func lastSeen(_ name: String) -> String? {
        defaults.string(forKey: key(name))
    }

    func markSeen(_ name: String, version: String) {
        defaults.set(version, forKey: key(name))
    }

    /// Projects never seen before count as seen as they are now.
    func seed(_ projects: [CreationProject]) {
        for p in projects where lastSeen(p.name) == nil {
            if let v = p.latest?.version { markSeen(p.name, version: v) }
        }
    }

    func hasUnseen(_ p: CreationProject) -> Bool {
        guard let latest = p.latest?.version, let seen = lastSeen(p.name) else { return false }
        return latest != seen
    }
}
