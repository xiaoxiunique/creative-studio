import SwiftUI
import WebKit

/// Peek's history from the Mac: what agents pushed, by project. Read-only.
/// A page pushed onto the screen's own navigation stack.
struct PeekHistoryView: View {
    @Environment(MonitorStore.self) private var store

    @State private var library: PeekLibrary?
    @State private var error: String?
    @State private var query = ""

    var body: some View {
        content
            .navigationTitle("预览")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar(.visible, for: .navigationBar)
            .searchable(text: $query, prompt: "标题、项目、说明")
            .refreshable { await load() }
            .task { await load() }
    }

    @ViewBuilder
    private var content: some View {
        if let library {
            let groups = PeekHistory.groups(library.items, query: query)
            if !library.installed {
                ContentUnavailableView("Mac 上没有 Peek", systemImage: "doc.richtext", description: Text("装好 Peek、让 Agent 推送过文档后，这里能看到历史"))
            } else if groups.isEmpty {
                ContentUnavailableView(query.isEmpty ? "还没有推送过文档" : "没有找到", systemImage: "doc.richtext")
            } else {
                List {
                    ForEach(groups) { group in
                        Section(group.project) {
                            ForEach(group.items) { item in
                                NavigationLink {
                                    PeekDocumentView(item: item)
                                } label: {
                                    PeekRow(item: item)
                                }
                            }
                        }
                    }
                }
                .listStyle(.insetGrouped)
            }
        } else if let error {
            ContentUnavailableView {
                Label("没连上 Mac", systemImage: "wifi.exclamationmark")
            } description: {
                Text(error)
            } actions: {
                Button("重试") { Task { await load() } }
            }
        } else {
            ProgressView()
        }
    }

    private func load() async {
        guard let client = store.makeClient() else {
            error = "还没有配置 Mac"
            return
        }
        do {
            library = try await client.peekLibrary()
            error = nil
        } catch {
            if library == nil { self.error = error.localizedDescription }
        }
    }
}

private struct PeekRow: View {
    let item: PeekItem

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(item.title).font(.system(size: 15, weight: .medium)).lineLimit(1)
                if item.versions.count > 1 {
                    Text("\(item.versions.count) 版")
                        .font(.system(size: 11))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color.primary.opacity(0.08), in: Capsule())
                }
            }
            Text(subtitle).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1)
            if let message = item.latest?.message, !message.isEmpty {
                Text(message).font(.system(size: 13)).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 2)
    }

    private var subtitle: String {
        var parts: [String] = []
        if let agent = item.agent?.name { parts.append(agent) }
        if let date = PeekHistory.date(item.updatedAt) {
            parts.append(date.formatted(.relative(presentation: .named)))
        }
        return parts.joined(separator: " · ")
    }
}

/// One pushed document, rendered as on the Mac; versions and files to switch.
struct PeekDocumentView: View {
    let item: PeekItem
    @Environment(MonitorStore.self) private var store

    @State private var version: Int
    @State private var file = 0

    init(item: PeekItem) {
        self.item = item
        _version = State(initialValue: item.latest?.number ?? 1)
    }

    private var current: PeekVersion? { item.versions.first { $0.number == version } }

    var body: some View {
        VStack(spacing: 0) {
            if let current, current.files.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(Array(current.files.enumerated()), id: \.offset) { index, f in
                            Button(f.name) { file = index }
                                .font(.system(size: 12, weight: .medium))
                                .padding(.horizontal, 10).padding(.vertical, 5)
                                .background(index == file ? Color.accentColor.opacity(0.2) : Color.primary.opacity(0.06), in: Capsule())
                                .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 6)
                }
            }
            if let message = current?.message, !message.isEmpty {
                Text(message)
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 6)
            }
            if let client = store.makeClient(), let current, current.files.indices.contains(file) {
                PeekWebView(
                    url: PeekScheme.documentURL(id: item.id, version: current.number, file: current.files[file].relPath),
                    client: client
                )
            } else {
                ContentUnavailableView("打不开这份文档", systemImage: "doc.questionmark")
            }
        }
        .navigationTitle(item.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if item.versions.count > 1 {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        ForEach(item.versions.sorted { $0.number > $1.number }) { v in
                            Button {
                                version = v.number
                                file = 0
                            } label: {
                                Text(versionLabel(v))
                                if v.number == version { Image(systemName: "checkmark") }
                            }
                        }
                    } label: {
                        Text("v\(version)").font(.system(size: 14, weight: .semibold))
                    }
                }
            }
        }
    }

    private func versionLabel(_ v: PeekVersion) -> String {
        let when = PeekHistory.date(v.createdAt)?.formatted(date: .abbreviated, time: .shortened) ?? ""
        return "v\(v.number) · \(when)"
    }
}

/// A web view whose `amuxpeek://` requests are fetched from amux with the token.
struct PeekWebView: UIViewRepresentable {
    let url: URL
    let client: AgentMonitorClient

    func makeCoordinator() -> PeekSchemeHandler { PeekSchemeHandler(client: client) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(context.coordinator, forURLScheme: PeekScheme.scheme)
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .systemBackground
        view.load(URLRequest(url: url))
        context.coordinator.loaded = url
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.client = client
        if context.coordinator.loaded != url {
            context.coordinator.loaded = url
            view.load(URLRequest(url: url))
        }
    }
}

final class PeekSchemeHandler: NSObject, WKURLSchemeHandler {
    var client: AgentMonitorClient
    var loaded: URL?
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(client: AgentMonitorClient) {
        self.client = client
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let key = ObjectIdentifier(task)
        guard let url = task.request.url, let request = client.peekRequest(for: url) else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let session = client.session
        running[key] = Task { @MainActor [weak self] in
            defer { self?.running[key] = nil }
            do {
                let (data, response) = try await session.data(for: request)
                guard self?.running[key] != nil, !Task.isCancelled else { return }
                let http = response as? HTTPURLResponse
                let reply = HTTPURLResponse(
                    url: url,
                    statusCode: http?.statusCode ?? 200,
                    httpVersion: "HTTP/1.1",
                    headerFields: ["Content-Type": http?.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"]
                )!
                task.didReceive(reply)
                task.didReceive(data)
                task.didFinish()
            } catch {
                guard self?.running[key] != nil, !Task.isCancelled else { return }
                task.didFailWithError(error)
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }
}

