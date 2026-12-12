import Foundation
import Observation

enum Connection: String {
  case checking = "连接中"
  case online = "电脑在线"
  case offline = "电脑离线"
  case unauthorized = "请重新配对"
}
struct Revision: Encodable {
  var versionN: Int
  var segmentIds: [String]
  var instruction: String
  var agent: Maker
}
struct Feedback: Encodable {
  var versionN: Int
  var atSec: Double
  var text: String
}

@MainActor @Observable final class Studio {
  private(set) var api = Pairing.load().map(APIClient.init)
  var projects: [Project] =
    UserDefaults.standard.data(forKey: "projects")
    .flatMap { try? JSONDecoder().decode([Project].self, from: $0) } ?? []
  {
    didSet {
      if projects != oldValue {
        UserDefaults.standard.set(try? JSONEncoder().encode(projects), forKey: "projects")
      }
    }
  }
  var projectId = UserDefaults.standard.string(forKey: "project") ?? "" {
    didSet { UserDefaults.standard.set(projectId, forKey: "project") }
  }
  var current: Project? { projects.first { $0.id == projectId } }
  var materials: [Material] = []
  var works: [Work] = []
  var topics: [Topic] = []
  var jobs: [Job] = []
  var agents: [AgentInfo] = []
  var state = Connection.checking
  var online: Bool { state == .online }
  var busy: String?
  var error: String?
  var tab = 0
  var attachments: [String: [Take]] = [:]
  var showProjects = false
  var showPermissions = false
  var incoming: URL?
  let queue = UploadQueue()
  private var serial = 0

