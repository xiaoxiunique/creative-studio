import Foundation

/// One message in the 运营助手 conversation.
struct OpsAssistantMessage: Decodable, Equatable, Sendable {
    var role: String
    var text: String
    var at: String
    /// Agent messages: "working", "done" or "failed".
    var status: String?
    /// Who answered: "claude" or "codex".
    var agent: String?

    var isMine: Bool { role == "user" }
    var isWorking: Bool { status == "working" }
    var failed: Bool { status == "failed" }

    private enum K: String, CodingKey { case role, text, at, status, agent }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        role = try c.decode(String.self, forKey: .role)
        text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        at = try c.decodeIfPresent(String.self, forKey: .at) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status)
        agent = try c.decodeIfPresent(String.self, forKey: .agent)
    }
}

/// `GET /api/ops/assistant`: the global 运营助手, which sees every topic.
struct OpsAssistant: Decodable, Equatable, Sendable {
    var agent: String
    var busy: Bool
    var progress: String?
    var messages: [OpsAssistantMessage]

    private enum K: String, CodingKey { case agent, busy, progress, messages }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        agent = try c.decodeIfPresent(String.self, forKey: .agent) ?? "claude"
        busy = try c.decodeIfPresent(Bool.self, forKey: .busy) ?? false
        progress = try c.decodeIfPresent(String.self, forKey: .progress)
        messages = try c.decodeIfPresent([OpsAssistantMessage].self, forKey: .messages) ?? []
    }
}

/// What the assistant page shows, kept out of the view so it can be tested.
enum OpsAssistantChat {
    static let agents = ["claude", "codex"]

    /// Tapping one fills the composer.
    static let suggestions = [
        "这周各选题情况怎么样",
        "哪些视频在等我确认",
        "最近哪条视频数据最好",
        "帮我新建一个选题",
    ]

    static func agentName(_ agent: String?) -> String? {
        switch agent {
        case "claude": "Claude"
        case "codex": "Codex"
        default: nil
        }
    }

    /// Over an agent message: "Claude · 10:42".
    static func caption(_ message: OpsAssistantMessage, now: Date = Date()) -> String {
        let time = CreationFormat.relativeTime(message.at, now: now)
        return [agentName(message.agent) ?? "运营助手", time].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// While it works: what it says it is doing, else 在想….
    static func waiting(_ progress: String?) -> String {
        let p = progress?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return p.isEmpty ? "在想…" : p
    }

    /// Seconds between refreshes: fast while it works.
    static func pollSeconds(busy: Bool) -> Int { busy ? 2 : 15 }
}
