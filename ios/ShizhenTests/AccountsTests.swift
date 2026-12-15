import XCTest
@testable import Shizhen

final class AccountsTests: XCTestCase {
    @MainActor
    func testBundledPlatformLogosIncludeAccountHistory() throws {
        let allAccounts = Set(PublishPlatform.all).union(["threads", "wechat_mp", "xiaomifeng", "zuiyou"])
        XCTAssertEqual(Set(PublishPlatform.labels.keys), allAccounts)
        for id in allAccounts {
            let image = try XCTUnwrap(PlatformBadge.logo(id), id)
            XCTAssertGreaterThan(image.size.width, 0)
            XCTAssertEqual(image.size.width, image.size.height)
            XCTAssertEqual(image.renderingMode, .alwaysOriginal)
        }
        XCTAssertNil(PlatformBadge.logo("unrecognized"))
        XCTAssertEqual(PublishPlatform.label("wechat_mp"), "微信公众号")
        XCTAssertEqual(PublishPlatform.label("unrecognized"), "unrecognized")
    }

    func testDecodesAShushuAccountWithItsRenewal() throws {
        let json = """
        {"accountId":"channels:2","platform":"channels","nickname":"wisdom3325","handle":"sph3","status":"ok","statusLabel":"有效",
         "needsAttention":false,"lastCheckedAt":"2026-12-03T02:54:12.671Z","lastCheckDetail":"视频号后台可访问",
         "metrics":{"followers":8417,"posts":210},"autoRenew":true,"loginWechat":"wisdom"}
        """
        let a = try JSONDecoder().decode(ShushuAccount.self, from: Data(json.utf8))
        XCTAssertEqual(a.followers, 8417)
        XCTAssertEqual(a.posts, 210)
        XCTAssertEqual(a.loginWechat, "wisdom")
        XCTAssertEqual(a.autoRenew, true)
        XCTAssertTrue(a.renewsWithWechat)
        XCTAssertTrue(a.logsInByQRCode)
    }

    func testAnOlderShushuAccountDecodesWithoutTheNewFields() throws {
        let json = #"{"accountId":"douyin:1","platform":"douyin","nickname":"全占说","status":"expired","metrics":{},"autoRenew":false}"#
        let a = try JSONDecoder().decode(ShushuAccount.self, from: Data(json.utf8))
        XCTAssertNil(a.loginWechat)
        XCTAssertEqual(a.label, "expired")
        XCTAssertEqual(a.followers, 0)
        XCTAssertFalse(a.renewsWithWechat, "抖音 renews with an SMS code, not WeChat")
        XCTAssertFalse(a.logsInByQRCode)
        let noRenew = #"{"accountId":"xiaohongshu:1","platform":"xiaohongshu","nickname":"x","status":"ok"}"#
        XCTAssertFalse(try JSONDecoder().decode(ShushuAccount.self, from: Data(noRenew.utf8)).renewsWithWechat)
    }

    private func login(_ json: String) throws -> RemoteLogin {
        try JSONDecoder().decode(RemoteLogin.self, from: Data(json.utf8))
    }

