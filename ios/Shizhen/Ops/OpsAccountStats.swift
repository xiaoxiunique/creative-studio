import SwiftUI
import Charts

struct OpsAccountStats: View {
    let accounts: [OpsAccount]
    let stats: [String: OpsStats]
    @AppStorage("ops.viewsLine") private var line = false
    @State private var selected: Int?

    var body: some View {
        if !accounts.isEmpty {
            let high = accounts.compactMap { stats[$0.platform]?.views7d.suffix(7).max() }.max() ?? 0
            let ticks = OpsViewWeek.ticks(through: high)
            let dates = OpsViewWeek.dates(ending: Date())
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("账号数据").font(.subheadline.weight(.semibold))
                    Text("按发布日期汇总公开作品的累计播放").font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 4)
                Picker("播放图表类型", selection: $line) {
                    Image(systemName: "chart.bar.fill").accessibilityLabel("柱状图").tag(false)
                    Image(systemName: "chart.xyaxis.line").accessibilityLabel("折线图").tag(true)
                }
                .pickerStyle(.segmented).frame(width: 96)
            }
            .padding(.horizontal, 4)
            ForEach(accounts, id: \.accountId) { account in
                OpsAccountCard(account: account, stats: stats[account.platform],
                               ticks: ticks, dates: dates, line: line, selected: $selected)
            }
        }
    }
}

private struct OpsAccountCard: View {
    let account: OpsAccount
    let stats: OpsStats?
    let ticks: [Int]
    let dates: [String]
    let line: Bool
    @Binding var selected: Int?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme

