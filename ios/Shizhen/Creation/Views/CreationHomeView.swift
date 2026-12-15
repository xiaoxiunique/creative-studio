import SwiftUI

enum CreationRoute: Hashable {
    case project(String)
    case materials(String)
    /// 运营: a plan's page, its schedule, a doc (empty path: the reports).
    case opsPlan(String)
    case opsDoc(String, String)
    /// The global 运营助手 conversation.
    case opsAssistant
}

/// Creation mode's home: one conversation per project, like a chat list.
struct CreationHomeView: View {
    @Environment(CreationStore.self) private var creation
    @Binding var path: [CreationRoute]
    let onCreate: () -> Void
    @State private var query = ""
    /// The tag tab picked last time ("" = 全部).
    @AppStorage("creation.tab") private var tab = ""
    @State private var pendingDelete: CreationProject?
    /// Why the last delete failed (still making a video, still posting, …).
    @State private var deleteError: String?

    private var tabs: [CreationTab] { CreationTab.tabs(creation.state.projects) }

    /// The remembered tab, or 全部 once no project carries it any more.
    private var currentTab: String { tabs.contains { $0.id == tab } ? tab : "" }

    private var projects: [CreationProject] {
        let current = currentTab
        let all = creation.state.projects.filter { CreationTab.shows($0, in: current) }
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return all }
        return all.filter { project in
            project.title.localizedCaseInsensitiveContains(q)
                || project.name.localizedCaseInsensitiveContains(q)
                || (project.tags ?? []).contains(where: { $0.localizedCaseInsensitiveContains(q) })
        }
    }

    var body: some View {
        Group {
            if creation.notConfigured {
                ContentUnavailableView("Mac 上的拾帧还没准备好", systemImage: "film",
                                       description: Text("打开 Mac 版看看"))
            } else if creation.state.projects.isEmpty {
                if creation.loadError != nil {
                    LoadFailure(title: "连不上 Mac", retry: creation.refresh)
                } else if creation.state.connection == .connecting {
                    ProgressView()
                } else {
                    ContentUnavailableView {
                        Label("还没有项目", systemImage: "film.stack")
                    } actions: {
                        Button("新建项目", action: onCreate).buttonStyle(.borderedProminent).controlSize(.large)
                    }
                }
            } else {
                list
            }
        }
        .confirmationDialog(
            "移到废纸篓？",
            isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
            titleVisibility: .visible,
            presenting: pendingDelete
        ) { project in
            Button("移到废纸篓", role: .destructive) {
                Task {
                    do {
                        try await creation.delete(project.name)
                    } catch {
                        deleteError = error.localizedDescription
                    }
                }
            }
        } message: { project in
            Text("「\(project.displayTitle)」整个项目会移到 Mac 的废纸篓，可以从访达里放回。")
        }
        .alert("没删掉", isPresented: Binding(get: { deleteError != nil }, set: { if !$0 { deleteError = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(deleteError ?? "")
        }
    }

    private var list: some View {
        List {
            Section {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                    TextField("搜索项目", text: $query)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(CreationTheme.fill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 4, trailing: 0))
                .listRowBackground(Color.clear)
                if !tabs.isEmpty {
                    tabBar
                        .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                        .listRowBackground(Color.clear)
                        .listRowSeparator(.hidden)
                }
            }
            Section {
                ForEach(projects) { project in
                    Button {
                        path.append(.project(project.name))
                    } label: {
                        CreationProjectRow(
                            project: project,
                            coverURL: project.latest?.cover.flatMap { cover in
                                creation.client?.mediaURL(project.name, path: cover)
                            },
                            unseen: creation.hasUnseen(project)
                        )
                    }
                    .buttonStyle(.plain)
                    .listRowInsets(EdgeInsets())
                    .swipeActions {
                        Button("删除", role: .destructive) { pendingDelete = project }
                    }
                }
                if projects.isEmpty && !creation.state.projects.isEmpty {
                    Text(currentTab == CreationTab.other && query.isEmpty ? "没有未分类的项目" : "没有匹配的项目")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .listRowBackground(Color.clear)
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(8)
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .refreshable { await creation.refresh() }
    }

    private var tabBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(tabs) { t in
                    let selected = t.id == currentTab
                    Button {
                        tab = t.id
                    } label: {
                        HStack(spacing: 4) {
                            Text(t.label)
                            Text("\(t.count)").foregroundStyle(selected ? CreationTheme.onAccent.opacity(0.8) : .secondary)
                        }
                        .font(.subheadline.weight(selected ? .semibold : .regular))
                        .padding(.horizontal, 12)
                        .frame(minHeight: 44)
                        .foregroundStyle(selected ? CreationTheme.onAccent : .primary)
                        .background(selected ? CreationTheme.accent : CreationTheme.fill, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}
