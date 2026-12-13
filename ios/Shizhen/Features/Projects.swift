import SwiftUI

struct ProjectsView: View {
  @Environment(Studio.self) var studio
  @Environment(\.dismiss) var dismiss
  @State private var creating = false
  @State private var listHeight: CGFloat = 250

  // Fit short lists below the inline navigation bar. Longer lists can scroll or expand.
  private var detents: Set<PresentationDetent> {
    creating ? [.large] : [.height(min(listHeight + 64, 560)), .large]
  }

  @State private var removal: Project?
  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 10) {
          if let space = studio.projects.first(where: { $0.inspiration != nil }) {
            Button {
              studio.choose(space.id)
              dismiss()
            } label: {
              HStack(spacing: 12) {
                Image(systemName: "sparkles").font(.title2).foregroundStyle(Color.ink)
                  .frame(width: 43, height: 43).background(Color.card, in: Circle())
                VStack(alignment: .leading, spacing: 4) {
                  Text(space.name).font(.headline)
                  Text("随手抽个灵感，不归入任何项目").font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if studio.projectId == space.id { Image(systemName: "checkmark.circle.fill") }
              }.switcherRow(selected: studio.projectId == space.id)
            }.buttonStyle(.plain)
          }
          ForEach(ProjectType.allCases, id: \.self) { type in
            let list = studio.projects.filter { $0.inspiration == nil && $0.type == type }
            if !list.isEmpty {
              Text(type.title).font(.subheadline).foregroundStyle(.secondary)
              ForEach(list) { p in
                Button {
                  studio.choose(p.id)
                  dismiss()
                } label: {
                  HStack(spacing: 12) {
                    Avatar(p: p)
                    VStack(alignment: .leading, spacing: 4) {
                      Text(p.name).font(.headline).lineLimit(2)
                      Text(p.settings.goal.isEmpty ? p.settings.platform : p.settings.goal).font(
                        .caption
                      ).lineLimit(1).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if p.id == studio.projectId { Image(systemName: "checkmark.circle.fill") }
                  }.switcherRow(selected: studio.projectId == p.id)
                }.buttonStyle(.plain)
                  .contextMenu {
                    Button("删除项目", role: .destructive) { removal = p }
                      .disabled(!studio.online || studio.queue.items.contains { $0.projectId == p.id })
                  }
              }
            }
          }
          Button {
            creating = true
          } label: {
            Label("新建项目", systemImage: "plus").frame(maxWidth: .infinity).padding()
              .overlay(
                RoundedRectangle(cornerRadius: 16).stroke(
                  .secondary, style: StrokeStyle(dash: [5, 4])))
          }.disabled(!studio.online)
        }
        .padding(16)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 }
      }.background(Color.canvas)
        .confirmationDialog("删除「\(removal?.name ?? "")」？",
          isPresented: Binding(get: { removal != nil }, set: { if !$0 { removal = nil } }),
          titleVisibility: .visible, presenting: removal) { p in
          Button("删除项目和全部作品", role: .destructive) {
            Task {
              do {
                try await studio.api?.delete("/api/projects/" + p.id)
                await studio.refresh()
              } catch { studio.report(error) }
            }
          }
        } message: { _ in Text("原始素材保留在路人模式。作品、对话和本地发布记录无法恢复。") }
        .navigationTitle("切换项目").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("收起") { dismiss() } }
        }
        .navigationDestination(isPresented: $creating) { NewProject { dismiss() } }
    }
    .presentationDetents(detents)
    .presentationDragIndicator(creating ? .hidden : .visible)
    .presentationContentInteraction(.scrolls)
  }
}

private extension View {
  func switcherRow(selected: Bool) -> some View {
    let shape = RoundedRectangle(cornerRadius: 14)
    return padding(12)
      .background(selected ? Color.wash : Color.card, in: shape)
      .overlay(shape.stroke(selected ? Color.ink : .hairline, lineWidth: 1))
  }
}

