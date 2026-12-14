import XCTest
@testable import Shizhen

final class CreationReducerTests: XCTestCase {
    private func run(_ id: String, _ status: RunStatus, ack: String = "", text: String = "t", mergedFrom: [String] = []) -> CreationRun {
        CreationRun(id: id, kind: .feedback, text: text, quotes: [], mergedFrom: mergedFrom, status: status, ack: ack,
                    stage: nil, progress: 0.1, etaSeconds: 60, changes: [], reply: "", version: nil, durationDelta: nil,
                    error: nil, retryable: false, startedAt: "2026-10-28T10:00:00.000Z", endedAt: nil)
    }

    private func project(_ name: String, updatedAt: String = "2026-10-28T10:00:00.000Z", run: CreationRun? = nil, latest: String? = nil) -> CreationProject {
        CreationProject(name: name, tier: "demo", title: name, kind: .video, versions: 1,
                        latest: latest.map { CreationLatest(version: $0, created: "", duration: nil, cover: nil, output: nil) },
                        finalVersion: nil, run: run, lastMessage: nil, updatedAt: updatedAt)
    }

    func testRunEventReplacesById() {
        var state = CreationState()
        state.projects = [project("x")]
        CreationReducer.apply(.run(project: "x", run: run("r1", .starting)), to: &state)
        CreationReducer.apply(.run(project: "x", run: run("r1", .working)), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.map(\.status), [.working])
        XCTAssertEqual(state.projects[0].run?.id, "r1")
        XCTAssertEqual(state.projects[0].lastMessage, "t")

        CreationReducer.apply(.run(project: "x", run: run("r1", .done)), to: &state)
        XCTAssertNil(state.projects[0].run)
    }

    func testAckAppendsOnlyWhileAcking() {
        var state = CreationState()
        CreationReducer.apply(.run(project: "x", run: run("r1", .starting)), to: &state)
        CreationReducer.apply(.ack(project: "x", runId: "r1", delta: "好，"), to: &state)
        CreationReducer.apply(.ack(project: "x", runId: "r1", delta: "我会"), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.first?.ack, "好，我会")
        XCTAssertEqual(state.runsByProject["x"]?.first?.status, .acking)

        CreationReducer.apply(.run(project: "x", run: run("r1", .working, ack: "好，我会提速")), to: &state)
        CreationReducer.apply(.ack(project: "x", runId: "r1", delta: "晚到的"), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.first?.ack, "好，我会提速")
    }

    func testHelloAfterReconnectReplacesAckNotAppends() {
        var state = CreationState()
        CreationReducer.apply(.run(project: "x", run: run("r1", .acking, ack: "好，我")), to: &state)
        CreationReducer.apply(.hello([project("x", run: run("r1", .acking, ack: "好，我会提速"))]), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.first?.ack, "好，我会提速")
        XCTAssertEqual(state.runsByProject["x"]?.count, 1)
        XCTAssertEqual(state.projects.map(\.name), ["x"])
    }

    func testSupersededRunCollapses() {
        var state = CreationState()
        CreationReducer.apply(.run(project: "x", run: run("a", .working)), to: &state)
        CreationReducer.apply(.run(project: "x", run: run("a", .superseded)), to: &state)
        CreationReducer.apply(.run(project: "x", run: run("b", .starting, mergedFrom: ["a"])), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.map(\.id), ["a", "b"])
        XCTAssertEqual(state.runsByProject["x"]?.first?.status, .superseded)
    }

    func testSortedProjectsRunningFirst() {
        let sorted = CreationReducer.sortedProjects([
            project("old", updatedAt: "2026-10-20T00:00:00.000Z"),
            project("new", updatedAt: "2026-10-28T00:00:00.000Z"),
            project("busy", updatedAt: "2026-10-01T00:00:00.000Z", run: run("r", .working)),
        ])
        XCTAssertEqual(sorted.map(\.name), ["busy", "new", "old"])
    }

    func testUnseenDot() {
        let suite = "CreationReducerTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        let seen = SeenVersions(defaults: defaults)

        // Never opened: the first load counts as seen, so no wall of dots.
        seen.seed([project("x", latest: "v002")])
        XCTAssertFalse(seen.hasUnseen(project("x", latest: "v002")))
        XCTAssertTrue(seen.hasUnseen(project("x", latest: "v003")))
        seen.markSeen("x", version: "v003")
        XCTAssertFalse(SeenVersions(defaults: defaults).hasUnseen(project("x", latest: "v003")))
        // A later seed doesn't overwrite what was recorded.
        seen.seed([project("x", latest: "v004")])
        XCTAssertTrue(seen.hasUnseen(project("x", latest: "v004")))
        XCTAssertFalse(seen.hasUnseen(project("empty")))
    }

    func testRestSnapshotNeverShortensStreamedAck() {
        var state = CreationState()
        CreationReducer.apply(.run(project: "x", run: run("r1", .acking, ack: "好，我会把节奏")), to: &state)
        // A REST snapshot taken before the last deltas arrived.
        CreationReducer.apply(.hello([project("x", run: run("r1", .acking, ack: "好，我会"))]), to: &state)
        XCTAssertEqual(state.runsByProject["x"]?.first?.ack, "好，我会把节奏")
        CreationReducer.replaceRuns(in: "x", with: [run("r1", .acking, ack: "好")], state: &state)
        XCTAssertEqual(state.runsByProject["x"]?.first?.ack, "好，我会把节奏")
    }

    func testHelloFlagsProjectsWhoseRunEndedOffline() {
        var state = CreationState()
        CreationReducer.apply(.run(project: "x", run: run("r1", .working)), to: &state)
        CreationReducer.apply(.run(project: "y", run: run("r2", .working)), to: &state)
        CreationReducer.apply(.run(project: "z", run: run("r3", .done)), to: &state)
        // x finished while we were away; y is still going.
        let hello = [project("x"), project("y", run: run("r2", .working)), project("z")]
        XCTAssertEqual(CreationReducer.projectsToReload(after: hello, cached: state), ["x"])
    }
}
