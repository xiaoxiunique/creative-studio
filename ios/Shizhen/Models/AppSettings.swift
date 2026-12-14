import Foundation
import Observation

struct ServerProfile: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var url: String
    var token: String

    var displayName: String {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedName.isEmpty { return trimmedName }
        return Self.defaultName(for: url)
    }

    var trimmedURL: String {
        url.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var monitorIdentity: String {
        [
            id,
            trimmedURL,
            token.trimmingCharacters(in: .whitespacesAndNewlines)
        ].joined(separator: "\u{1f}")
    }

    static func defaultName(for url: String) -> String {
        let trimmedURL = url.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedURL.isEmpty else { return "新服务器" }
        if let host = URL(string: trimmedURL)?.host, !host.isEmpty {
            return host
        }
        return trimmedURL
            .replacingOccurrences(of: "https://", with: "")
            .replacingOccurrences(of: "http://", with: "")
            .split(separator: "/")
            .first
            .map(String.init) ?? "服务器"
    }
}

@MainActor
@Observable
final class AppSettings {
    private static let defaultServerURL = ""

    var serverURL: String {
        didSet {
            defaults.set(serverURL, forKey: Keys.serverURL)
            syncActiveServerFromLegacyFields()
        }
    }

    var accessToken: String {
        didSet {
            SecureTokenStore.set(accessToken, for: Self.tokenAccount(activeServerID))
            defaults.removeObject(forKey: Keys.accessToken)
            syncActiveServerFromLegacyFields()
        }
    }

    var serverProfiles: [ServerProfile] {
        didSet { persistServerProfiles() }
    }

    var activeServerID: String {
        didSet { defaults.set(activeServerID, forKey: Keys.activeServerID) }
    }

    var keepScreenAwake: Bool {
        didSet { defaults.set(keepScreenAwake, forKey: Keys.keepScreenAwake) }
    }

    var hasCompletedOnboarding: Bool {
        didSet { defaults.set(hasCompletedOnboarding, forKey: Keys.hasCompletedOnboarding) }
    }

