import SwiftUI

struct OnboardingView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @FocusState private var focusedField: Field?
    @State private var connectionState: TestState = .idle

    private enum Field {
        case serverURL
        case accessToken
    }

    private var canContinueFromService: Bool {
        !settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        @Bindable var bindableSettings = settings

        NavigationStack {
            ZStack {
                AgentMonitorTheme.backgroundGradient(for: colorScheme)
                    .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 22) {
                        header
                        serviceStep(settings: $bindableSettings)
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 34)
                    .padding(.bottom, 28)
                }
            }
            .navigationBarTitleDisplayMode(.inline)
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            Image(systemName: "film.stack")
                .font(.system(size: 34, weight: .semibold))
                .foregroundColor(CreationTheme.accent)

            Text("连接拾帧")
                .font(.system(size: 30, weight: .bold))
                .foregroundColor(.primary)

            Text("填写 Mac 上运行的 amux 服务地址与访问令牌，即可开始创作与审片。")
                .font(.system(size: 15))
                .foregroundColor(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func serviceStep(settings: Bindable<AppSettings>) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            OnboardingSection(title: "Mac 服务", systemImage: "network") {
                VStack(alignment: .leading, spacing: 12) {
                    Text("服务器地址")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundColor(.secondary)

                    TextField("http://100.x.x.x:8787", text: settings.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textContentType(.URL)
                        .focused($focusedField, equals: .serverURL)
                        .submitLabel(.next)
                        .onSubmit { focusedField = .accessToken }
                        .onChange(of: self.settings.serverURL) { _, _ in
                            connectionState = .idle
                        }
                        .onAppear {
                            if self.settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                focusedField = .serverURL
                            }
                        }
                        .onboardingFieldStyle()

                    SecureField("访问令牌（可选）", text: settings.accessToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .accessToken)
                        .onChange(of: self.settings.accessToken) { _, _ in
                            connectionState = .idle
                        }
                        .onboardingFieldStyle()

                    Button {
                        Task { await testConnection() }
                    } label: {
                        OnboardingActionLabel(
                            title: "测试连接",
                            systemImage: "wifi",
                            state: connectionState
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(connectionState == .testing || !canContinueFromService)

                    if case let .failed(message) = connectionState {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if case let .success(message) = connectionState {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
            }

            Button {
                completeOnboarding()
            } label: {
                Text("开始使用")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundColor(.white)
                    .frame(maxWidth: .infinity)
                    .frame(height: 50)
                    .background(canContinueFromService ? CreationTheme.accent : Color.gray.opacity(0.4), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }
            .buttonStyle(.plain)
            .disabled(!canContinueFromService)
        }
    }

    private func testConnection() async {
        guard let client = store.makeClient() else {
            connectionState = .failed("地址无效")
            Haptics.sent(success: false)
            return
        }

        connectionState = .testing
        do {
            let count = try await client.checkCreationService()
            connectionState = .success("已连接 · \(count) 个项目")
            Haptics.sent(success: true)
        } catch {
            connectionState = .failed(error.localizedDescription)
            Haptics.sent(success: false)
        }
    }

    private func completeOnboarding() {
        focusedField = nil
        settings.hasCompletedOnboarding = true
        Haptics.sent(success: true)
    }
}

private struct OnboardingSection<Content: View>: View {
    @Environment(\.colorScheme) private var colorScheme
    let title: String
    let systemImage: String
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Label(title, systemImage: systemImage)
                .font(.system(size: 17, weight: .semibold))
                .foregroundColor(.primary)

            content
        }
        .padding(16)
        .background(AgentMonitorTheme.elevatedSurface(for: colorScheme), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(AgentMonitorTheme.separator(for: colorScheme), lineWidth: 1)
        )
        .shadow(color: AgentMonitorTheme.cardShadow(for: colorScheme), radius: 12, x: 0, y: 5)
    }
}

private struct OnboardingActionLabel: View {
    let title: String
    let systemImage: String
    let state: TestState

    var body: some View {
        HStack(spacing: 10) {
            Label(title, systemImage: systemImage)
                .font(.system(size: 15, weight: .semibold))

            Spacer()

            if state == .testing {
                ProgressView()
                    .controlSize(.small)
            }

            Text(state.title)
                .font(.system(size: 13, weight: .medium))
                .foregroundStyle(state.color)
                .lineLimit(1)
        }
        .padding(.horizontal, 14)
        .frame(height: 46)
        .background(CreationTheme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private extension View {
    func onboardingFieldStyle() -> some View {
        self
            .font(.system(size: 15))
            .padding(.horizontal, 12)
            .frame(height: 46)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
