import SwiftUI

/// 拍板根视图：创作、运营与账号是系统底部 tab，各自一个导航栈。
struct CreationRootView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @Environment(CreationStore.self) private var creation
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var showingSettings = false
    @State private var showingNewProject = false
    private enum RootTab: Hashable { case projects, ops, accounts }
    @State private var tab = RootTab.projects
    /// 运营's own stack; creation's lives in `creation.path`.
    @State private var opsPath: [CreationRoute] = []

    /// A full or wide iPad window; a narrow split-screen one is laid out as a phone.
    private var showsSidebar: Bool {
        UIDevice.current.userInterfaceIdiom == .pad && sizeClass == .regular
    }

    private var needsReviewUpdates: Bool {
        guard scenePhase == .active, creation.state.connection == .live else { return false }
        if tab == .ops, case .project = opsPath.last { return true }
        return tab == .projects
    }

    var body: some View {
        @Bindable var creation = creation
        TabView(selection: $tab) {
            Tab("创作", systemImage: "film.stack", value: RootTab.projects) {
                projectsTab
            }
            .accessibilityIdentifier("tab-creation")
            Tab("运营", systemImage: "calendar.badge.clock", value: RootTab.ops) {
                opsTab
            }
            .accessibilityIdentifier("tab-ops")
            Tab("账号", systemImage: "person.crop.circle", value: RootTab.accounts) {
                accountsTab
            }
            .accessibilityIdentifier("tab-accounts")
        }
        .tint(CreationTheme.accent)
        .sheet(isPresented: $showingNewProject) {
            NewProjectSheet { name in
                tab = .projects
                creation.path = [.project(name)]
            }
            .presentationDetents([.large])
        }
        .sheet(isPresented: $showingSettings) {
            SettingsView()
                .presentationDetents([.large])
                .presentationDragIndicator(.visible)
        }
        .onChange(of: creation.pendingOpen, initial: true) { _, name in
            guard let name else { return }
            creation.pendingOpen = nil
            tab = .projects
            creation.path = [.project(name)]
        }
        .onChange(of: creation.pendingOpenMaterials) { _, name in
            guard let name else { return }
            creation.pendingOpenMaterials = nil
            tab = .projects
            creation.path.append(.materials(name))
        }
        .task(id: "\(settings.activeServerIdentity)#\(store.routeRevision)#\(store.pairingCompletedRevision)") { startCreation() }
        .onChange(of: store.pairingCompletedRevision) { _, _ in
            showingSettings = false
            showingNewProject = false
            tab = .projects
            creation.path = []
            opsPath = []
            startCreation()
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .active: startCreation()
            case .background: creation.stop()
            default: break
            }
        }
        .task(id: needsReviewUpdates) {
            guard needsReviewUpdates else { return }
            while !Task.isCancelled {
                await creation.refreshReview()
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .onDisappear { creation.stop() }
    }

    // MARK: Tabs

    private var projectsTab: some View {
        @Bindable var creation = creation
        return HStack(spacing: 0) {
            if showsSidebar, !creation.path.isEmpty {
                CreationDrawer(path: $creation.path, onClose: {})
                    .avoidsWindowControls()
                    .frame(width: 280)
                    .background(DrawerStyle.background.ignoresSafeArea())
                Divider().ignoresSafeArea()
            }
            NavigationStack(path: $creation.path) {
                CreationHomeView(path: $creation.path) { showingNewProject = true }
                    .rootPage("创作", status: connection)
                    .toolbar {
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            toolbarButton("plus", label: "新建项目", id: "home-new-project") { showingNewProject = true }
                            settingsButton
                        }
                    }
                    .navigationDestination(for: CreationRoute.self) {
                        destination($0, path: $creation.path).toolbar(.hidden, for: .tabBar)
                    }
            }
        }
    }

    private var opsTab: some View {
        NavigationStack(path: $opsPath) {
            OpsListView(path: $opsPath)
                .rootPage("运营", status: connection)
                .toolbar {
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        toolbarButton("sparkles", label: "助手", id: "ops-assistant") { opsPath.append(.opsAssistant) }
                        settingsButton
                    }
                }
                .navigationDestination(for: CreationRoute.self) {
                    destination($0, path: $opsPath).toolbar(.hidden, for: .tabBar)
                }
        }
    }

    private var accountsTab: some View {
        NavigationStack {
            AccountsView()
                .rootPage("账号", status: connection)
                .toolbar {
                    ToolbarItem(placement: .topBarTrailing) { settingsButton }
                }
        }
    }

    /// Keyed by project: switching from the drawer swaps the root route in
    /// place, and a reused page would keep the last project's state and
    /// never load the new one.
    @ViewBuilder
    private func destination(_ route: CreationRoute, path: Binding<[CreationRoute]>) -> some View {
        switch route {
        case .pending:
            OpsReviewList(path: path)
        case .project(let name):
            CreationChatView(name: name).id(name)
        case .materials(let name):
            MaterialsView(name: name).id(name)
        case .opsPlan(let name):
            OpsPlanView(name: name, path: path).id(name)
        case .opsDoc(let name, let docPath):
            OpsDocView(name: name, path: docPath)
        case .opsAssistant:
            OpsAssistantView()
        }
    }

    /// Nil while connected; otherwise the state, shown under the title.
    private var connection: (title: String, color: Color)? {
        store.connectionState == "live" ? nil : connectionStatus(for: store.connectionState)
    }

    private var settingsButton: some View {
        toolbarButton("gearshape", label: "设置", id: "home-settings") { showingSettings = true }
    }

    private func toolbarButton(_ symbol: String, label: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
        }
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }

    private func startCreation() {
        guard let baseURL = store.makeClient()?.baseURL else { return }
        creation.start(baseURL: baseURL, token: settings.accessToken)
    }
}

private extension View {
    /// The root title shares a row with its actions. Keep the connection banner
    /// when the Mac is not connected.
    func rootPage(_ title: String, status: (title: String, color: Color)?) -> some View {
        self
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(CreationTheme.background.ignoresSafeArea())
            .safeAreaInset(edge: .top, spacing: 0) {
                if let status {
                    Label(status.title, systemImage: "wifi.slash")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(status.color)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(status.color.opacity(0.12), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .padding(.horizontal, 16)
                        .padding(.bottom, 6)
                        .accessibilityIdentifier("home-connection-status")
                }
            }
            .navigationTitle(title)
            .toolbarTitleDisplayMode(.inlineLarge)
    }
}
