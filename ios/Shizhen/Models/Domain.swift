import Foundation

enum ProjectType: String, Codable, CaseIterable {
  case personalIp = "personal-ip"
  case hotNews = "hot-news"
  case media, ad
  var title: String {
    switch self {
    case .personalIp: "个人 IP"
    case .hotNews: "热点追踪"
    case .media: "媒体号"
    case .ad: "广告片"
    }
  }
}
struct Maker: Codable, Hashable {
  var agent: String
  var model: String?
  var label: String {
    let name = ["claude": "Claude Code", "codex": "Codex", "manual": "手动", "narration": "Mac 配音"][agent] ?? agent
    return name + (model.map { " · " + $0 } ?? "")
  }
}
struct ProjectSettings: Codable, Hashable {
  struct Trigger: Codable, Hashable {
    let kind: String
    let cron: String?
  }
  let goal, audience, destination: String
  let sources, avoid: [String]
  let triggers: [Trigger]
  let review: String
  var production: Maker
  var platform: String {
    ["xiaohongshu": "小红书", "channels": "视频号", "douyin": "抖音", "export": "导出成片"][destination]
      ?? destination
  }
}
struct Inspiration: Codable, Hashable {
  let subjects, angles: [String]

  func draw(after last: (String, String)? = nil) -> (String, String) {
    let subject = subjects.filter { $0 != last?.0 }.randomElement() ?? subjects.first ?? ""
    let angle = angles.filter { $0 != last?.1 }.randomElement() ?? angles.first ?? ""
    return (subject, angle)
  }
}
struct Project: Codable, Identifiable, Hashable {
  var inspiration: Inspiration? = nil
  let id, name: String
  let type: ProjectType
  let settings: ProjectSettings
}
enum MaterialKind: String, Codable {
  case photo, screenshot, video, voice, note, link
  var label: String {
    switch self {
    case .photo: "照片"
    case .screenshot: "截图"
    case .video: "视频"
    case .voice: "语音"
    case .note: "笔记"
    case .link: "链接"
    }
  }
  var icon: String {
    switch self {
    case .photo, .screenshot: "photo"
    case .video: "film"
    case .voice: "waveform"
    case .note: "text.alignleft"
    case .link: "link"
    }
  }
}
struct Material: Codable, Identifiable, Hashable {
  let id, capturedAt: String
  let kind: MaterialKind
  let projectId, file, text, clientId: String?
}
struct Topic: Codable, Identifiable, Hashable {
  let id, projectId, title, why, status: String
  let materialIds: [String]
}
struct Original: Codable, Hashable, Identifiable {
  let materialId, kind: String
  var start, end: Double
  var sentence: Int?
  var id: String { materialId }
  func placed(in clips: [Original]) -> [Original] {
    clips.filter { $0.sentence != sentence && $0.materialId != materialId } + [self]
  }
  var rangeLabel: String { String(format: "%.2f–%.2f 秒", start, end) }
  func valid(for duration: Double) -> Bool {
    start >= 0 && end <= duration && (0.5...15).contains(end - start)
  }
}
struct Segment: Codable, Identifiable, Hashable {
  let original: Original?
  struct Source: Codable, Hashable { let start, end: Double }
  struct Overlay: Codable, Hashable {
    let materialId: String
    let from, to: Double
  }
  let id, caption: String
  let src: Source
  let overlays: [Overlay]
  let by: Maker
  var duration: Double { src.end - src.start }
}
struct FilmStyle: Codable, Hashable {
  let name, layout, background, ink, accent, grade: String
  let size: Int
}
struct Edit: Codable, Hashable {
  let style: FilmStyle?
  let segments: [Segment]
  var offsets: [Double] {
    var sum = 0.0
    return segments.map { s in
      defer { sum += s.duration }
      return (sum * 1000).rounded() / 1000
    }
  }
  var duration: Double { (segments.reduce(0) { $0 + $1.duration } * 1000).rounded() / 1000 }
  func index(at time: Double) -> Int? {
    guard time >= 0, time <= duration else { return nil }
    return offsets.lastIndex { $0 <= time }
  }
  func referenceFrame(at time: Double) -> Int {
    let last = max(0, Int((duration * 30).rounded()) - 1)
    return min(last, Int((min(max(time, 0), duration) + 0.001) * 30))
  }
  func midpoint(_ index: Int) -> Double {
    guard segments.indices.contains(index) else { return 0 }
    return offsets[index] + segments[index].duration / 2
  }
}
struct Version: Codable, Identifiable, Hashable {
  struct Motion: Codable, Hashable {
    let draft, passed: Bool
    let separateCaptions: Bool?
    let voice, direction: String
    let concept: String?
    let images, visuals, report: [String]
  }
  let motion: Motion?
  var canFinalize: Bool { motion?.draft == true && motion?.passed == true }
  var canPublish: Bool { motion.map { !$0.draft && $0.passed } ?? true }
  var id: Int { n }
  let n: Int
  let parent: Int?
  let edit: Edit
  let by: Maker
  let note, createdAt: String
  let changedSegmentIds: [String]
  var changedIndex: Int? { edit.segments.firstIndex { changedSegmentIds.contains($0.id) } }
}
struct Comment: Codable, Identifiable, Hashable {
  let id, text: String
  let versionN: Int
  let atSec: Double
}
struct WorkConversation: Decodable, Sendable {
  let brief: String?
  let turns: [Turn]

