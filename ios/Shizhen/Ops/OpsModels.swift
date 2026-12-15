import SwiftUI

/// One platform account a topic posts to.
struct OpsAccount: Codable, Equatable, Hashable, Sendable {
    var platform: String
    var accountId: String
    var nickname: String
}

/// A 运营 plan: an older one (one Xiaohongshu account, one post a day) or a
/// topic (several platform accounts, several posts a day, an auto switch).
struct OpsPlan: Codable, Equatable, Hashable, Sendable {
    var name: String
    var product: String
    var productPath: String
    var accountId: String
    var nickname: String
    var postAt: String
    var template: String
    var direction: String
    /// Topics only; older servers and plans send none.
    var accounts: [OpsAccount]?
    var autoPublish: Bool?
    var positioning: String?
    var voice: String?
    var perDay: Int?
    var slots: OpsSlots?
    var categories: [String]?
    /// `HH:MM`: when its agent plans the next day.
    var planAt: String?
    /// `provider/model` the videos are made on; "" or none: creation's default.
    var model: String?
    /// Days kept scheduled (and made) ahead; 0: the agent plans tomorrow each day.
    var planAhead: Int?
    /// Videos made at once.
    var parallel: Int?
    /// Shortest video in minutes; 0: the topic's default.
    var minMinutes: Int?
    /// Optional time slots for short videos (1-3 min), exempt from `minMinutes`.
    var shortSlots: OpsSlots?
    /// Custom video production method / script style note.
    var method: String?
    var minSamples: Int?
    var explore: Int?
    var diskMinGb: Int?
}

extension OpsPlan {
    /// Use the same legacy single-account fallback as PlanConfig::accounts.
    /// Keep the stored fields intact when displaying older plans.
    var postingAccounts: [OpsAccount] {
        if let accounts, !accounts.isEmpty { return accounts }
        guard !accountId.isEmpty else { return [] }
        let prefix = accountId.split(separator: ":", maxSplits: 1).first.map(String.init) ?? ""
        let platform = accountId.contains(":") && PublishPlatform.all.contains(prefix) ? prefix : "xiaohongshu"
        return [OpsAccount(platform: platform, accountId: accountId, nickname: nickname)]
    }

    /// Whether the item is a short (1–3 minutes): its slot's time that day
    /// is one of `shortSlots`, as amux decides it.
    func isShort(_ item: OpsDay) -> Bool {
        guard let slot = item.slot, slot >= 1, let short = shortSlots,
              let day = OpsCalendar.date(item.date) else { return false }
        let weekend = Calendar.current.isDateInWeekend(day)
        let times = { (s: OpsSlots) in (weekend ? s.weekend : s.weekday).compactMap(Self.minutes).sorted() }
        guard let all = slots.map(times), slot <= all.count else { return false }
        return times(short).contains(all[slot - 1])
    }

    /// "HH:MM" as minutes into the day.
    private static func minutes(_ at: String) -> Int? {
        let parts = at.split(separator: ":").compactMap { Int($0) }
        guard parts.count == 2, (0..<24).contains(parts[0]), (0..<60).contains(parts[1]) else { return nil }
        return parts[0] * 60 + parts[1]
    }
}

/// The times a topic's videos go out, by kind of day.
struct OpsSlots: Codable, Equatable, Hashable, Sendable {
    var weekday: [String]
    var weekend: [String]
}

/// A video's title and text on one platform.
struct OpsCopy: Decodable, Equatable, Hashable, Sendable {
    var title: String
    var desc: String
}

/// How a video went out on one platform.
struct OpsPost: Decodable, Equatable, Hashable, Sendable {
    var due: String?
    var status: OpsDayStatus
    var nickname: String?
    var url: String?
    var error: String?
    var retries: Int?
}

/// One search a day's note should be found by, with the agent's evidence.
struct OpsQuery: Decodable, Equatable, Hashable, Sendable {
    var q: String
    var suggestRank: Int?
    var competition: String
    var inTitle: Bool
    var inDesc: Bool
    var ourRank: Int?

    private enum K: String, CodingKey { case q, suggestRank, competition, inTitle, inDesc, ourRank }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        q = try c.decode(String.self, forKey: .q)
        suggestRank = try c.decodeIfPresent(Int.self, forKey: .suggestRank)
        competition = try c.decodeIfPresent(String.self, forKey: .competition) ?? ""
        inTitle = try c.decodeIfPresent(Bool.self, forKey: .inTitle) ?? false
        inDesc = try c.decodeIfPresent(Bool.self, forKey: .inDesc) ?? false
        ourRank = try c.decodeIfPresent(Int.self, forKey: .ourRank)
    }
}

