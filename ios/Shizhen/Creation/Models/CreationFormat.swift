import Foundation

/// Display text for creation mode, WeChat-style where there is a convention.
enum CreationFormat {
    private static func parse(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: iso) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)
    }

    /// 刚刚 / 10:42 / 昨天 / 周一 / 10/20 / 2025/10/20.
    static func relativeTime(_ iso: String, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard let date = parse(iso) else { return "" }
        if now.timeIntervalSince(date) < 60 { return "刚刚" }
        let comps = calendar.dateComponents([.year, .month, .day, .hour, .minute, .weekday], from: date)
        if calendar.isDate(date, inSameDayAs: now) {
            return String(format: "%02d:%02d", comps.hour ?? 0, comps.minute ?? 0)
        }
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: calendar.startOfDay(for: now)).day ?? 0
        if days == 1 { return "昨天" }
        if days < 7 {
            let names = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]
            return names[((comps.weekday ?? 1) - 1) % 7]
        }
        if comps.year == calendar.component(.year, from: now) {
            return "\(comps.month ?? 0)/\(comps.day ?? 0)"
        }
        return "\(comps.year ?? 0)/\(comps.month ?? 0)/\(comps.day ?? 0)"
    }

    static func versionNumber(_ version: String) -> Int? {
        guard version.hasPrefix("v") else { return nil }
        return Int(version.dropFirst())
    }

    static func versionTitle(_ version: String) -> String {
        versionNumber(version).map { "第 \($0) 版" } ?? version
    }

    static func seconds(_ value: Double?) -> String {
        guard let value, value > 0 else { return "" }
        return String(format: "%.1fs", value)
    }

    /// "短了 1.8 秒" / "长了 2.0 秒"; nothing for a change under 0.05 s.
    static func deltaText(_ delta: Double?) -> String? {
        guard let delta, abs(delta) >= 0.05 else { return nil }
        return String(format: delta < 0 ? "短了 %.1f 秒" : "长了 %.1f 秒", abs(delta))
    }

    /// The progress card's countdown: "约 45 秒" / "约 3 分钟" / "快好了".
    static func etaText(etaSeconds: Int?, startedAt: Date, now: Date = Date()) -> String {
        guard let etaSeconds else { return "" }
        let left = Double(etaSeconds) - now.timeIntervalSince(startedAt)
        if left <= 0 { return "快好了" }
        if left < 60 { return "约 \(Int(left.rounded())) 秒" }
        return "约 \(max(1, Int((left / 60).rounded()))) 分钟"
    }

    /// How long a post took, confirm to 已发布: "耗时 47 秒" / "耗时 7 分 44 秒".
    static func took(from start: String?, to end: String?) -> String? {
        guard let start = start.flatMap(parse), let end = end.flatMap(parse), end >= start else { return nil }
        let total = Int(end.timeIntervalSince(start).rounded())
        let (m, s) = (total / 60, total % 60)
        if m == 0 { return "耗时 \(s) 秒" }
        return s == 0 ? "耗时 \(m) 分钟" : "耗时 \(m) 分 \(s) 秒"
    }

    static func date(_ iso: String) -> Date? { parse(iso) }
}
