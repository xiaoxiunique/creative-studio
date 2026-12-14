import SwiftUI

/// ＋ in creation mode: settle style, ratio and voice, then say what to
/// make; the server names and files it.
struct NewProjectSheet: View {
    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    let onCreated: (String) -> Void

    @State private var spec = CreationSpec()
    @State private var styles: [CreationStyle] = []
    @State private var voices: [CreationVoice] = []
    @State private var models: [CreationModelOption] = []
    @State private var selectedModel = ""
    @State private var request = ""
    @State private var isSubmitting = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    section("风格") {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: 10) {
                                StyleCard(title: "自由发挥", selected: spec.style == nil) {
                                    LinearGradient(
                                        colors: [Color.white.opacity(0.14), Color.white.opacity(0.06)],
                                        startPoint: .topLeading, endPoint: .bottomTrailing
                                    )
                                    .overlay(Image(systemName: "sparkles").font(.system(size: 26)).foregroundStyle(.secondary))
                                } action: { spec.style = nil }
                                ForEach(styles) { style in
                                    StyleCard(title: style.title, selected: spec.style == style.id) {
                                        styleThumbnail(style)
                                    } action: { spec.style = style.id }
                                }
                            }
                            .padding(.horizontal, 16)
                        }
                        .padding(.horizontal, -16)
                        Text(styleNote)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    section("比例") {
                        Picker("比例", selection: $spec.ratio) {
                            ForEach(CreationSpec.ratios, id: \.id) { Text($0.title).tag($0.id) }
                        }
                        .pickerStyle(.segmented)
                    }

                    section("配音") {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(voices) { voice in
                                    VoiceChip(voice: voice, selected: spec.voice == voice.id) { spec.voice = voice.id }
                                }
                            }
                        }
                    }

                    if !models.isEmpty {
                        section("模型") {
                            Picker("模型", selection: $selectedModel) {
                                ForEach(models) { m in
                                    Text(m.label).tag(m.id)
                                }
                            }
                            .pickerStyle(.menu)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 8)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        }
                    }

                    section("想做什么") {
                        TextField("比如：做一个 30 秒的搬小书宣传片，节奏轻快", text: $request, axis: .vertical)
                            .lineLimit(4...10)
                            .focused($focused)
                            .padding(12)
                            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        HStack {
                            CreationVoiceButton { text in
                                request = request.isEmpty ? text : request + text
                            }
                            Spacer()
                            if let error {
                                Text(error).font(.footnote).foregroundStyle(.red).lineLimit(2)
                            }
                        }
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(CreationTheme.background.ignoresSafeArea())
            .navigationTitle("新建项目")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button {
                        submit()
                    } label: {
                        if isSubmitting { ProgressView() } else { Text("开始做").bold() }
                    }
                    .disabled(request.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || isSubmitting)
                }
            }
            .task {
                voices = (try? await creation.voices()).flatMap { $0.isEmpty ? nil : $0 } ?? CreationVoice.fallback
                spec.voice = CreationSpec.voice(spec.voice, in: voices)
                styles = (try? await creation.styles()) ?? []
                models = (try? await creation.models()) ?? []
            }
        }
    }

    private var styleNote: String {
        guard let id = spec.style, let style = styles.first(where: { $0.id == id }) else {
            return "不参考仓库里已有的视频，按内容重新设计。"
        }
        return style.summary
    }

    private func section(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title).font(.system(size: 13, weight: .semibold)).foregroundStyle(.secondary)
            content()
        }
    }

    @ViewBuilder
    private func styleThumbnail(_ style: CreationStyle) -> some View {
        if let cover = style.cover {
            CreationThumbnail(url: creation.client?.mediaURL(style.project, path: cover), name: style.project)
        } else {
            VideoThumbnail(url: style.output.flatMap { creation.client?.mediaURL(style.project, path: $0) }, name: style.project, at: 3)
        }
    }

    private func submit() {
        CreationNotifications.shared.requestIfNeeded()
        isSubmitting = true
        error = nil
        Task {
            do {
                let name = try await creation.create(
                    request: request.trimmingCharacters(in: .whitespacesAndNewlines),
                    spec: spec,
                    model: selectedModel.isEmpty ? nil : selectedModel
                )
                dismiss()
                onCreated(name)
            } catch {
                self.error = error.localizedDescription
            }
            isSubmitting = false
        }
    }
}

/// One style to pick: a cover-shaped thumbnail with its name under it.
private struct StyleCard<Thumbnail: View>: View {
    let title: String
    let selected: Bool
    @ViewBuilder let thumbnail: Thumbnail
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 6) {
                thumbnail
                    .frame(width: 96, height: 128)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(selected ? CreationTheme.accent : CreationTheme.stroke, lineWidth: selected ? 3 : 1)
                    )
                    .overlay(alignment: .topTrailing) {
                        if selected {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 18))
                                .foregroundStyle(.white, CreationTheme.accent)
                                .padding(5)
                        }
                    }
                Text(title)
                    .font(.system(size: 12, weight: selected ? .semibold : .regular))
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .frame(width: 96, alignment: .leading)
            }
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// One voice in the row: its name, and where it comes from.
private struct VoiceChip: View {
    let voice: CreationVoice
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            VStack(alignment: .leading, spacing: 1) {
                Text(voice.title).font(.system(size: 14, weight: selected ? .semibold : .regular))
                if !voice.summary.isEmpty {
                    Text(voice.summary).font(.system(size: 10.5)).foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 7)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(selected ? CreationTheme.accent.opacity(0.18) : Color.clear)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(selected ? CreationTheme.accent : CreationTheme.stroke, lineWidth: selected ? 2 : 1)
            )
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