enum OpsDayStatus: String, Decodable, Sendable {
    case planned, generating, review, confirmed, posting, posted, failed, skipped, unclear
}

/// One video of a plan (an "item" on the server; once one a day, hence the name).
struct OpsDay: Decodable, Equatable, Hashable, Identifiable, Sendable {
    /// `YYYY-MM-DD#n`; the date for older servers.
    var id: String
    var date: String
    var topic: String
    var title: String
    var titleWhy: String
    var desc: String
    var queries: [OpsQuery]
    var project: String?
    var status: OpsDayStatus
    var confirmedVersion: String?
    var noteUrl: String?
    var error: String?
    /// Local `YYYY-MM-DDTHH:MM` it goes out at, now.
    var postAt: String?
    var copy: [String: OpsCopy]
    var posts: [String: OpsPost]
    var latestVersion: String?
    var category: String
    /// What the video is to say, for whoever makes it.
    var brief: String
    /// While it is being redone: the version being replaced.
    var redoFrom: String?
    /// The day's slot (1-based) it was scheduled for.
    var slot: Int?

    /// Its platforms, in name order.
    var platforms: [String] { copy.keys.sorted() }
    var failedPlatforms: [String] { posts.filter { $0.value.status == .failed }.map(\.key).sorted() }
    /// What a confirmation sends as copy: nothing when the user left the
    /// shown title and text as they were (each platform keeps its own),
    /// else the edit for the platform whose copy is shown.
    func confirmCopy(title newTitle: String, desc newDesc: String) -> [String: [String: String]] {
        if newTitle == title && newDesc == desc { return [:] }
        let shown = platforms.first { copy[$0]?.title == title } ?? platforms.first ?? "xiaohongshu"
        return [shown: ["title": newTitle, "desc": newDesc]]
    }

    /// `HH:MM`, or nil.
    var postTime: String? { postAt.flatMap { $0.count >= 16 ? String($0.dropFirst(11).prefix(5)) : nil } }

    private enum K: String, CodingKey {
        case id, date, topic, title, titleWhy, desc, queries, project, status, confirmedVersion, noteUrl, error, postAt, copy, posts, latestVersion
        case category, brief, redoFrom, slot
    }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        date = try c.decode(String.self, forKey: .date)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? date
        topic = try c.decodeIfPresent(String.self, forKey: .topic) ?? ""
        copy = try c.decodeIfPresent([String: OpsCopy].self, forKey: .copy) ?? [:]
        let all = copy
        let first = all.keys.sorted().first.flatMap { all[$0] }
        let shownTitle = try c.decodeIfPresent(String.self, forKey: .title) ?? first?.title ?? ""
        title = shownTitle
        titleWhy = try c.decodeIfPresent(String.self, forKey: .titleWhy) ?? ""
        // The text of the platform whose title is shown.
        let shown = all.values.first { $0.title == shownTitle } ?? first
        desc = try c.decodeIfPresent(String.self, forKey: .desc) ?? shown?.desc ?? ""
        queries = try c.decodeIfPresent([OpsQuery].self, forKey: .queries) ?? []
        project = try c.decodeIfPresent(String.self, forKey: .project)
        status = try c.decode(OpsDayStatus.self, forKey: .status)
        confirmedVersion = try c.decodeIfPresent(String.self, forKey: .confirmedVersion)
        posts = try c.decodeIfPresent([String: OpsPost].self, forKey: .posts) ?? [:]
        let sent = posts
        noteUrl = try c.decodeIfPresent(String.self, forKey: .noteUrl)
            ?? sent.keys.sorted().compactMap { sent[$0]?.url }.first
        error = try c.decodeIfPresent(String.self, forKey: .error)
        postAt = try c.decodeIfPresent(String.self, forKey: .postAt)
        latestVersion = try c.decodeIfPresent(String.self, forKey: .latestVersion)
        category = try c.decodeIfPresent(String.self, forKey: .category) ?? ""
        brief = try c.decodeIfPresent(String.self, forKey: .brief) ?? ""
        redoFrom = try c.decodeIfPresent(String.self, forKey: .redoFrom)
        slot = try c.decodeIfPresent(Int.self, forKey: .slot)
    }
}

struct OpsMessage: Decodable, Equatable, Hashable, Identifiable, Sendable {
    var role: String
    var text: String
    var at: String
    var status: String?
    var id: String { "\(role)-\(at)" }
    var isMine: Bool { role == "user" }
}

