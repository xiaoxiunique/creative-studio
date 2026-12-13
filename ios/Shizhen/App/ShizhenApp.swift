import SwiftUI

@main struct ShizhenApp: App {
  @State private var studio = Studio()

  init() {
    // 素材缩略图、封面和关键帧都走这条缓存，列表反复打开时不用重新下载。
    URLCache.shared = URLCache(memoryCapacity: 64 << 20, diskCapacity: 512 << 20, diskPath: "shizhen-images")
  }
  @AppStorage("intro") private var introduced = false
  @Environment(\.scenePhase) private var phase

  var body: some Scene {
    WindowGroup {
      Group {
        if studio.api != nil && studio.state != .unauthorized {
          StudioTabs()
            .task(id: studio.api) { await studio.monitor() }
            .sheet(isPresented: $studio.showPermissions) { Permissions() }
        } else if introduced || studio.state == .unauthorized {
          PairingView()
        } else {
          Intro { introduced = true }
        }
      }
      .tint(.primary)
      .environment(studio)
      .onOpenURL { url in
        introduced = true
        studio.incoming = url
      }
      .onChange(of: phase) { _, p in
        if p == .active {
          Task {
            await studio.refresh()
            await studio.drain()
          }
        }
      }
      .alert(
        "连接这台电脑？",
        isPresented: Binding(
          get: { studio.incoming != nil }, set: { if !$0 { studio.incoming = nil } })
      ) {
        Button("取消", role: .cancel) {}
        Button("连接") {
          guard let url = studio.incoming else { return }
          Task {
            do {
              try await studio.connect(url)
              studio.showPermissions = true
            } catch { studio.error = error.localizedDescription }
          }
        }
      } message: {
        if let url = studio.incoming, let link = try? Pairing(link: url) {
          Text(link.base.absoluteString)
        }
      }
      .alert(
        "拾帧",
        isPresented: Binding(get: { studio.error != nil }, set: { if !$0 { studio.error = nil } })
      ) {
        Button("知道了") {}
      } message: {
        Text(studio.error ?? "")
      }
    }
  }
}

