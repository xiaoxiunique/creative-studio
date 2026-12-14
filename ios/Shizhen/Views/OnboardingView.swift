import AVFoundation
import SwiftUI
import UIKit

struct OnboardingView: View {
    var body: some View {
        PairingScanView(mode: .onboarding)
    }
}

enum PairingScanMode: Equatable {
    case onboarding
    case settings
}

struct PairingScanView: View {
    let mode: PairingScanMode

    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    @State private var cameraState: CameraState = .checking
    @State private var scanError: String?
    @State private var lastRejectedPayload: String?
    @State private var lastRejectedAt: Date = .distantPast
    @State private var hasPaired = false

    @State private var isManualExpanded = false
    @State private var manualURL = ""
    @State private var manualToken = ""
    @State private var manualTestState: TestState = .idle
    @FocusState private var focusedField: Field?

    private enum Field {
        case serverURL
        case accessToken
    }

    private enum CameraState: Equatable {
        case checking
        case needsPermission
        case scanning
        case denied
        case unavailable(String)
    }

    private var trimmedManualURL: String {
        manualURL.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSubmitManual: Bool {
        !trimmedManualURL.isEmpty
    }

    var body: some View {
        NavigationStack {
            ZStack {
                AgentMonitorTheme.backgroundGradient(for: colorScheme)
                    .ignoresSafeArea()

                ScrollView {
                    VStack(alignment: .leading, spacing: 20) {
                        header
                        scannerCard
                        if let scanError {
                            scanErrorBanner(scanError)
                        }
                        manualSection
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, mode == .onboarding ? 24 : 12)
                    .padding(.bottom, 32)
                }
                .scrollDismissesKeyboard(.interactively)
            }
            .navigationTitle(mode == .settings ? "扫码连接" : "")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if mode == .settings {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("取消") { dismiss() }
                    }
                }
            }
        }
        .preferredColorScheme(mode == .onboarding ? .dark : nil)
        .onAppear {
            if manualURL.isEmpty {
                manualURL = settings.serverURL
                manualToken = settings.accessToken
            }
        }
        .task {
            await prepareCamera(requestIfNeeded: true)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                Task { await prepareCamera(requestIfNeeded: false) }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            if mode == .onboarding {
                HStack(spacing: 10) {
                    Image(systemName: "qrcode.viewfinder")
                        .font(.system(size: 28, weight: .semibold))
                        .foregroundStyle(CreationTheme.accent)
                    Text("连接你的 Mac")
                        .font(.system(size: 28, weight: .bold))
                        .foregroundStyle(.primary)
                }
            }

            Text("在 Mac 上打开拾帧，进入「设置 → 连接手机」，扫描二维码即可自动连接。手机和 Mac 需要登录同一个 Tailscale 网络。")
                .font(.system(size: 14))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private var scannerCard: some View {
        ZStack {
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(colorScheme == .dark ? Color.black.opacity(0.45) : Color(.secondarySystemBackground))

            switch cameraState {
            case .checking:
                VStack(spacing: 12) {
                    ProgressView()
                    Text("正在准备相机…")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(24)

            case .needsPermission:
                cameraStatusPlaceholder(
                    symbol: "camera.viewfinder",
                    tint: CreationTheme.accent,
                    title: "允许使用相机扫码",
                    message: "需要开启相机权限才能直接扫描 Mac 上的配对二维码。",
                    actionTitle: "开启相机"
                ) {
                    Task { await prepareCamera(requestIfNeeded: true) }
                }

            case .scanning:
                ZStack {
                    QRScannerView(
                        isPaused: hasPaired,
                        onScan: handleScannedPayload,
                        onUnavailable: { reason in
                            cameraState = .unavailable(reason)
                        }
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))

                    ScannerReticleOverlay()

                    VStack {
                        Spacer()
                        Text("将 Mac 屏幕上的配对二维码放入框内")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(.black.opacity(0.55), in: Capsule())
                            .padding(.bottom, 16)
                    }
                }

            case .denied:
                cameraStatusPlaceholder(
                    symbol: "camera.badge.ellipsis",
                    tint: .orange,
                    title: "相机权限未开启",
                    message: "你关闭了拾帧的相机权限，暂时无法扫码。请前往系统设置打开相机权限，或展开下方「手动输入」连接。",
                    actionTitle: "去系统设置开启"
                ) {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        openURL(url)
                    }
                }

            case let .unavailable(reason):
                cameraStatusPlaceholder(
                    symbol: "qrcode.viewfinder",
                    tint: CreationTheme.accent,
                    title: "当前设备无法打开相机扫码",
                    message: reason,
                    actionTitle: nil,
                    action: nil
                )
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 310)
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .stroke(AgentMonitorTheme.separator(for: colorScheme), lineWidth: 1)
        )
        .shadow(color: AgentMonitorTheme.cardShadow(for: colorScheme), radius: 12, x: 0, y: 5)
    }

