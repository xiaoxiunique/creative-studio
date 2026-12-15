import SwiftUI

/// A review opens the original conversation. Failed work can be handled even
/// if the generator never created a project.
struct OpsReviewList: View {
    @Binding var path: [CreationRoute]
    @Environment(CreationStore.self) private var creation
    @State private var inspecting: OpsWork?

    var body: some View {
        List {
            if let error = creation.reviewError {
                Button("\(error)，点此重试") { Task { await creation.refreshReview() } }
            }
            ForEach(OpsReview.groups, id: \.title) { group in
                let items = creation.review.items(group.action)
                if !items.isEmpty {
                    Section("\(group.title) · \(items.count)") {
                        ForEach(items) { work in row(work) }
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .background(CreationTheme.background.ignoresSafeArea())
        .overlay {
            if creation.review.pending.isEmpty && creation.reviewError == nil {
                ContentUnavailableView("暂无待办", systemImage: "tray", description: Text("需要确认或处理的作品会出现在这里。"))
            }
        }
        .navigationTitle("待我处理")
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await creation.refreshReview() }
        .sheet(item: $inspecting) { work in
            OpsReviewSheet(work: work) { project in
                inspecting = nil
                path.append(.project(project))
            }
        }
    }

    private func row(_ work: OpsWork) -> some View {
        let project = work.item.project.flatMap { creation.project($0) }
        let url = project.flatMap { p in p.latest?.cover.flatMap { creation.client?.mediaURL(p.name, path: $0) } }
        return Button {
            if work.action == .confirm, let project {
                path.append(.project(project.name))
            } else {
                inspecting = work
            }
        } label: {
            HStack(spacing: 12) {
                CreationThumbnail(url: url, name: project?.name ?? work.plan.name)
                    .frame(width: 52, height: 52)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 5) {
                    Text(work.title).font(.subheadline.weight(.semibold)).lineLimit(2)
                    Text([work.plan.product, work.version.map(CreationFormat.versionTitle)].compactMap { $0 }.joined(separator: " · "))
                        .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                Text(work.schedule).monospacedDigit().font(.caption).foregroundStyle(.secondary)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
            }
            .padding(.vertical, 4).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// The editor is the same one used by the operations calendar. Only close it
/// on success. Stale versions still have to pass the server's version check.
struct OpsReviewSheet: View {
    let work: OpsWork
    let openProject: (String) -> Void
    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?

    var body: some View {
        if let entry = creation.review.byID[work.id] {
            OpsItemSheet(name: entry.plan.name, item: entry.item, plan: entry.plan, auto: entry.auto,
                         startRedo: entry.action == .redo, act: { await act($0, expected: entry) }, openProject: openProject)
                .safeAreaInset(edge: .top) {
                    if let message = error ?? creation.reviewError {
                        Text(message).font(.footnote).foregroundStyle(.danger).padding()
                    }
                }
                .presentationDragIndicator(.visible)
        } else {
            ContentUnavailableView("排期已变更", systemImage: "calendar", description: Text("请返回查看最新安排。"))
                .safeAreaInset(edge: .bottom) { Button("关闭") { dismiss() }.padding() }
        }
    }

    private func act(_ change: @escaping @MainActor () async throws -> Void, expected: OpsWork) async {
        // A version, schedule or destination can change between periodic refreshes.
        await creation.refreshReview()
        guard creation.reviewError == nil, creation.review.byID[work.id] == expected else {
            error = creation.reviewError ?? "排期或作品有更新，请重新核对后再操作。"
            return
        }
        do {
            try await change()
            error = nil
            dismiss()
        } catch {
            self.error = "没有操作成功，请核对最新版本和排期后重试。"
        }
        await creation.refreshReview()
    }
}

struct OpsReviewCard: View {
    let work: OpsWork
    let latest: String?
    let busy: Bool
    let open: () -> Void

    private var action: String {
        switch work.action {
        case .confirm: "核对发布"
        case .retry: "核对结果"
        case .redo: "重做视频"
        case .none: "查看排期"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(work.schedule).font(.subheadline.weight(.medium))
                Spacer()
                OpsPill(text: work.status, tone: OpsBoard.tone(work.item, auto: work.auto))
            }
            Text([work.plan.product] + work.plan.postingAccounts.map { PublishPlatform.label($0.platform) },
                 format: .list(type: .and))
                .font(.footnote).foregroundStyle(.secondary)
            if work.action == .confirm && (busy || latest == nil || work.version != latest) {
                Text(busy ? "新版制作中" : "正在核对最新成片").font(.footnote).foregroundStyle(.secondary)
            } else {
                Button(action: open) {
                    Text(action).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(CreationTheme.onAccent)
                        .background(CreationTheme.accent, in: RoundedRectangle(cornerRadius: 11))
                }
                .buttonStyle(.plain).accessibilityIdentifier("creation-ops-review")
            }
        }
        .padding(14)
        .frame(maxWidth: 360, alignment: .leading)
        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
