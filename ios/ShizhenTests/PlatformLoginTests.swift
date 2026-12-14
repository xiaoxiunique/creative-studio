import XCTest
@testable import Shizhen

final class PlatformLoginTests: XCTestCase {
    private func cookie(_ name: String, _ value: String, domain: String, expires: Date? = nil) -> HTTPCookie {
        var props: [HTTPCookiePropertyKey: Any] = [.name: name, .value: value, .domain: domain, .path: "/"]
        if let expires { props[.expires] = expires }
        return HTTPCookie(properties: props)!
    }

    func testOnlyThePlatformsCookiesGoToTheMac() {
        let cookies = [
            cookie("sessionid", "abc", domain: ".douyin.com", expires: Date(timeIntervalSince1970: 1_800_000_000)),
            cookie("passport_csrf_token", "t", domain: "creator.douyin.com"),
            cookie("_ga", "x", domain: ".google.com"),
        ]
        let json = PlatformLoginSite.douyin.cookieJSON(cookies)
        XCTAssertEqual(json.map { $0["name"] as? String }, ["sessionid", "passport_csrf_token"])
        XCTAssertEqual(json[0]["domain"] as? String, ".douyin.com")
        XCTAssertEqual(json[0]["path"] as? String, "/")
        XCTAssertEqual(json[0]["expirationDate"] as? Double, 1_800_000_000)
        XCTAssertNil(json[1]["expirationDate"])
    }

    func testLoggedInOnlyOnceTheSessionCookieHasAValue() {
        XCTAssertFalse(PlatformLoginSite.douyin.isLoggedIn([cookie("ttwid", "x", domain: ".douyin.com")]))
        XCTAssertFalse(PlatformLoginSite.douyin.isLoggedIn([cookie("sessionid", "", domain: ".douyin.com")]))
        XCTAssertTrue(PlatformLoginSite.douyin.isLoggedIn([cookie("sessionid", "abc", domain: ".douyin.com")]))
    }

    func testOnlyPlatformsWithAPhoneLoginAreOffered() {
        XCTAssertEqual(PlatformLoginSite(platform: "douyin"), .douyin)
        XCTAssertNil(PlatformLoginSite(platform: "channels"))
    }
}
