import Foundation

// The creation API's shapes (amux `/api/creation/*`). Paths are relative to
// the project directory; `CreationClient.mediaURL` turns them into URLs.

enum CreationKind: String, Codable, Sendable {
    case video
    case image
}

enum RunStatus: String, Codable, Sendable {
    case starting, acking, working, done, replied, interrupting, superseded, failed, interrupted

    /// A bp is (or is about to be) working on this turn.
    var isActive: Bool {
        switch self {
        case .starting, .acking, .working, .interrupting: true
        default: false
        }
    }
}

enum QuoteKind: String, Codable, Sendable, CaseIterable {
    case segment, output, image, doc, frame
}

struct CreationQuote: Codable, Equatable, Hashable, Sendable {
    var kind: QuoteKind
    var version: String
    var label: String
    var segment: String? = nil
    var t0: Double? = nil
    var t1: Double? = nil
    var at: Double? = nil
    var file: String? = nil
    /// The frame grab, sent once as a data URL; the server keeps the file.
    var image: String? = nil
    var imagePath: String? = nil
}

struct CreationRun: Codable, Equatable, Identifiable, Sendable {
    enum Kind: String, Codable, Sendable { case create, feedback }

    let id: String
    var kind: Kind
    var text: String
    var quotes: [CreationQuote]
    var mergedFrom: [String]
    var status: RunStatus
    var ack: String
    var stage: String?
    var progress: Double
    var etaSeconds: Int?
    var changes: [String]
    var reply: String
    var version: String?
    var durationDelta: Double?
    var error: String?
    var retryable: Bool
    var startedAt: String
    var endedAt: String?
}

struct CreationLatest: Codable, Equatable, Sendable {
    var version: String
    var created: String
    var duration: Double?
    var cover: String?
    var output: String?
}

struct CreationProject: Codable, Equatable, Identifiable, Sendable {
    var name: String
    var tier: String
    var title: String
    var kind: CreationKind
    var versions: Int
    var latest: CreationLatest?
    var finalVersion: String?
    var run: CreationRun?
    var lastMessage: String?
    var updatedAt: String
    var tags: [String]? = nil
    var published: [String]? = nil
    var model: String? = nil

    var id: String { name }
}

/// A tab over the project list, by the tags 运营 gives the projects it makes
/// (全占说, 儿童英语对话…) — the same tabs as 薯薯's desktop app.
struct CreationTab: Equatable, Identifiable, Sendable {
    /// "" is 全部; `other` is the projects without a tag.
    var id: String
    var label: String
    var count: Int

    static let other = "\u{0}other"

    /// 全部, then each tag by how many projects carry it, then 其他; none
    /// when no project has a tag.
    static func tabs(_ projects: [CreationProject]) -> [CreationTab] {
        var counts: [String: Int] = [:]
        var order: [String] = []
        var untagged = 0
        for p in projects {
            let tags = p.tags ?? []
            if tags.isEmpty { untagged += 1 }
            for t in tags {
                if counts[t] == nil { order.append(t) }
                counts[t, default: 0] += 1
            }
        }
        guard !order.isEmpty else { return [] }
        let tags = order.enumerated()
            .sorted { counts[$0.element]! != counts[$1.element]! ? counts[$0.element]! > counts[$1.element]! : $0.offset < $1.offset }
            .map { CreationTab(id: $0.element, label: $0.element, count: counts[$0.element]!) }
        return [CreationTab(id: "", label: "全部", count: projects.count)] + tags
            + (untagged > 0 ? [CreationTab(id: other, label: "其他", count: untagged)] : [])
    }

    static func shows(_ project: CreationProject, in tab: String) -> Bool {
        if tab.isEmpty { return true }
        if tab == other { return (project.tags ?? []).isEmpty }
        return (project.tags ?? []).contains(tab)
    }
}

struct CreationSegment: Codable, Equatable, Hashable, Sendable, Identifiable {
    var id: String
    var t0: Double
    var dur: Double
    var change: String
    var file: String?
}

struct CreationVersion: Codable, Equatable, Identifiable, Sendable {
    var version: String
    var created: String
    var note: String
    var duration: Double?
    var outputs: [String]
    var images: [String]
    var docs: [String]
    var segments: [CreationSegment]
    var final: Bool
    var draft: Bool? = nil

    var id: String { version }
}

