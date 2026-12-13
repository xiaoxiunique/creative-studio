import PhotosUI
import SwiftUI

struct MessageComposer: View {
  @Environment(Studio.self) private var studio
  let project: String
  let typing: FocusState<Bool>.Binding
  @Binding var suggestedDraft: String
  @AppStorage private var draft: String
  @State private var selection: [PhotosPickerItem] = []
  @State private var camera = false
  @State private var importing = false
  @State private var voice = VoiceMemo()
  @State private var starting = false

  init(project: String, typing: FocusState<Bool>.Binding, suggestedDraft: Binding<String> = .constant("")) {
    self.project = project
    self.typing = typing
    _suggestedDraft = suggestedDraft
    _draft = AppStorage(wrappedValue: "", "ideaDraft." + project)
  }

  private var files: [Take] { studio.attachments[project] ?? [] }
  private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var hasContent: Bool { !files.isEmpty || !text.isEmpty }

  var body: some View {
    VStack(spacing: 8) {
      if !files.isEmpty || importing {
        VStack(alignment: .leading, spacing: 5) {
          if !files.isEmpty {
            Text("已选 \(files.count) 份素材 · 将一并发送")
              .font(.caption2).foregroundStyle(.secondary).padding(.horizontal, 16)
          }
          ScrollView(.horizontal) {
            HStack(spacing: 8) {
              ForEach(files, id: \.url) { file in
                MessagePreview(kind: file.kind, local: file.url)
                  .frame(width: 68, height: 68).clipShape(RoundedRectangle(cornerRadius: 12))
                  .overlay(alignment: .topTrailing) {
                    Button { remove(file) } label: {
                      Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                        .foregroundStyle(.white, .black.opacity(0.6)).padding(4)
                    }.accessibilityLabel("移除" + file.kind.label)
                  }
              }
              if importing { ProgressView("正在读取…").font(.caption).padding(8) }
            }.padding(.horizontal, 16)
          }.scrollIndicators(.hidden)
        }
      }
      HStack(alignment: .bottom, spacing: 8) {
        if voice.recording {
          Button("取消") { voice.cancel() }.frame(height: 44)
          Spacer()
          Label("正在录音", systemImage: "waveform").foregroundStyle(.red).frame(height: 44)
          Spacer()
          Button("完成") {
            do {
              studio.attachments[project, default: []].append(Take(kind: .voice, url: try voice.stop()))
            } catch { studio.report(error) }
          }.fontWeight(.semibold).foregroundStyle(Color.ember).frame(height: 44)
        } else {
          PhotosPicker(selection: $selection, maxSelectionCount: max(1, 12 - files.count),
            selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current) {
            Image(systemName: "photo.on.rectangle").font(.title3).frame(width: 40, height: 44)
          }.accessibilityLabel("选择照片或视频").disabled(importing || files.count >= 12)
          HStack(alignment: .bottom, spacing: 3) {
            TextField("发个想法、素材或链接…", text: $draft, axis: .vertical)
              .lineLimit(1...5).focused(typing).padding(.vertical, 11).padding(.leading, 14)
            Button { camera = true } label: {
              Image(systemName: "camera").font(.title3).foregroundStyle(.secondary).frame(width: 42, height: 44)
            }.accessibilityLabel("拍照或录像").disabled(importing || files.count >= 12)
          }
          .background(.white, in: RoundedRectangle(cornerRadius: 23))
          .overlay(RoundedRectangle(cornerRadius: 23).stroke(.black.opacity(0.055)))
          if hasContent {
            Button(action: send) {
              Image(systemName: "arrow.up").font(.body.bold()).foregroundStyle(.white)
                .frame(width: 40, height: 40).background(Color.ember, in: Circle())
            }.accessibilityLabel("发送").disabled(importing || starting).padding(.bottom, 2)
          } else {
            Button {
              typing.wrappedValue = false
              starting = true
              Task {
                defer { starting = false }
                do {
                  try await voice.start()
                  if studio.projectId != project || studio.activeSheet != nil { voice.cancel() }
                } catch { studio.report(error) }
              }
            } label: {
              Image(systemName: "mic").font(.title3).frame(width: 40, height: 44)
            }.accessibilityLabel("录语音").disabled(starting || importing || files.count >= 12)
          }
        }
      }.padding(.horizontal, 12)
    }
    .padding(.top, 8)
    .padding(.bottom, 10)
    .background(Color.canvas)
    .overlay(alignment: .top) { Rectangle().fill(.black.opacity(0.05)).frame(height: 0.5) }
    .onDisappear { voice.cancel() }
    .fullScreenCover(isPresented: $camera) {
      CameraView(script: nil) { result in
        camera = false
        if let result { studio.attachments[project, default: []].append(result) }
      }
    }
    .onChange(of: suggestedDraft) { _, value in
      guard !value.isEmpty else { return }
      draft = value
      suggestedDraft = ""
    }
    .onChange(of: selection) { _, items in
      guard !items.isEmpty else { return }
      importing = true
      Task {
        defer { importing = false; selection = [] }
        for item in items {
          do {
            guard let file = try await item.loadTransferable(type: MediaFile.self) else {
              throw StudioError.message("素材格式不支持")
            }
            let movie = item.supportedContentTypes.contains { $0.conforms(to: .movie) }
            let screenshot = item.itemIdentifier.flatMap {
              PHAsset.fetchAssets(withLocalIdentifiers: [$0], options: nil).firstObject
            }?.mediaSubtypes.contains(.photoScreenshot) == true
            let kind: MaterialKind = movie ? .video : (screenshot ? .screenshot : .photo)
            studio.attachments[project, default: []].append(Take(kind: kind, url: file.url))
          } catch { studio.report(error) }
        }
      }
    }
  }

  private func remove(_ file: Take) {
    studio.attachments[project]?.removeAll { $0.url == file.url }
    try? FileManager.default.removeItem(at: file.url)
  }

  private func send() {
    do {
      let existingIds = Set(studio.media.map(\.id))
      let sentText = text
      var sentFiles = false
      for file in files {
        try studio.save(kind: file.kind, project: project, file: file.url)
        remove(file)
        sentFiles = true
      }
      if !sentText.isEmpty {
        let link = !sentText.contains(where: \.isWhitespace) && ["http", "https"].contains(URL(string: sentText)?.scheme?.lowercased())
        try studio.save(kind: link ? .link : .note, project: project, text: sentText)
        draft = ""
      }
      let targetProject = project
      let shouldReply = sentFiles || !sentText.isEmpty
      if shouldReply {
        Task {
          await studio.drain()
          let newIds = studio.materials
            .filter { $0.projectId == targetProject && !existingIds.contains($0.id) }
            .map(\.id)
          await studio.requestReply(project: targetProject, text: sentText.isEmpty ? nil : sentText, materialIds: newIds)
        }
      }
    } catch { studio.report(error) }
  }
}
