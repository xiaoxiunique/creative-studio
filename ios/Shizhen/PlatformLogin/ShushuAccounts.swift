import Foundation

/// An account in the Mac's 薯薯, as its `list_accounts` tool gives it.
struct ShushuAccount: Decodable, Identifiable, Equatable, Sendable {
    var accountId: String
    var platform: String
    var nickname: String
    var handle: String?
    /// ok / expired / verify / banned / error / unchecked.
    var status: String
    var statusLabel: String?
    var lastCheckedAt: String?
    var lastCheckDetail: String?
    var metrics: [String: Double]
    /// nil: the platform cannot renew its login by itself.
    var autoRenew: Bool?
    /// The WeChat (its nickname) that renews this account when the Mac has several open.
    var loginWechat: String?

    var id: String { accountId }
    var label: String { statusLabel ?? status }
    var followers: Int { Int(metrics["followers"] ?? 0) }
    var posts: Int { Int(metrics["posts"] ?? 0) }
    /// 视频号, 快手, 微博, 头条… renew through the Mac's WeChat; 抖音 by SMS code.
    var renewsWithWechat: Bool { autoRenew != nil && platform != "douyin" }
    /// Logged in from the phone with a WeChat QR code the Mac shows.
    var logsInByQRCode: Bool { ShushuAccount.qrPlatforms.contains(platform) }

    static let qrPlatforms: Set<String> = ["channels"]

    private enum K: String, CodingKey {
        case accountId, platform, nickname, handle, status, statusLabel, lastCheckedAt, lastCheckDetail, metrics, autoRenew, loginWechat
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        accountId = try c.decode(String.self, forKey: .accountId)
        platform = try c.decode(String.self, forKey: .platform)
        nickname = try c.decode(String.self, forKey: .nickname)
        handle = try c.decodeIfPresent(String.self, forKey: .handle)
        status = try c.decode(String.self, forKey: .status)
        statusLabel = try c.decodeIfPresent(String.self, forKey: .statusLabel)
        lastCheckedAt = try c.decodeIfPresent(String.self, forKey: .lastCheckedAt)
        lastCheckDetail = try c.decodeIfPresent(String.self, forKey: .lastCheckDetail)
        metrics = (try? c.decodeIfPresent([String: Double].self, forKey: .metrics)) ?? [:]
        autoRenew = try c.decodeIfPresent(Bool.self, forKey: .autoRenew)
        loginWechat = try c.decodeIfPresent(String.self, forKey: .loginWechat)
    }
}

/// A login the phone drives on the Mac (`login_start` / `login_status`).
struct RemoteLogin: Decodable, Equatable, Sendable {
    enum Scan: String, Decodable, Sendable {
        case waiting, scanned, cancelled, expired
        /// The QR code no longer works: a new one is needed.
        var isStale: Bool { self == .cancelled || self == .expired }
    }

    enum Step: Equatable {
        case waiting(qr: URL?, scan: Scan, quick: Bool, message: String?)
        case saving
        case done(String)
        case failed(String)
    }

    var open: Bool
    var phase: String?
    var message: String?
    var qr: String?
    var scan: Scan?
    var quick: Bool
    var accountId: String?
    var account: ShushuAccount?

    var step: Step {
        if let accountId { return .done(account?.nickname ?? accountId) }
        if !open { return .failed("电脑上的登录页已经关了（超过 10 分钟没登上，或在电脑上被关掉）") }
        if phase == "failed" { return .failed(message ?? "登录失败") }
        if phase == "saving" { return .saving }
        return .waiting(qr: qr.flatMap(URL.init(string:)), scan: scan ?? .waiting, quick: quick, message: message)
    }

    private enum K: String, CodingKey { case open, phase, message, qr, scan, quick, accountId, account }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        open = try c.decodeIfPresent(Bool.self, forKey: .open) ?? false
        phase = try c.decodeIfPresent(String.self, forKey: .phase)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        qr = try c.decodeIfPresent(String.self, forKey: .qr)
        scan = try? c.decodeIfPresent(Scan.self, forKey: .scan)
        quick = try c.decodeIfPresent(Bool.self, forKey: .quick) ?? false
        accountId = try c.decodeIfPresent(String.self, forKey: .accountId)
        account = try? c.decodeIfPresent(ShushuAccount.self, forKey: .account)
    }
}

