import SwiftUI

extension Color {
  static let canvas = Color(white: 0.975)
  static let ink = Color(white: 0.09)
  static let wash = Color(white: 0.93)
  static let hairline = Color.black.opacity(0.09)
}
struct Primary: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.headline).foregroundStyle(.white).frame(maxWidth: .infinity).frame(
      height: 51
    )
    .background(Color.ink, in: Capsule()).opacity(
      !enabled ? 0.3 : configuration.isPressed ? 0.7 : 1)
  }
}
extension View {
  func changeBadge() -> some View {
    fontWeight(.semibold).foregroundStyle(.white)
      .padding(.horizontal, 6).padding(.vertical, 2)
      .background(Color.ink, in: RoundedRectangle(cornerRadius: 5))
  }

  func card() -> some View {
    padding(16).frame(maxWidth: .infinity, alignment: .leading)
      .background(.white, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
  }
}
struct FrameArt: View {
  var symbol = "video.fill"
  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 13).fill(Color(white: 0.81)).frame(
        width: 82, height: 93
      ).rotationEffect(.degrees(-14)).offset(x: -12, y: -2)
      RoundedRectangle(cornerRadius: 13).fill(.white).frame(width: 87, height: 97).shadow(
        color: .black.opacity(0.1), radius: 5, y: 2
      )
      .overlay {
        VStack(spacing: 7) {
          RoundedRectangle(cornerRadius: 9).fill(Color.ink)
          .frame(width: 74, height: 66).overlay {
            Image(systemName: symbol).font(.title).foregroundStyle(.white)
          }
          HStack(spacing: 3) {
            ForEach(0..<9) { i in
              Capsule().fill(Color.ink.opacity(0.65)).frame(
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
  @State private var openProjectsAfterDismiss = false
  @State private var path = NavigationPath()

  var body: some View {
    @Bindable var studio = studio
    NavigationStack(path: $path) {
      VStack(spacing: 0) {
        Header()
        if studio.state == .offline && !studio.projectId.isEmpty {
          Text(studio.pendingUploads.isEmpty ? "请检查 Tailscale 和电脑连接" : "本项目有 \(studio.pendingUploads.count) 条待同步 · 连接后自动补传")
            .font(.caption).frame(maxWidth: .infinity).padding(10).background(.orange.opacity(0.12))
        }
        if let busy = studio.busy {
          HStack(spacing: 8) {
            ProgressView()
            Text(studio.online ? busy : "状态未知")
          }.font(.subheadline).padding(10)
        }
        if studio.projectId.isEmpty && studio.state == .checking {
          ProgressView("正在同步项目…").frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if studio.projectId.isEmpty && studio.state == .offline {
          ContentUnavailableView {
            Label("暂时连不上 Mac", systemImage: "desktopcomputer")
          } description: {
            Text("请打开 Mac 上的拾帧，并确认两台设备已连接同一个 Tailscale 网络。")
          } actions: {
            Button("新建项目") { studio.showProjects = true }.buttonStyle(.bordered)
          }
        } else if studio.projectId.isEmpty {
          ContentUnavailableView {
            Label("还没有项目", systemImage: "folder.badge.plus")
          } description: {
            Text("创建一个项目，开始收集素材和聊天创作。")
          } actions: {
            Button("新建项目") { studio.showProjects = true }.buttonStyle(.bordered)
          }
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          Conversation(project: studio.projectId, openWorks: { path.append(HomeRoute.works) })
            .id(studio.projectId).tint(.primary)
        }
      }.background(Color.canvas)
        .navigationDestination(for: String.self) { id in WorkDetail(id: id) }
        .navigationDestination(for: HomeRoute.self) { _ in WorksPage { path.removeLast() } }
        .toolbar(.hidden, for: .navigationBar)
    }
    .onChange(of: path.count) { _, _ in
      UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
    .sheet(isPresented: $studio.showProjects) { ProjectsView() }
    .sheet(item: $studio.activeSheet, onDismiss: {
      if openProjectsAfterDismiss {
        openProjectsAfterDismiss = false
        studio.showProjects = true
      }
    }) { destination in
      switch destination {
      case .materials:
        MaterialsSheet()
      case .works:
        WorksSheet()
      case .profile:
        ProfileSheet {
          openProjectsAfterDismiss = true
          studio.activeSheet = nil
        }
      }
    }
  }
}
enum HomeRoute: Hashable { case works }

struct Avatar: View {
  let p: Project
  var body: some View {
    Text(String(p.name.prefix(1))).font(.headline).foregroundStyle(.white).frame(
      width: 43, height: 43
    ).background(Color.ink, in: Circle())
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

  private var hasActiveWork: Bool {
    studio.films.contains { studio.job($0.id)?.active == true }
  }

  var body: some View {
    HStack(spacing: 12) {
      Button {
        studio.showProjects = true
      } label: {
        HStack(spacing: 11) {
          if let p = studio.current {
            if p.inspiration != nil {
              Image(systemName: "sparkles").font(.title3).foregroundStyle(Color.ink)
                .frame(width: 40, height: 40).background(Color.wash, in: Circle())
            } else { Avatar(p: p) }
          }
          VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
              Text(studio.current?.name ?? "拾帧").font(.headline).lineLimit(1)
              Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
            }
            if let p = studio.current {
              Text(p.inspiration == nil ? p.type.title + " · " + p.settings.platform : "不归入任何项目")
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
          }
        }
      }.accessibilityLabel("切换项目")
      Spacer(minLength: 8)
      HStack(spacing: 2) {
        Button {
          studio.activeSheet = .materials
        } label: {
          Image(systemName: "square.stack").font(.system(size: 16, weight: .medium))
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel("素材")

        Button {
          studio.activeSheet = .works
        } label: {
          Image(systemName: "play.rectangle").font(.system(size: 16, weight: .medium))
            .overlay(alignment: .topTrailing) {
              if hasActiveWork {
                Circle().fill(Color.ink).frame(width: 7, height: 7).offset(x: 4, y: -3)
              }
            }
            .frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel(hasActiveWork ? "作品 · 有作品制作中" : "作品")

        Rectangle().fill(.black.opacity(0.08)).frame(width: 1, height: 18).padding(.horizontal, 2)

        Button {
          studio.activeSheet = .profile
        } label: {
          HStack(spacing: 5) {
            Circle().fill(studio.online ? Color.green : .orange).frame(width: 7, height: 7)
            Image(systemName: "person.crop.circle").font(.system(size: 17, weight: .medium))
          }.padding(.horizontal, 10).frame(height: 44).contentShape(Rectangle())
        }.accessibilityLabel("我 · " + studio.state.rawValue)
          .accessibilityHint("查看账号、设置和电脑连接状态")
      }
      .foregroundStyle(.primary)
      .padding(.horizontal, 4)
      .background(.white, in: Capsule())
      .overlay(Capsule().stroke(Color.hairline))
    }.padding(.horizontal, 16).padding(.vertical, 10)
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
