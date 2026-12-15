import Foundation

/// The 运营 page's logic: what step an item is at, what it needs from the
/// user, which day and tab it shows under. Same rules as the desktop board.
enum OpsBoard {
    enum Action { case confirm, retry, redo, none }

    static func statusLabel(_ d: OpsDay, auto: Bool) -> String {
        switch d.status {
        case .planned: d.redoFrom != nil ? "重做排队中" : "已排期"
        case .generating: "做视频中"
        case .review: auto ? "将自动发布" : "等你确认"
        case .confirmed: "已确认"
        case .posting: "发布中"
        case .posted: "已发"
        case .failed: canRedo(d) ? "没做出来" : "没发成"
        case .unclear: "结果不明"
        case .skipped: "没发"
        }
    }

    static func tone(_ d: OpsDay, auto: Bool) -> OpsCalendar.Tone {
        switch d.status {
        case .posted: .ok
        case .review: auto ? .muted : .warn
        case .confirmed, .generating, .posting: .blue
        case .failed, .unclear: .bad
        case .planned, .skipped: .muted
        }
    }

    /// Platforms that can be sent again: failed ones, and ones whose post may
    /// or may not have gone out (amux looks on the platform first).
    static func retryable(_ d: OpsDay) -> [String] {
        d.posts.filter { $0.value.status == .failed || $0.value.status == .unclear }.map(\.key).sorted()
    }

    static func nextAction(_ d: OpsDay, auto: Bool) -> Action {
        if d.status == .review && !auto { return .confirm }
        if (d.status == .failed || d.status == .unclear) && !retryable(d).isEmpty { return .retry }
        // A failed remake may still have planned slots from the earlier confirmation.
        if d.status == .failed && canRedo(d) { return .redo }
        return .none
    }

    /// The video can be made again until any platform has gone out (as amux's `redo_item`).
    static func canRedo(_ d: OpsDay) -> Bool {
        [.failed, .review, .confirmed].contains(d.status) && d.posts.values.allSatisfy { $0.status == .planned }
    }

    /// A new subject only for tomorrow on and before the video is started.
    static func canSwap(_ d: OpsDay, today: String) -> Bool {
        d.status == .planned && d.project == nil && d.date > today
    }

    /// The day it goes out now (an item moved to a later day goes with it).
    static func dayOf(_ d: OpsDay) -> String {
        if let at = d.postAt, at.count >= 10 { return String(at.prefix(10)) }
        return d.date
    }

    static func itemsOn(_ days: [OpsDay], date: String) -> [OpsDay] {
        days.filter { dayOf($0) == date }.sorted { ($0.postAt ?? "") < ($1.postAt ?? "") }
    }

    /// From `from` on, one group a day, each by time.
    static func schedule(_ days: [OpsDay], from: String) -> [(date: String, items: [OpsDay])] {
        let dates = Set(days.map(dayOf).filter { $0 >= from }).sorted()
        return dates.map { ($0, itemsOn(days, date: $0)) }
    }

    /// How many need the user (confirm, send again, make again).
    static func needsYou(_ days: [OpsDay], auto: Bool) -> Int {
        days.filter { nextAction($0, auto: auto) != .none }.count
    }

    /// Items with at least one platform out, newest first.
    static func posted(_ days: [OpsDay]) -> [OpsDay] {
        days.filter { $0.status == .posted || $0.posts.values.contains { $0.status == .posted } }
            .sorted { (dayOf($0), $0.postTime ?? "") > (dayOf($1), $1.postTime ?? "") }
    }

    static func versionLine(_ d: OpsDay) -> String {
        let latest = d.latestVersion
        if let c = d.confirmedVersion {
            guard let latest, latest != c else { return "确认的是\(CreationFormat.versionTitle(c))" }
            return "确认的是\(CreationFormat.versionTitle(c))（最新是\(CreationFormat.versionTitle(latest))）"
        }
        return latest.map { "最新是\(CreationFormat.versionTitle($0))" } ?? ""
    }

    /// The copy to edit: one per platform the topic posts to now (confirming
    /// posts there) plus any already going out; a new platform starts empty.
    static func copyForm(_ d: OpsDay, accounts: [OpsAccount]) -> [String: OpsCopy] {
        let platforms = Set(accounts.map(\.platform)).union(d.posts.keys)
        return Dictionary(uniqueKeysWithValues: platforms.map { ($0, d.copy[$0] ?? OpsCopy(title: "", desc: "")) })
    }

    /// Platforms whose title is too short or too long for them.
    static func badTitles(_ copy: [String: OpsCopy]) -> [String] {
        copy.filter { !PublishPlatform.titleRange($0.key).contains($0.value.title.trimmingCharacters(in: .whitespacesAndNewlines).count) }
            .map(\.key).sorted()
    }

