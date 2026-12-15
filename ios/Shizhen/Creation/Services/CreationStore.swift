import Foundation
import Observation

/// Creation mode's state: the project list and each opened project's runs,
/// kept live from `/api/creation/ws`. Views render it; the server decides it.
@MainActor
@Observable
final class CreationStore {
    private(set) var state = CreationState()
    private(set) var notConfigured = false
    private(set) var loadError: String?
    /// Quotes picked elsewhere (the materials page) for a project's composer.
    var pendingQuotes: [String: [CreationQuote]] = [:]
    /// A project to open, e.g. from a notification.
    var pendingOpen: String?
    /// A project whose materials page should open (tapping a sent quote), and
    /// what to show there.
    var pendingOpenMaterials: String?
    var materialsFocus: [String: CreationQuote] = [:]
    /// The project whose chat is on screen (no banner for it).
    var viewing: String?
    /// Where creation mode is; kept here so switching modes and back lands
    /// on the same page.
    var path: [CreationRoute] = []
    /// Each opened project's versions, kept so reopening a chat draws its
    /// cards at full size at once instead of growing them after a fetch.
    var details: [String: CreationProjectDetail] = [:]

    private(set) var review = OpsReview()
    private(set) var reviewError: String?
    @ObservationIgnored private var reviewRequest = 0

    @ObservationIgnored let seen: SeenVersions
    @ObservationIgnored private(set) var client: CreationClient?
    @ObservationIgnored private var socket: CreationEventSocket?

    init(seen: SeenVersions = SeenVersions()) {
        self.seen = seen
    }

    func start(baseURL: URL, token: String) {
        let client = CreationClient(baseURL: baseURL, token: token)
        Task.detached(priority: .background) { MediaCache.shared.trim() }
        if self.client?.baseURL != baseURL || self.client?.token != token {
            stop()
            reviewRequest += 1
            review = OpsReview()
            reviewError = nil
        }
        self.client = client
        Task { await refresh() }
        guard socket == nil else { return }
        let socket = CreationEventSocket(
            url: client.eventsURL(),
            onEvent: { [weak self] event in self?.apply(event) },
            onConnection: { [weak self] connection in self?.state.connection = connection }
        )
        self.socket = socket
        socket.start()
    }

    func stop() {
        socket?.stop()
        socket = nil
        state.connection = .connecting
    }

    private func apply(_ event: CreationEvent) {
        if case .hello(let projects) = event {
            seen.seed(projects)
            notConfigured = false
            reloadEnded(after: projects)
        }
        CreationReducer.apply(event, to: &state)
        if case .publication(let name, let publication) = event {
            details[name]?.upsert(publication)
        }
        // A finished turn may have built a version: the list's summary (latest
        // version, duration, cover) comes from the server.
        if case .run(_, let run) = event, !run.status.isActive, run.status != .superseded {
            Task {
                await refresh()
                await refreshReview()
            }
        }
    }

    func refresh() async {
        guard let client else { return }
        do {
            let projects = try await client.projects()
            seen.seed(projects)
            notConfigured = false
            loadError = nil
            reloadEnded(after: projects)
            CreationReducer.apply(.hello(projects), to: &state)
        } catch CreationClientError.notConfigured {
            notConfigured = true
        } catch {
            loadError = error.localizedDescription
        }
    }

    func loadMessages(_ name: String) async {
        guard let client, let runs = try? await client.messages(name) else { return }
        CreationReducer.replaceRuns(in: name, with: runs, state: &state)
    }

    /// Turns that ended while we weren't listening never got their last event.
    private func reloadEnded(after projects: [CreationProject]) {
        for name in CreationReducer.projectsToReload(after: projects, cached: state) {
            Task { await loadMessages(name) }
        }
    }

    func runs(_ name: String) -> [CreationRun] {
        state.runsByProject[name] ?? []
    }

    func project(_ name: String) -> CreationProject? {
        state.projects.first { $0.name == name }
    }

    private func requireClient() throws -> CreationClient {
        guard let client else { throw CreationClientError.server("还没连上 Mac") }
        return client
    }

    @discardableResult
    func send(_ name: String, text: String, quotes: [CreationQuote]) async throws -> String {
        try await requireClient().send(name, text: text, quotes: quotes).runId
    }

    func upload(file: URL, contentType: String, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        try await requireClient().upload(file: file, contentType: contentType, progress: progress)
    }

    func create(request: String, quotes: [CreationQuote] = [], spec: CreationSpec, model: String? = nil) async throws -> String {
        let reply = try await requireClient().create(request: request, quotes: quotes, spec: spec, model: model)
        await refresh()
        return reply.name
    }

    func setTags(_ name: String, tags: [String]) async throws {
        try await requireClient().setTags(name, tags: tags)
        if let i = state.projects.firstIndex(where: { $0.name == name }) {
            state.projects[i].tags = tags
        }
        if details[name] != nil {
            details[name]?.project.tags = tags
        }
    }

    func stopRun(_ name: String, runId: String) async throws {
        try await requireClient().stopRun(name, runId: runId)
    }

    func retry(_ name: String, runId: String) async throws {
        _ = try await requireClient().retry(name, runId: runId)
    }

    func styles() async throws -> [CreationStyle] {
        try await requireClient().styles()
    }

    func voices() async throws -> [CreationVoice] {
        try await requireClient().voices()
    }

    /// The list is shared by the creation home, the inbox and the open conversation.
    func refreshReview() async {
        _ = try? await opsPlans()
    }

