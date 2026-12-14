import SwiftUI
import Foundation

enum ProjectType: String, Codable, CaseIterable {
  case general
  case personalIp = "personal-ip"
  case hotNews = "hot-news"
  case media, ad
  var title: String {
    switch self {
    case .general: "通用创作"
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
    case .note: "随记"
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
  var filename: String?
  let id, capturedAt: String
  let kind: MaterialKind
  let projectId, file, text, clientId: String?
  var stage: String? = nil
  var understanding: String? = nil
  var understandingError: String? = nil

  var duration: Double?

  var attachmentName: String {
    switch kind {
    case .note: return file == nil ? text ?? kind.label : filename ?? "文档"
    case .link: return text ?? kind.label
    case .video, .voice:
      if let duration, duration > 0 { return kind.label + " · " + clock(duration) }
      return kind.label
    default: return kind.label
    }
  }

  var stageLabel: String {
    switch stage {
    case "working": "理解中"
    case "ready": "已理解"
    case "failed": "无法理解"
    default: "待理解"
    }
  }

  var analyzing: Bool { stage == "pending" || stage == "working" }
  var processed: Bool { stage == "ready" }
  var failed: Bool { stage == "failed" }
}
struct MaterialCategoryGroup: Codable, Identifiable, Hashable, Sendable {
  let name: String
  let source: String
  let materialIds: [String]
  var id: String { name + ":" + materialIds.joined(separator: ",") }
}
struct MaterialDayGroup: Codable, Identifiable, Hashable, Sendable {
  let date: String
  let categories: [MaterialCategoryGroup]
  var id: String { date }

  static func displayTitle(for dateKey: String, now: Date = Date(), calendar: Calendar = .current) -> String {
    let parts = dateKey.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3,
      let target = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    else { return dateKey }
    let today = calendar.startOfDay(for: now)
    let day = calendar.startOfDay(for: target)
    let diff = calendar.dateComponents([.day], from: day, to: today).day
    if diff == 0 { return "今天" }
    if diff == 1 { return "昨天" }
    let sameYear = calendar.component(.year, from: target) == calendar.component(.year, from: now)
    return sameYear ? "\(parts[1])月\(parts[2])日" : "\(parts[0])年\(parts[1])月\(parts[2])日"
  }

  static func fallback(from materials: [Material], calendar: Calendar = .current) -> [MaterialDayGroup] {
    let precise = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    let basic = Date.ISO8601FormatStyle()
    func key(for item: Material) -> String {
      guard let date = (try? precise.parse(item.capturedAt)) ?? (try? basic.parse(item.capturedAt)) else {
        return "未知日期"
      }
      let c = calendar.dateComponents([.year, .month, .day], from: date)
      guard let y = c.year, let m = c.month, let d = c.day else { return "未知日期" }
      return String(format: "%04d-%02d-%02d", y, m, d)
    }
    var byDay: [String: [Material]] = [:]
    for item in materials { byDay[key(for: item), default: []].append(item) }
    let sortedDays = byDay.keys.sorted { a, b in
      if a == "未知日期" { return false }
      if b == "未知日期" { return true }
      return a > b
    }
    return sortedDays.map { day in
      var order: [String] = []
      var buckets: [String: [String]] = [:]
      for item in byDay[day] ?? [] {
        let name = item.kind == .note ? "随记" : item.kind.label
        if buckets[name] == nil { order.append(name) }
        buckets[name, default: []].append(item.id)
      }
      let categories = order.map { MaterialCategoryGroup(name: $0, source: "rule", materialIds: buckets[$0] ?? []) }
      return MaterialDayGroup(date: day, categories: categories)
    }
  }
}
struct MaterialGroupsResponse: Codable, Hashable, Sendable {
  let days: [MaterialDayGroup]
  let needsOrganize: Bool
}
struct ConversationSummary: Codable, Identifiable, Equatable, Sendable {
  let id, title, updatedAt: String
  let workId: String?
}

/// 附件原始尺寸：Mac 端在回复里一起给出，图片和视频在下载前就能按原比例占好位置。
struct MediaSize: Codable, Hashable, Sendable {
  let width, height: Int
  let duration: Double?
  var aspect: CGFloat? {
    guard width > 0, height > 0 else { return nil }
    return CGFloat(width) / CGFloat(height)
  }
}

struct ProjectReply: Codable, Identifiable, Hashable, Sendable {
  var conversationId: String?
  var attachmentIds: [String]?
  var media: [String: MediaSize]? = nil
  var status, activity, error: String?
  var revision: Int?
  /// 合并时间线：turn 是作品对话轮次，version 是版本卡，receipt/work 是作品卡。
  var entry, question: String?
  var versionN, seq: Int?
  var pending: Bool { status == "pending" }
  var interrupted: Bool { status == "failed" || status == "stopped" }
  var isTurn: Bool { entry == "turn" }
  var isVersion: Bool { entry == "version" }
  var isWorkCard: Bool { entry == "receipt" || entry == "work" }
  var isSilent: Bool {
    !pending && !interrupted && !isTurn && !isVersion && !isWorkCard
      && text.isEmpty && brief == nil && workId == nil && script == nil
  }
  var userText, batchId, workId, jobId, brief, script, proposalId: String?
  let id, projectId, text, createdAt: String
  let materialIds: [String]?
}
extension Array where Element == ProjectReply {
  mutating func mergeReply(_ incoming: ProjectReply) {
    guard let i = firstIndex(where: { $0.id == incoming.id }) else {
      append(incoming)
      return
    }
    let old = self[i]
    guard (incoming.revision ?? 0) >= (old.revision ?? 0),
      !(old.status == "stopped" && incoming.pending) else { return }
    var next = incoming
    next.media = incoming.media ?? old.media
    self[i] = next
  }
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
  var narration, subtitle, sourceId, speech: String?
  var speechPending: Bool?

  func marked(_ line: String) -> AttributedString {
    var result = AttributedString(line)
    guard let speech, speechPending != true else { return result }
    func clean(_ s: String) -> String { s.lowercased().filter { !$0.isWhitespace && !$0.isPunctuation } }
    guard clean(line) != clean(speech) else { return result }
    let positions = Array(line).enumerated().compactMap { i, c in c.isPunctuation || c.isWhitespace ? nil : i }
    let a = Array(clean(line)), b = Array(clean(speech))
    let prefix = zip(a, b).prefix { $0 == $1 }.count
    let suffix = zip(a.dropFirst(prefix).reversed(), b.dropFirst(prefix).reversed()).prefix { $0 == $1 }.count
    guard a.count == positions.count, prefix + suffix < a.count else {
      result.backgroundColor = .ink
      result.foregroundColor = .onInk
      return result
    }
    let start = result.characters.index(result.startIndex, offsetBy: positions[prefix])
    let end = result.characters.index(result.startIndex, offsetBy: positions[a.count - suffix - 1] + 1)
    result[start..<end].backgroundColor = .ink
    result[start..<end].foregroundColor = .onInk
    return result
  }

  func match(in candidates: [Segment]) -> Segment? {
    let hits = candidates.filter { old in
      guard abs(src.start - old.src.start) <= 0.001, abs(src.end - old.src.end) <= 0.001 else { return false }
      if sourceId != nil || old.sourceId != nil { return sourceId == old.sourceId }
      guard let original else { return false }
      return old.original?.materialId == original.materialId &&
        old.original?.start == original.start && old.original?.end == original.end
    }
    return hits.count == 1 ? hits.first : nil
  }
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
  struct EditNote: Codable, Hashable {
    let at: Double?
    let text: String
  }
  var editNotes: [EditNote]?
  var shotBased: Bool?
  var uncheckedSegmentIds, outsideSegmentIds, outsideBoxSegmentIds: [String]?
  var removedSegments: Int?
  var missingTailSeconds: Double?

  var changeSummary: String {
    guard parent != nil else { return "" }
    var result: [String] = []
    func list(_ name: String, _ ids: [String]?) {
      let numbers = edit.segments.enumerated().compactMap { i, shot in
        ids?.contains(shot.id) == true ? String(i + 1) : nil
      }
      if !numbers.isEmpty { result.append(name + "：第 " + numbers.joined(separator: "、") + " 段") }
    }
    if frameChecked == false && uncheckedSegmentIds == nil { result.append("未完整比对，请回看") }
    else { list("有变化", changedSegmentIds) }
    list("框外变化", outsideBoxSegmentIds)
    list("引用范围外变化", outsideSegmentIds?.filter { outsideBoxSegmentIds?.contains($0) != true })
    list("无法核实", uncheckedSegmentIds)
    if let count = removedSegments, count > 0 { result.append("少了 \(count) 段") }
    if let tail = missingTailSeconds, tail > 0 { result.append("片尾比原片短 \(tail) 秒") }
    return result.joined(separator: " · ")
  }
  var inheritedPublish, frameChecked: Bool?
  var pickedFrom: [Int]?
  var materialIds: [String]?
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
  var createdAt: String?
  let id, text: String
  let versionN: Int
  let atSec: Double
}
struct WorkConversation: Codable, Equatable, Sendable {
  let brief: String?
  let turns: [Turn]

  struct Turn: Codable, Identifiable, Equatable, Sendable {
    var createdAt: String?
    var materialIds: [String]?
    var question: String?
    let seq: Int
    let message, reply: String
    let versionN, shot: Int?
    let at: Double?
    let mentions: [Mention]?
    var id: Int { seq }
  }

  struct Mention: Codable, Equatable, Sendable {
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
  var canPublish: Bool { status == "ok" }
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
  var conversationId: String?
  var materialIds: [String]?
  var createdAt: String?
  var publications: [Publication]? = nil
  let id, projectId, title, script: String
  let topicId, takeFile: String?
  let currentVersion, preparedVersion: Int?
  let versions: [Version]
  let comments: [Comment]
  var current: Version? { versions.first { $0.n == currentVersion } }
  var coverUpdatedAt: Double?
  func path(_ action: String) -> String { "/api/works/\(id)/" + action }
}
struct Job: Codable, Identifiable, Hashable {
  struct Request: Codable, Hashable {
    let message: String
    let materialIds: [String]
    let shot: Int?
  }
  struct Stage: Codable, Hashable {
    let label: String
    let step, total: Int
  }
  var request: Request?
  var batchId: String?
  let id, kind, status: String
  let workId, projectId, error, resultWorkId: String?
  let videoAction, resumeFrom: String?
  var createdAt, finishedAt: String?
  var canInterject: Bool?
  let log: [String]
  var stage: Stage?
  var preview: String?
  var canCancel: Bool { active && videoAction != nil }
  var active: Bool { ["queued", "running"].contains(status) }
  var label: String {
    if status == "queued" { return "排队中" }
    if active, let stage { return stage.label }
    if videoAction == "splice" { return log.last == "正在核对拼接结果" ? "正在核对拼接结果" : "正在拼版" }
    if videoAction == "film" {
      if let line = log.last(where: { $0.hasPrefix("等你回复：") || $0.hasPrefix("你：") }),
        line.hasPrefix("等你回复：") { return line }
      if log.last == "正在检查成片" { return "正在检查成片" }
      if log.last?.hasPrefix("正在整理 ") == true { return "正在整理素材" }
      return "正在剪辑"
    }
    if let step = log.last(where: { $0.hasPrefix("正在配音") || $0 == "转写口播" || $0 == "渲染成片" || $0.hasPrefix("交给 ") }) {
      return step
    }
    return [
      "produce": "正在剪辑", "revise": "正在重做", "publish": "正在整理发布包", "topics": "正在整理选题",
      "script": "正在写脚本",
    ][kind] ?? "处理中"
  }
  /// 被中断、取消或失败时给人看的说明，不显示空白详情。
  var outcome: String? {
    switch status {
    case "failed": return "制作失败 · " + (error ?? "请重试")
    case "interrupted": return "被中断 · 桌面退出打断了制作"
    case "cancelled": return "已取消制作"
    default: return nil
    }
  }
  var finishedLabel: String? {
    guard let finishedAt else { return nil }
    return String(finishedAt.prefix(16)).replacingOccurrences(of: "T", with: " ")
  }
  var previewPath: String? {
    preview.map { "/api/jobs/\(id)/preview?p=" + $0 }
  }
}
struct AgentInfo: Codable, Identifiable, Hashable {
  var available: Bool?
  static func preferred(_ agents: [AgentInfo], current: Maker?) -> Maker {
    let ready = agents.filter { $0.loggedIn && $0.available != false }
    if let current, ready.contains(where: { $0.id == current.agent }) { return current }
    return Maker(agent: ready.first?.id ?? current?.agent ?? agents.first(where: { $0.available != false })?.id ?? "")
  }
  let id: String
  let models: [String]
  let loggedIn: Bool
}
struct PublishPackage: Codable {
  var snapshot, coverRatio: String?
  var versionN: Int?
  var coverAspect: Double {
    switch coverRatio {
    case "16:9": return 16.0 / 9
    case "9:16": return 9.0 / 16
    default: return 0.75
    }
  }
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
  if n >= 3600 { return String(format: "%d:%02d:%02d", n / 3600, n / 60 % 60, n % 60) }
  return String(format: "%d:%02d", n / 60, n % 60)
}
