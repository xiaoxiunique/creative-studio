import XCTest
import UserNotifications
import UIKit
@testable import Shizhen

final class CreationNotificationTests: XCTestCase {
    func testProjectFromPayload() {
        XCTAssertEqual(CreationNotifications.project(from: ["aps": ["alert": ["title": "t"]], "creationProject": "bxs-shorts"]), "bxs-shorts")
        XCTAssertNil(CreationNotifications.project(from: ["aps": [:], "paneId": "%1"]))
        XCTAssertNil(CreationNotifications.project(from: ["creationProject": ""]))
    }

    func testOpenURLFromPayload() {
        XCTAssertEqual(CreationNotifications.openURL(from: ["openURL": "https://mp.weixin.qq.com/mpapp/"]), URL(string: "https://mp.weixin.qq.com/mpapp/"))
        XCTAssertNil(CreationNotifications.openURL(from: ["openURL": "weixin://dl/chat"]))
        XCTAssertNil(CreationNotifications.openURL(from: ["openURL": ""]))
        XCTAssertNil(CreationNotifications.openURL(from: ["paneId": "%1"]))
    }

    func testSuppressBannerWhenViewingSameProject() {
        XCTAssertFalse(CreationNotifications.shouldPresent(project: "x", viewing: "x"))
        XCTAssertTrue(CreationNotifications.shouldPresent(project: "x", viewing: "y"))
        XCTAssertTrue(CreationNotifications.shouldPresent(project: "x", viewing: nil))
        XCTAssertTrue(CreationNotifications.shouldPresent(project: nil, viewing: "x"))
    }

    func testDeviceTokenHex() {
        XCTAssertEqual(CreationNotifications.hex(Data([0x0a, 0xff, 0x00])), "0aff00")
    }

    @MainActor
    func testDelegateIsSetAtLaunch() {
        UNUserNotificationCenter.current().delegate = nil
        _ = AgentPortAppDelegate().application(UIApplication.shared, didFinishLaunchingWithOptions: nil)
        XCTAssertTrue(UNUserNotificationCenter.current().delegate === CreationNotifications.shared)
    }

    func testSharedMediaIsALocalFileWithoutToken() async throws {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent("out-\(UUID().uuidString).mp4")
        try Data([1, 2, 3]).write(to: source)
        var components = URLComponents(url: source, resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "token", value: "secret")]
        let local = try await SharedMedia.download(components.url!)
        XCTAssertTrue(local.isFileURL)
        XCTAssertFalse(local.absoluteString.contains("secret"))
        XCTAssertEqual(local.lastPathComponent, source.lastPathComponent)
        XCTAssertEqual(try Data(contentsOf: local), Data([1, 2, 3]))
    }
}
