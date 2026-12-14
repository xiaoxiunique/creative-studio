import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A photo or video uploaded ahead of sending; `path` is where it landed on
/// the Mac, and goes into the message text like the coding composer's images.
struct ComposerAttachment: Identifiable, Equatable {
    enum Kind { case image, video }
    let id = UUID()
    let kind: Kind
    var path: String?
    var progress: Double = 0
}

/// What's typed and quoted, and sending it without losing it on failure.
@MainActor
@Observable
final class ComposerModel {
    var text = ""
    var quotes: [CreationQuote] = []
    private(set) var attachments: [ComposerAttachment] = []
    var error: String?
    private(set) var isSending = false

    /// Which version the quote picker browses; quotes keep their own.
    var pickerVersion: String?

    private func key(_ q: CreationQuote) -> String {
        [q.kind.rawValue, q.version, q.segment ?? q.file ?? "", q.at.map { String($0) } ?? ""].joined(separator: "|")
    }

    func isQuoted(_ q: CreationQuote) -> Bool {
        quotes.contains { key($0) == key(q) }
    }

    func add(_ q: CreationQuote) {
        guard !isQuoted(q) else { return }
        quotes.append(q)
    }

    func remove(_ q: CreationQuote) {
        quotes.removeAll { key($0) == key(q) }
    }

    func count(of kind: QuoteKind) -> Int {
        quotes.filter { $0.kind == kind }.count
    }

    var isUploading: Bool {
        attachments.contains { $0.path == nil }
    }

    var canSend: Bool {
        !isSending && !isUploading
            && (!text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !quotes.isEmpty || !attachments.isEmpty)
    }

    /// Uploads now, so sending later only has to carry the path.
    func attach(
        _ kind: ComposerAttachment.Kind,
        upload: (_ progress: @escaping @MainActor (Double) -> Void) async throws -> String
    ) async {
        let item = ComposerAttachment(kind: kind)
        attachments.append(item)
        do {
            let path = try await upload { [weak self] value in
                guard let self, let i = attachments.firstIndex(where: { $0.id == item.id }) else { return }
                attachments[i].progress = value
            }
            guard let i = attachments.firstIndex(where: { $0.id == item.id }) else { return }
            attachments[i].path = path
        } catch {
            attachments.removeAll { $0.id == item.id }
            self.error = kind == .video ? "视频没传上去，再试一次" : "图片没传上去，再试一次"
        }
    }

    func removeAttachment(_ a: ComposerAttachment) {
        attachments.removeAll { $0.id == a.id }
    }

    private var composedText: String {
        ([text.trimmingCharacters(in: .whitespacesAndNewlines)] + attachments.compactMap(\.path))
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
    }

    /// Clears the draft only once the server has it.
    func send(using deliver: (String, [CreationQuote]) async throws -> Void) async -> Bool {
        guard canSend else { return false }
        isSending = true
        defer { isSending = false }
        do {
            try await deliver(composedText, quotes)
            text = ""
            quotes = []
            attachments = []
            error = nil
            return true
        } catch {
            self.error = "没发出去，再试一次"
            return false
        }
    }
}

/// A sent message's uploaded files: the path lines the composer appended,
/// pulled back out so the chat shows the media instead of the paths.
enum SentAttachments {
    struct File: Equatable, Hashable {
        let name: String
        let kind: ComposerAttachment.Kind
    }

    static func split(_ text: String) -> (text: String, files: [File]) {
        var kept: [Substring] = []
        var files: [File] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("/"), let range = trimmed.range(of: "/.cr/uploads/") {
                let name = String(trimmed[range.upperBound...])
                let ext = (name as NSString).pathExtension.lowercased()
                if !name.isEmpty, !name.contains("/"), ["jpg", "png", "mov", "mp4", "m4v"].contains(ext) {
                    files.append(File(name: name, kind: ["jpg", "png"].contains(ext) ? .image : .video))
                    continue
                }
            }
            kept.append(line)
        }
        return (kept.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines), files)
    }
}

/// A video from the library, copied out of the picker's temporary file.
private struct PickedMovie: Transferable {
    let url: URL

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(contentType: .movie) { SentTransferredFile($0.url) } importing: { received in
            let copy = FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString)
                .appendingPathExtension(received.file.pathExtension)
            try FileManager.default.copyItem(at: received.file, to: copy)
            return Self(url: copy)
        }
    }

    var contentType: String {
        switch url.pathExtension.lowercased() {
        case "mp4": "video/mp4"
        case "m4v": "video/x-m4v"
        default: "video/quicktime"
        }
    }
}

private struct PickerReadError: Error {}

extension ComposerModel {
    /// Images go up as compressed JPEGs, like the coding composer's; videos
    /// as the original file.
    func attach(_ item: PhotosPickerItem, using creation: CreationStore) async {
        let isVideo = item.supportedContentTypes.contains { $0.conforms(to: .movie) }
        await attach(isVideo ? .video : .image) { progress in
            let report: @Sendable (Double) -> Void = { value in Task { @MainActor in progress(value) } }
            if isVideo {
                guard let movie = try await item.loadTransferable(type: PickedMovie.self) else { throw PickerReadError() }
                defer { try? FileManager.default.removeItem(at: movie.url) }
                return try await creation.upload(file: movie.url, contentType: movie.contentType, progress: report)
            }
            guard let data = try await item.loadTransferable(type: Data.self),
                  let jpeg = await Task.detached(priority: .userInitiated, operation: {
                      ImageUploadCompressor.compressedJPEGData(from: data)
                  }).value
            else { throw PickerReadError() }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".jpg")
            try jpeg.write(to: file)
            defer { try? FileManager.default.removeItem(at: file) }
            return try await creation.upload(file: file, contentType: "image/jpeg", progress: report)
        }
    }
}

