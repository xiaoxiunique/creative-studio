import SwiftUI

/// Creation mode's root: its own navigation stack, always dark like coding.
struct CreationRootView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(MonitorStore.self) private var store
    @Environment(CreationStore.self) private var creation
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @State private var isSwitching = false
    @State private var showingSettings = false
    @State private var showingNewProject = false
    /// The home shows the projects or the 运营 plans.
    @State private var showsOps = false

    /// A full or wide iPad window; a narrow split-screen one is laid out as a phone.
    private var showsSidebar: Bool {
        UIDevice.current.userInterfaceIdiom == .pad && sizeClass == .regular
    }

    var body: some View {
        @Bindable var creation = creation
        // iPad: an open page keeps the project list beside it, as coding's
        // session tree. The phone has no side list: swiping right goes back.
        HStack(spacing: 0) {
            if showsSidebar, !creation.path.isEmpty {
                CreationDrawer(path: $creation.path, onClose: {}) {
                    settings.appMode = .coding
                }
                .avoidsWindowControls()
                .frame(width: 280)
                .background(DrawerStyle.background.ignoresSafeArea())
                .environment(\.colorScheme, .dark)
                Divider().ignoresSafeArea()
            }
            stack
        }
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
        .modeSwitcherBlur(isPresented: $isSwitching)
        .preferredColorScheme(.dark)
        .task { startCreation() }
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
                HomeTopBar(
                    mode: .creation,
                    subtitle: store.homeSubtitle(settings: settings),
                    summary: summary,
                    isSwitching: $isSwitching,
                    onCreate: { showingNewProject = true },
                    onOpenSettings: { showingSettings = true }
                )
                .padding(.horizontal, 18)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .avoidsWindowControls()

                Picker("", selection: $showsOps) {
                    Text("项目").tag(false)
                    Text("运营").tag(true)
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 14)
                .padding(.bottom, 6)
                .accessibilityIdentifier("home-ops-switch")
                Group {
                    if showsOps {
                        OpsListView(path: $creation.path)
                    } else {
                        CreationHomeView(path: $creation.path)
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
                case .peek:
                    PeekHistoryView()
                case .opsPlan(let name):
                    OpsPlanView(name: name, path: $creation.path).id(name)
                case .opsDoc(let name, let path):
                    OpsDocView(name: name, path: path)
                case .accounts:
                    AccountsView()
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

    /// Same Mac, same route and token as coding mode.
    private func startCreation() {
        guard let baseURL = store.makeClient()?.baseURL else { return }
        creation.start(baseURL: baseURL, token: settings.accessToken)
    }

    private func summary(_ mode: AppMode) -> String {
        mode == .coding ? store.codingSummary() : creation.summary
    }
}