/// `GET /api/ops/comments`: each account's comments nobody has answered.
struct OpsCommentCounts: Decodable, Equatable, Sendable {
    struct Entry: Decodable, Equatable, Sendable {
        var unreplied: Int
        /// The topic whose agent answers them; nil: none does.
        var plan: String?
        /// The agent is busy or replies are going out.
        var busy: Bool
    }

    var accounts: [String: Entry]
    var errors: [String]
    /// A new count is being made in the background (about half a minute).
    var counting: Bool

    /// There is a count to show: one from before, or the last finished one.
    var known: Bool { !accounts.isEmpty || !counting }
}

/// `GET /api/ops/plans/{name}/posts`: each platform account's newest post list.
struct OpsAccountPosts: Decodable, Sendable {
    struct Platform: Decodable, Sendable {
        var day: String?
        var posts: [OpsAccountPost]
    }

    var platforms: [String: Platform]
}

struct OpsAccountPost: Decodable, Identifiable, Sendable {
    var id: String
    var title: String
    var published: Date?
    var visibility: String?
    var metrics: [String: Double]
    var category: String?

    var views: Int { Int(metrics["views"] ?? 0) }
    var likes: Int { Int(metrics["likes"] ?? 0) }
    /// 视频号 calls them favorites.
    var collects: Int { Int(metrics["collects"] ?? metrics["favorites"] ?? 0) }
    var isPublic: Bool { visibility.map { $0 == "public" } ?? true }

    private enum K: String, CodingKey { case id, title, publishedAt, visibility, metrics, category }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        // Milliseconds or an ISO date, depending on the platform.
        if let ms = try? c.decodeIfPresent(Double.self, forKey: .publishedAt) {
            published = Date(timeIntervalSince1970: ms / 1000)
        } else if let iso = try? c.decodeIfPresent(String.self, forKey: .publishedAt) {
            let f = ISO8601DateFormatter()
            f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            published = f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        } else {
            published = nil
        }
        visibility = try c.decodeIfPresent(String.self, forKey: .visibility)
        metrics = (try? c.decodeIfPresent([String: Double].self, forKey: .metrics)) ?? [:]
        category = try c.decodeIfPresent(String.self, forKey: .category)
    }
}

/// A model a topic's videos can be made on (`GET /api/creation/models`; id "" is the default).
struct CreationModelOption: Decodable, Identifiable, Hashable, Sendable {
    var id: String
    var label: String
}

struct CreationModelsBody: Decodable { var models: [CreationModelOption] }

/// A WeChat open on the Mac, by the port its quick login listens on.
struct OpenWechat: Decodable, Hashable, Sendable {
    var port: Int
    var wechat: String
}

/// Daily account metrics returned by 薯薯 `get_account`.
struct ShushuAccountDetail: Decodable, Equatable, Sendable {
    var accountId: String?
    var nickname: String?
    var metrics: [String: Double]
    /// Date (`YYYY-MM-DD`) → metric name → value.
    var metricHistory: [String: [String: Double]]

    var sortedDays: [(day: String, metrics: [String: Double])] {
        metricHistory.keys.sorted(by: >).map { ($0, metricHistory[$0] ?? [:]) }
    }

    private enum K: String, CodingKey { case accountId, nickname, metrics, metricHistory }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: K.self)
        accountId = try c.decodeIfPresent(String.self, forKey: .accountId)
        nickname = try c.decodeIfPresent(String.self, forKey: .nickname)
        metrics = (try? c.decodeIfPresent([String: Double].self, forKey: .metrics)) ?? [:]
        metricHistory = (try? c.decodeIfPresent([String: [String: Double]].self, forKey: .metricHistory)) ?? [:]
    }
}

extension PlatformLoginClient {
    private struct WechatsReply: Decodable { let wechats: [OpenWechat] }

