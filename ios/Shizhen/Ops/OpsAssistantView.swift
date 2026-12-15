import SwiftUI

/// 运营助手: one conversation that sees every topic, driven by Claude or Codex.
struct OpsAssistantView: View {
    @Environment(CreationStore.self) private var creation
    @AppStorage("ops.assistant.agent") private var agent = "claude"
    @State private var assistant: OpsAssistant?
    @State private var loadFailed = false
    @State private var text = ""
    @State private var sending = false
    @State private var error: String?
    @State private var askReset = false
    @FocusState private var typing: Bool

    private var busy: Bool { assistant?.busy ?? false }

    private var canSend: Bool {
        assistant != nil && !sending && !busy && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        Group {
            if let assistant {
                conversation(assistant)
            } else if loadFailed {
                LoadFailure(title: "没连上运营助手", retry: load)
            } else {
                ProgressView().tint(CreationTheme.accent)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(CreationTheme.background.ignoresSafeArea())
        .safeAreaInset(edge: .bottom) { if assistant != nil { composer } }
        .navigationTitle("运营助手")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) { menu }
        }
        .confirmationDialog("开始新对话？", isPresented: $askReset, titleVisibility: .visible) {
            Button("新对话", role: .destructive) {
                Task {
                    do {
                        try await creation.resetOpsAssistant()
                        error = nil
                    } catch {
                        self.error = error.localizedDescription
                    }
                    await load()
                }
            }
        } message: {
            Text("现在这段对话会收起，助手从头开始。")
        }
        // Restarts when it starts or stops working: every 2 s while busy,
        // every 15 s otherwise, only while the page is on screen.
        .task(id: busy) {
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(for: .seconds(OpsAssistantChat.pollSeconds(busy: busy)))
            }
        }
    }

    private var menu: some View {
        Menu {
            Picker("由谁来答", selection: $agent) {
                ForEach(OpsAssistantChat.agents, id: \.self) { a in
                    Text(OpsAssistantChat.agentName(a) ?? a).tag(a)
                }
            }
            Divider()
            Button("新对话", systemImage: "square.and.pencil") { askReset = true }
                .disabled(busy || (assistant?.messages.isEmpty ?? true))
        } label: {
            Label("更多", systemImage: "ellipsis.circle")
        }
        .accessibilityIdentifier("ops-assistant-menu")
    }

    private func conversation(_ assistant: OpsAssistant) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if assistant.messages.isEmpty {
                        intro
                    }
                    ForEach(Array(assistant.messages.enumerated()), id: \.offset) { _, message in
                        OpsAssistantBubble(message: message, progress: assistant.progress)
                    }
                    if assistant.busy && !(assistant.messages.last.map { !$0.isMine && $0.isWorking } ?? false) {
                        working(OpsAssistantChat.waiting(assistant.progress))
                    }
                    Color.clear.frame(height: 1).id("end")
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
            .defaultScrollAnchor(.bottom)
            .onChange(of: assistant.messages.count) { _, _ in withAnimation { proxy.scrollTo("end", anchor: .bottom) } }
            .onChange(of: assistant.messages.last?.text) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
        }
    }

    private var intro: some View {
        VStack(alignment: .leading, spacing: 14) {
            Image(systemName: "sparkles")
                .font(.title2.weight(.semibold))
                .foregroundStyle(CreationTheme.accent)
                .frame(width: 48, height: 48)
                .background(CreationTheme.accent.opacity(0.14), in: Circle())
            VStack(alignment: .leading, spacing: 4) {
                Text("问运营助手").font(.title3.weight(.semibold))
                Text("它看得到所有选题：能查情况、新建和修改选题，也能替你给某个选题的运营 AI 传话。")
                    .font(.subheadline)
                    .foregroundStyle(CreationTheme.secondaryText)
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(OpsAssistantChat.suggestions, id: \.self) { s in
                    Button {
                        text = s
                        typing = true
                    } label: {
                        HStack(spacing: 8) {
                            Text(s).font(.subheadline)
                            Spacer(minLength: 0)
                            Image(systemName: "arrow.up.left").font(.caption.weight(.semibold))
                                .foregroundStyle(CreationTheme.secondaryText)
                        }
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("ops-assistant-suggestion")
                }
            }
        }
        .padding(.top, 12)
    }

    private func working(_ line: String) -> some View {
        HStack(spacing: 8) {
            ProgressView().controlSize(.small).tint(CreationTheme.accent)
            Text(line).font(.footnote).foregroundStyle(CreationTheme.secondaryText).lineLimit(2)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(CreationTheme.card, in: BubbleShape(mine: false))
    }

    private var composer: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let error {
                HStack {
                    Text(error).foregroundStyle(.danger)
                    Spacer()
                    Button { self.error = nil } label: {
                        Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel("关闭")
                }
                .font(.footnote)
                .padding(.leading, 12)
                .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12))
            }
            HStack(alignment: .bottom, spacing: 8) {
                CreationVoiceButton { text += $0 }
                TextField(busy ? "它在干活，等它说完" : "问 \(OpsAssistantChat.agentName(agent) ?? "助手")…", text: $text, axis: .vertical)
                    .lineLimit(1...5).font(.subheadline)
                    .focused($typing)
                    .padding(.horizontal, 12).padding(.vertical, 8).frame(minHeight: 44)
                    .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                    .accessibilityIdentifier("ops-assistant-input")
                Button(action: send) {
                    ComposerIconLabel(systemImage: "arrow.up", isLoading: sending, variant: .filledCircle, isActive: canSend || sending)
                }
                .tint(CreationTheme.accent)
                .disabled(!canSend)
                .accessibilityLabel("发送")
                .accessibilityIdentifier("ops-assistant-send")
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(CreationTheme.background)
    }

    private func send() {
        let draft = text
        let message = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !message.isEmpty else { return }
        sending = true
        Task {
            do {
                try await creation.sayOpsAssistant(message, agent: agent)
                if text == draft { text = "" }
                error = nil
            } catch {
                self.error = error.localizedDescription
            }
            await load()
            sending = false
        }
    }

    private func load() async {
        do {
            let next = try await creation.opsAssistant()
            if next != assistant { assistant = next }
            loadFailed = false
        } catch {
            if assistant == nil { loadFailed = true }
        }
    }
}