/// `GET /api/ops/plans`.
struct OpsPlanSummary: Decodable, Equatable, Identifiable, Sendable {
    var plan: OpsPlan
    var days: [OpsDay]
    var id: String { plan.name }

    private enum K: String, CodingKey { case plan, items, days }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        plan = try c.decode(OpsPlan.self, forKey: .plan)
        days = try c.decodeIfPresent([OpsDay].self, forKey: .items) ?? c.decodeIfPresent([OpsDay].self, forKey: .days) ?? []
    }
}

/// `GET /api/ops/plans/{name}`.
struct OpsPlanDetail: Decodable, Equatable, Sendable {
    var plan: OpsPlan
    var days: [OpsDay]
    var messages: [OpsMessage]
    var agentBusy: Bool
    var generating: Bool
    var autoPublish: Bool
    /// The agent's direction for today.
    var direction: String
    var stats: [String: OpsStats]
    var best: [OpsBest]
    /// Posts that went out but are watched far less than usual.
    var limits: [OpsLimit]

    private struct Direction: Decodable { var text: String? }
    private enum K: String, CodingKey { case plan, items, days, messages, agentBusy, generating, autoPublish, direction, stats, best, limits }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        plan = try c.decode(OpsPlan.self, forKey: .plan)
        days = try c.decodeIfPresent([OpsDay].self, forKey: .items) ?? c.decodeIfPresent([OpsDay].self, forKey: .days) ?? []
        messages = try c.decodeIfPresent([OpsMessage].self, forKey: .messages) ?? []
        agentBusy = try c.decodeIfPresent(Bool.self, forKey: .agentBusy) ?? false
        generating = try c.decodeIfPresent(Bool.self, forKey: .generating) ?? false
        autoPublish = try c.decodeIfPresent(Bool.self, forKey: .autoPublish) ?? false
        direction = try c.decodeIfPresent(Direction.self, forKey: .direction)?.text ?? ""
        stats = try c.decodeIfPresent([String: OpsStats].self, forKey: .stats) ?? [:]
        best = try c.decodeIfPresent([OpsBest].self, forKey: .best) ?? []
        limits = try c.decodeIfPresent([OpsLimit].self, forKey: .limits) ?? []
    }
}

/// One account's last days.
struct OpsStats: Decodable, Equatable, Sendable {
    var loading: Bool?
    var failed: Bool?
    var viewsTotal: Int?
    var followers: Int?
    var followersDelta30d: Int?
    var best: [OpsBest]?
    var views7d: [Int]
    var median30d: Int
    var collectRate7d: Double
}

struct OpsBest: Decodable, Equatable, Sendable {
    var title: String
    var platform: String
    var views: Int
}

struct OpsLimit: Decodable, Equatable, Sendable {
    var itemId: String
    var platform: String
    var title: String
}

/// The 运营 day a creation project is for (`opsDay` on its detail).
struct OpsDayRef: Decodable, Equatable, Sendable {
    var plan: String
    var postAt: String
    var nickname: String
    var day: OpsDay

    private enum K: String, CodingKey { case plan, postAt, nickname }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        plan = try c.decode(String.self, forKey: .plan)
        postAt = try c.decode(String.self, forKey: .postAt)
        nickname = try c.decode(String.self, forKey: .nickname)
        day = try OpsDay(from: decoder)
    }
}

enum OpsCalendar {
    enum Tone { case ok, warn, bad, blue, muted }

    static func label(_ s: OpsDayStatus) -> (String, Tone) {
        switch s {
        case .planned: ("已排期", .muted)
        case .generating: ("生成中", .muted)
        case .review: ("待审核", .warn)
        case .confirmed: ("已确认", .blue)
        case .posting: ("发布中", .blue)
        case .posted: ("已发", .ok)
        case .failed: ("没发成", .bad)
        case .skipped: ("跳过", .muted)
        case .unclear: ("结果不明", .warn)
        }
    }

    static func todayString(_ now: Date = Date()) -> String {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: now)
    }

    /// `yyyy-MM-dd` as a day.
    static func date(_ day: String) -> Date? {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: day)
    }

    static func color(_ tone: Tone) -> Color {
        switch tone {
        case .ok: CreationTheme.accent
        case .warn: .warning
        case .bad: .danger
        case .blue: Color(red: 0.3, green: 0.55, blue: 1)
        case .muted: CreationTheme.secondaryText
        }
    }

    /// `11月2日`.
    static func shortDate(_ date: String) -> String {
        let parts = date.split(separator: "-")
        guard parts.count == 3, let m = Int(parts[1]), let d = Int(parts[2]) else { return date }
        return "\(m)月\(d)日"
    }
}