    func opsPlans() async throws -> [OpsPlanSummary] {
        reviewRequest += 1
        let request = reviewRequest
        do {
            let plans = try await requireClient().opsPlans()
            guard request == reviewRequest, !Task.isCancelled else { throw CancellationError() }
            let next = OpsReview(plans)
            if review != next { review = next }
            reviewError = nil
            return plans
        } catch {
            if request == reviewRequest, !Task.isCancelled { reviewError = "待办未能更新" }
            throw error
        }
    }

    func opsPlan(_ name: String, metrics: String? = nil) async throws -> OpsPlanDetail {
        var detail = try await requireClient().opsPlan(name, metrics: metrics)
        detail.days = review.withHistory(detail.days, for: detail.plan.name)
        return detail
    }

    func setOpsAuto(_ name: String, on: Bool) async throws { try await requireClient().setOpsAuto(name, on: on) }
    func opsPosts(_ name: String) async throws -> OpsAccountPosts { try await requireClient().opsPosts(name) }
    func models() async throws -> [CreationModelOption] { try await requireClient().models() }
    func confirmOpsDay(_ name: String, day: OpsDay, version: String, title: String, desc: String) async throws {
        try await requireClient().confirmOpsDay(name, day: day, version: version, title: title, desc: desc)
    }

    func confirmOpsItem(_ name: String, id: String, version: String, copy: [String: OpsCopy]) async throws {
        try await requireClient().confirmOpsItem(name, id: id, version: version, copy: copy)
    }
    func setOpsCopy(_ name: String, id: String, copy: [String: OpsCopy]) async throws { try await requireClient().setOpsCopy(name, id: id, copy: copy) }
    func retryOps(_ name: String, id: String, platform: String) async throws { try await requireClient().retryOps(name, id: id, platform: platform) }
    func redoOps(_ name: String, id: String, why: String) async throws { try await requireClient().redoOps(name, id: id, why: why) }
    func swapOps(_ name: String, id: String, why: String) async throws { try await requireClient().swapOps(name, id: id, why: why) }
    func sayOps(_ name: String, text: String) async throws { try await requireClient().sayOps(name, text: text) }
    func opsTick() async throws { try await requireClient().opsTick() }
    func opsAssistant() async throws -> OpsAssistant { try await requireClient().opsAssistant() }
    func sayOpsAssistant(_ text: String, agent: String) async throws { try await requireClient().sayOpsAssistant(text, agent: agent) }
    func resetOpsAssistant() async throws { try await requireClient().resetOpsAssistant() }
    func updateOpsPlan(_ name: String, fields: [String: Any]) async throws {
        try await requireClient().updateOpsPlan(name, fields: JSONSerialization.data(withJSONObject: fields))
    }
    func createOpsPlan(name: String, fields: [String: Any]) async throws {
        try await requireClient().createOpsPlan(name: name, fields: JSONSerialization.data(withJSONObject: fields))
    }

    func publishAccounts() async throws -> [PublishAccount] {
        try await requireClient().publishAccounts()
    }

    /// Each returns the publication as the server has it now; the socket
    /// keeps it current after that.
    func startDraft(_ name: String, version: String, account: PublishAccount, request: String) async throws -> CreationPublication {
        keep(try await requireClient().startDraft(name, version: version, account: account, request: request), in: name)
    }

    func redraft(_ name: String, id: String, instruction: String? = nil) async throws -> CreationPublication {
        keep(try await requireClient().redraft(name, id: id, instruction: instruction), in: name)
    }

    func setPublishAccount(_ name: String, id: String, account: PublishAccount) async throws -> CreationPublication {
        keep(try await requireClient().setPublishAccount(name, id: id, account: account), in: name)
    }

    func confirmPublish(_ name: String, id: String, title: String, desc: String, tags: [String]? = nil) async throws -> CreationPublication {
        keep(try await requireClient().confirmPublish(name, id: id, title: title, desc: desc, tags: tags), in: name)
    }

    func verifyPublication(_ name: String, id: String) async throws -> CreationPublication {
        keep(try await requireClient().verifyPublication(name, id: id), in: name)
    }

    func markNotPosted(_ name: String, id: String) async throws -> CreationPublication {
        keep(try await requireClient().markNotPosted(name, id: id), in: name)
    }

    func stopPublication(_ name: String, id: String) async throws -> CreationPublication {
        keep(try await requireClient().stopPublication(name, id: id), in: name)
    }

    private func keep(_ publication: CreationPublication, in name: String) -> CreationPublication {
        details[name]?.upsert(publication)
        return publication
    }

    func setFinal(_ name: String, version: String) async throws {
        try await requireClient().setFinal(name, version: version)
        if let i = state.projects.firstIndex(where: { $0.name == name }) {
            state.projects[i].finalVersion = version
        }
    }

    func delete(_ name: String) async throws {
        try await requireClient().delete(name)
        state.projects.removeAll { $0.name == name }
        state.runsByProject[name] = nil
    }

    func hasUnseen(_ p: CreationProject) -> Bool { seen.hasUnseen(p) }

    /// The creation card's line in the mode switcher.
    var summary: String {
        let projects = state.projects
        guard !projects.isEmpty else { return "视频与图片创作" }
        return "\(projects.count) 个项目 · \(projects.filter { $0.run != nil }.count) 个制作中"
    }

    func markSeen(_ name: String, version: String) {
        seen.markSeen(name, version: version)
    }
}