/// One message: the user's on the right, the agent's in Markdown on the left
/// under who answered and when.
private struct OpsAssistantBubble: View {
    let message: OpsAssistantMessage
    let progress: String?

    var body: some View {
        if message.isMine {
            HStack {
                Spacer(minLength: 56)
                Text(message.text)
                    .font(.subheadline)
                    .foregroundStyle(CreationTheme.onAccent)
                    .textSelection(.enabled)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(CreationTheme.myBubble, in: BubbleShape(mine: true))
            }
        } else {
            VStack(alignment: .leading, spacing: 4) {
                Text(OpsAssistantChat.caption(message))
                    .font(.caption2)
                    .foregroundStyle(CreationTheme.secondaryText)
                    .padding(.leading, 4)
                HStack {
                    VStack(alignment: .leading, spacing: 6) {
                        if !message.text.isEmpty {
                            // Lists and tables are common in its answers.
                            AssistantText(message.text)
                                .foregroundStyle(message.failed ? .danger : .primary)
                                .textSelection(.enabled)
                        }
                        if message.isWorking {
                            HStack(spacing: 6) {
                                ProgressView().controlSize(.small).tint(CreationTheme.accent)
                                Text(OpsAssistantChat.waiting(progress))
                                    .font(.footnote)
                                    .foregroundStyle(CreationTheme.secondaryText)
                                    .lineLimit(2)
                            }
                        }
                    }
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .background(CreationTheme.card, in: BubbleShape(mine: false))
                    Spacer(minLength: 40)
                }
            }
        }
    }
}