/// `GET /api/creation/projects/{name}`: the summary plus the brief and every
/// version, newest first.
struct CreationProjectDetail: Decodable, Equatable, Sendable {
    var project: CreationProject
    var brief: String
    var versionList: [CreationVersion]
    /// Newest first; an older server sends none.
    var publications: [CreationPublication]
    /// The 运营 day this project is for, if any.
    var opsDay: OpsDayRef?

    private enum CodingKeys: String, CodingKey { case brief, versionList, publications, opsDay }

    init(from decoder: Decoder) throws {
        project = try CreationProject(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        brief = try c.decodeIfPresent(String.self, forKey: .brief) ?? ""
        versionList = try c.decodeIfPresent([CreationVersion].self, forKey: .versionList) ?? []
        publications = try c.decodeIfPresent([CreationPublication].self, forKey: .publications) ?? []
        opsDay = try c.decodeIfPresent(OpsDayRef.self, forKey: .opsDay)
    }

    /// One the socket reported: replaced in place, or new at the top.
    mutating func upsert(_ publication: CreationPublication) {
        if let i = publications.firstIndex(where: { $0.id == publication.id }) {
            publications[i] = publication
        } else {
            publications.insert(publication, at: 0)
        }
    }
}

/// A Xiaohongshu, 视频号, 抖音, 哔哩哔哩 or YouTube account on the Mac's shushu
/// (`/api/creation/publish/accounts`).
struct PublishAccount: Decodable, Identifiable, Equatable, Sendable {
    var platform: String
    var accountId: String
    var nickname: String
    var status: String
    var statusLabel: String
    var selectable: Bool

    var id: String { accountId }

    private enum K: String, CodingKey { case platform, accountId, nickname, status, statusLabel, selectable }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        // Older hubs list only Xiaohongshu, without saying so.
        platform = try c.decodeIfPresent(String.self, forKey: .platform) ?? "xiaohongshu"
        accountId = try c.decode(String.self, forKey: .accountId)
        nickname = try c.decode(String.self, forKey: .nickname)
        status = try c.decode(String.self, forKey: .status)
        statusLabel = try c.decode(String.self, forKey: .statusLabel)
        selectable = try c.decode(Bool.self, forKey: .selectable)
    }
}

/// Where a result can go, by shushu's platform ids.
enum PublishPlatform {
    /// In the order the account picker lists them.
    static let all = ["xiaohongshu", "channels", "douyin", "bilibili", "youtube", "kuaishou", "toutiao", "weibo"]

    // Account history can include platforms that aren't available in the publish picker.
    static let labels = [
        "xiaohongshu": "小红书", "channels": "视频号", "douyin": "抖音", "bilibili": "哔哩哔哩",
        "youtube": "YouTube", "kuaishou": "快手", "toutiao": "今日头条", "weibo": "微博",
        "wechat_mp": "微信公众号", "threads": "Threads", "xiaomifeng": "网易小蜜蜂", "zuiyou": "最右",
    ]

