import SwiftUI

/// The SMS codes the Mac is waiting for: which number the code is about to
/// go, or went, to; once it went out, the code goes back from here.
struct SmsCodeSheet: View {
    @Environment(SmsRelay.self) private var relay

    var body: some View {
        NavigationStack {
            List {
                if relay.open.isEmpty {
                    ContentUnavailableView("没有在等的验证码", systemImage: "message.badge", description: Text("电脑那边要短信验证码时，这里会出现"))
                        .listRowBackground(Color.clear)
                }
                ForEach(relay.open) { request in
                    SmsRequestRow(request: request)
                }
                if let error = relay.error {
                    Text(error).font(.footnote).foregroundStyle(.danger)
                }
            }
            .navigationTitle("短信验证码")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { relay.close() }
                }
            }
            // Pending ones turn sent when the Mac sends the code.
            .task {
                while !Task.isCancelled {
                    await relay.refresh()
                    try? await Task.sleep(for: .seconds(2))
                }
            }
        }
    }
}

private struct SmsRequestRow: View {
    let request: SmsRequest
    @Environment(SmsRelay.self) private var relay
    @State private var code = ""
    @State private var sending = false
    @FocusState private var focused: Bool

    var body: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(request.title).font(.headline)
                if !request.purpose.isEmpty {
                    Text("用途：\(request.purpose)").font(.subheadline).foregroundStyle(.secondary)
                }
                Text(statusLine).font(.subheadline)
            }
            if request.status == .sent {
                HStack {
                    TextField("填收到的验证码", text: $code)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .font(.title3.monospacedDigit())
                        .focused($focused)
                        .submitLabel(.done)
                        .onSubmit(submit)
                    Button(action: submit) {
                        if sending { ProgressView() } else { Text("确定").bold() }
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(code.trimmingCharacters(in: .whitespaces).isEmpty || sending)
                }
                .onAppear { focused = true }
            } else {
                HStack(spacing: 8) {
                    ProgressView()
                    Text("等电脑那边发出验证码…").foregroundStyle(.secondary)
                }
            }
            Button("不用了", role: .destructive) {
                Task { await relay.cancel(request.id) }
            }
        } footer: {
            Text("来自 \(request.source)")
        }
    }

    private var statusLine: String {
        let phone = request.phone.isEmpty ? "手机" : request.phone
        return request.status == .sent ? "验证码已发到 \(phone)" : "马上给 \(phone) 发验证码"
    }

    private func submit() {
        let value = code.trimmingCharacters(in: .whitespaces)
        guard !value.isEmpty, !sending else { return }
        sending = true
        Task {
            if await relay.answer(request.id, code: value) { code = "" }
            sending = false
        }
    }
}