  struct Turn: Decodable, Identifiable, Sendable {
    let seq: Int
    let message, reply: String
    let versionN, shot: Int?
    let at: Double?
    let mentions: [Mention]?
    var id: Int { seq }
  }

  struct Mention: Decodable, Sendable {
    let name: String
    let detail: String?
  }
}

struct Account: Codable, Identifiable, Hashable {
  let id, platform, nickname, status: String
  let detail, checkedAt, avatarUrl: String?
  var platformLabel: String {
    ["xiaohongshu": "小红书", "douyin": "抖音", "channels": "视频号", "kuaishou": "快手", "weibo": "微博", "bilibili": "哔哩哔哩"][platform] ?? platform
  }
  var statusLabel: String {
    ["ok": "有效", "expired": "失效", "verify": "需验证", "banned": "受限", "error": "检测出错", "unchecked": "待检测"][status] ?? status
  }
}
struct Publication: Codable, Identifiable, Hashable {
  let id, workId, accountId, platform, status, title: String
  let versionN: Int
  let url, error: String?
  var statusLabel: String {
    ["queued": "排队中", "publishing": "上传中", "success": "已发出", "failed": "失败", "uncertain": "待核对"][status] ?? status
  }
}
struct Work: Codable, Identifiable, Hashable {
  var scriptLines: [String]?
  var createdAt: String?
  var publications: [Publication]? = nil
  let id, projectId, title, script: String
  let topicId, takeFile: String?
  let currentVersion, preparedVersion: Int?
  let versions: [Version]
  let comments: [Comment]
  var current: Version? { versions.first { $0.n == currentVersion } }
  func path(_ action: String) -> String { "/api/works/\(id)/" + action }
}
struct StoryPreview: Codable, Hashable {
  struct Shot: Codable, Hashable {
    let visual, caption: String
    let frame, voice: Bool
  }
  let concept: String
  let shots: [Shot]
}

struct Job: Codable, Identifiable, Hashable {
  var preview: StoryPreview? = nil
  let id, kind, status: String
  let workId, projectId, error, resultWorkId: String?
  let videoAction, resumeFrom: String?
  let log: [String]
  var canCancel: Bool { active && (videoAction == "asset" || videoAction == "motion" || videoAction == "motion-shot") }
  var canResume: Bool { status == "failed" && (resumeFrom == "render" || resumeFrom == "review") }
  var active: Bool { ["queued", "running"].contains(status) }
  var label: String {
    if status == "queued" { return "在 Mac 上排队" }
    if videoAction != nil {
      for line in log.reversed() where line.hasPrefix("制作 · ") {
        let step = String(line.dropFirst("制作 · ".count))
        if step.hasPrefix("交给 ") { return "正在设计分镜与画面" }
        if step.contains("正在准备") { return "正在准备旁白和镜头" }
        if step.hasPrefix("正在") || step.hasPrefix("检查") { return step }
      }
      if videoAction == "asset" { return "正在更新作品" }
      if videoAction == "motion-shot" { return "正在重做这一镜" }
      return videoAction == "motion-final" ? "正在制作正式版" : "正在制作草稿"
    }
    if let step = log.last(where: { $0.hasPrefix("正在配音") || $0 == "转写口播" || $0 == "渲染成片" || $0.hasPrefix("交给 ") }) {
      return step
    }
    return [
      "produce": "正在剪辑", "revise": "正在重做", "publish": "正在整理发布包", "topics": "正在整理选题",
      "script": "正在写脚本",
    ][kind] ?? "处理中"
  }
}
struct AgentInfo: Codable, Identifiable, Hashable {
  let id: String
  let models: [String]
  let loggedIn: Bool
}
struct PublishPackage: Codable {
  let title, body, videoUrl, coverUrl: String
  let tags: [String]
  var destination: String?
  var caption: String {
    [
      title, body,
      tags.map { "#" + $0.trimmingCharacters(in: CharacterSet(charactersIn: "#")) }.joined(
        separator: " "),
    ].joined(separator: "\n\n")
  }
}
func clock(_ t: Double) -> String {
  let n = t.isFinite ? max(0, Int(t)) : 0
  return String(format: "%d:%02d", n / 60, n % 60)
}