    private let defaults: UserDefaults
    @ObservationIgnored private var isApplyingServerProfile = false

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        let savedServerURL = defaults.string(forKey: Keys.serverURL)
        let savedAccessToken = defaults.string(forKey: Keys.accessToken) ?? ""
        let initialServerURL = savedServerURL ?? Self.defaultServerURL
        let initialProfiles = Self.loadServerProfiles(
            from: defaults,
            legacyURL: initialServerURL,
            legacyToken: savedAccessToken
        )
        let savedActiveServerID = defaults.string(forKey: Keys.activeServerID)
        let migratedProfiles = initialProfiles.map { profile in
            var profile = profile
            if let secureToken = SecureTokenStore.value(for: Self.tokenAccount(profile.id)) {
                profile.token = secureToken
            } else if !profile.token.isEmpty {
                SecureTokenStore.set(profile.token, for: Self.tokenAccount(profile.id))
            } else if profile.id == "default", !savedAccessToken.isEmpty {
                profile.token = savedAccessToken
                SecureTokenStore.set(savedAccessToken, for: Self.tokenAccount(profile.id))
            }
            return profile
        }
        let activeProfile = Self.resolveActiveProfile(
            profiles: migratedProfiles,
            savedActiveID: savedActiveServerID,
            legacyURL: initialServerURL
        )
        for profile in migratedProfiles where profile.id != activeProfile.id {
            SecureTokenStore.remove(account: Self.tokenAccount(profile.id))
        }
        serverProfiles = [activeProfile]
        activeServerID = activeProfile.id
        serverURL = activeProfile.url
        accessToken = activeProfile.token
        keepScreenAwake = defaults.object(forKey: Keys.keepScreenAwake) as? Bool ?? false
        hasCompletedOnboarding = defaults.object(forKey: Keys.hasCompletedOnboarding) as? Bool
            ?? !activeProfile.url.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        persistServerProfiles()
        defaults.set(activeServerID, forKey: Keys.activeServerID)
        defaults.set(serverURL, forKey: Keys.serverURL)
        SecureTokenStore.set(accessToken, for: Self.tokenAccount(activeServerID))
        defaults.removeObject(forKey: Keys.accessToken)
    }

    var baseURL: URL? {
        URL(string: serverURL.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    var activeServerProfile: ServerProfile? {
        serverProfiles.first(where: { $0.id == activeServerID })
    }

    var activeServerIdentity: String {
        [
            activeServerID,
            serverURL.trimmingCharacters(in: .whitespacesAndNewlines),
            accessToken.trimmingCharacters(in: .whitespacesAndNewlines)
        ].joined(separator: "\u{1f}")
    }

    func applyPairing(_ pairing: PairingLink) {
        let urlString = pairing.normalizedURLString
        let profile = Self.makeServerProfile(
            id: activeServerID.isEmpty ? "default" : activeServerID,
            name: ServerProfile.defaultName(for: urlString),
            url: urlString,
            token: pairing.token
        )
        isApplyingServerProfile = true
        serverProfiles = [profile]
        activeServerID = profile.id
        serverURL = profile.url
        accessToken = profile.token
        isApplyingServerProfile = false
        hasCompletedOnboarding = true
    }

    func reset() {
        let defaultProfile = Self.makeServerProfile(
            id: "default",
            name: Self.defaultServerURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? ""
                : ServerProfile.defaultName(for: Self.defaultServerURL),
            url: Self.defaultServerURL,
            token: ""
        )
        isApplyingServerProfile = true
        serverProfiles = [defaultProfile]
        activeServerID = defaultProfile.id
        serverURL = defaultProfile.url
        accessToken = defaultProfile.token
        isApplyingServerProfile = false
        keepScreenAwake = false
        hasCompletedOnboarding = false
    }

    func renameActiveServer(_ name: String) {
        guard let index = serverProfiles.firstIndex(where: { $0.id == activeServerID }) else { return }
        serverProfiles[index].name = name
    }

    private enum Keys {
        static let serverURL = "serverURL"
        static let accessToken = "accessToken"
        static let serverProfiles = "serverProfiles"
        static let activeServerID = "activeServerID"
        static let keepScreenAwake = "keepScreenAwake"
        static let hasCompletedOnboarding = "hasCompletedOnboarding"
    }

    private func syncActiveServerFromLegacyFields() {
        guard !isApplyingServerProfile else { return }
        if let index = serverProfiles.firstIndex(where: { $0.id == activeServerID }) {
            serverProfiles[index].url = serverURL
            serverProfiles[index].token = accessToken
            if serverProfiles[index].name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                serverProfiles[index].name = ServerProfile.defaultName(for: serverURL)
            }
            return
        }

        let profile = Self.makeServerProfile(
            id: activeServerID.isEmpty ? UUID().uuidString : activeServerID,
            name: ServerProfile.defaultName(for: serverURL),
            url: serverURL,
            token: accessToken
        )
        serverProfiles.append(profile)
        activeServerID = profile.id
    }

    private func persistServerProfiles() {
        for profile in serverProfiles {
            SecureTokenStore.set(profile.token, for: Self.tokenAccount(profile.id))
        }
        let profilesWithoutTokens = serverProfiles.map { profile -> ServerProfile in
            var sanitized = profile
            sanitized.token = ""
            return sanitized
        }
        if let data = try? JSONEncoder().encode(profilesWithoutTokens) {
            defaults.set(data, forKey: Keys.serverProfiles)
        }
    }

    static func tokenAccount(_ profileID: String) -> String {
        "server.\(profileID)"
    }

    private static func loadServerProfiles(
        from defaults: UserDefaults,
        legacyURL: String,
        legacyToken: String
    ) -> [ServerProfile] {
        let decodedProfiles: [ServerProfile]
        if let data = defaults.data(forKey: Keys.serverProfiles),
           let decoded = try? JSONDecoder().decode([ServerProfile].self, from: data) {
            decodedProfiles = decoded
        } else {
            decodedProfiles = []
        }

        let cleaned = decodedProfiles.map { profile in
            makeServerProfile(
                id: profile.id.isEmpty ? UUID().uuidString : profile.id,
                name: profile.name,
                url: profile.url,
                token: profile.token
            )
        }

        if !cleaned.isEmpty { return cleaned }
        return [
            makeServerProfile(
                id: "default",
                name: legacyURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    ? ""
                    : ServerProfile.defaultName(for: legacyURL),
                url: legacyURL,
                token: legacyToken
            )
        ]
    }

    private static func resolveActiveProfile(
        profiles: [ServerProfile],
        savedActiveID: String?,
        legacyURL: String
    ) -> ServerProfile {
        if let savedActiveID,
           let profile = profiles.first(where: { $0.id == savedActiveID }) {
            return profile
        }

        let trimmedLegacyURL = legacyURL.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedLegacyURL.isEmpty,
           let profile = profiles.first(where: { $0.trimmedURL == trimmedLegacyURL }) {
            return profile
        }

        return profiles.first ?? makeServerProfile(
            id: "default",
            name: ServerProfile.defaultName(for: legacyURL),
            url: legacyURL,
            token: ""
        )
    }

    private static func makeServerProfile(
        id: String = UUID().uuidString,
        name: String,
        url: String,
        token: String
    ) -> ServerProfile {
        ServerProfile(
            id: id,
            name: name.trimmingCharacters(in: .whitespacesAndNewlines),
            url: url.trimmingCharacters(in: .whitespacesAndNewlines),
            token: token.trimmingCharacters(in: .whitespacesAndNewlines)
        )
    }
}
