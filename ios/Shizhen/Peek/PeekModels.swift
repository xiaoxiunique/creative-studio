import Foundation

/// `GET /api/peek/items`: what agents pushed to the Mac's Peek, newest first.
struct PeekLibrary: Decodable, Equatable, Sendable {
    var installed: Bool
    var items: [PeekItem]
}

struct PeekItem: Decodable, Equatable, Identifiable, Sendable {
    struct Project: Decodable, Equatable, Sendable { var name: String }
    struct Agent: Decodable, Equatable, Sendable { var kind: String?; var name: String }

    var id: String
    var title: String
    var updatedAt: String
    var project: Project
    var agent: Agent?
    var versions: [PeekVersion]

    var latest: PeekVersion? { versions.max { $0.number < $1.number } }
}

struct PeekVersion: Decodable, Equatable, Identifiable, Sendable {
    struct File: Decodable, Equatable, Sendable {
        var relPath: String
        var type: String?
        var name: String { (relPath as NSString).lastPathComponent }
    }

    var number: Int
    var createdAt: String
    var message: String?
    var files: [File]

    var id: Int { number }
}

enum PeekHistory {
    struct Group: Identifiable, Equatable {
        var project: String
        var items: [PeekItem]
        var id: String { project }
    }

    /// Items matching `query` (title, project or message), grouped by project
    /// in the order their newest item comes.
    static func groups(_ items: [PeekItem], query: String) -> [Group] {
        let q = query.trimmingCharacters(in: .whitespaces)
        let matching = q.isEmpty ? items : items.filter { item in
            [item.title, item.project.name, item.latest?.message ?? ""]
                .contains { $0.localizedCaseInsensitiveContains(q) }
        }
        var order: [String] = []
        var byProject: [String: [PeekItem]] = [:]
        for item in matching {
            if byProject[item.project.name] == nil { order.append(item.project.name) }
            byProject[item.project.name, default: []].append(item)
        }
        return order.map { Group(project: $0, items: byProject[$0] ?? []) }
    }

    static func date(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }
}

/// The web view loads `amuxpeek://item/<id>/v/<n>/<path>`: relative links in
/// a snapshot stay inside the scheme, and every request goes to amux with
/// the token in a header (a page's own asset requests could not carry it).
enum PeekScheme {
    static let scheme = "amuxpeek"

    static func documentURL(id: String, version: Int, file: String) -> URL {
        var c = URLComponents()
        c.scheme = scheme
        c.host = "item"
        c.path = "/\(id)/v/\(version)/\(file)"
        return c.url!
    }

    /// The amux URL behind a scheme URL; Markdown comes back as a page.
    static func serverURL(for url: URL, base: URL) -> URL? {
        guard url.scheme == scheme, url.host == "item" else { return nil }
        let path = url.path(percentEncoded: true)
        guard var c = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        // A server reached under a path prefix keeps it.
        let prefix = c.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        c.percentEncodedPath = (prefix.isEmpty ? "" : "/" + prefix) + "/api/peek/items" + path
        let ext = (url.path as NSString).pathExtension.lowercased()
        c.queryItems = ["md", "markdown"].contains(ext) ? [URLQueryItem(name: "render", value: "html")] : nil
        return c.url
    }
}