struct AgentFields: View {
  @Environment(Studio.self) var studio
  @Binding var choice: Maker
  var body: some View {
    Picker("助手", selection: Binding(get: { choice.agent }, set: { choice = Maker(agent: $0) })) {
      if choice.agent.isEmpty { Text("正在读取助手…").tag("") }
      ForEach(["claude", "codex", "bp"], id: \.self) { id in Text(Maker(agent: id).label).tag(id) }
    }
    let models = studio.agents.first { $0.id == choice.agent }?.models ?? []
    Picker(
      "模型",
      selection: Binding(get: { choice.model ?? "" }, set: { choice.model = $0.isEmpty ? nil : $0 })
    ) {
      Text("跟随助手设置").tag("")
      ForEach(models, id: \.self) { Text($0).tag($0) }
      if let model = choice.model, !models.contains(model) { Text(model).tag(model) }
    }
  }
}
private struct NewProject: View {
  struct Draft: Codable {
    var name: String
    var type: ProjectType
    var settings: ProjectSettings
  }
  struct Request: Encodable {
    let sentence, agent: String
    let model: String?
    let type: ProjectType?
  }
  @Environment(Studio.self) var studio
  var finish: () -> Void
  @State private var sentence = ""
  @State private var choice = Maker(agent: "")
  @State private var draft: Draft?
  @State private var loading = false
  @State private var problem = ""
  var body: some View {
    Form {
      if let draft {
        Section("确认项目") {
          TextField("项目名", text: Binding(get: { draft.name }, set: { self.draft?.name = $0 }))
          LabeledContent("类型", value: draft.type.title)
          Text(draft.settings.goal)
        }
        Button("创建项目") { submit() }.disabled(
          draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        Button("重新选择") { self.draft = nil }
      } else {
        Section("想让谁看到什么？") {
          TextField("说说你想做的视频，或手边有哪些素材", text: $sentence, axis: .vertical).lineLimit(3...6)
        }
        Section { DisclosureGroup("制作选项") { AgentFields(choice: $choice) } }
        Section {
          Button("让 \(Maker(agent:choice.agent).label) 生成方案") { submit() }
          Menu("自己选择类型") {
            ForEach(ProjectType.allCases, id: \.self) { type in Button(type.title) { submit(type) }
            }
          }
        }.disabled(choice.agent.isEmpty || sentence.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
      }
      if loading { ProgressView("正在处理…") }
      if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
    }.disabled(loading).navigationTitle("新建项目")
      .onChange(of: studio.agents, initial: true) { _, agents in
        choice = AgentInfo.preferred(agents, current: studio.current?.settings.production)
      }
  }
  func submit(_ type: ProjectType? = nil) {
    guard let api = studio.api else { return }
    loading = true
    problem = ""
    Task {
      defer { loading = false }
      do {
        if let draft {
          let p: Project = try await api.post("/api/projects/confirm", draft)
          studio.choose(p.id)
          finish()
        } else {
          self.draft = try await api.post(
            "/api/projects/draft",
            Request(sentence: sentence, agent: choice.agent, model: choice.model, type: type))
        }
      } catch { problem = error.localizedDescription }
    }
  }
}
private struct ProfileAccounts: Decodable {
  struct Bridge: Decodable { let available: Bool; let reason: String? }
  let accounts: [Account]
  let bridge: Bridge
}

struct ProfileSheet: View {
  @Environment(\.dismiss) private var dismiss
  var switchProject: () -> Void

  var body: some View {
    NavigationStack {
      Profile(switchProject: switchProject)
        .navigationTitle("我")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) { Button("完成") { dismiss() } }
        }
    }.tint(.primary)
  }
}

struct Profile: View {
  @Environment(Studio.self) var studio
  var switchProject: (() -> Void)? = nil
  @State private var confirm = false
  @State private var accounts: [Account] = []
  @State private var bridgeReason: String?
  var body: some View {
    List {
      Section("连接的电脑") {
        HStack {
          Circle().fill(studio.online ? Color.green : .orange).frame(width: 8, height: 8)
          Text(studio.state.rawValue)
        }
        DisclosureGroup("连接详情") {
          LabeledContent("Tailscale", value: studio.api?.pairing.base.absoluteString ?? "").font(.footnote)
        }
        Button("重新连接") {
          Task {
            await studio.refresh()
            await studio.drain()
          }
        }
        Button("更换电脑", role: .destructive) { confirm = true }
      }
      Section("项目") {
        Button {
          if let switchProject { switchProject() } else { studio.showProjects = true }
        } label: {
          LabeledContent("切换项目", value: studio.current?.name ?? "")
        }
        if let current = studio.current {
          LabeledContent("制作助手", value: current.settings.production.label)
        }
        LabeledContent("待同步", value: "\(studio.queue.items.count) 条")
      }
      Section {
        if let bridgeReason {
          Text(bridgeReason).font(.footnote).foregroundStyle(.orange)
        }
        if accounts.isEmpty {
          Text("在 Mac 的「账号」页登录后，回到这里刷新状态。").font(.footnote).foregroundStyle(.secondary)
        }
        ForEach(accounts) { account in
          HStack {
            VStack(alignment: .leading, spacing: 3) {
              Text("\(account.nickname) · \(account.platformLabel)")
              if let detail = account.detail {
                Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(2)
              }
            }
            Spacer()
            Text(account.statusLabel).font(.caption).foregroundStyle(
              account.status == "ok" ? Color.green : Color.secondary)
          }
        }
        Button("刷新登录状态") { Task { await loadAccounts() } }
      } header: {
        Text("发布账号")
      } footer: {
        Text("作品准备好后，可以在作品页选择账号，由 Mac 上传发布。")
      }
      Section {
        Link("管理相机、麦克风和照片权限", destination: URL(string: UIApplication.openSettingsURLString)!)
      } footer: {
        Text("拾帧 · 在 Mac 上制作，由你决定是否发布。")
      }
    }.confirmationDialog("断开当前电脑？待同步素材会保留。", isPresented: $confirm) {
      Button("断开并重新配对", role: .destructive) { studio.disconnect() }
    }.task { await loadAccounts() }
  }

  private func loadAccounts() async {
    guard let api = studio.api else { return }
    do {
      let payload: ProfileAccounts = try await api.get("/api/accounts")
      accounts = payload.accounts
      bridgeReason = payload.bridge.available ? nil : (payload.bridge.reason ?? "发布需要打开桌面客户端")
    } catch { bridgeReason = error.localizedDescription }
  }
}