  func connect(_ link: URL) async throws {
    let client = try await APIClient(pairing: Pairing(link: link)).resolved()
    let list = try await client.validate()
    try client.pairing.store()
    reset()
    projects = list
    if !list.contains(where: { $0.id == projectId }) { projectId = list.first?.id ?? "" }
    api = client
    state = .online
  }
  private func reset() {
    serial += 1
    for take in attachments.values.joined() { try? FileManager.default.removeItem(at: take.url) }
    attachments = [:]
    projects = []
    works = []
    materials = []
    topics = []
    jobs = []
    agents = []
    tab = 0
    busy = nil
    error = nil
  }
  func disconnect() {
    Pairing.clear()
    api = nil
    reset()
    state = .checking
  }
  func report(_ issue: Error) {
    if issue is CancellationError || (issue as? URLError)?.code == .cancelled { return }
    if issue as? StudioError == .unauthorized {
      state = .unauthorized
    } else if issue is URLError || issue as? StudioError == .offline {
      if state != .unauthorized { state = .offline }
    } else {
      error = issue.localizedDescription
    }
  }
  func choose(_ id: String) {
    guard id != projectId else { return }
    projectId = id
    tab = 0
    topics = []
    Task { await refresh() }
  }
  func refresh() async {
    guard let api, state != .unauthorized else { return }
    serial += 1
    let revision = serial
    do {
      if !online {
        let client = try await api.resolved()
        guard revision == serial, self.api == api, !Task.isCancelled else { return }
        if client != api {
          self.api = client
          return // The monitor task restarts with the new route.
        }
      }
      async let allProjects: [Project] = api.get("/api/spaces")
      async let allMaterials: [Material] = api.get("/api/materials")
      async let allWorks: [Work] = api.get("/api/works")
      async let allJobs: [Job] = api.get("/api/jobs")
      let (list, media, films, tasks) = try await (allProjects, allMaterials, allWorks, allJobs)
      let id = list.contains { $0.id == projectId } ? projectId : (list.first?.id ?? "")
      let ideas: [Topic] = id.isEmpty ? [] : try await api.get("/api/projects/\(id)/topics")
      guard revision == serial, state != .unauthorized, !Task.isCancelled else { return }
      projects = list
      projectId = id
      materials = media
      works = films
      jobs = tasks
      topics = ideas
      state = .online
    } catch { if revision == serial { report(error) } }
  }
  func monitor() async {
    guard let api else { return }
    while !online && self.api == api && state != .unauthorized && !Task.isCancelled {
      await refresh()
      if !online && self.api == api { try? await Task.sleep(for: .seconds(4)) }
    }
    guard self.api == api, !Task.isCancelled, online else { return }
    await withTaskGroup(of: Void.self) { group in
      group.addTask { await self.events(api) }
      group.addTask {
        if let agents: [AgentInfo] = try? await api.get("/api/agents") {
          await MainActor.run { if self.api == api { self.agents = agents } }
        }
      }
      while api == self.api && state != .unauthorized && !Task.isCancelled {
        await drain()
        try? await Task.sleep(for: .seconds(online ? 25 : 4))
        if !Task.isCancelled { await refresh() }
      }
      group.cancelAll()
    }
  }
  private func events(_ client: APIClient) async {
    while !Task.isCancelled && state != .unauthorized && api == client {
      let socket = client.socket()
      socket.resume()
      await withTaskCancellationHandler {
        do {
          try await withCheckedThrowingContinuation {
            (continuation: CheckedContinuation<Void, Error>) in
            socket.sendPing { error in
              if let error { continuation.resume(throwing: error) } else { continuation.resume() }
            }
          }
          await refresh()
          await drain()
          while !Task.isCancelled && state != .unauthorized {
            _ = try await socket.receive()
            try await Task.sleep(for: .milliseconds(140))
            await refresh()
          }
        } catch {
          if !Task.isCancelled { await refresh() }
        }
        socket.cancel(with: .goingAway, reason: nil)
      } onCancel: {
        socket.cancel(with: .goingAway, reason: nil)
      }
      try? await Task.sleep(for: .seconds(2))
    }
  }
  func drain() async {
    guard online, let api, !queue.items.isEmpty, queue.sending == nil else { return }
    do {
      try await queue.drain(projects: Set(projects.map(\.id))) { item in
        guard self.api == api, self.online else { throw CancellationError() }
        if let saved = try await api.send(item, directory: queue.directory),
          self.api == api, !self.materials.contains(where: { $0.id == saved.id }) {
          self.materials.insert(saved, at: 0)
        }
      }
      await refresh()
    } catch { if self.api == api { report(error) } }
  }
  func save(
    kind: MaterialKind, project: String, text: String? = nil, file: URL? = nil, work: String? = nil
  ) throws {
    guard !project.isEmpty else { throw StudioError.message("请先选择项目") }
    try queue.enqueue(project: project, kind: kind, text: text, file: file, workId: work)
    Task { await drain() }
  }
  @discardableResult func run(_ path: String, payload: some Encodable & Sendable, label: String) async -> Job? {
    guard let api, online, busy == nil else { return nil }
    busy = label
    defer { if self.api == api { busy = nil } }
    do {
      var job: Job = try await api.post(path, payload)
      // Long renders continue on the Mac. Events update progress without blocking other works.
      if job.active && job.videoAction != nil && self.api == api {
        await refresh()
        return job
      }
      while job.active && self.api == api {
        try await Task.sleep(for: .seconds(1.5))
        job = try await api.get("/api/jobs/" + job.id)
      }
      guard self.api == api else { return nil }
      if job.status == "failed" { error = job.error ?? "制作失败" }
      await refresh()
      return job
    } catch {
      if self.api == api { report(error) }
      return nil
    }
  }
  var pendingUploads: [Upload] { queue.items.filter { $0.projectId == projectId } }
  var media: [Material] { materials.filter { $0.projectId == projectId } }
  var films: [Work] { works.filter { $0.projectId == projectId } }
  var ideas: [Topic] { topics.filter { $0.status == "new" && $0.projectId == projectId } }
  func job(_ id: String) -> Job? { jobs.first { $0.workId == id } }
  func status(_ work: Work) -> String {
    if let upload = queue.items.first(where: { $0.workId == work.id && $0.projectId == work.projectId }) {
      return "口播 · " + queue.status(upload)
    }
    if !online { return "状态未知 · 电脑未连接" }
    if let task = job(work.id) {
      if task.active { return task.label }
      if task.canResume { return task.resumeFrom == "review" ? "制作中断 · 可继续质检" : "制作中断 · 可继续渲染" }
      if task.status == "failed" { return "制作失败 · " + (task.error ?? "请重试") }
    }
    guard let n = work.currentVersion else { return "脚本就绪 · 制作视频或录口播" }
    if let motion = work.current?.motion {
      if !motion.passed { return "v\(n) · 画面待修正" }
      if motion.draft { return "草稿 v\(n) · 等你确认定稿" }
    }
    let published = (work.publications ?? []).filter { $0.versionN == n && $0.status == "success" }
    if !published.isEmpty {
      let names = published.map { ["xiaohongshu": "小红书", "douyin": "抖音", "channels": "视频号",
        "kuaishou": "快手", "weibo": "微博", "bilibili": "哔哩哔哩"][$0.platform] ?? $0.platform }
      return "v\(n) · 已发布 " + names.joined(separator: "、")
    }
    return "v\(n) · " + (work.preparedVersion == n ? "发布包已就绪" : "等你看片")
  }
}
