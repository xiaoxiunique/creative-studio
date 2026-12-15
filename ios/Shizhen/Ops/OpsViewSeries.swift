import Foundation

/// Each bucket is the cumulative views of public posts published on that day.
struct OpsViewWeek {
    struct Day: Identifiable {
        let id: Int
        let value: Int
    }

    let points: [Day]
    var total: Int { points.reduce(0) { $0 + $1.value } }
    var peak: Day? {
        guard let high = points.map(\.value).max(), high > 0 else { return nil }
        return points.last { $0.value == high }
    }

    init(_ values: [Int]) {
        let week = values.suffix(7)
        points = week.enumerated().compactMap { i, value in
            value < 0 ? nil : Day(id: 7 - week.count + i, value: value)
        }
    }

    static func dates(ending today: Date) -> [String] {
        let calendar = Calendar(identifier: .gregorian)
        return (0..<7).map { index in
            let day = calendar.date(byAdding: .day, value: index - 6, to: today) ?? today
            return String(format: "%02d/%02d", calendar.component(.month, from: day), calendar.component(.day, from: day))
        }
    }

    /// Same rounded scale as the Mac overview, shared across the visible accounts.
    static func ticks(through peak: Int) -> [Int] {
        let raw = max(1, Double(peak) / 4)
        let power = pow(10.0, floor(log10(raw)))
        let factor = [1.0, 2, 2.5, 5].first { $0 * power >= raw } ?? 10
        let step = Int(ceil(factor * power))
        let count = max(1, Int(ceil(Double(peak) / Double(step))))
        return (0...count).map { $0 * step }
    }

    static func number(_ value: Int) -> String {
        guard value.magnitude >= 10_000 else { return value.formatted() }
        let useYi = value.magnitude >= 100_000_000
        let divisor: Double = useYi ? 100_000_000 : 10_000
        let scaled = abs(Double(value)) / divisor
        let precision: Double = scaled >= 1000 ? 1 : scaled >= 100 ? 10 : 100
        let rounded = (Double(value) / (divisor / precision)).rounded() / precision
        if !useYi && abs(rounded) == 10_000 { return value < 0 ? "-1亿" : "1亿" }
        return rounded.formatted(.number.grouping(.never).precision(.fractionLength(0...2))) + (useYi ? "亿" : "万")
    }
}
