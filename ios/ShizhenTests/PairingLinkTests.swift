import XCTest
@testable import Shizhen

@MainActor
final class PairingLinkTests: XCTestCase {
    func testParsesValidTailscaleIPv4Link() throws {
        let link = try PairingLink(
            rawValue: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821&token=deadbeef0123456789"
        )
        XCTAssertEqual(link.normalizedURLString, "http://100.92.130.20:8821")
        XCTAssertEqual(link.token, "deadbeef0123456789")
    }

    func testParsesValidMagicDNSLinkAndStripsTrailingSlash() throws {
        let link = try PairingLink(
            rawValue: "shizhen://pair?url=https%3A%2F%2Fmy-mac.tail1234.ts.net%2F&token=abc_123"
        )
        XCTAssertEqual(link.normalizedURLString, "https://my-mac.tail1234.ts.net")
        XCTAssertEqual(link.token, "abc_123")
    }

    func testRejectsNonShizhenQRCodes() {
        for sample in ["", "   ", "https://weixin.qq.com/r/abc", "https://example.com", "shizhen://other?url=http://100.92.130.20:8821&token=a", "纯文本二维码"] {
            XCTAssertThrowsError(try PairingLink(rawValue: sample)) { error in
                XCTAssertEqual(error as? PairingError, .notShizhenQRCode)
                XCTAssertTrue(error.localizedDescription.contains("不是拍板"))
            }
        }
    }

    func testRejectsNonTailscaleHosts() {
        for badHost in ["http://192.168.1.10:8821", "http://10.0.0.1:8821", "http://100.63.0.1:8821", "http://100.128.0.1:8821", "https://evil.example.com"] {
            let encoded = badHost.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
            let raw = "shizhen://pair?url=\(encoded)&token=tok123"
            XCTAssertThrowsError(try PairingLink(rawValue: raw)) { error in
                XCTAssertEqual(error as? PairingError, .nonTailscaleAddress)
                XCTAssertTrue(error.localizedDescription.contains("Tailscale"))
            }
        }
    }

    func testRejectsInvalidURLFormatOrMissingToken() {
        XCTAssertThrowsError(try PairingLink(rawValue: "shizhen://pair?token=abc")) { error in
            XCTAssertEqual(error as? PairingError, .invalidServerAddress)
        }
        XCTAssertThrowsError(try PairingLink(rawValue: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821%2Fextra&token=abc")) { error in
            XCTAssertEqual(error as? PairingError, .invalidServerAddress)
        }
        XCTAssertThrowsError(try PairingLink(rawValue: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821")) { error in
            XCTAssertEqual(error as? PairingError, .missingToken)
        }
        XCTAssertThrowsError(try PairingLink(rawValue: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821&token=a%20b")) { error in
            XCTAssertEqual(error as? PairingError, .missingToken)
        }
    }

    func testFreshInstallStartsAtOnboardingAndApplyPairingSavesToKeychain() throws {
        let suiteName = "PairingLinkTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let settings = AppSettings(defaults: defaults)
        defer { SecureTokenStore.remove(account: AppSettings.tokenAccount(settings.activeServerID)) }

        XCTAssertEqual(settings.serverURL, "")
        XCTAssertFalse(settings.hasCompletedOnboarding)

        let store = ServerStore(settings: settings)
        let pairing = try PairingLink(
            rawValue: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821&token=test-keychain-token"
        )
        store.applyPairing(pairing)
        defer { store.stop() }

        XCTAssertTrue(settings.hasCompletedOnboarding)
        XCTAssertEqual(settings.serverURL, "http://100.92.130.20:8821")
        XCTAssertEqual(settings.accessToken, "test-keychain-token")
        XCTAssertEqual(SecureTokenStore.value(for: AppSettings.tokenAccount(settings.activeServerID)), "test-keychain-token")
        XCTAssertEqual(store.pairingCompletedRevision, 1)
        XCTAssertNil(defaults.string(forKey: "accessToken"))
    }
}