    static func label(_ platform: String) -> String {
        labels[platform] ?? (platform.isEmpty ? "小红书" : platform)
    }
    /// Legacy short labels. PlatformBadge uses the shared vector artwork.
    static func badge(_ platform: String) -> String {
        switch platform {
        case "channels": "视"
        case "douyin": "抖"
        case "bilibili": "B"
        case "youtube": "Y"
        case "kuaishou": "快"
        case "toutiao": "头"
        case "weibo": "微"
        default: "书"
        }
    }
    static func titleName(_ platform: String) -> String { platform == "channels" ? "短标题" : "标题" }
    static func titleRange(_ platform: String) -> ClosedRange<Int> {
        switch platform {
        case "channels": 6...16
        case "douyin": 1...30
        case "bilibili": 1...80
        case "youtube": 1...100
        // 快手 and 微博: the first line of the one text; 今日头条: the video's title.
        case "kuaishou", "toutiao", "weibo": 1...30
        default: 1...20
        }
    }
    static func descMax(_ platform: String) -> Int {
        switch platform {
        case "bilibili": 2000
        case "youtube": 5000
        case "kuaishou": 500
        case "weibo": 2000
        default: 1000
        }
    }
    static func descName(_ platform: String) -> String {
        switch platform {
        case "channels": "描述"
        case "bilibili": "简介"
        case "youtube": "说明"
        case "kuaishou": "描述"
        case "toutiao": "简介（不发出去）"
        default: "正文"
        }
    }
    /// 哔哩哔哩 keeps tags apart from the text: 1–10, each up to 20 字, no commas.
    /// YouTube too: any number (none is fine), 500 in all counted its way.
    static func takesTags(_ platform: String) -> Bool { platform == "bilibili" || platform == "youtube" }
    static let tagRange = 1...10
    static let tagMax = 20
    /// Tags as typed (spaces, commas or `#` between them), tidied the way amux does.
    static func tags(from text: String) -> [String] {
        var out: [String] = []
        for t in text.split(whereSeparator: { $0.isWhitespace || $0 == "," || $0 == "，" || $0 == "#" || $0 == "、" })
        where !out.contains(String(t)) {
            out.append(String(t))
        }
        return out
    }
    static func tagsOK(_ tags: [String]) -> Bool {
        tagRange.contains(tags.count) && tags.allSatisfy { $0.count <= tagMax }
    }
    /// YouTube tags may hold spaces, so only commas (or `、`, new lines) part them.
    static func tags(from text: String, for platform: String) -> [String] {
        guard platform == "youtube" else { return tags(from: text) }
        var out: [String] = []
        for part in text.split(whereSeparator: { $0 == "," || $0 == "，" || $0 == "、" || $0.isNewline }) {
            let t = part.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "#"))
                .trimmingCharacters(in: .whitespaces)
            if !t.isEmpty && !out.contains(t) { out.append(t) }
        }
        return out
    }
    /// How the tags field shows them: YouTube's joined by commas, since a tag may hold a space.
    static func tagsText(_ tags: [String], for platform: String) -> String {
        tags.joined(separator: platform == "youtube" ? ", " : " ")
    }
    static func tagsOK(_ tags: [String], for platform: String) -> Bool {
        guard platform == "youtube" else { return tagsOK(tags) }
        return youtubeTagsLength(tags) <= youtubeTagsMax && tags.allSatisfy { !$0.contains(where: { "<>".contains($0) }) }
    }
    static let youtubeTagsMax = 500
    /// YouTube's count: each tag's characters, two more for one with a space (it gets
    /// quoted), and a comma between tags.
    static func youtubeTagsLength(_ tags: [String]) -> Int {
        tags.reduce(0) { $0 + $1.count + ($1.contains(where: \.isWhitespace) ? 2 : 0) } + max(tags.count - 1, 0)
    }
    /// YouTube refuses `<` and `>` in the title and the description.
    static func textOK(_ platform: String, title: String, desc: String) -> Bool {
        platform != "youtube" || !(title + desc).contains(where: { $0 == "<" || $0 == ">" })
    }
    /// Who sees it once it is out: every post now goes out public (the server says so in
    /// `audience`). Older records have none: then 视频号 was public and the others went
    /// 仅自己可见 unless a 运营 plan posted them.
    static func audience(_ p: CreationPublication) -> String {
        if let audience = p.audience { return audience == "public" ? "公开" : "仅自己可见" }
        return p.platform == "channels" || p.public == true ? "公开" : "仅自己可见"
    }
}

/// A version on its way to (or on) Xiaohongshu, 视频号, 抖音, 哔哩哔哩 or YouTube. The server drives it: a
/// draft is written, the user confirms, bp posts, amux looks it up.
struct CreationPublication: Codable, Identifiable, Equatable, Sendable {
    enum Status: String, Codable, Sendable {
        case drafting, drafted, publishing, published, failed, unknown
        case draftFailed = "draftfailed"

        var isActive: Bool { self == .drafting || self == .publishing }
    }

    var id: String
    var version: String
    var platform: String
    var accountId: String
    var nickname: String
    var status: Status
    var title: String
    var desc: String
    /// 哔哩哔哩's and YouTube's tags; other platforms (and older servers) send none.
    var tags: [String]?
    var noteId: String?
    var url: String?
    var error: String?
    var createdAt: String
    var publishStartedAt: String?
    var publishedAt: String?
    /// The conversation so far; older servers send none.
    var entries: [PublicationEntry]?
    /// Stop was pressed and the server is still winding the draft or post down; older servers send none.
    var stopping: Bool?
    /// What a post is doing, while it runs.
    var stage: String?
    /// A 运营 plan's scheduled public post, not a draft to revise here.
    var `public`: Bool?
    /// "public" for publications made since every post went out public; older ones have none.
    var audience: String?

    var turns: [PublicationEntry] { entries ?? [] }
}

/// One turn of a publication in the chat: what the user asked, or a draft.
struct PublicationEntry: Codable, Equatable, Sendable {
    var kind: String
    var text: String
    var title: String
    var desc: String
    var tags: [String]?
    var at: String

