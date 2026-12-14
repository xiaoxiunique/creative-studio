import XCTest
@testable import Shizhen

@MainActor
final class AppSettingsTests: XCTestCase {
    func testMigrationKeepsOnlyActiveProfile() throws {
        let suiteName = "AppSettingsTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let ids = ["a", "b", "c"].map { "\($0)-\(UUID().uuidString)" }
        let profiles = ids.map { ServerProfile(id: $0, name: $0, url: "http://\($0):8787", token: "") }
        defaults.set(try JSONEncoder().encode(profiles), forKey: "serverProfiles")
        defaults.set(ids[1], forKey: "activeServerID")
        defaults.set(true, forKey: "hasCompletedOnboarding")
        SecureTokenStore.set("tok-b", for: AppSettings.tokenAccount(ids[1]))
        SecureTokenStore.set("tok-c", for: AppSettings.tokenAccount(ids[2]))
        defer { ids.forEach { SecureTokenStore.remove(account: AppSettings.tokenAccount($0)) } }

        let settings = AppSettings(defaults: defaults)

        XCTAssertEqual(settings.serverProfiles.map(\.id), [ids[1]])
        XCTAssertEqual(settings.serverURL, "http://\(ids[1]):8787")
        XCTAssertEqual(settings.accessToken, "tok-b")
        XCTAssertTrue(settings.hasCompletedOnboarding)
        XCTAssertNil(SecureTokenStore.value(for: AppSettings.tokenAccount(ids[2])))
        XCTAssertEqual(AppSettings(defaults: defaults).serverProfiles.map(\.id), [ids[1]])
    }

    func testMigrationWithDanglingActiveIDKeepsResolvedProfile() throws {
        let suiteName = "AppSettingsTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let ids = ["a", "b"].map { "\($0)-\(UUID().uuidString)" }
        let profiles = ids.map { ServerProfile(id: $0, name: $0, url: "http://\($0):8787", token: "") }
        defaults.set(try JSONEncoder().encode(profiles), forKey: "serverProfiles")
        defaults.set("zzz", forKey: "activeServerID")

        let settings = AppSettings(defaults: defaults)

        XCTAssertEqual(settings.serverProfiles.count, 1)
        XCTAssertEqual(settings.serverProfiles.first?.id, settings.activeServerID)
        XCTAssertTrue(ids.contains(settings.activeServerID))
    }
}