    /// One of the 薯薯 tools amux lets the phone call.
    private func shushu(_ tool: String, _ args: [String: Any] = [:]) async throws -> Data {
        try await send("POST", "/api/creation/shushu/\(tool)", body: args)
    }

    /// Every account in 薯薯. amux sends a call without a platform to one
    /// platform's endpoint, so each platform is asked on its own; one that
    /// fails leaves the others listed.
    func shushuAccounts() async throws -> [ShushuAccount] {
        var lists: [String: Result<[ShushuAccount], Error>] = [:]
        await withTaskGroup(of: (String, Result<[ShushuAccount], Error>).self) { group in
            for p in PublishPlatform.all {
                group.addTask {
                    do {
                        return (p, .success(try JSONDecoder().decode([ShushuAccount].self, from: await shushu("list_accounts", ["platform": p]))))
                    } catch {
                        return (p, .failure(error))
                    }
                }
            }
            for await (p, r) in group { lists[p] = r }
        }
        let found = PublishPlatform.all.flatMap { (try? lists[$0]?.get()) ?? [] }
        if found.isEmpty, let failure = lists.values.compactMap({ r -> Error? in if case .failure(let e) = r { e } else { nil } }).first {
            throw failure
        }
        return found
    }

    /// Checks the login now (薯薯 opens the platform; takes a while).
    func checkSession(_ account: ShushuAccount) async throws -> ShushuAccount? {
        try JSONDecoder().decode([ShushuAccount].self, from: await shushu("check_session", ["platform": account.platform, "accountId": account.accountId])).first
    }

    /// Reads an account's stored daily metric history (`get_account`).
    func accountDetail(_ account: ShushuAccount) async throws -> ShushuAccountDetail {
        try JSONDecoder().decode(
            ShushuAccountDetail.self,
            from: await shushu("get_account", ["platform": account.platform, "accountId": account.accountId])
        )
    }

    func setAutoRenew(_ account: ShushuAccount, on: Bool) async throws -> ShushuAccount {
        try JSONDecoder().decode(ShushuAccount.self, from: await shushu("set_auto_renew", ["platform": account.platform, "accountId": account.accountId, "on": on]))
    }

    func openWechats() async throws -> [OpenWechat] {
        try JSONDecoder().decode(WechatsReply.self, from: await shushu("list_wechats")).wechats
    }

    /// "" clears it: renews with whichever WeChat is open.
    func setLoginWechat(_ account: ShushuAccount, wechat: String) async throws {
        _ = try await shushu("set_login_wechat", ["platform": account.platform, "accountId": account.accountId, "wechat": wechat])
    }

    /// Opens the platform's login page on the Mac (hidden) for a new account or `account` again.
    func loginStart(platform: String, account: ShushuAccount?) async throws -> RemoteLogin {
        var args: [String: Any] = ["platform": platform]
        if let account { args["accountId"] = account.accountId }
        return try JSONDecoder().decode(RemoteLogin.self, from: await shushu("login_start", args))
    }

    func loginStatus() async throws -> RemoteLogin {
        try JSONDecoder().decode(RemoteLogin.self, from: await shushu("login_status"))
    }

    /// A new QR code once the last expired or was cancelled.
    func loginRefresh() async throws -> RemoteLogin {
        try JSONDecoder().decode(RemoteLogin.self, from: await shushu("login_refresh"))
    }

    /// The Mac's own WeChat authorizes the login.
    func loginQuick() async throws {
        _ = try await shushu("login_quick")
    }

    func loginCancel() async throws {
        _ = try await shushu("login_cancel")
    }

    func commentCounts() async throws -> OpsCommentCounts {
        try JSONDecoder().decode(OpsCommentCounts.self, from: await send("GET", "/api/ops/comments", body: nil))
    }

    /// The topic's agent answers its comments now, in the background.
    func replyComments(plan: String) async throws {
        let name = plan.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? plan
        _ = try await send("POST", "/api/ops/plans/\(name)/comments/reply", body: [:])
    }
}
