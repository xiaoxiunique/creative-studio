import Foundation

/// One plan's slot. Two plans routinely have the very same date and slot number.
struct OpsWork: Identifiable, Equatable, Sendable {
    struct ID: Hashable, Sendable {
        let plan: String
        let item: String
    }

    let plan: OpsPlan
    let item: OpsDay
    var id: ID { ID(plan: plan.name, item: item.id) }
    var auto: Bool { plan.autoPublish == true }
    var action: OpsBoard.Action { OpsBoard.nextAction(item, auto: auto) }
    var status: String { OpsBoard.statusLabel(item, auto: auto) }
    var title: String { item.title.isEmpty ? item.topic : item.title }
    var version: String? {
        item.status == .review ? item.latestVersion : item.confirmedVersion ?? item.latestVersion
    }
    var schedule: String {
        let day = OpsBoard.dayOf(item)
        let date = day == OpsCalendar.todayString() ? "今天" : OpsCalendar.shortDate(day)
        return "\(date) \(item.postTime ?? plan.postAt)"
    }
}

struct OpsReview: Equatable, Sendable {
    static let groups: [(action: OpsBoard.Action, title: String)] = [
        (.confirm, "成片待确认"), (.retry, "发布待核对"), (.redo, "制作失败"),
    ]

    let byID: [OpsWork.ID: OpsWork]
    let byProject: [String: OpsWork]
    let pending: [OpsWork]

    init(_ plans: [OpsPlanSummary] = []) {
        var byID: [OpsWork.ID: OpsWork] = [:]
        var byProject: [String: OpsWork] = [:]
        var pending: [OpsWork] = []
        for summary in plans {
            for item in summary.days {
                let work = OpsWork(plan: summary.plan, item: item)
                byID[work.id] = work
                if let project = item.project { byProject[project] = work }
                if work.action != .none { pending.append(work) }
            }
        }
        self.byID = byID
        self.byProject = byProject
        self.pending = pending.sorted {
            ($0.item.postAt ?? $0.item.date, $0.plan.name, $0.item.id)
                < ($1.item.postAt ?? $1.item.date, $1.plan.name, $1.item.id)
        }
    }

    /// The detail endpoint omits older closed slots. Only add missing history
    /// from the plan list, never overwriting newer details or reviving tasks.
    func withHistory(_ days: [OpsDay], for plan: String) -> [OpsDay] {
        let seen = Set(days.map(\.id))
        let archived = byID.values.compactMap { work -> OpsDay? in
            guard work.plan.name == plan, !seen.contains(work.item.id),
                  work.item.status == .posted || work.item.status == .skipped else { return nil }
            return work.item
        }
        return days + archived.sorted { $0.id < $1.id }
    }

    func items(_ action: OpsBoard.Action) -> [OpsWork] { pending.filter { $0.action == action } }
}