    private var metricLayout: AnyLayout {
        typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout(alignment: .bottom))
    }

    private var ink: Color {
        switch account.platform {
        case "channels": Color(red: 0.93, green: 0.55, blue: 0.21)
        case "douyin": Color(red: 0.08, green: 0.62, blue: 0.62)
        case "xiaohongshu", "youtube", "toutiao": Color(red: 0.91, green: 0.33, blue: 0.4)
        case "kuaishou", "weibo": Color(red: 0.93, green: 0.42, blue: 0.2)
        case "bilibili": Color(red: 0.89, green: 0.4, blue: 0.59)
        default: CreationTheme.accent
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                PlatformBadge(platform: account.platform, size: 24).accessibilityHidden(true)
                Text(PublishPlatform.label(account.platform)).font(.subheadline.weight(.semibold))
                Text(account.nickname).font(.footnote).foregroundStyle(.secondary).lineLimit(1)
            }
            if let stats {
                if stats.loading == true {
                    Text("刷新中…").font(.caption).foregroundStyle(.secondary)
                } else if stats.failed == true {
                    Text(stats.views7d.isEmpty ? "暂时无法读取作品，请稍后刷新" : "刷新失败，暂时只能显示已有数据")
                        .font(.caption).foregroundStyle(.secondary)
                }
                metricLayout {
                    kpi("累计播放", stats.viewsTotal)
                    kpi("粉丝", stats.followers)
                    kpi("30 天净增粉丝", stats.followersDelta30d, signed: true)
                }
                let week = OpsViewWeek(stats.views7d)
                if !week.points.isEmpty {
                    Divider()
                    OpsViewsChart(week: week, ticks: ticks, dates: dates,
                                  ink: ink, line: line, selected: $selected)
                    metricLayout {
                        inlineStat("30 天播放中位数", stats.median30d.formatted())
                        if !typeSize.isAccessibilitySize { Spacer(minLength: 2) }
                        inlineStat("7 天收藏率", String(format: "%.1f%%", stats.collectRate7d * 100))
                    }
                } else if stats.loading != true && stats.failed != true {
                    Text("暂无作品数据").font(.caption).foregroundStyle(.secondary)
                }
                if let best = stats.best, !best.isEmpty {
                    Divider()
                    HStack {
                        Text("近 30 天热门作品").fontWeight(.medium)
                        Spacer()
                        Text("播放量")
                    }.font(.caption).foregroundStyle(.secondary)
                    ForEach(Array(best.enumerated()), id: \.offset) { index, post in
                        HStack(spacing: 8) {
                            Text("\(index + 1)").font(.caption).foregroundStyle(.secondary)
                            Text(post.title.isEmpty ? "未命名作品" : post.title).lineLimit(1)
                            Spacer(minLength: 2)
                            Text(post.views.formatted()).fontWeight(.medium).monospacedDigit()
                        }.font(.footnote)
                    }
                }
            } else {
                Text("暂无作品数据").font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(14).frame(maxWidth: .infinity, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func kpi(_ label: String, _ value: Int?, signed: Bool = false) -> some View {
        let prefix = signed && (value ?? 0) > 0 ? "+" : ""
        let exact = value.map { prefix + $0.formatted() } ?? "—"
        let gain = scheme == .dark ? Color(red: 0.49, green: 0.76, blue: 0.61) : Color(red: 0.24, green: 0.48, blue: 0.35)
        let color: Color = !signed || (value ?? 0) == 0 ? .primary : (value ?? 0) > 0 ? gain : .danger
        return VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.caption).foregroundStyle(CreationTheme.secondaryText)
            Text(exact.count > 8 ? value.map { prefix + OpsViewWeek.number($0) } ?? "—" : exact)
                .font(.body.weight(.semibold).monospacedDigit()).foregroundStyle(color)
                .lineLimit(1).minimumScaleFactor(0.72).accessibilityLabel(exact)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func inlineStat(_ title: String, _ value: String) -> some View {
        HStack(spacing: 5) {
            Text(title).foregroundStyle(.secondary)
            Text(value).fontWeight(.medium).monospacedDigit()
        }.font(.caption)
    }
}

private struct OpsViewsChart: View {
    let week: OpsViewWeek
    let ticks: [Int]
    let dates: [String]
    let ink: Color
    let line: Bool
    @Binding var selected: Int?
    @Environment(\.horizontalSizeClass) private var sizeClass

    private var active: Int? { selected ?? week.peak?.id }

    var body: some View {
        VStack(spacing: 14) {
            ViewThatFits(in: .horizontal) {
                HStack { total; Spacer(minLength: 6); readout }.fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: 4) { total; readout }.frame(maxWidth: .infinity, alignment: .leading)
            }
            Chart {
                if let selected {
                    RuleMark(x: .value("选中日期", Double(selected)))
                        .foregroundStyle(.secondary.opacity(0.55))
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                }
                ForEach(week.points) { item in
                    let x = PlottableValue.value("发布日期", Double(item.id))
                    let y = PlottableValue.value("播放量", item.value)
                    if line {
                        AreaMark(x: x, y: y)
                            .foregroundStyle(LinearGradient(colors: [ink.opacity(0.22), ink.opacity(0.02)],
                                                            startPoint: .top, endPoint: .bottom))
                        LineMark(x: x, y: y).foregroundStyle(ink).lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                        PointMark(x: x, y: y)
                            .symbolSize(active == item.id ? 80 : 26).foregroundStyle(ink)
                    } else if item.value == 0 {
                        PointMark(x: x, y: y)
                            .symbolSize(active == item.id ? 55 : 18).foregroundStyle(ink)
                    } else {
                        BarMark(x: x, y: y, width: .fixed(sizeClass == .regular ? 32 : 20))
                            .foregroundStyle(ink.opacity(item.id == active ? 1 : selected == nil ? 0.45 : 0.30))
                            .clipShape(UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4))
                    }
                }
            }
            .chartXScale(domain: -0.5...6.5, range: .plotDimension(startPadding: 0, endPadding: 0))
            .chartYScale(domain: 0...(ticks.last ?? 1), range: .plotDimension(startPadding: 0, endPadding: 0))
            .chartXAxis {
                AxisMarks(values: (0...6).map(Double.init)) { value in
                    if let number = value.as(Double.self) {
                        let index = Int(number)
                        AxisValueLabel(centered: false, anchor: .top, collisionResolution: .disabled) {
                            Text(index == 6 ? "今天" : dates[index])
                                .font(.system(size: 11, weight: index == active ? .semibold : .regular).monospacedDigit())
                                .foregroundStyle(index == active ? Color.primary : CreationTheme.secondaryText)
                        }
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: ticks) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: value.index == 0 ? [] : [3, 3]))
                    if let n = value.as(Int.self) {
                        AxisValueLabel {
                            Text(OpsViewWeek.number(n)).font(.system(size: 11).monospacedDigit())
                                .foregroundStyle(CreationTheme.secondaryText)
                        }
                    }
                }
            }
            .chartOverlay { proxy in
                GeometryReader { geo in
                    if let frame = proxy.plotFrame {
                        let bounds = geo[frame]
                        Rectangle().fill(.clear).contentShape(Rectangle())
                            .onTapGesture { tap in
                                guard tap.x >= bounds.minX, tap.x <= bounds.maxX, bounds.width > 0 else { return }
                                let index = min(6, Int((tap.x - bounds.minX) * 7 / bounds.width))
                                selected = selected == index ? nil : index
                            }
                    }
                }
            }
            .frame(height: 130)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("按发布日期查看播放量")
            .accessibilityValue(valueLabel(active ?? 6))
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: selected = min(6, (active ?? 6) + 1)
                case .decrement: selected = max(0, (active ?? 6) - 1)
                @unknown default: break
                }
            }
        }
    }

    private var total: some View {
        HStack(spacing: 6) {
            Text("近 7 天播放").font(.footnote)
            Text(OpsViewWeek.number(week.total)).font(.subheadline.weight(.semibold)).monospacedDigit()
                .accessibilityLabel(week.total.formatted())
        }.fixedSize()
    }

    private func valueLabel(_ index: Int) -> String {
        guard let point = week.points.first(where: { $0.id == index }) else { return dates[index] + "，暂无数据" }
        return dates[index] + "，播放 " + point.value.formatted()
    }

    @ViewBuilder private var readout: some View {
        if let active {
            HStack(spacing: 5) {
                Circle().fill(ink).frame(width: 6, height: 6)
                Text((selected == nil ? "峰值 " : "") + dates[active]).foregroundStyle(.secondary)
                Text(week.points.first(where: { $0.id == active })?.value.formatted() ?? "—").fontWeight(.semibold)
            }.font(.caption.monospacedDigit()).fixedSize()
        }
    }
}