    private func cameraStatusPlaceholder(
        symbol: String,
        tint: Color,
        title: String,
        message: String,
        actionTitle: String?,
        action: (() -> Void)?
    ) -> some View {
        VStack(spacing: 12) {
            Image(systemName: symbol)
                .font(.system(size: 40, weight: .medium))
                .foregroundStyle(tint)

            Text(title)
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(.primary)
                .multilineTextAlignment(.center)

            Text(message)
                .font(.system(size: 13))
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 12)

            if let actionTitle, let action {
                Button(action: action) {
                    Text(actionTitle)
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 10)
                        .background(CreationTheme.accent, in: Capsule())
                }
                .buttonStyle(.plain)
                .padding(.top, 4)
            }
        }
        .padding(24)
    }

    private func scanErrorBanner(_ message: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.red)
                .padding(.top, 2)
            Text(message)
                .font(.footnote)
                .foregroundStyle(.red)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(12)
        .background(Color.red.opacity(0.12), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .stroke(Color.red.opacity(0.28), lineWidth: 1)
        )
    }

    private var manualSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.2)) {
                    isManualExpanded.toggle()
                }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "keyboard")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.secondary)
                    Text("手动输入")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.primary)
                    Spacer()
                    Text(isManualExpanded ? "收起" : "备用")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .rotationEffect(.degrees(isManualExpanded ? 90 : 0))
                }
                .padding(16)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("pairing-manual-toggle")

            if isManualExpanded {
                Divider()
                    .padding(.horizontal, 16)

                VStack(alignment: .leading, spacing: 12) {
                    Text("服务器地址")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.secondary)

                    TextField("http://100.x.x.x:8821", text: $manualURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textContentType(.URL)
                        .focused($focusedField, equals: .serverURL)
                        .submitLabel(.next)
                        .onSubmit { focusedField = .accessToken }
                        .onChange(of: manualURL) { _, _ in manualTestState = .idle }
                        .onboardingFieldStyle()

                    SecureField("访问令牌（可选）", text: $manualToken)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .accessToken)
                        .onChange(of: manualToken) { _, _ in manualTestState = .idle }
                        .onboardingFieldStyle()

                    Button {
                        Task { await testManualConnection() }
                    } label: {
                        OnboardingActionLabel(
                            title: "测试连接",
                            systemImage: "wifi",
                            state: manualTestState
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(manualTestState == .testing || !canSubmitManual)

                    if case let .failed(message) = manualTestState {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if case let .success(message) = manualTestState {
                        Text(message)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }

                    Button {
                        submitManualConnection()
                    } label: {
                        Text(mode == .onboarding ? "开始使用" : "保存并连接")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(height: 48)
                            .background(
                                canSubmitManual ? CreationTheme.accent : Color.gray.opacity(0.4),
                                in: RoundedRectangle(cornerRadius: 12, style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSubmitManual)
                    .padding(.top, 2)
                }
                .padding(16)
            }
        }
        .background(AgentMonitorTheme.elevatedSurface(for: colorScheme), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(AgentMonitorTheme.separator(for: colorScheme), lineWidth: 1)
        )
    }

    private func prepareCamera(requestIfNeeded: Bool) async {
        guard QRScannerView.isSupportedAndAvailable else {
            cameraState = .unavailable("请用 iPhone 系统相机扫描 Mac 上的配对二维码，或展开下方「手动输入」填写地址和令牌。")
            return
        }

        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized:
            cameraState = .scanning
        case .notDetermined:
            if requestIfNeeded {
                let granted = await AVCaptureDevice.requestAccess(for: .video)
                if granted {
                    cameraState = QRScannerView.isSupportedAndAvailable
                        ? .scanning
                        : .unavailable("当前设备无法启动扫码相机，请改用系统相机扫码或手动输入。")
                } else {
                    cameraState = .denied
                }
            } else {
                cameraState = .needsPermission
            }
        case .denied, .restricted:
            cameraState = .denied
        @unknown default:
            cameraState = .denied
        }
    }

    private func handleScannedPayload(_ payload: String) {
        guard !hasPaired else { return }
        do {
            let pairing = try PairingLink(rawValue: payload)
            hasPaired = true
            scanError = nil
            store.applyPairing(pairing)
            Haptics.sent(success: true)
            if mode == .settings {
                dismiss()
            }
        } catch {
            let now = Date()
            let isDuplicate = payload == lastRejectedPayload && now.timeIntervalSince(lastRejectedAt) < 2.0
            scanError = error.localizedDescription
            if !isDuplicate {
                lastRejectedPayload = payload
                lastRejectedAt = now
                Haptics.sent(success: false)
            }
        }
    }

    private func testManualConnection() async {
        let trimmedURL = trimmedManualURL
        let trimmedToken = manualToken.trimmingCharacters(in: .whitespacesAndNewlines)

        let targetURL: URL
        let targetToken: String
        if trimmedURL.lowercased().hasPrefix("shizhen://") {
            do {
                let pairing = try PairingLink(rawValue: trimmedURL)
                targetURL = pairing.url
                targetToken = pairing.token
            } catch {
                manualTestState = .failed(error.localizedDescription)
                Haptics.sent(success: false)
                return
            }
        } else {
            guard let url = URL(string: trimmedURL),
                  ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
                  url.host != nil
            else {
                manualTestState = .failed("地址格式不对，请填写以 http:// 或 https:// 开头的地址。")
                Haptics.sent(success: false)
                return
            }
            targetURL = url
            targetToken = trimmedToken
        }

        manualTestState = .testing
        do {
            let count = try await AmuxClient(baseURL: targetURL, token: targetToken).checkCreationService()
            manualTestState = .success("已连接 · \(count) 个项目")
            Haptics.sent(success: true)
        } catch {
            manualTestState = .failed(error.localizedDescription)
            Haptics.sent(success: false)
        }
    }

    private func submitManualConnection() {
        focusedField = nil
        let trimmedURL = trimmedManualURL
        if trimmedURL.lowercased().hasPrefix("shizhen://") {
            do {
                let pairing = try PairingLink(rawValue: trimmedURL)
                store.applyPairing(pairing)
                Haptics.sent(success: true)
                if mode == .settings {
                    dismiss()
                }
            } catch {
                manualTestState = .failed(error.localizedDescription)
                Haptics.sent(success: false)
            }
            return
        }

        settings.serverURL = trimmedURL
        settings.accessToken = manualToken.trimmingCharacters(in: .whitespacesAndNewlines)
        settings.hasCompletedOnboarding = true
        store.start(force: true)
        store.pairingCompletedRevision &+= 1
        Haptics.sent(success: true)
        if mode == .settings {
            dismiss()
        }
    }
}

private struct ScannerReticleOverlay: View {
    var body: some View {
        GeometryReader { proxy in
            let side = min(proxy.size.width, proxy.size.height) * 0.62
            ZStack {
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(CreationTheme.accent.opacity(0.9), lineWidth: 2.5)
                    .frame(width: side, height: side)
                    .shadow(color: CreationTheme.accent.opacity(0.35), radius: 8)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .allowsHitTesting(false)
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
        .frame(height: 44)
        .background(CreationTheme.accent.opacity(0.14), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

private extension View {
    func onboardingFieldStyle() -> some View {
        self
            .font(.system(size: 15))
            .padding(.horizontal, 12)
            .frame(height: 44)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}
