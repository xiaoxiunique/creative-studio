import SwiftUI

/// 拾帧根视图：创作、运营与账号共用一级导航。
struct CreationRootView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @Environment(CreationStore.self) private var creation
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var showingSettings = false
    @State private var showingNewProject = false
    private enum Section { case projects, ops, accounts }
    @State private var section = Section.projects

    /// A full or wide iPad window; a narrow split-screen one is laid out as a phone.
    private var showsSidebar: Bool {
        UIDevice.current.userInterfaceIdiom == .pad && sizeClass == .regular
    }

    var body: some View {
        @Bindable var creation = creation
        HStack(spacing: 0) {
            if showsSidebar, !creation.path.isEmpty {
                CreationDrawer(path: $creation.path, onClose: {})
                    .avoidsWindowControls()
                    .frame(width: 280)
                    .background(DrawerStyle.background.ignoresSafeArea())
                Divider().ignoresSafeArea()
            }
            stack
        }
        .tint(CreationTheme.accent)
        .onChange(of: creation.pendingOpen, initial: true) { _, name in
            guard let name else { return }
            creation.pendingOpen = nil
            creation.path = [.project(name)]
        }
        .onChange(of: creation.pendingOpenMaterials) { _, name in
            guard let name else { return }
            creation.pendingOpenMaterials = nil
            creation.path.append(.materials(name))
        }
        .task(id: "\(settings.activeServerIdentity)#\(store.routeRevision)#\(store.pairingCompletedRevision)") { startCreation() }
        .onChange(of: store.pairingCompletedRevision) { _, _ in
            showingSettings = false
            showingNewProject = false
            section = .projects
            creation.path = []
            startCreation()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: startCreation()
            case .background: creation.stop()
            default: break
            }
        }
        .onDisappear { creation.stop() }
    }

    private var stack: some View {
        @Bindable var creation = creation
        return NavigationStack(path: $creation.path) {
            VStack(spacing: 0) {
                topBar
                    .padding(.horizontal, 18)
                    .padding(.top, 10)
                    .padding(.bottom, 12)
                    .avoidsWindowControls()

                Picker("工作区", selection: $section) {
                    Text("创作").tag(Section.projects)
                    Text("运营").tag(Section.ops)
                    Text("账号").tag(Section.accounts)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 14)
                .padding(.bottom, 6)
                .accessibilityIdentifier("home-ops-switch")
                Group {
                    switch section {
                    case .projects:
                        CreationHomeView(path: $creation.path) { showingNewProject = true }
                    case .ops:
                        OpsListView(path: $creation.path)
                    case .accounts:
                        AccountsView()
                    }
                }
                .frame(maxHeight: .infinity)
            }
            .background(CreationTheme.background.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .navigationDestination(for: CreationRoute.self) { route in
                // Keyed by project: switching from the drawer swaps the root
                // route in place, and a reused page would keep the last
                // project's state and never load the new one.
                switch route {
                case .project(let name):
                    CreationChatView(name: name).id(name)
                case .materials(let name):
                    MaterialsView(name: name).id(name)
                case .opsPlan(let name):
                    OpsPlanView(name: name, path: $creation.path).id(name)
                case .opsDoc(let name, let path):
                    OpsDocView(name: name, path: path)
                }
            }
            .sheet(isPresented: $showingNewProject) {
                NewProjectSheet { name in creation.path = [.project(name)] }
                    .presentationDetents([.large])
            }
            .sheet(isPresented: $showingSettings) {
                SettingsView()
                    .presentationDetents([.large])
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private var topBar: some View {
        HStack(spacing: 10) {
            StudioMark()
            VStack(alignment: .leading, spacing: 2) {
                Text("拾帧")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(.primary)
                Text(connectionStatus(for: store.connectionState).title)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            if section == .projects {
                topBarButton("plus", label: "新建项目", id: "home-new-project") {
                    showingNewProject = true
                }
            }
            topBarButton("gearshape", label: "设置", id: "home-settings") {
                showingSettings = true
            }
        }
    }

    private func topBarButton(_ symbol: String, label: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(.primary)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    private func startCreation() {
        guard let baseURL = store.makeClient()?.baseURL else { return }
        creation.start(baseURL: baseURL, token: settings.accessToken)
    }
}
