import Foundation

/// The progress bar's shown value. The server reports progress in steps; this
/// glides toward each target, keeps creeping slowly while a stage drags on
/// (never past target + 0.08 or 0.97), and never goes backwards.
struct ProgressInterpolator {
    private var origin: Double
    private var originTime: Date
    private var goal: Double

    init(start: Double, at time: Date) {
        origin = start
        originTime = time
        goal = start
    }

    mutating func target(_ progress: Double, at time: Date) {
        origin = value(at: time)
        originTime = time
        goal = max(goal, progress)
    }

    func value(at time: Date) -> Double {
        let dt = max(0, time.timeIntervalSince(originTime))
        let glide = goal - (goal - origin) * exp(-2.5 * dt)
        let cap = max(origin, min(goal + 0.08, 0.97))
        return min(max(glide + 0.004 * dt, origin), cap)
    }
}
