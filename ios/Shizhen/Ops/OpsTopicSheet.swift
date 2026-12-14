import SwiftUI

/// A topic's settings, or (with no plan) a new topic: which account it posts
/// to on each platform, what it is about, how its videos are made, how many
/// a day and when. The auto switch stays on the topic page.
struct OpsTopicSheet: View {
    let plan: OpsPlan?
    /// Saves; returns why it failed, or nil.
    let onSave: (_ name: String, _ fields: [String: Any]) async -> String?

    @Environment(CreationStore.self) private var creation
    @Environment(\.dismiss) private var dismiss
    @State private var form = OpsTopicForm()
    @State private var accounts: [PublishAccount] = []
    @State private var models: [CreationModelOption] = []
    @State private var error: String?
    @State private var saving = false

    private var isNew: Bool { plan == nil }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("比如 柯南", text: $form.product).labeled("选题名")
                    if isNew {
                        TextField("a-z、0-9、-，比如 conan", text: $form.name)
                            .textInputAutocapitalization(.never).autocorrectionDisabled().labeled("英文短名")
                    }
                    TextField("讲什么、不讲什么、风格", text: $form.positioning, axis: .vertical).lineLimit(3...8).labeled("定位")
                    TextField("用顿号分开", text: $form.categories).labeled("类别")
                } header: { Text("选题") }

                Section {
                    ForEach(platforms, id: \.self) { p in
                        Picker(PublishPlatform.label(p), selection: Binding(get: { form.accounts[p] ?? "" }, set: { form.accounts[p] = $0 })) {
                            Text("不发").tag("")
                            if let id = form.accounts[p], !id.isEmpty, !accounts.contains(where: { $0.accountId == id }) {
                                Text("\(nickname(id))（薯薯里没找到）").tag(id)
                            }
                            ForEach(accounts.filter { $0.platform == p }) { a in
                                Text(a.selectable ? a.nickname : "\(a.nickname)（\(a.statusLabel)）").tag(a.accountId)
                                    .selectionDisabled(!a.selectable)
                            }
                        }
                    }
                } header: { Text("发到哪些账号") } footer: {
                    if !isNew { Text("还没确认的条目确认时按这里的账号发；已经确认或发出去的不变。") }
                }

                Section {
                    TextField("创作里的项目名，比如 p-20261109-1555", text: $form.template)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().labeled("照着做")
                    TextField("不填用模板的", text: $form.voice).labeled("音色")
                    Picker("做视频的模型", selection: $form.model) {
                        ForEach(models) { m in Text(m.label).tag(m.id) }
                        if !form.model.isEmpty, !models.contains(where: { $0.id == form.model }) {
                            Text(form.model).tag(form.model)
                        }
                    }
                    TextField("不填按选题默认（10）", text: $form.minMinutes).keyboardType(.numberPad).labeled("最短几分钟")
                    TextField("可选：口播风格、节奏、切镜要求等", text: $form.method, axis: .vertical).lineLimit(2...6).labeled("制作方式")
                } header: { Text("怎么做") }

                Section {
                    TextField("4", text: $form.perDay).keyboardType(.numberPad).labeled("每天几条")
                    TextField("12:00、17:30", text: $form.weekday).labeled("工作日")
                    TextField("10:30、15:00", text: $form.weekend).labeled("周末")
                    TextField("不填全按正常时长", text: $form.shortWeekday).labeled("工作日短视频时段（1–3 分钟）")
                    TextField("不填全按正常时长", text: $form.shortWeekend).labeled("周末短视频时段（1–3 分钟）")
                    if !isNew { TextField("18:00", text: $form.planAt).labeled("排第二天") }
                    TextField("不填只排第二天", text: $form.planAhead).keyboardType(.numberPad).labeled("提前排几天")
                    TextField("不填一次做一个", text: $form.parallel).keyboardType(.numberPad).labeled("同时做几个视频")
                    DisclosureGroup("高级参数") {
                        TextField("默认", text: $form.minSamples).keyboardType(.numberPad).labeled("最少样本数（minSamples）")
                        TextField("默认", text: $form.explore).keyboardType(.numberPad).labeled("探索条数（explore）")
                        TextField("默认", text: $form.diskMinGb).keyboardType(.numberPad).labeled("最低剩余磁盘 GB（diskMinGb）")
                    }
                } header: { Text("排期") } footer: {
                    Text(isNew ? "建好后自动发布是关着的：做好的视频等你确认才发。" : "时段改了从下一次排期开始用；已经排好的条目时间不动。")
                }

                let missing = form.missing(new: isNew)
                if error != nil || !missing.isEmpty {
                    Section {
                        if !missing.isEmpty { Text("还差：" + missing.joined(separator: "、")).foregroundStyle(CreationTheme.secondaryText) }
                        if let error { Text(error).foregroundStyle(.red) }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(CreationTheme.background.ignoresSafeArea())
            .navigationTitle(isNew ? "新选题" : "设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(isNew ? "建好" : "保存") { save() }
                        .disabled(saving || !form.missing(new: isNew).isEmpty || (!isNew && plan.map { OpsTopicForm(plan: $0) } == form))
                }
            }
        }
        .preferredColorScheme(.dark)
        .onAppear { if let plan { form = OpsTopicForm(plan: plan) } }
        .task { accounts = (try? await creation.publishAccounts()) ?? [] }
        .task { models = (try? await creation.models()) ?? [] }
    }

    /// Platforms shushu has accounts on, plus any the topic already uses.
    private var platforms: [String] {
        let have = Set(accounts.map(\.platform)).union(form.accounts.keys)
        return PublishPlatform.all.filter(have.contains) + have.subtracting(PublishPlatform.all).sorted()
    }

    private func nickname(_ id: String) -> String {
        plan?.accounts?.first { $0.accountId == id }?.nickname ?? id
    }

    private func save() {
        saving = true
        let fields = form.fields(known: accounts, current: plan?.accounts ?? [])
        let name = plan?.name ?? form.name
        Task {
            error = await onSave(name, fields)
            saving = false
            if error == nil { dismiss() }
        }
    }
}

private extension View {
    /// A form row with its label above the field, so long values wrap.
    func labeled(_ label: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.system(size: 12)).foregroundStyle(CreationTheme.secondaryText)
            self
        }
    }
}
