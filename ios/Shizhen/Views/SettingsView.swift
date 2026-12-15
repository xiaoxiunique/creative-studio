import SwiftUI
import UIKit

struct SettingsView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @State private var askReset = false
    @State private var showingScanner = false

    var body: some View {
        @Bindable var settings = settings

        NavigationStack {
            Form {
                Section("连接") {
                    Button {
                        showingScanner = true
                    } label: {
                        SettingsSummaryRow(
                            title: "扫码连接",
                            value: "扫描 Mac 二维码",
                            systemImage: "qrcode.viewfinder",
                            tint: CreationTheme.accent
                        )
                    }
                    .buttonStyle(.plain)

                    NavigationLink {
                        ServerSettingsView()
                    } label: {
                        SettingsSummaryRow(
                            title: "服务器",
                            value: connectionTitle,
                            systemImage: "server.rack",
                            tint: CreationTheme.accent
                        )
                    }
                }

                Section("显示") {
                    Toggle("保持屏幕常亮", isOn: $settings.keepScreenAwake)
                }

                Section("支持") {
                    NavigationLink {
                        DiagnosticsSettingsView()
                    } label: {
                        SettingsSummaryRow(
                            title: "诊断信息",
                            value: connectionTitle,
                            systemImage: "stethoscope",
                            tint: connectionColor
                        )
                    }
                }

                Section {
                    Button("重置设置", role: .destructive) {
                        askReset = true
                    }
                    .alert("重置设置？", isPresented: $askReset) {
                        Button("取消", role: .cancel) {}
                        Button("重置", role: .destructive) {
                            settings.reset()
                            store.start()
                        }
                    } message: {
                        Text("会断开和 Mac 的连接，需要重新扫码。")
                    }
                }
            }
            .navigationTitle("设置")
            .navigationBarTitleDisplayMode(.inline)
            .scrollContentBackground(.hidden)
            .background(CreationTheme.background)
            .onChange(of: settings.serverURL) { _, _ in
                store.start()
            }
            .onChange(of: settings.accessToken) { _, _ in
                store.start()
            }
            .sheet(isPresented: $showingScanner) {
                PairingScanView(mode: .settings)
            }
        }
    }

    private var connectionTitle: String {
        connectionStatus(for: store.connectionState).title
    }

    private var connectionColor: Color {
        connectionStatus(for: store.connectionState).color
    }
}

private struct ServerSettingsView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @State private var testState: TestState = .idle

    var body: some View {
        @Bindable var settings = settings

        Form {
            Section {
                DisclosureGroup("手动设置") {
                    LabeledContent("名称") {
                        TextField("服务器名称", text: activeServerNameBinding)
                            .textInputAutocapitalization(.words)
                            .autocorrectionDisabled()
                            .multilineTextAlignment(.trailing)
                    }

                    LabeledContent("地址") {
                        TextField("从 Mac「设置 → 连接手机」复制", text: $settings.serverURL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.URL)
                            .multilineTextAlignment(.trailing)
                            .lineLimit(1)
                            .onChange(of: settings.serverURL) { _, _ in
                                testState = .idle
                            }
                    }

                    LabeledContent("访问密码") {
                        SecureField("可选", text: $settings.accessToken)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .multilineTextAlignment(.trailing)
                            .onChange(of: settings.accessToken) { _, _ in
                                testState = .idle
                            }
                    }

                }
                if let url = store.makeClient()?.baseURL {
                    LabeledContent("当前连接", value: ServerNetworkInfo.isLANURL(url) ? "直连" : "远程")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            } header: {
                Text("当前服务器")
            } footer: {
                Text("拍板会自动选择连接 Mac 的方式。")
            }

            Section {
                Button {
                    Task { await testConnection() }
                } label: {
                    HStack {
                        Label("测试连接", systemImage: "network")
                        Spacer()
                        if testState == .testing {
                            ProgressView()
                                .controlSize(.small)
                        }
                        Text(testState.title)
                            .font(.subheadline)
                            .foregroundStyle(testState.color)
                    }
                }
                .disabled(testState == .testing)
            }
        }
        .navigationTitle("服务器")
        .navigationBarTitleDisplayMode(.inline)
        .scrollContentBackground(.hidden)
        .background(CreationTheme.background)
    }

    private var activeServerNameBinding: Binding<String> {
        Binding {
            settings.activeServerProfile?.name ?? ""
        } set: { value in
            settings.renameActiveServer(value)
        }
    }

    private func testConnection() async {
        guard let client = store.makeClient() else {
            testState = .failed("地址无效")
            return
        }

        testState = .testing
        do {
            let count = try await client.checkCreationService()
            testState = .success("\(count) 个项目")
        } catch {
            testState = .failed(connectionFailure(error))
        }
    }
}

