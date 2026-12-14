import SwiftUI

/// 左侧抽屉里的对话列表：所有行统一文字结构和高度，有作品只在行尾附小缩略图，仅需行动时显示简短人话状态。
struct ConversationDrawer: View {
  static let width: CGFloat = 304
  @Environment(Studio.self) private var studio
  let close: () -> Void
  @State private var deleting: ConversationSummary?

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      // 顶部：当前项目（点开切换项目或路人模式），下面是新对话。
      Button {
        close()
        studio.showProjects = true
      } label: {
        HStack(spacing: 11) {
          if let p = studio.current {
            if p.inspiration != nil {
              Image(systemName: "sparkles").font(.headline).foregroundStyle(Color.ink)
                .frame(width: 36, height: 36).background(Color.wash, in: Circle())
            } else {
              Text(String(p.name.prefix(1))).font(.subheadline.bold()).foregroundStyle(Color.onInk)
                .frame(width: 36, height: 36).background(Color.ink, in: Circle())
            }
          }
          VStack(alignment: .leading, spacing: 1) {
            Text(studio.current?.name ?? "选择项目").font(.headline).lineLimit(1)
            Text(studio.current?.inspiration != nil ? "切换项目" : "切换项目或模式")
              .font(.caption).foregroundStyle(.secondary)
          }
          Spacer(minLength: 4)
          Image(systemName: "chevron.up.chevron.down").font(.caption.bold()).foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10).frame(minHeight: 56).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .padding(.horizontal, 10).padding(.top, 6)
      .accessibilityLabel("切换项目或模式，当前 " + (studio.current?.name ?? ""))

      Button {
        Task { await studio.createConversation() }
        close()
      } label: {
        Label("新对话", systemImage: "square.and.pencil")
          .font(.subheadline.weight(.medium))
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .padding(.horizontal, 12).contentShape(Rectangle())
      }
      .buttonStyle(.plain).disabled(!studio.online)
      .padding(.horizontal, 10)

      Divider().padding(.horizontal, 20).padding(.top, 6)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 2) {
          ForEach(studio.conversations) { chat in
            row(chat)
          }
        }.padding(.horizontal, 10).padding(.top, 8).padding(.bottom, 24)
      }
      Divider().padding(.horizontal, 20)
      Button {
        close()
        studio.activeSheet = .profile
      } label: {
        HStack(spacing: 11) {
          Image(systemName: "person.crop.circle").font(.title3).frame(width: 36, height: 36)
          VStack(alignment: .leading, spacing: 1) {
            Text("设置").font(.subheadline.weight(.medium))
            HStack(spacing: 5) {
              Circle().fill(studio.online ? Color.green : .orange).frame(width: 6, height: 6)
              Text(studio.state.rawValue).font(.caption).foregroundStyle(.secondary)
            }
          }
          Spacer(minLength: 0)
          Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(.tertiary)
        }
        .padding(.horizontal, 10).frame(minHeight: 52).contentShape(Rectangle())
      }
      .buttonStyle(.plain).padding(.horizontal, 10).padding(.vertical, 4)
      .accessibilityLabel("设置，" + studio.state.rawValue)
      #if DEBUG
        DebugReset(close: close)
      #endif
    }
    .frame(maxHeight: .infinity, alignment: .top)
    .background(Color.canvas.ignoresSafeArea())
    .confirmationDialog(deleting.map { standalone($0) == true ? "删除这个作品？" : "删除这个对话？" } ?? "删除这个对话？",
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible,
      presenting: deleting
    ) { chat in
      Button("删除", role: .destructive) { Task { await studio.deleteConversation(chat) } }
      Button("取消", role: .cancel) {}
    } message: { chat in
      Text(standalone(chat) ? "作品的所有版本、成片和对话都会删除，用到的素材留在素材库。" : "对话里的消息会删除，从这条对话开工的作品会保留。")
    }
  }

  /// 作品自己就是对话（没有来源的旧作品），删掉它就等于删作品。
  private func standalone(_ chat: ConversationSummary) -> Bool {
    studio.films.contains { $0.id == chat.id }
  }

  private func row(_ chat: ConversationSummary) -> some View {
    let current = studio.conversationID == chat.id
    let work = chat.workId.flatMap { id in studio.films.first { $0.id == id } }
    let title = Studio.displayConversationTitle(chat.title, work: work)
    let status = work.flatMap { studio.listActionStatus(for: $0) }
    let job = work.flatMap { studio.job($0.id) }
    let active = job?.active == true
    let coverPath: String? = work.flatMap { item in
      if active, let preview = job?.previewPath { return preview }
      return item.currentVersion.map { item.path("versions/\($0)/cover") }
    }
    return Button {
      studio.openConversation(chat.id)
      close()
    } label: {
      HStack(spacing: 10) {
        VStack(alignment: .leading, spacing: 2) {
          Text(title)
            .font(.subheadline.weight(.medium))
            .foregroundStyle(Color.ink)
            .lineLimit(1)
          if let status {
            HStack(spacing: 5) {
              if status.tone == .waiting || status.tone == .active {
                Circle()
                  .fill(status.tone == .waiting ? Color.ink : Color.secondary)
                  .frame(width: 5, height: 5)
              }
              Text(status.text)
                .font(.caption2)
                .foregroundStyle(
                  status.tone == .failed ? Color.red
                    : status.tone == .waiting ? Color.ink
                    : Color.secondary
                )
                .lineLimit(1)
            }
          }
        }
        Spacer(minLength: 4)
        if let work {
          WorkCover(
            path: coverPath,
            fit: active && job?.previewPath != nil,
            failed: status?.tone == .failed && work.currentVersion == nil,
            width: 28,
            height: 28,
            cornerRadius: 6
          )
        }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .frame(minHeight: 48)
      .contentShape(Rectangle())
      .background(current ? Color.wash : .clear, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(current ? .isSelected : [])
    .contextMenu {
      Button(role: .destructive) { deleting = chat } label: { Label("删除", systemImage: "trash") }
    }
  }
}

#if DEBUG
  /// 只在 Debug 包里出现：一键清空，从头测流程。
  private struct DebugReset: View {
    @Environment(Studio.self) private var studio
    let close: () -> Void
    @State private var confirming = false
    @State private var resetting = false

    var body: some View {
      VStack(spacing: 0) {
        Divider().padding(.horizontal, 20)
        Button { confirming = true } label: {
          HStack(spacing: 10) {
            if resetting { ProgressView().controlSize(.small) } else { Image(systemName: "ladybug") }
            Text(resetting ? "正在清空…" : "清空所有数据")
            Spacer(minLength: 0)
            Text("调试").font(.caption2.weight(.semibold)).foregroundStyle(.secondary)
              .padding(.horizontal, 6).padding(.vertical, 2).background(Color.wash, in: Capsule())
          }
          .font(.subheadline).foregroundStyle(.red)
          .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .padding(.horizontal, 12).contentShape(Rectangle())
        }
        .buttonStyle(.plain).disabled(!studio.online || resetting)
        .padding(.horizontal, 10).padding(.vertical, 4)
      }
      .confirmationDialog("清空所有数据？", isPresented: $confirming, titleVisibility: .visible) {
        Button("清空", role: .destructive) {
          resetting = true
          Task {
            await studio.resetAllData()
            resetting = false
            close()
          }
        }
        Button("取消", role: .cancel) {}
      } message: {
        Text("删除 Mac 上的项目、素材、对话和作品，以及手机上待同步的内容。配对和平台账号保留，旧数据会备份在 Mac 上。")
      }
    }
  }
#endif