    static func copyJSON(_ copy: [String: OpsCopy]) -> [String: [String: String]] {
        copy.mapValues { ["title": $0.title, "desc": $0.desc] }
    }
}

/// A topic's settings as the form edits them; also a new topic's.
struct OpsTopicForm: Equatable {
    var name = ""
    var product = ""
    var positioning = ""
    var template = ""
    var voice = ""
    var perDay = "4"
    var weekday = "12:00、17:30、20:00、21:45"
    var weekend = "10:30、15:00、20:00、22:00"
    var shortWeekday = ""
    var shortWeekend = ""
    var categories = ""
    var planAt = "18:00"
    var model = ""
    var method = ""
    var planAhead = ""
    var parallel = ""
    var minMinutes = ""
    var minSamples = ""
    var explore = ""
    var diskMinGb = ""
    /// Platform → account id; empty is 不发.
    var accounts: [String: String] = [:]

    init() {}

    init(plan: OpsPlan) {
        name = plan.name
        product = plan.product
        positioning = plan.positioning ?? ""
        template = plan.template
        voice = plan.voice ?? ""
        perDay = plan.perDay.map { $0 > 0 ? String($0) : "" } ?? ""
        weekday = plan.slots?.weekday.joined(separator: "、") ?? ""
        weekend = plan.slots?.weekend.joined(separator: "、") ?? ""
        shortWeekday = plan.shortSlots?.weekday.joined(separator: "、") ?? ""
        shortWeekend = plan.shortSlots?.weekend.joined(separator: "、") ?? ""
        categories = (plan.categories ?? []).joined(separator: "、")
        planAt = plan.planAt ?? "18:00"
        model = plan.model ?? ""
        method = plan.method ?? ""
        let number = { (n: Int?) in n.map { $0 > 0 ? String($0) : "" } ?? "" }
        planAhead = number(plan.planAhead)
        parallel = number(plan.parallel)
        minMinutes = number(plan.minMinutes)
        minSamples = number(plan.minSamples)
        explore = number(plan.explore)
        diskMinGb = number(plan.diskMinGb)
        accounts = Dictionary((plan.accounts ?? []).map { ($0.platform, $0.accountId) }, uniquingKeysWith: { a, _ in a })
    }

    /// 顿号, commas and spaces all separate.
    static func list(_ s: String) -> [String] {
        s.split { "、,，".contains($0) || $0.isWhitespace }.map(String.init)
    }

    func missing(new: Bool) -> [String] {
        var out: [String] = []
        if product.trimmingCharacters(in: .whitespaces).isEmpty { out.append("选题名") }
        if new && name.range(of: #"^[a-z0-9-]{1,40}$"#, options: .regularExpression) == nil { out.append("英文短名") }
        if !accounts.values.contains(where: { !$0.isEmpty }) { out.append("至少一个账号") }
        if template.trimmingCharacters(in: .whitespaces).isEmpty { out.append("照着做的项目") }
        return out
    }

    /// The topic fields this form owns, for the server; everything else
    /// (the auto switch, the product path, …) is kept as the server has it.
    func fields(known: [PublishAccount], current: [OpsAccount]) -> [String: Any] {
        let trim = { (s: String) in s.trimmingCharacters(in: .whitespacesAndNewlines) }
        let chosen = accounts.filter { !$0.value.isEmpty }.sorted { $0.key < $1.key }
        let nickname = { (id: String) in
            known.first { $0.accountId == id }?.nickname ?? current.first { $0.accountId == id }?.nickname ?? ""
        }
        return [
            "product": trim(product), "positioning": trim(positioning), "template": trim(template), "voice": trim(voice),
            "perDay": Int(trim(perDay)) ?? 0,
            "slots": ["weekday": Self.list(weekday), "weekend": Self.list(weekend)],
            "shortSlots": ["weekday": Self.list(shortWeekday), "weekend": Self.list(shortWeekend)],
            "categories": Self.list(categories), "planAt": trim(planAt),
            "model": trim(model), "method": trim(method), "planAhead": Int(trim(planAhead)) ?? 0,
            "parallel": Int(trim(parallel)) ?? 0, "minMinutes": Int(trim(minMinutes)) ?? 0,
            "accounts": chosen.map { ["platform": $0.key, "accountId": $0.value, "nickname": nickname($0.value)] },
        ].merging(
            // Blank: left out, so amux keeps its own value (its defaults are not 0).
            [("minSamples", minSamples), ("explore", explore), ("diskMinGb", diskMinGb)]
                .compactMap { key, value in Int(trim(value)).map { (key, $0 as Any) } },
            uniquingKeysWith: { a, _ in a }
        )
    }
}
