import SwiftUI

extension OpsBoard {
    /// Same seven-day window as the Mac calendar. Use calendar days across clock changes.
    static func week(now: Date, page: Int) -> [String] {
        let calendar = Calendar(identifier: .gregorian)
        return (0..<7).compactMap { index in
            calendar.date(byAdding: .day, value: page * 7 + index - 1, to: now).map(OpsCalendar.todayString)
        }
    }
}

struct OpsWeekPicker: View {
    let items: [OpsDay]
    let auto: Bool
    @Binding var selected: String?
    @State private var page = 0
    @State private var today = Date()

    private var week: [String] { OpsBoard.week(now: today, page: page) }

    var body: some View {
        let days = week
        VStack(spacing: 8) {
            HStack(spacing: 4) {
                Button { turn(-1) } label: { Image(systemName: "chevron.left").frame(width: 40, height: 44) }
                    .accessibilityLabel("上一周")
                Text(days.first.map(OpsCalendar.shortDate) ?? "排期")
                    .font(.subheadline.weight(.medium))
                Button { turn(1) } label: { Image(systemName: "chevron.right").frame(width: 40, height: 44) }
                    .accessibilityLabel("下一周")
                Spacer(minLength: 0)
                Button("今天") {
                    today = Date()
                    page = 0
                    selected = OpsCalendar.todayString(today)
                }.frame(minWidth: 44, minHeight: 44)
                Button("全部排期") {
                    today = Date()
                    page = 0
                    selected = nil
                }.frame(minHeight: 44)
            }
            .font(.footnote)
            HStack(spacing: 2) {
                ForEach(days, id: \.self) { day in
                    cell(day)
                }
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 6).padding(.bottom, 8)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16))
    }

    private func turn(_ step: Int) {
        let index = selected.flatMap { week.firstIndex(of: $0) }
        page += step
        // Show the first day with work when flipping from all dates.
        selected = index.map { week[$0] } ?? week.first { !OpsBoard.itemsOn(items, date: $0).isEmpty } ?? week.first
    }

    private func cell(_ day: String) -> some View {
        let entries = OpsBoard.itemsOn(items, date: day)
        let pending = OpsBoard.needsYou(entries, auto: auto)
        let current = selected == day
        let date = OpsCalendar.date(day) ?? today
        let weekday = Calendar(identifier: .gregorian).component(.weekday, from: date)
        let label = day == OpsCalendar.todayString(today) ? "今" : ["日", "一", "二", "三", "四", "五", "六"][weekday - 1]
        return Button { selected = current ? nil : day } label: {
            VStack(spacing: 5) {
                Text(label).font(.caption)
                Text(String(Int(day.suffix(2)) ?? 0)).font(.subheadline.weight(.semibold))
                Circle().fill(pending > 0 && !current ? Color.warning : (current ? CreationTheme.onAccent : CreationTheme.accent))
                    .frame(width: 5, height: 5).opacity(entries.isEmpty ? 0 : 1)
            }
            .frame(maxWidth: .infinity, minHeight: 64)
            .foregroundStyle(current ? CreationTheme.onAccent : .primary)
            .background(current ? CreationTheme.accent : .clear, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .accessibilityLabel("\(OpsCalendar.shortDate(day))，\(entries.count) 条，待处理 \(pending) 条")
        .accessibilityAddTraits(current ? .isSelected : [])
    }
}
