import Foundation

enum CreationClientError: LocalizedError, Equatable {
    case notConfigured
    case server(String)

    var errorDescription: String? {
        switch self {
        case .notConfigured: "请先在 Mac 上完成设置"
        case .server(let message): message
        }
    }
}

/// amux's creation API. Same base URL and token as the coding client.
struct CreationClient: Sendable {
    let baseURL: URL
    let token: String

    init(baseURL: URL, token: String) {
        self.baseURL = baseURL
        self.token = token
    }

    // MARK: URLs

    private func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let base = components.percentEncodedPath.hasSuffix("/")
            ? String(components.percentEncodedPath.dropLast())
            : components.percentEncodedPath
        components.percentEncodedPath = base + path
        components.queryItems = query.isEmpty ? nil : query
        return components.url!
    }

    private func encoded(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? segment
    }

    private var tokenQuery: [URLQueryItem] {
        token.isEmpty ? [] : [URLQueryItem(name: "token", value: token)]
    }

    /// A project file; the token rides in the query so `AVPlayer` can load it.
    func mediaURL(_ name: String, path: String) -> URL {
        let parts = path.split(separator: "/").map { encoded(String($0)) }.joined(separator: "/")
        return url("/api/creation/media/\(encoded(name))/\(parts)", query: tokenQuery)
    }

    /// A photo or video sent in a message.
    func uploadURL(_ file: String) -> URL {
        url("/api/creation/uploads/\(encoded(file))", query: tokenQuery)
    }

    func eventsURL() -> URL {
        var components = URLComponents(url: url("/api/creation/ws", query: tokenQuery), resolvingAgainstBaseURL: false)!
        components.scheme = baseURL.scheme == "https" ? "wss" : "ws"
        return components.url!
    }

    // MARK: Requests

    private struct ProjectsBody: Decodable { let projects: [CreationProject] }
    private struct StylesBody: Decodable { let styles: [CreationStyle] }
    private struct VoicesBody: Decodable { let voices: [CreationVoice] }
    private struct RunsBody: Decodable { let runs: [CreationRun] }
    private struct SendReply: Decodable { let runId: String; let interrupted: String? }
    private struct CreateReply: Decodable { let name: String; let runId: String }
    private struct RetryReply: Decodable { let runId: String }
    private struct ErrorBody: Decodable { let error: String? }

    private func request(_ method: String, _ path: String, body: [String: Any]? = nil, query: [URLQueryItem] = []) async throws -> Data {
        var request = URLRequest(url: url(path, query: query))
        request.httpMethod = method
        request.timeoutInterval = 20
        if !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        return try checked(data, response)
    }

    private func checked(_ data: Data, _ response: URLResponse) throws -> Data {
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 503 { throw CreationClientError.notConfigured }
        guard (200..<300).contains(status) else {
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error
            throw CreationClientError.server(message ?? "请求失败（\(status)）")
        }
        return data
    }

    private func quotesJSON(_ quotes: [CreationQuote]) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(quotes))
    }

    func projects() async throws -> [CreationProject] {
        try JSONDecoder().decode(ProjectsBody.self, from: await request("GET", "/api/creation/projects")).projects
    }

    func project(_ name: String) async throws -> CreationProjectDetail {
        try JSONDecoder().decode(CreationProjectDetail.self, from: await request("GET", "/api/creation/projects/\(encoded(name))"))
    }

    func messages(_ name: String) async throws -> [CreationRun] {
        try JSONDecoder().decode(RunsBody.self, from: await request("GET", "/api/creation/projects/\(encoded(name))/messages")).runs
    }

    func send(_ name: String, text: String, quotes: [CreationQuote]) async throws -> (runId: String, interrupted: String?) {
        let data = try await request(
            "POST", "/api/creation/projects/\(encoded(name))/messages",
            body: ["text": text, "quotes": try quotesJSON(quotes)]
        )
        let reply = try JSONDecoder().decode(SendReply.self, from: data)
        return (reply.runId, reply.interrupted)
    }

    func styles() async throws -> [CreationStyle] {
        try JSONDecoder().decode(StylesBody.self, from: await request("GET", "/api/creation/styles")).styles
    }

    func voices() async throws -> [CreationVoice] {
        try JSONDecoder().decode(VoicesBody.self, from: await request("GET", "/api/creation/voices")).voices
    }

    func create(request text: String, quotes: [CreationQuote], spec: CreationSpec, model: String? = nil) async throws -> (name: String, runId: String) {
        var body: [String: Any] = ["request": text, "quotes": try quotesJSON(quotes), "spec": spec.json]
        if let model = model?.trimmingCharacters(in: .whitespacesAndNewlines), !model.isEmpty {
            body["model"] = model
        }
        let data = try await request("POST", "/api/creation/projects", body: body)
        let reply = try JSONDecoder().decode(CreateReply.self, from: data)
        return (reply.name, reply.runId)
    }

    func setTags(_ name: String, tags: [String]) async throws {
        _ = try await request("POST", "/api/creation/projects/\(encoded(name))/tags", body: ["tags": tags])
    }

    func stopRun(_ name: String, runId: String) async throws {
        _ = try await request("POST", "/api/creation/projects/\(encoded(name))/stop", body: ["runId": runId])
    }

    func retry(_ name: String, runId: String) async throws -> String {
        let data = try await request("POST", "/api/creation/projects/\(encoded(name))/runs/\(encoded(runId))/retry", body: [:])
        return try JSONDecoder().decode(RetryReply.self, from: data).runId
    }

    func setFinal(_ name: String, version: String) async throws {
        _ = try await request("POST", "/api/creation/projects/\(encoded(name))/versions/\(encoded(version))/final", body: [:])
    }

    private struct AccountsBody: Decodable { let accounts: [PublishAccount] }
    private struct PublicationBody: Decodable { let publication: CreationPublication }

    func publishAccounts() async throws -> [PublishAccount] {
        try JSONDecoder().decode(AccountsBody.self, from: await request("GET", "/api/creation/publish/accounts")).accounts
    }

    /// A new publication of `version` to the account; the draft is being written.
    func startDraft(_ name: String, version: String, account: PublishAccount, request text: String) async throws -> CreationPublication {
        let data = try await request(
            "POST", "/api/creation/projects/\(encoded(name))/versions/\(encoded(version))/publications",
            body: ["accountId": account.accountId, "nickname": account.nickname, "request": text]
        )
        return try JSONDecoder().decode(PublicationBody.self, from: data).publication
    }

    func redraft(_ name: String, id: String, instruction: String? = nil) async throws -> CreationPublication {
        try await publicationAction(name, id: id, "redraft", body: instruction.map { ["instruction": $0] } ?? [:])
    }

    func setPublishAccount(_ name: String, id: String, account: PublishAccount) async throws -> CreationPublication {
        try await publicationAction(name, id: id, "account", body: ["accountId": account.accountId, "nickname": account.nickname])
    }

    /// `tags` only for a platform that takes them (哔哩哔哩); left out, amux keeps the draft's.
    func confirmPublish(_ name: String, id: String, title: String, desc: String, tags: [String]? = nil) async throws -> CreationPublication {
        var body: [String: Any] = ["title": title, "desc": desc]
        if let tags { body["tags"] = tags }
        return try await publicationAction(name, id: id, "confirm", body: body)
    }

    func verifyPublication(_ name: String, id: String) async throws -> CreationPublication {
        try await publicationAction(name, id: id, "verify", body: [:])
    }

    /// The user looked on Xiaohongshu: an unclear post is not there.
    func markNotPosted(_ name: String, id: String) async throws -> CreationPublication {
        try await publicationAction(name, id: id, "notposted", body: [:])
    }

    /// Stop a draft being written or a post going out (the upload in 薯薯 is cut off too).
    func stopPublication(_ name: String, id: String) async throws -> CreationPublication {
        try await publicationAction(name, id: id, "stop", body: [:])
    }

    private func publicationAction(_ name: String, id: String, _ action: String, body: [String: Any]) async throws -> CreationPublication {
        let data = try await request(
            "POST", "/api/creation/projects/\(encoded(name))/publications/\(encoded(id))/\(action)", body: body
        )
        return try JSONDecoder().decode(PublicationBody.self, from: data).publication
    }

    // MARK: 运营

    private struct OpsPlansBody: Decodable { let plans: [OpsPlanSummary] }
    struct OpsDocs: Decodable, Equatable { let journal: String; let reports: [String] }

    func opsPlans() async throws -> [OpsPlanSummary] {
        try JSONDecoder().decode(OpsPlansBody.self, from: await request("GET", "/api/ops/plans")).plans
    }

    func opsPlan(_ name: String, metrics: String?) async throws -> OpsPlanDetail {
        let query = metrics.map { [URLQueryItem(name: "metrics", value: $0)] } ?? []
        return try JSONDecoder().decode(OpsPlanDetail.self, from: await request("GET", "/api/ops/plans/\(encoded(name))", query: query))
    }


    /// Confirm one version of an item; an edited title and text change only the platform they were shown for.
    func confirmOpsDay(_ name: String, day: OpsDay, version: String, title: String, desc: String) async throws {
        let copy = day.confirmCopy(title: title, desc: desc)
        _ = try await request(
            "POST", "/api/ops/plans/\(encoded(name))/items/\(encoded(day.id))/confirm",
            body: ["version": version, "copy": copy]
        )
    }

    /// A topic's auto-publish switch.
    func setOpsAuto(_ name: String, on: Bool) async throws {
        _ = try await request("POST", "/api/ops/plans/\(encoded(name))/auto", body: ["on": on])
    }

    private func opsItem(_ name: String, _ id: String, _ action: String, body: [String: Any]) async throws {
        _ = try await request("POST", "/api/ops/plans/\(encoded(name))/items/\(encoded(id))/\(action)", body: body)
    }

    /// Confirm with every platform's copy as edited.
    func confirmOpsItem(_ name: String, id: String, version: String, copy: [String: OpsCopy]) async throws {
        try await opsItem(name, id, "confirm", body: ["version": version, "copy": OpsBoard.copyJSON(copy)])
    }

    func setOpsCopy(_ name: String, id: String, copy: [String: OpsCopy]) async throws {
        try await opsItem(name, id, "copy", body: ["copy": OpsBoard.copyJSON(copy)])
    }

    func retryOps(_ name: String, id: String, platform: String) async throws {
        try await opsItem(name, id, "retry", body: ["platform": platform])
    }

    func redoOps(_ name: String, id: String, why: String) async throws {
        try await opsItem(name, id, "redo", body: ["why": why])
    }

    func swapOps(_ name: String, id: String, why: String) async throws {
        try await opsItem(name, id, "swap", body: ["why": why])
    }

    /// Tell the topic's agent something.
    func sayOps(_ name: String, text: String) async throws {
        _ = try await request("POST", "/api/ops/plans/\(encoded(name))/messages", body: ["text": text])
    }

    func opsTick() async throws {
        _ = try await request("POST", "/api/ops/tick", body: [:])
    }

    /// `GET /api/ops/assistant`: the 运营助手 conversation across all topics.
    func opsAssistant() async throws -> OpsAssistant {
        try JSONDecoder().decode(OpsAssistant.self, from: await request("GET", "/api/ops/assistant"))
    }

    func sayOpsAssistant(_ text: String, agent: String) async throws {
        _ = try await request("POST", "/api/ops/assistant/messages", body: ["text": text, "agent": agent])
    }

    func resetOpsAssistant() async throws {
        _ = try await request("POST", "/api/ops/assistant/reset", body: [:])
    }

    /// Saving replaces the whole topic: start from the server's copy, so
    /// fields this app does not know are kept.
    /// `fields` is a JSON object (`OpsTopicForm.fields`).
    func updateOpsPlan(_ name: String, fields: Data) async throws {
        let fields = try JSONSerialization.jsonObject(with: fields) as? [String: Any] ?? [:]
        let data = try await request("GET", "/api/ops/plans/\(encoded(name))")
        guard var plan = (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["plan"] as? [String: Any] else {
            throw CreationClientError.server("读不到这个选题")
        }
        plan.merge(fields) { _, new in new }
        _ = try await request("PUT", "/api/ops/plans/\(encoded(name))", body: plan)
    }

    /// A new topic; what is not given takes the server's defaults.
    func createOpsPlan(name: String, fields: Data) async throws {
        var body = try JSONSerialization.jsonObject(with: fields) as? [String: Any] ?? [:]
        body["name"] = name
        body["autoPublish"] = false
        _ = try await request("POST", "/api/ops/plans", body: body)
    }

    /// Each platform account's newest posts, with the categories the agent gave them.
    func opsPosts(_ name: String) async throws -> OpsAccountPosts {
        try JSONDecoder().decode(OpsAccountPosts.self, from: await request("GET", "/api/ops/plans/\(encoded(name))/posts"))
    }

    func models() async throws -> [CreationModelOption] {
        try JSONDecoder().decode(CreationModelsBody.self, from: await request("GET", "/api/creation/models")).models
    }

    func opsDocs(_ name: String) async throws -> OpsDocs {
        try JSONDecoder().decode(OpsDocs.self, from: await request("GET", "/api/ops/plans/\(encoded(name))/docs"))
    }

    /// A plan's Markdown file as a page, for a web view.
    func opsDocURL(_ name: String, path: String) -> URL {
        let parts = path.split(separator: "/").map { encoded(String($0)) }.joined(separator: "/")
        return url("/api/ops/plans/\(encoded(name))/doc/\(parts)", query: tokenQuery)
    }

    func delete(_ name: String) async throws {
        _ = try await request("DELETE", "/api/creation/projects/\(encoded(name))")
    }

    private struct UploadReply: Decodable { let path: String }

    /// Streams a photo or video to the Mac; returns its absolute path there.
    func upload(file: URL, contentType: String, progress: @escaping @Sendable (Double) -> Void) async throws -> String {
        var request = URLRequest(url: url("/api/creation/uploads"))
        request.httpMethod = "POST"
        request.timeoutInterval = 600
        request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        if !token.isEmpty {
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await URLSession.shared.upload(
            for: request, fromFile: file, delegate: UploadProgress(report: progress)
        )
        return try JSONDecoder().decode(UploadReply.self, from: checked(data, response)).path
    }

    /// The raw text of a project file (publish copy, briefs).
    func text(_ name: String, path: String) async throws -> String {
        let (data, _) = try await URLSession.shared.data(from: mediaURL(name, path: path))
        return String(decoding: data, as: UTF8.self)
    }
}

private final class UploadProgress: NSObject, URLSessionTaskDelegate, Sendable {
    let report: @Sendable (Double) -> Void

    init(report: @escaping @Sendable (Double) -> Void) {
        self.report = report
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        report(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
    }
}