private struct DiagnosticsSettingsView: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @State private var didCopyDiagnostics = false
    @State private var pushStatus: PushStatusResponse?
    @State private var pushStatusError: String?
    @State private var pushTestState: TestState = .idle

    var body: some View {
        Form {
            Section("连接状态") {
                diagnosticRow(
                    title: "服务器",
                    detail: connectionDetail,
                    value: connectionStatusValue.title,
                    tint: connectionStatusValue.color
                )

                diagnosticRow(
                    title: "访问密码",
                    detail: accessDetail,
                    value: accessTitle,
                    tint: accessColor
                )
            }

            Section("通知") {
                if let pushStatus {
                    diagnosticRow(
                        title: "通知服务",
                        detail: "已登记 \(pushStatus.deviceCount) 台设备",
                        value: pushStatus.configured ? "已配置" : "未配置",
                        tint: pushStatus.configured ? CreationTheme.accent : .warning
                    )
                } else if let pushStatusError {
                    Text(pushStatusError)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                } else {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在读取推送状态…").font(.footnote).foregroundStyle(.secondary)
                    }
                }

                Button {
                    Task { await sendTestPush() }
                } label: {
                    HStack {
                        Label("发送测试推送", systemImage: "bell.badge")
                        Spacer()
                        if pushTestState == .testing {
                            ProgressView()
                                .controlSize(.small)
                        } else if pushTestState != .idle {
                            Text(pushTestState.title)
                                .font(.footnote)
                                .foregroundStyle(pushTestState.color)
                        }
                    }
                }
                .disabled(pushTestState == .testing || settings.activeServerProfile == nil)
            }

            Section("应用") {
                LabeledContent("版本", value: appVersionLabel)
            }

            Section {
                Button {
                    copyDiagnostics()
                } label: {
                    HStack {
                        Label("复制诊断信息", systemImage: "doc.on.doc")
                        Spacer()
                        if didCopyDiagnostics {
                            Label("已复制", systemImage: "checkmark")
                                .font(.subheadline)
                                .foregroundStyle(CreationTheme.accent)
                        }
                    }
                }
            } footer: {
                Text("请在同一个 Tailscale 专用网络中使用。")
            }
        }
        .navigationTitle("诊断信息")
        .navigationBarTitleDisplayMode(.inline)
        .scrollContentBackground(.hidden)
        .background(CreationTheme.background)
        .task { await loadPushStatus() }
    }

    private func loadPushStatus() async {
        guard let profile = settings.activeServerProfile else { return }
        do {
            pushStatus = try await store.pushStatus(on: profile)
            pushStatusError = nil
        } catch {
            pushStatusError = "没读到通知状态"
        }
    }

    private func sendTestPush() async {
        guard let profile = settings.activeServerProfile else { return }
        CreationNotifications.shared.requestIfNeeded()
        pushTestState = .testing
        do {
            let res = try await store.testPush(on: profile)
            if res.ok {
                pushTestState = .success("已发送")
                Haptics.sent(success: true)
            } else {
                pushTestState = .failed(res.error ?? "发送失败")
                Haptics.sent(success: false)
            }
            await loadPushStatus()
        } catch {
            pushTestState = .failed(error.localizedDescription)
            Haptics.sent(success: false)
        }
    }

    @ViewBuilder
    private func diagnosticRow(title: String, detail: String, value: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title)
                Spacer()
                HStack(spacing: 6) {
                    Circle()
                        .fill(tint)
                        .frame(width: 7, height: 7)
                    Text(value)
                        .foregroundStyle(.secondary)
                }
                .font(.subheadline)
            }

            Text(detail)
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 2)
    }

    private var connectionStatusValue: (title: String, color: Color) {
        connectionStatus(for: store.connectionState)
    }

    private var connectionDetail: String {
        if store.errorMessage?.isEmpty == false {
            return "请检查 Mac 上的拍板和网络连接"
        }
        if let lastSeenAt = store.lastSeenAt {
            return "最近连通：\(lastSeenAt.formatted(.relative(presentation: .named).locale(Locale(identifier: "zh_CN"))))"
        }
        if store.connectionState == "live" {
            return "服务连接正常"
        }
        return "尚未连通"
    }

    private var accessTitle: String {
        if settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "缺少地址"
        }
        if settings.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "未设置"
        }
        return "已设置"
    }

    private var accessColor: Color {
        if settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .danger
        }
        if settings.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .warning
        }
        return CreationTheme.accent
    }

    private var accessDetail: String {
        if settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "请先配置 Mac 服务地址"
        }
        if settings.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "可信网络中可选；共享访问前建议设置"
        }
        return "请求会携带当前服务器的访问密码"
    }

    private var appVersionLabel: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String

        if let version, !version.isEmpty {
            if let build, !build.isEmpty, build != version {
                return "v\(version) (\(build))"
            }
            return "v\(version)"
        }
        if let build, !build.isEmpty {
            return "Build \(build)"
        }
        return "未知"
    }

    private func copyDiagnostics() {
        UIPasteboard.general.string = diagnosticReport()
        didCopyDiagnostics = true
        Haptics.sent(success: true)
        Task {
            try? await Task.sleep(for: .seconds(2))
            await MainActor.run {
                didCopyDiagnostics = false
            }
        }
    }

    private func diagnosticReport() -> String {
        let profile = settings.activeServerProfile
        let tokenState = settings.accessToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "not set" : "set"

        return """
        Shizhen iOS Diagnostics
        Generated: \(formatDiagnosticDate(Date()))
        App: \(appVersionLabel)
        Active server: \(profile?.displayName ?? "None")
        Server URL: \(settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "not configured" : settings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines))
        Effective URL: \(store.makeClient()?.baseURL.absoluteString ?? "not configured")
        Access token: \(tokenState)
        Connection: \(store.connectionState)
        """
    }
}

