import SwiftUI

extension Color {
  static let canvas = Color(red: 0.965, green: 0.965, blue: 0.957)
  static let ember = Color(red: 0.96, green: 0.32, blue: 0.12)
}
struct Primary: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.headline).foregroundStyle(.white).frame(maxWidth: .infinity).frame(
      height: 51
    )
    .background(Color(white: 0.11), in: Capsule()).opacity(
      !enabled ? 0.3 : configuration.isPressed ? 0.7 : 1)
  }
}
extension View {
  func card() -> some View {
    padding(18).frame(maxWidth: .infinity, alignment: .leading)
      .background(.white, in: RoundedRectangle(cornerRadius: 22))
      .overlay(RoundedRectangle(cornerRadius: 22).stroke(.black.opacity(0.045)))
  }
}
struct FrameArt: View {
  var symbol = "video.fill"
  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 13).fill(Color(red: 0.99, green: 0.76, blue: 0.55)).frame(
        width: 82, height: 93
      ).rotationEffect(.degrees(-14)).offset(x: -12, y: -2)
      RoundedRectangle(cornerRadius: 13).fill(.white).frame(width: 87, height: 97).shadow(
        color: .black.opacity(0.1), radius: 5, y: 2
      )
      .overlay {
        VStack(spacing: 7) {
          RoundedRectangle(cornerRadius: 9).fill(
            LinearGradient(
              colors: [Color(red: 1, green: 0.56, blue: 0.29), .ember], startPoint: .topLeading,
              endPoint: .bottomTrailing)
          )
          .frame(width: 74, height: 66).overlay {
            Image(systemName: symbol).font(.title).foregroundStyle(.white)
          }
          HStack(spacing: 3) {
            ForEach(0..<9) { i in
              Capsule().fill(Color.ember.opacity(0.65)).frame(
                width: 3, height: [4, 7, 11, 6, 9, 4, 7, 10, 4][i])
            }
          }
        }
      }.rotationEffect(.degrees(10)).offset(x: 6, y: 4)
    }.accessibilityHidden(true)
  }
}
struct StudioTabs: View {
  @Environment(Studio.self) private var studio
  var body: some View {
    @Bindable var studio = studio
    NavigationStack {
      VStack(spacing: 0) {
        if studio.tab != 4 { Header() }
        if studio.state == .offline {
          Text(studio.pendingUploads.isEmpty ? "请检查 Tailscale 和电脑连接" : "本项目有 \(studio.pendingUploads.count) 条待同步 · 连接后自动补传")
            .font(.caption).frame(maxWidth: .infinity).padding(10).background(.orange.opacity(0.12))
        }
        if let busy = studio.busy {
          HStack {
            ProgressView()
            Text(studio.online ? busy : "状态未知")
          }.font(.subheadline).padding(10)
        }
        TabView(selection: $studio.tab) {
          Tab("随记", systemImage: "bubble.left", value: 0) {
            if studio.projectId.isEmpty { page { EmptyView() } }
            else { Conversation(project: studio.projectId).id(studio.projectId).tint(.primary) }
          }
          Tab("素材", systemImage: "square.stack", value: 1) { page { MaterialsView() } }
          Tab("作品", systemImage: "play.rectangle", value: 3) { page { WorksView() } }
          Tab("我", systemImage: "person", value: 4) { Profile().tint(.primary) }
        }.tint(Color.ember)
      }.background(Color.canvas)
        .navigationDestination(for: String.self) { id in WorkDetail(id: id) }
        .toolbar(.hidden, for: .navigationBar)
    }
    .sheet(isPresented: $studio.showProjects) { ProjectsView() }
  }

  @ViewBuilder private func page<Content: View>(@ViewBuilder content: () -> Content) -> some View {
    if studio.projectId.isEmpty {
      ContentUnavailableView {
        Label("还没有项目", systemImage: "folder.badge.plus")
      } description: {
        Text("创建一个项目，开始收集素材。")
      } actions: {
        Button("新建项目") { studio.showProjects = true }.buttonStyle(.bordered)
      }
    } else {
      ScrollView {
        VStack(alignment: .leading, spacing: 18, content: content)
          .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 18).padding(.vertical, 14)
      }.scrollDismissesKeyboard(.interactively).background(Color.canvas).tint(.primary).refreshable {
        await studio.refresh()
        await studio.drain()
      }
    }
  }
}
struct Avatar: View {
  let p: Project
  var color: Color {
    switch p.type {
    case .general: .teal
    case .personalIp: .pink
    case .media: .green
    case .ad: .indigo
    case .hotNews: .orange
    }
  }
  var body: some View {
    Text(String(p.name.prefix(1))).font(.headline).foregroundStyle(.white).frame(
      width: 43, height: 43
    ).background(color, in: Circle())
      .overlay(alignment: .bottomTrailing) {
        Text(p.type == .personalIp ? "人" : String(p.type.title.prefix(1))).font(
          .system(size: 10, weight: .bold)
        )
        .frame(width: 18, height: 18).background(.white, in: Circle()).offset(x: 3, y: 2)
      }
  }
}
struct Header: View {
  @Environment(Studio.self) var studio
  var body: some View {
    HStack(spacing: 12) {
      Button {
        studio.showProjects = true
      } label: {
        HStack(spacing: 12) {
          if let p = studio.current {
            if p.inspiration != nil {
              Image(systemName: "sparkles").font(.title2).foregroundStyle(Color.ember)
                .frame(width: 43, height: 43).background(.orange.opacity(0.12), in: Circle())
            } else { Avatar(p: p) }
          }
          VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 5) {
              Text(studio.current?.name ?? "拾帧").font(.headline).lineLimit(1)
              Image(systemName: "chevron.down").font(.caption.bold()).foregroundStyle(
                .secondary)
            }
            if let p = studio.current {
              Text(p.inspiration == nil ? p.type.title + " · " + p.settings.platform : "不归入任何项目").font(.caption).foregroundStyle(
                .secondary)
            }
          }
        }
      }.accessibilityLabel("切换项目")
      Spacer(minLength: 1)
      if studio.tab == 0, let film = studio.films.first(where: { studio.job($0.id)?.active == true }) {
        NavigationLink(value: film.id) {
          Label("制作中", systemImage: "film").font(.caption.bold()).foregroundStyle(Color.ember)
        }.accessibilityLabel("制作中：" + film.title)
      }
      Button { studio.tab = 4 } label: {
        HStack(spacing: 6) {
          Circle().fill(studio.online ? Color.green : .orange).frame(width: 7, height: 7)
          Text(studio.state.rawValue).font(.caption).foregroundStyle(.secondary)
        }.fixedSize().padding(.horizontal, 11).padding(.vertical, 8)
          .background(.thinMaterial, in: Capsule())
      }.accessibilityHint("查看连接设置")
    }.padding(.horizontal, 20).padding(.vertical, 12)
  }
}
struct SectionTitle: View {
  let label, action: String
  var tap: () -> Void
  var body: some View {
    HStack {
      Text(label).font(.title3.bold())
      Spacer()
      Button(action, action: tap).font(.subheadline).foregroundStyle(.secondary)
    }
  }
}
struct TopicButton: View {
  @Environment(Studio.self) var studio
  var body: some View {
    Button("从素材里找选题") {
      Task {
        await studio.run(
          "/api/projects/" + studio.projectId + "/topics", payload: [String: String](),
          label: "正在找选题…")
      }
    }.disabled(!studio.online || studio.busy != nil).buttonStyle(Primary())
  }
}
