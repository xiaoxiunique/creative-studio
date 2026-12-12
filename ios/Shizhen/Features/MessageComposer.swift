import PhotosUI
import SwiftUI

struct MessageComposer: View {
  @Environment(Studio.self) private var studio
  let project: String
  let typing: FocusState<Bool>.Binding
  @AppStorage private var draft: String
  @State private var selection: [PhotosPickerItem] = []
  @State private var camera = false
  @State private var importing = false
  @State private var voice = VoiceMemo()
  @State private var starting = false

  init(project: String, typing: FocusState<Bool>.Binding) {
    self.project = project
    self.typing = typing
    _draft = AppStorage(wrappedValue: "", "ideaDraft." + project)
  }

  private var files: [Take] { studio.attachments[project] ?? [] }
  private var text: String { draft.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var hasContent: Bool { !files.isEmpty || !text.isEmpty }

  var body: some View {
    VStack(spacing: 7) {
      if !files.isEmpty || importing {
        ScrollView(.horizontal) {
          HStack {
            ForEach(files, id: \.url) { file in
              MessagePreview(kind: file.kind, local: file.url)
                .frame(width: 72, height: 72).clipShape(RoundedRectangle(cornerRadius: 12))
                .overlay(alignment: .topTrailing) {
                  Button { remove(file) } label: {
                    Image(systemName: "xmark.circle.fill").symbolRenderingMode(.palette)
                      .foregroundStyle(.white, .black.opacity(0.6)).padding(4)
                  }.accessibilityLabel("移除" + file.kind.label)
                }
            }
            if importing { ProgressView("正在读取…").font(.caption).padding(8) }
          }.padding(.horizontal, 14)
        }.scrollIndicators(.hidden)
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
          }.frame(height: 44)
        } else {
          PhotosPicker(selection: $selection, maxSelectionCount: max(1, 12 - files.count),
            selectionBehavior: .ordered, matching: .any(of: [.images, .videos]), preferredItemEncoding: .current) {
            Image(systemName: "photo.on.rectangle").font(.title3).frame(width: 42, height: 44)
          }.accessibilityLabel("选择照片或视频").disabled(importing || files.count >= 12)
          HStack(alignment: .bottom, spacing: 3) {
            TextField("发个想法或链接…", text: $draft, axis: .vertical)
              .lineLimit(1...5).focused(typing).padding(.vertical, 11).padding(.leading, 14)
            if hasContent {
              Button(action: send) {
                Image(systemName: "arrow.up").font(.body.bold()).foregroundStyle(.white)
                  .frame(width: 35, height: 35).background(Color.ember, in: Circle())
              }.accessibilityLabel("发送").disabled(importing || starting).padding(5)
            } else {
              Button { camera = true } label: {
                Image(systemName: "camera").font(.title3).frame(width: 44, height: 44)
              }.accessibilityLabel("拍照或录像")
            }
          }.background(.white, in: RoundedRectangle(cornerRadius: 23))
          Button {
            typing.wrappedValue = false
            starting = true
            Task {
              defer { starting = false }
              do {
                try await voice.start()
                if studio.projectId != project || studio.tab != 0 { voice.cancel() }
              } catch { studio.report(error) }
            }
          } label: {
            Image(systemName: "mic").font(.title3).frame(width: 40, height: 44)
          }.accessibilityLabel("录语音").disabled(starting || importing || files.count >= 12)
        }
      }.padding(.horizontal, 12)
    }
    .padding(.vertical, 7)
    .background(.ultraThinMaterial)
    .onDisappear { voice.cancel() }
    .fullScreenCover(isPresented: $camera) {
      CameraView(script: nil) { result in
        camera = false
        if let result { studio.attachments[project, default: []].append(result) }
      }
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
      for file in files {
        try studio.save(kind: file.kind, project: project, file: file.url)
        remove(file)
      }
      if !text.isEmpty {
        let link = !text.contains(where: \.isWhitespace) && ["http", "https"].contains(URL(string: text)?.scheme?.lowercased())
        try studio.save(kind: link ? .link : .note, project: project, text: text)
        draft = ""
      }
    } catch { studio.report(error) }
  }
}
