import SwiftUI

/// Tap to talk, tap again to turn it into text (amux's voice relay, as the
/// coding composer uses). Raising `listenSignal` starts listening as if
/// tapped. Starting and stopping buzz; while it listens a ring pulses out.
struct CreationVoiceButton: View {
    @Environment(AppSettings.self) private var settings
    @Environment(ServerStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var listenSignal = 0
    let onText: (String) -> Void

    @State private var service = VoiceTranscriptionService()
    @State private var phase: Phase = .idle
    @State private var error: String?

    private enum Phase { case idle, recording, transcribing }

    var body: some View {
        Button(action: toggle) {
            // The coding composer's round buttons.
            ComposerIconLabel(
                systemImage: phase == .recording ? "stop.fill" : "mic",
                isLoading: phase == .transcribing,
                variant: phase == .recording ? .filledCircle : .softCircle
            )
            .background { if phase == .recording, !reduceMotion { ListeningRing() } }
            .scaleEffect(phase == .recording ? 1.08 : 1)
            .animation(.spring(response: 0.3, dampingFraction: 0.6), value: phase)
        }
        .buttonStyle(.plain)
        .disabled(phase == .transcribing)
        .accessibilityLabel(phase == .recording ? "结束说话" : "语音输入")
        .alert("语音没识别出来", isPresented: Binding(get: { error != nil }, set: { if !$0 { error = nil } })) {
            Button("好", role: .cancel) {}
        } message: {
            Text(error ?? "")
        }
        .onChange(of: listenSignal) { _, _ in
            if phase == .idle { toggle() }
        }
        .onDisappear { service.cancel() }
    }

    private func toggle() {
        switch phase {
        case .idle:
            guard let baseURL = store.makeClient()?.baseURL else { return }
            Haptics.confirmed()
            phase = .recording
            Task {
                do {
                    try await service.start(baseURL: baseURL, token: settings.accessToken)
                } catch {
                    self.error = error.localizedDescription
                    phase = .idle
                }
            }
        case .recording:
            Haptics.tapped()
            phase = .transcribing
            Task {
                do {
                    let text = try await service.finish().trimmingCharacters(in: .whitespacesAndNewlines)
                    if !text.isEmpty { onText(text) }
                } catch {
                    self.error = error.localizedDescription
                }
                phase = .idle
            }
        case .transcribing:
            break
        }
    }
}

/// Rings spreading out from the button while it listens.
private struct ListeningRing: View {
    @State private var spread = false

    var body: some View {
        Circle()
            .stroke(CreationTheme.accent.opacity(0.6), lineWidth: 2)
            .scaleEffect(spread ? 1.7 : 1)
            .opacity(spread ? 0 : 1)
            .onAppear {
                withAnimation(.easeOut(duration: 1.1).repeatForever(autoreverses: false)) { spread = true }
            }
    }
}
