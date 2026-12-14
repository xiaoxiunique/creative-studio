import SwiftUI
import UIKit

extension Color {
  /// 纸面颜色随外观切换：浅色是白纸黑字，深色是墨底白字。
  private static func shade(_ light: CGFloat, _ dark: CGFloat) -> Color {
    Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
      ? UIColor(white: dark, alpha: 1) : UIColor(white: light, alpha: 1) })
  }
  static let canvas = shade(0.975, 0.07)
  static let card = shade(1, 0.13)
  static let wash = shade(0.93, 0.20)
  static let dock = shade(0.945, 0.11)
  static let ink = shade(0.09, 0.94)
  /// 压在 ink 上的字和图标：浅色配白字，深色配黑字。
  static let onInk = shade(1, 0.06)
  /// 系统控件（开关、完成按钮）的底色，深色下不能跟着 ink 变成白色。
  static let control = shade(0.09, 0.34)
  static let hairline = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark
    ? UIColor(white: 1, alpha: 0.13) : UIColor(white: 0, alpha: 0.09) })
}
struct Primary: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.headline).foregroundStyle(Color.onInk).frame(maxWidth: .infinity).frame(
      minHeight: 50
    )
    .background(Color.ink, in: Capsule()).contentShape(Rectangle())
    .opacity(!enabled ? 0.48 : configuration.isPressed ? 0.7 : 1)
  }
}
/// 轻操作保留完整点击区，填色比主按钮更轻。
struct Secondary: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var expand = false
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.subheadline.weight(.semibold))
      .foregroundStyle(configuration.role == .destructive ? Color.red : Color.ink)
      .padding(.horizontal, 14)
      .frame(minWidth: 44, maxWidth: expand ? .infinity : nil, minHeight: 44)
      .background(Color.wash, in: Capsule())
      .contentShape(Rectangle())
      .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.6 : 1)
  }
}

extension View {
  func changeBadge() -> some View {
    fontWeight(.semibold).foregroundStyle(Color.onInk)
      .padding(.horizontal, 6).padding(.vertical, 2)
      .background(Color.ink, in: RoundedRectangle(cornerRadius: 5))
  }