/// The bottom of the chat, built like coding's: `accessory` (quotes, the
/// key row) on top, one field holding voice, text, upload and send, and the
/// rainbow bar of recent projects under it.
struct CreationComposerBar<Accessory: View>: View {
    /// The project this chat is, for the rainbow bar.
    let project: String
    @Bindable var model: ComposerModel
    var focused: FocusState<Bool>.Binding
    let onSend: () -> Void
    @ViewBuilder var accessory: () -> Accessory

    @Environment(CreationStore.self) private var creation
    @State private var picked: PhotosPickerItem?

    var body: some View {
        VStack(spacing: 6) {
            accessory()
            if !model.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(model.attachments) { a in
                            AttachmentChip(attachment: a) { model.removeAttachment(a) }
                        }
                    }
                    .padding(.horizontal, 2)
                }
            }
            HStack(alignment: .bottom, spacing: 6) {
                CreationVoiceButton { text in
                    model.text = model.text.isEmpty ? text : model.text + text
                }
                TextField("说说想怎么改…", text: $model.text, axis: .vertical)
                    .font(.system(size: 15))
                    .lineLimit(1...5)
                    .focused(focused)
                    .padding(.horizontal, 2)
                    .padding(.vertical, 12)
                    .submitLabel(.send)
                    .onSubmit { if model.canSend { onSend() } }
                PhotosPicker(selection: $picked, matching: .any(of: [.images, .videos]), photoLibrary: .shared()) {
                    ComposerIconLabel(systemImage: "photo.on.rectangle", isLoading: false, variant: .softCircle)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("上传图片或视频")
                .onChange(of: picked) { _, item in
                    guard let item else { return }
                    picked = nil
                    Task { await model.attach(item, using: creation) }
                }
                Button(action: onSend) {
                    ComposerIconLabel(
                        systemImage: "arrow.up",
                        isLoading: model.isSending,
                        variant: .filledCircle,
                        isActive: model.canSend || model.isSending
                    )
                }
                .buttonStyle(.plain)
                .disabled(!model.canSend)
                .animation(.easeOut(duration: 0.15), value: model.canSend)
                .accessibilityLabel("发送")
            }
            .padding(.horizontal, 5)
            .frame(minHeight: 44)
            .background(CreationTheme.card, in: RoundedRectangle(cornerRadius: 21, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 21, style: .continuous).stroke(CreationTheme.stroke, lineWidth: 1))
            // Like coding's: out of the way while typing.
            if !focused.wrappedValue {
                CreationRecentBar(current: project)
                    .padding(.top, 4)
            }
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: ChatLayout.columnWidth)
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
        .padding(.bottom, 6)
        .background(CreationTheme.background)
    }
}

/// Coding's rainbow bar, over the five most recently updated projects: tap
/// a stretch of it to open that project.
struct CreationRecentBar: View {
    let current: String
    @Environment(CreationStore.self) private var creation

    static func recent(_ projects: [CreationProject]) -> [CreationProject] {
        Array(projects.sorted { $0.updatedAt > $1.updatedAt }.prefix(5))
    }

    var body: some View {
        let items = Self.recent(creation.state.projects)
        if !items.isEmpty {
            GeometryReader { proxy in
                ZStack {
                    RainbowRecentSessionSwitcherLayout.gradient
                    HStack(spacing: 0) {
                        ForEach(items) { project in
                            Button {
                                guard project.name != current else { return }
                                Haptics.tapped()
                                creation.path = [.project(project.name)]
                            } label: {
                                Color.clear.contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(project.title)
                            .accessibilityAddTraits(project.name == current ? .isSelected : [])
                        }
                    }
                }
                .frame(
                    width: proxy.size.width * RainbowRecentSessionSwitcherLayout.widthFraction,
                    height: RainbowRecentSessionSwitcherLayout.height
                )
                .clipShape(Capsule())
                .frame(maxWidth: .infinity)
            }
            .frame(height: RainbowRecentSessionSwitcherLayout.height)
            .accessibilityIdentifier("creation-recent-bar")
        }
    }
}

private struct AttachmentChip: View {
    let attachment: ComposerAttachment
    let onRemove: () -> Void

    var body: some View {
        HStack(spacing: 5) {
            if attachment.path == nil {
                ProgressView().controlSize(.mini)
            } else {
                Image(systemName: attachment.kind == .video ? "video" : "photo")
                    .font(.system(size: 12, weight: .semibold))
            }
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .monospacedDigit()
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .frame(width: 20, height: 20)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("移除")
        }
        .foregroundStyle(.primary)
        .padding(.leading, 8)
        .padding(.trailing, 2)
        .frame(height: 26)
        .background(CreationTheme.fill, in: Capsule())
    }

    private var label: String {
        let name = attachment.kind == .video ? "视频" : "图片"
        guard attachment.path == nil else { return name }
        return attachment.progress > 0 ? "\(name) \(Int(attachment.progress * 100))%" : "\(name) 读取中"
    }
}