private struct SettingsSummaryRow: View {
    let title: String
    let value: String
    let systemImage: String
    let tint: Color
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: systemImage)
                .font(.body.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 30, height: 30)
                .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 7, style: .continuous))

            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).foregroundStyle(.primary)
                    Text(value).font(.subheadline).foregroundStyle(.secondary)
                }
            } else {
                Text(title).foregroundStyle(.primary)
                Spacer(minLength: 12)
                Text(value).font(.subheadline).foregroundStyle(.secondary)
            }
        }
    }
}

func connectionStatus(for state: String) -> (title: String, color: Color) {
    switch state {
    case "live": ("已连接 Mac", CreationTheme.accent)
    case "reconnecting": ("重连中", .warning)
    case "connecting": ("连接中", .warning)
    case "offline": ("离线", .danger)
    case "unconfigured": ("未配置", .danger)
    default: ("未知", .secondary)
    }
}

private func formatDiagnosticDate(_ date: Date) -> String {
    ISO8601DateFormatter().string(from: date)
}

enum TestState: Equatable {
    case idle
    case testing
    case success(String)
    case failed(String)

    var title: String {
        switch self {
        case .idle: "未测试"
        case .testing: "测试中"
        case let .success(message): message
        case let .failed(message): message
        }
    }

    var color: Color {
        switch self {
        case .idle, .testing: .secondary
        case .success: CreationTheme.accent
        case .failed: .danger
        }
    }
}

func connectionFailure(_ error: Error) -> String {
    if let urlError = error as? URLError {
        switch urlError.code {
        case .cannotConnectToHost: return "连不上 Mac，请确认拍板已打开"
        case .cannotFindHost, .timedOut, .notConnectedToInternet: return "找不到 Mac，请检查网络和地址"
        case .userAuthenticationRequired: return "请检查访问密码"
        default: break
        }
    }
    let message = error.localizedDescription.lowercased()
    if ["401", "403", "unauthorized", "令牌", "token"].contains(where: message.contains) {
        return "请检查访问密码"
    }
    return "连接失败，请检查 Mac 上的拍板"
}