  func card() -> some View {
    padding(16).frame(maxWidth: .infinity, alignment: .leading)
      .background(Color.card, in: RoundedRectangle(cornerRadius: 16))
      .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.hairline))
  }
}
struct FrameArt: View {
  var symbol = "video.fill"
  var body: some View {
    ZStack {
      RoundedRectangle(cornerRadius: 13).fill(Color.primary.opacity(0.18)).frame(
        width: 82, height: 93
      ).rotationEffect(.degrees(-14)).offset(x: -12, y: -2)
      RoundedRectangle(cornerRadius: 13).fill(Color.card).frame(width: 87, height: 97).shadow(
        color: .black.opacity(0.1), radius: 5, y: 2
      )
      .overlay {
        VStack(spacing: 7) {
          RoundedRectangle(cornerRadius: 9).fill(Color.ink)
          .frame(width: 74, height: 66).overlay {
            Image(systemName: symbol).font(.title).foregroundStyle(Color.onInk)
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
  @State private var stackID = 0


  var body: some View {
    @Bindable var studio = studio
    NavigationStack(path: $path) {
      VStack(spacing: 0) {
        Header()
        if studio.state == .offline && !studio.projectId.isEmpty {
          Button {
            studio.activeSheet = studio.queue.pending.isEmpty ? .profile : .queue
          } label: {
            HStack {
              Image(systemName: "wifi.slash")
              Text(studio.queue.pending.isEmpty ? "电脑离线 · 查看连接设置" : "全部项目 · \(studio.queue.pending.count) 条待同步")
              Image(systemName: "chevron.right").font(.caption.bold())
            }.font(.subheadline).frame(maxWidth: .infinity, minHeight: 44)
              .background(.orange.opacity(0.12))
          }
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
            ReconnectButton().buttonStyle(Primary()).frame(maxWidth: 260)
            Button("查看连接设置") { studio.activeSheet = .profile }.buttonStyle(Secondary())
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
          Group {
            if let work = studio.chatWork {
              WorkChat(work: work) { path.append(HomeRoute.works) }
            } else if studio.activeConversation?.workId != nil || studio.conversationID.hasPrefix("wrk_") {
              ProgressView("正在同步作品…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
              Conversation(project: studio.projectId, openWorks: { path.append(HomeRoute.works) })
            }
          }.id(studio.conversationID).tint(.primary)
        }
      }.background(Color.canvas)
        .navigationDestination(for: String.self) { id in WorkDetail(id: id) }
        .navigationDestination(for: HomeRoute.self) { _ in WorksPage { path.removeLast() } }
        .toolbar(.hidden, for: .navigationBar)
    }
    .id(stackID)
    // 对话列表在左侧：主界面整体右移露出抽屉。拖动只重算这一层，聊天内容不跟着重绘。
    .modifier(DrawerHost())
    .onChange(of: path.count) { _, count in if count > 0 { studio.drawerOpen = false } }
    .onChange(of: studio.returnToChat) {
      // 版本卡、批注定位和创作记录还会推入不在 NavigationPath 里的视图。
      // 一并回到聊天根页，而不是只弹出按作品 ID 打开的审片页。
      path = NavigationPath()
      stackID = studio.returnToChat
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
      case .queue:
        NavigationStack {
          SyncQueue()
            .toolbar { ToolbarItem(placement: .confirmationAction) {
              Button("完成") { studio.activeSheet = nil }
            } }
        }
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

/// 抽屉的开合、跟手和遮罩。右滑由聊天区的手势写入 drawerDrag；打开后在任意位置左滑跟手收起。
struct DrawerHost: ViewModifier {
  @Environment(Studio.self) private var studio
  @State private var closing: CGFloat = 0

  func body(content: Content) -> some View {
    let width = ConversationDrawer.width
    let shift = studio.drawerOpen ? max(0, width + min(0, closing)) : min(studio.drawerDrag, width)
    let progress = shift / width
    content
      .overlay {
        Color.black.opacity(0.2 * progress).ignoresSafeArea()
          .allowsHitTesting(studio.drawerOpen)
          .onTapGesture { close() }
          .accessibilityLabel("关闭对话列表").accessibilityAddTraits(.isButton)
          .accessibilityHidden(!studio.drawerOpen)
      }
      .offset(x: shift)
      .background(alignment: .leading) {
        ConversationDrawer(close: close)
          .frame(width: width)
          .offset(x: (shift - width) * 0.3)
          .opacity(shift > 0 ? 1 : 0)
          .accessibilityHidden(!studio.drawerOpen)
      }
      .simultaneousGesture(
        DragGesture(minimumDistance: 10)
          .onChanged { value in
            guard abs(value.translation.width) > abs(value.translation.height) else { return }
            closing = min(0, value.translation.width)
          }
          .onEnded { value in
            let shuts = value.translation.width < -width * 0.3 || value.predictedEndTranslation.width < -width * 0.5
            withAnimation(.snappy(duration: 0.26)) {
              if shuts && abs(value.translation.width) > abs(value.translation.height) { studio.drawerOpen = false }
              closing = 0
            }
          },
        including: studio.drawerOpen ? .all : .subviews)
  }

  private func close() {
    withAnimation(.snappy(duration: 0.26)) { studio.drawerOpen = false }
  }
}

struct Avatar: View {
  let p: Project
  var body: some View {
    Text(String(p.name.prefix(1))).font(.headline).foregroundStyle(Color.onInk).frame(
      width: 43, height: 43
    ).background(Color.ink, in: Circle())
      .overlay(alignment: .bottomTrailing) {
        Text(p.type == .personalIp ? "人" : String(p.type.title.prefix(1))).font(
          .system(size: 10, weight: .bold)
        )
        .frame(width: 18, height: 18).background(Color.card, in: Circle()).offset(x: 3, y: 2)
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
        HStack(spacing: 11) {
          if let p = studio.current {
            if p.inspiration != nil {
              Image(systemName: "sparkles").font(.title3).foregroundStyle(Color.ink)
                .frame(width: 40, height: 40).background(Color.wash, in: Circle())
            } else { Avatar(p: p) }
          }
          VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
              Text(studio.chatWork?.title ?? studio.activeConversation?.title
                ?? (studio.conversationID != studio.projectId ? "新对话" : nil) ?? studio.current?.name ?? "拾帧").font(.headline).lineLimit(1)
              if !studio.projects.isEmpty || studio.online {
                Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
              }
            }
            if let p = studio.current {
              Text(p.name)
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            }
          }
        }.frame(minHeight: 44).contentShape(Rectangle())
      }.disabled(studio.projects.isEmpty && !studio.online).accessibilityLabel("切换项目")
      Spacer(minLength: 8)
      if !studio.projectId.isEmpty {
        HStack(spacing: 0) {
          Button { withAnimation(.snappy(duration: 0.28)) { studio.drawerOpen = true } } label: {
            Image(systemName: "list.bullet").frame(width: 44, height: 44)
          }.accessibilityLabel("对话列表")
          Button { Task { await studio.createConversation() } } label: {
            Image(systemName: "square.and.pencil").frame(width: 44, height: 44)
          }.accessibilityLabel("新对话").disabled(!studio.online)
        }.font(.title3)
      }
      HStack(spacing: 2) {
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
      .background(Color.card, in: Capsule())
      .overlay(Capsule().stroke(Color.hairline))
    }.padding(.horizontal, 16).padding(.vertical, 10)
      // 顶栏两边是固定 44pt 的按钮；字号放到最大时把标题收一档，按钮不至于和标题叠在一起。
      .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
  }
}