    func testARemoteLoginGoesFromQRCodeToDone() throws {
        let waiting = try login(#"{"open":true,"platform":"channels","phase":"web","message":null,"qr":"https://open.weixin.qq.com/connect/qrcode/u1","scan":"waiting","quick":true,"accountId":null}"#)
        XCTAssertEqual(waiting.step, .waiting(qr: URL(string: "https://open.weixin.qq.com/connect/qrcode/u1"), scan: .waiting, quick: true, message: nil))
        let scanned = try login(#"{"open":true,"phase":"web","qr":"https://q","scan":"scanned","quick":false}"#)
        if case .waiting(_, let scan, _, _) = scanned.step { XCTAssertEqual(scan, .scanned) } else { XCTFail("\(scanned.step)") }
        XCTAssertEqual(try login(#"{"open":true,"phase":"saving","quick":false}"#).step, .saving)
        let done = try login(#"{"open":false,"quick":false,"accountId":"channels:2","account":{"accountId":"channels:2","platform":"channels","nickname":"wisdom3325","status":"ok"}}"#)
        XCTAssertEqual(done.step, .done("wisdom3325"))
    }

    func testARemoteLoginThatEndedWithoutAnAccountFailed() throws {
        XCTAssertEqual(try login(#"{"open":false,"quick":false}"#).step, .failed("电脑上的登录页已经关了（超过 10 分钟没登上，或在电脑上被关掉）"))
        XCTAssertEqual(try login(#"{"open":true,"phase":"failed","message":"登录超时","quick":false}"#).step, .failed("登录超时"))
        let expired = try login(#"{"open":true,"phase":"web","qr":"https://q","scan":"expired","quick":false}"#)
        if case .waiting(_, let scan, _, _) = expired.step { XCTAssertTrue(scan.isStale) } else { XCTFail("\(expired.step)") }
    }

    func testDecodesUnrepliedCommentCounts() throws {
        let json = #"{"accounts":{"channels:1":{"unreplied":54,"plan":"quanzhanshuo","busy":true},"channels:2":{"unreplied":3,"plan":null,"busy":false}},"errors":[],"counting":true}"#
        let c = try JSONDecoder().decode(OpsCommentCounts.self, from: Data(json.utf8))
        XCTAssertEqual(c.accounts["channels:1"]?.unreplied, 54)
        XCTAssertEqual(c.accounts["channels:1"]?.plan, "quanzhanshuo")
        XCTAssertNil(c.accounts["channels:2"]?.plan)
        XCTAssertTrue(c.counting)
        XCTAssertTrue(c.known, "a count from before is shown while a new one is made")
        let first = try JSONDecoder().decode(OpsCommentCounts.self, from: Data(#"{"accounts":{},"errors":[],"counting":true}"#.utf8))
        XCTAssertFalse(first.known, "nothing counted yet: ask again")
        let none = try JSONDecoder().decode(OpsCommentCounts.self, from: Data(#"{"accounts":{},"errors":["视频号「全占说」：超时"],"counting":false}"#.utf8))
        XCTAssertTrue(none.known)
        XCTAssertEqual(none.errors, ["视频号「全占说」：超时"])
    }

    func testDecodesAnAccountsPostsWithEitherKindOfTime() throws {
        let json = """
        {"platforms":{"douyin":{"day":"2026-12-03","posts":[
          {"id":"a","title":"维京人真戴角盔吗","publishedAt":"2026-12-02T14:03:29.000Z","visibility":"public",
           "metrics":{"views":1485,"likes":18,"collects":8,"completionRate":0.019},"category":"真假之谜"},
          {"id":"b","title":"","publishedAt":1795800000000,"visibility":"private","metrics":{"views":5},"category":null}]},
         "channels":{"day":null,"posts":[]}}}
        """
        let p = try JSONDecoder().decode(OpsAccountPosts.self, from: Data(json.utf8))
        let dy = try XCTUnwrap(p.platforms["douyin"])
        XCTAssertEqual(dy.posts.count, 2)
        XCTAssertEqual(dy.posts[0].views, 1485)
        XCTAssertEqual(dy.posts[0].collects, 8)
        XCTAssertEqual(dy.posts[0].category, "真假之谜")
        XCTAssertEqual(dy.posts[0].published, ISO8601DateFormatter().date(from: "2026-12-02T14:03:29Z"))
        XCTAssertEqual(dy.posts[1].published, Date(timeIntervalSince1970: 1_795_800_000))
        XCTAssertFalse(dy.posts[1].isPublic)
        XCTAssertEqual(p.platforms["channels"]?.posts.count, 0)
    }

    func testAChannelsPostCountsFavoritesAsCollects() throws {
        let json = #"{"id":"x","title":"t","publishedAt":null,"metrics":{"views":1708,"favorites":10}}"#
        let post = try JSONDecoder().decode(OpsAccountPost.self, from: Data(json.utf8))
        XCTAssertEqual(post.collects, 10)
        XCTAssertNil(post.published)
        XCTAssertTrue(post.isPublic, "no visibility given: public")
    }

    func testTopicFormCarriesTheModelAndHowManyAreMade() throws {
        let json = """
        {"name":"qz","product":"全占说","productPath":"","accountId":"","nickname":"","postAt":"","template":"p-x","direction":"",
         "accounts":[{"platform":"douyin","accountId":"douyin:1","nickname":"全占说"}],
         "model":"go2/deepseek-v4.1-flash","planAhead":2,"parallel":3,"minMinutes":0}
        """
        let plan = try JSONDecoder().decode(OpsPlan.self, from: Data(json.utf8))
        var form = OpsTopicForm(plan: plan)
        XCTAssertEqual(form.model, "go2/deepseek-v4.1-flash")
        XCTAssertEqual(form.planAhead, "2")
        XCTAssertEqual(form.parallel, "3")
        XCTAssertEqual(form.minMinutes, "", "0 means the topic's default")
        form.model = ""
        form.minMinutes = "8"
        let fields = form.fields(known: [], current: plan.accounts ?? [])
        XCTAssertEqual(fields["model"] as? String, "")
        XCTAssertEqual(fields["planAhead"] as? Int, 2)
        XCTAssertEqual(fields["parallel"] as? Int, 3)
        XCTAssertEqual(fields["minMinutes"] as? Int, 8)
        XCTAssertEqual(OpsTopicForm(plan: plan), OpsTopicForm(plan: plan), "unchanged: nothing to save")
    }

    func testDecodesTheModelsAVideoCanBeMadeOn() throws {
        let json = #"{"models":[{"id":"","label":"默认（claude-opus-5-5）"},{"id":"go2/deepseek-v4.1-flash","label":"deepseek-v4.1-flash"}]}"#
        let m = try JSONDecoder().decode(CreationModelsBody.self, from: Data(json.utf8)).models
        XCTAssertEqual(m.map(\.id), ["", "go2/deepseek-v4.1-flash"])
        XCTAssertEqual(m[0].label, "默认（claude-opus-5-5）")
    }

    func testSaysHowLongAgoALoginWasChecked() {
        let now = ISO8601DateFormatter().date(from: "2026-12-03T03:00:00Z")!
        XCTAssertEqual(AccountsView.checked(nil, now: now), "还没检测过")
        XCTAssertEqual(AccountsView.checked("2026-12-03T02:59:50.000Z", now: now), "刚刚检测")
        XCTAssertEqual(AccountsView.checked("2026-12-03T02:54:12.671Z", now: now), "6 分钟前检测")
        XCTAssertEqual(AccountsView.checked("2026-12-02T23:00:00Z", now: now), "4 小时前检测")
        XCTAssertEqual(AccountsView.checked("2026-11-30T03:00:00Z", now: now), "3 天前检测")
    }
}