    var isDraft: Bool { kind == "draft" }
}

/// 「发到小红书」「发到视频号」「发到抖音」「发到B站」「发到YouTube」 said or typed in a chat starts a publication.
enum PublishIntent {
    static func matches(_ text: String) -> Bool { platform(in: text) != nil }

    /// The platform the text asks to post to.
    static func platform(in text: String) -> String? {
        let ask = "(发|发布|投)(到|去|个)?\\s*"
        if text.range(of: ask + "视频号", options: .regularExpression) != nil { return "channels" }
        if text.range(of: ask + "抖音", options: .regularExpression) != nil { return "douyin" }
        if text.range(of: ask + "([Bb]\\s*站|哔哩哔哩|[Bb]ilibili)", options: .regularExpression) != nil { return "bilibili" }
        if text.range(of: ask + "(youtube|油管)", options: [.regularExpression, .caseInsensitive]) != nil { return "youtube" }
        if text.range(of: ask + "快手", options: .regularExpression) != nil { return "kuaishou" }
        if text.range(of: ask + "(今日)?头条", options: .regularExpression) != nil { return "toutiao" }
        if text.range(of: ask + "微博", options: .regularExpression) != nil { return "weibo" }
        if text.range(of: ask + "小红书", options: .regularExpression) != nil { return "xiaohongshu" }
        return nil
    }
}

/// One frame from `/api/creation/ws`.
enum CreationEvent: Decodable, Equatable, Sendable {
    case hello([CreationProject])
    case run(project: String, run: CreationRun)
    case ack(project: String, runId: String, delta: String)
    case publication(project: String, publication: CreationPublication)
    case unknown

    private enum CodingKeys: String, CodingKey { case type, projects, project, run, runId, delta, publication }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decodeIfPresent(String.self, forKey: .type) {
        case "hello":
            self = .hello(try c.decode([CreationProject].self, forKey: .projects))
        case "run":
            self = .run(project: try c.decode(String.self, forKey: .project), run: try c.decode(CreationRun.self, forKey: .run))
        case "ack":
            self = .ack(
                project: try c.decode(String.self, forKey: .project),
                runId: try c.decode(String.self, forKey: .runId),
                delta: try c.decode(String.self, forKey: .delta)
            )
        case "publication":
            self = .publication(
                project: try c.decode(String.self, forKey: .project),
                publication: try c.decode(CreationPublication.self, forKey: .publication)
            )
        default:
            self = .unknown
        }
    }
}

/// A look picked from the video repo for a new project (`/api/creation/styles`).
struct CreationStyle: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
    var summary: String
    /// The project whose look it is; `cover` / `output` are paths in it.
    var project: String
    var cover: String?
    var output: String?
}

/// A voice the video repo offers (`/api/creation/voices`); the first is the
/// default.
struct CreationVoice: Codable, Equatable, Identifiable, Sendable {
    var id: String
    var title: String
    var summary: String

    /// For a Mac whose hub predates the list: edge-tts needs no key.
    static let fallback = [
        CreationVoice(id: "xiaoxiao", title: "晓晓（女）", summary: "edge-tts"),
        CreationVoice(id: "yunxi", title: "云希（男）", summary: "edge-tts"),
        CreationVoice(id: "none", title: "不要配音", summary: ""),
    ]

    init(id: String, title: String, summary: String) {
        self.id = id
        self.title = title
        self.summary = summary
    }

    private enum K: String, CodingKey { case id, title, summary }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        summary = try c.decodeIfPresent(String.self, forKey: .summary) ?? ""
    }
}

/// What gets settled before saying what to make: style, ratio, voice. The
/// server writes it into the brief as rules.
struct CreationSpec: Equatable, Sendable {
    /// `nil` is free rein: copy no existing project's look.
    var style: String?
    var ratio = "3:4"
    /// Empty is the server's default (the first voice it lists).
    var voice = ""

    static let ratios: [(id: String, title: String)] = [("3:4", "3:4"), ("9:16", "9:16"), ("16:9", "16:9")]

    /// `current` if the repo still offers it, else its default.
    static func voice(_ current: String, in voices: [CreationVoice]) -> String {
        voices.contains { $0.id == current } ? current : voices.first?.id ?? current
    }

    var json: [String: String] { ["style": style ?? "free", "ratio": ratio, "voice": voice] }
}
