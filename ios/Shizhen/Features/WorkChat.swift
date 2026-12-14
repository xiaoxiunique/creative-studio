import SwiftUI

/// 左侧抽屉里的对话列表：新对话在顶部，作品对话和其他对话分组。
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
            Text(studio.current?.inspiration != nil ? "路人模式" : "切换项目或模式")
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
          .padding(.horizontal, 10).contentShape(Rectangle())
      }
      .buttonStyle(.plain).disabled(!studio.online)
      .padding(.horizontal, 10)

      Divider().padding(.horizontal, 20).padding(.top, 6)
      ScrollView {
        LazyVStack(alignment: .leading, spacing: 2) {
          let works = studio.conversations.filter { $0.workId != nil }
          let others = studio.conversations.filter { $0.workId == nil }
          if !works.isEmpty {
            header("作品")
            ForEach(works) { chat in
              if let work = studio.films.first(where: { $0.id == chat.workId }) {
                row(chat) { FilmSummary(work: work) }
              }
            }
          }
          if !others.isEmpty {
            header("其他对话")
            ForEach(others) { chat in
              row(chat) {
                Text(chat.title).font(.subheadline).lineLimit(2).multilineTextAlignment(.leading)
              }
            }
          }
        }.padding(.horizontal, 10).padding(.bottom, 24)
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
    .confirmationDialog(deleting?.workId != nil ? "删除这个作品？" : "删除这个对话？",
      isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible,
      presenting: deleting
    ) { chat in
      Button("删除", role: .destructive) { Task { await studio.deleteConversation(chat) } }
      Button("取消", role: .cancel) {}
    } message: { chat in
      Text(chat.workId != nil ? "作品的所有版本、成片和对话都会删除，用到的素材留在素材库。" : "对话里的消息会删除，发过的素材留在素材库。")
    }
  }

  private func header(_ title: String) -> some View {
    Text(title).font(.footnote.weight(.semibold)).foregroundStyle(.secondary)
      .padding(.horizontal, 10).padding(.top, 18).padding(.bottom, 6)
  }

  private func row(_ chat: ConversationSummary, @ViewBuilder label: () -> some View) -> some View {
    let current = studio.conversationID == chat.id
    return Button {
      studio.openConversation(chat.id)
      close()
    } label: {
      HStack(spacing: 12) {
        label()
        Spacer(minLength: 0)
      }
      .padding(.horizontal, 10).frame(minHeight: 48).contentShape(Rectangle())
      .background(current ? Color.wash : .clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }.buttonStyle(.plain)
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
          .padding(.horizontal, 10).contentShape(Rectangle())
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

private struct FilmSummary: View {
  @Environment(Studio.self) private var studio
  let work: Work
  var inChat = false

  var body: some View {
    if let n = work.currentVersion {
      RemoteImage(path: work.path("versions/\(n)/cover")).frame(width: 43, height: 54)
        .clipShape(RoundedRectangle(cornerRadius: 9))
    } else {
      Image(systemName: "film").frame(width: 43, height: 54).background(Color.wash, in: RoundedRectangle(cornerRadius: 9))
    }
    VStack(alignment: .leading, spacing: 4) {
      Text(work.title)
        .font(.subheadline.bold()).lineLimit(1)
      let status = studio.status(work)
      let prefix = work.currentVersion.map { status.hasPrefix("v\($0)") ? "" : "v\($0) · " } ?? ""
      let job = studio.job(work.id)
      if !inChat || job == nil || job?.status == "done" {
        Text(prefix + status).font(.caption).foregroundStyle(.secondary).lineLimit(2)
      }
    }
  }
}

struct FilmEvent: Identifiable {
  enum Item {
    case turn(WorkConversation.Turn)
    case version(Version)
    case comment(Comment)
  }
  let id, date: String
  let item: Item

  static func timeline(_ work: Work, _ chat: WorkConversation?) -> [Self] {
    var events: [Self] = []
    for turn in chat?.turns ?? [] {
      let version = work.versions.first { $0.n == turn.versionN }
      // Legacy turns have no timestamp. Keep their sequence beside the associated cut.
      let date = turn.createdAt ?? version?.createdAt ?? work.createdAt ?? ""
      events.append(Self(id: "turn-\(turn.seq)", date: date, item: .turn(turn)))
    }
    for version in work.versions {
      events.append(Self(id: "v\(version.n)", date: version.createdAt, item: .version(version)))
    }
    for comment in work.comments {
      events.append(Self(id: comment.id, date: comment.createdAt ?? "", item: .comment(comment)))
    }
    return events.sorted { $0.date < $1.date }
  }
}

struct WorkChat: View {
  @Environment(Studio.self) private var studio
  let work: Work
  let openWorks: () -> Void
  @FocusState private var typing: Bool
  @State private var detail: Material?
  @State private var scroll = ChatScrollState()
  @State private var chatHeight: CGFloat = 0
  private var job: Job? { studio.job(work.id) }
  private var brief: String { studio.workChat?.brief ?? work.script }

  var body: some View {
    let events = FilmEvent.timeline(work, studio.workChat)
    VStack(spacing: 0) {
      NavigationLink(value: work.id) {
        HStack(spacing: 12) {
          FilmSummary(work: work, inChat: true)
          Spacer(minLength: 4)
          Label(work.current == nil ? "详情" : "审片", systemImage: "play.circle")
            .font(.subheadline.weight(.semibold))
        }.card()
      }.buttonStyle(.plain).padding(.horizontal, 16)
      ScrollViewReader { reader in
        ScrollView {
          LazyVStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 7) {
              Text("制作要求").font(.caption).foregroundStyle(.secondary)
              Text(brief).lineSpacing(3)
              sources(studio.workChat?.turns.first?.materialIds ?? work.versions.first?.materialIds ?? work.materialIds, brief: brief)
            }.card()
            ForEach(events) { event in
              switch event.item {
              case .turn(let turn): dialogue(turn)
              case .version(let version): ready(version)
              case .comment(let comment):
                NavigationLink {
                  WorkDetail(id: work.id, version: comment.versionN, start: comment.atSec)
                } label: {
                  mine(comment.text, label: "批注 · v\(comment.versionN) · " + clock(comment.atSec))
                }.buttonStyle(.plain)
              }
            }
            if let job, job.status != "done" {
              if let request = job.request, request.message != brief || !events.isEmpty {
                mine(request.message, label: request.shot.map { "修改第 \($0) 段" })
                sources(request.materialIds)
              }
              VideoTask(work: work, job: job).id(job.id).card()
            }
            ForEach(studio.chatUploads.filter { $0.jobId == nil && $0.id != job?.batchId }) { item in
              VStack(alignment: .trailing, spacing: 6) {
                QueuedAttachments(upload: item)
                let text = (item.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !text.isEmpty {
                  mine(text, label: studio.queue.status(item))
                } else {
                  Text(studio.queue.status(item)).font(.caption).foregroundStyle(.secondary)
                }
                if item.failure != nil { FailedUpload(item: item) }
              }.frame(maxWidth: .infinity, alignment: .trailing)
            }
            if let n = work.preparedVersion, n == work.currentVersion {
              NavigationLink { PublishView(work: work) } label: {
                Label("查看 v\(n) 发布包", systemImage: "shippingbox").card()
              }.buttonStyle(.plain)
            }
            Color.clear.frame(height: 1).id("latest")
          }.padding(16)
            .frame(maxWidth: .infinity, minHeight: chatHeight, alignment: .topLeading)
            .contentShape(Rectangle())
            .gesture(WorksSwipe(open: openWorks))
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { chatHeight = $0 }
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollDismissesKeyboard(.interactively)
        .chatScrollTracking(scroll)
        .onTapGesture { typing = false }
        .onChange(of: events.last?.id, initial: true) { old, _ in
          guard old == nil || scroll.atBottom else { return }
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: studio.chatUploads.last?.id) {
          guard scroll.atBottom else { return }
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: job?.label) {
          guard scroll.atBottom else { return }
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: job?.status) {
          guard scroll.atBottom else { return }
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        .onChange(of: typing) {
          guard typing else { return }
          scroll.arriving()
          withAnimation(.snappy(duration: 0.24)) { reader.scrollTo("latest", anchor: .bottom) }
        }
        .keepsLatestVisible(scroll, typing: typing, reader: reader)
        .refreshable { await studio.refresh(); await studio.drain() }
        .overlay(alignment: .bottomTrailing) {
          ScrollToLatestButton(show: scroll.scrolledUp) {
            scroll.arriving()
            withAnimation(.snappy(duration: 0.3)) { reader.scrollTo("latest", anchor: .bottom) }
          }
          .animation(.snappy(duration: 0.22), value: scroll.scrolledUp)
        }
      }
      MessageComposer(project: work.projectId, conversationID: work.id, typing: $typing,
        suggestedDraft: .constant(""), openWorks: openWorks)
    }.onDisappear { typing = false }
      .sheet(item: $detail) { MaterialDetail(item: $0) }
  }

  private func mine(_ text: String, label: String? = nil) -> some View {
    VStack(alignment: .leading, spacing: 5) {
      if let label { Text(label).font(.caption).foregroundStyle(.secondary) }
      Text(text).multilineTextAlignment(.leading)
    }.padding(13).background(Color.wash, in: RoundedRectangle(cornerRadius: 16))
      .padding(.leading, 44).frame(maxWidth: .infinity, alignment: .trailing)
      .contextMenu {
        Button { UIPasteboard.general.string = text } label: { Label("复制", systemImage: "doc.on.doc") }
      }
  }

  private func assistant(_ text: String) -> some View {
    AssistantBubble(title: "制作助手") { AssistantText(text) }
      .contextMenu {
        Button { UIPasteboard.general.string = text } label: { Label("复制", systemImage: "doc.on.doc") }
      }
  }

  @ViewBuilder private func sources(_ ids: [String]?, brief: String = "") -> some View {
    let items = (ids ?? []).compactMap { id in studio.media.first { $0.id == id } }
    ForEach(items) { item in
      Button { detail = item } label: {
        let spoken = item.kind == .video && items.count == 1 && brief.contains("口播")
        Label((spoken ? "口播" : "") + item.attachmentName, systemImage: item.kind.icon)
          .font(.footnote).lineLimit(1)
      }.buttonStyle(Secondary())
    }
  }

  @ViewBuilder private func dialogue(_ turn: WorkConversation.Turn) -> some View {
    if let question = turn.question, !question.isEmpty {
      assistant(question)
    }
    if turn.seq != studio.workChat?.turns.first?.seq || turn.message != brief {
      if !turn.message.isEmpty {
        let label = turn.shot.map { "修改第 \($0) 段" } ?? turn.at.map { "画面 · " + clock($0) }
        mine(turn.message, label: label)
      }
      sources(turn.materialIds)
    }
    if let mentions = turn.mentions {
      ForEach(mentions.indices, id: \.self) { i in
        Text("@" + mentions[i].name).font(.caption).foregroundStyle(.secondary)
          .accessibilityHint(mentions[i].detail ?? "")
      }
    }
    if !turn.reply.isEmpty {
      assistant(turn.reply)
    }
  }

  @ViewBuilder private func ready(_ version: Version) -> some View {
    if let notes = version.editNotes, !notes.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text("剪辑说明").font(.headline)
          Spacer()
          NavigationLink { WorkDetail(id: work.id, version: version.n) } label: {
            Label("审片 v\(version.n)", systemImage: "play.circle.fill")
              .font(.subheadline.weight(.semibold)).frame(minHeight: 36)
          }.buttonStyle(.plain)
        }
        ForEach(notes.indices, id: \.self) { i in
          Divider()
          let note = notes[i]
          if let at = note.at {
            NavigationLink { WorkDetail(id: work.id, version: version.n, start: at) } label: {
              noteRow(note)
            }.buttonStyle(.plain)
          } else { noteRow(note) }
        }
      }.card()
    } else {
      versionLink(version)
    }
  }

  private func noteRow(_ note: Version.EditNote) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text(note.at.map(clock) ?? "全片")
        .font(.footnote.monospacedDigit().weight(.semibold))
        .frame(minWidth: 44).padding(.vertical, 5)
        .background(Color.wash, in: RoundedRectangle(cornerRadius: 7))
      Text(note.text).font(.subheadline).lineSpacing(3)
        .multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
      if note.at != nil {
        Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
      }
    }.frame(minHeight: 44).contentShape(Rectangle())
  }

  private func versionLink(_ version: Version) -> some View {
    NavigationLink { WorkDetail(id: work.id, version: version.n) } label: {
      HStack(spacing: 12) {
        RemoteImage(path: work.path("versions/\(version.n)/cover")).frame(width: 62, height: 76)
          .clipShape(RoundedRectangle(cornerRadius: 10))
        VStack(alignment: .leading, spacing: 6) {
          Text("v\(version.n) 成片已就绪").font(.headline)
          let summary = version.note == brief ? "\(version.edit.segments.count) 段 · " + clock(version.edit.duration) : version.note
          Text(version.changeSummary.isEmpty ? summary : version.changeSummary)
            .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
        }
        Spacer(minLength: 4)
        Image(systemName: "play.circle.fill").font(.title2)
      }.card()
    }.buttonStyle(.plain)
  }
}
