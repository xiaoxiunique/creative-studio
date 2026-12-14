import XCTest
@testable import Shizhen

/// The 运营 page's logic: what state an item is in, what it needs from the
/// user, which tab it shows on, and the topic settings form.
final class OpsBoardTests: XCTestCase {
    private func item(
        _ id: String, status: String, postAt: String = "", project: String? = nil,
        posts: String = "{}", copy: String = #"{"douyin":{"title":"抖音标题","desc":"正文"}}"#,
        extra: String = ""
    ) throws -> OpsDay {
        let date = String(id.prefix(10))
        let p = project.map { "\"\($0)\"" } ?? "null"
        let json = """
        {"id":"\(id)","date":"\(date)","postAt":"\(postAt.isEmpty ? date + "T20:00" : postAt)","status":"\(status)",
         "project":\(p),"copy":\(copy),"posts":\(posts)\(extra)}
        """
        return try JSONDecoder().decode(OpsDay.self, from: Data(json.utf8))
    }

    private func post(_ status: String, url: String? = nil) -> String {
        let u = url.map { "\"\($0)\"" } ?? "null"
        return #"{"due":"2026-11-11T20:00","status":"\#(status)","accountId":"a","nickname":"全占说","publication":null,"url":\#(u),"error":null}"#
    }

    func testDecodesWhatTheBoardNeeds() throws {
        let d = try item("2026-11-14#1", status: "planned", extra: #","slot":1,"category":"国际局势","brief":"讲清楚","redoFrom":"v002""#)
        XCTAssertEqual(d.category, "国际局势")
        XCTAssertEqual(d.brief, "讲清楚")
        XCTAssertEqual(d.redoFrom, "v002")
        let json = """
        {"plan":{"name":"qz","product":"全占说","productPath":"","accountId":"","nickname":"","postAt":"","template":"p-x","direction":"",
                 "accounts":[],"voice":"男声","perDay":3,"slots":{"weekday":["12:00","20:00"],"weekend":["10:30"]},
                 "categories":["历史","经济"],"planAt":"18:30","minMinutes":12},
         "items":[],"direction":{"text":"今天多讲经济\\n第二行"},
         "stats":{"douyin":{"views7d":[1,2,3],"median30d":800,"collectRate7d":0.012}},
         "best":[{"title":"爆了","platform":"douyin","views":12000}],
         "limits":[{"itemId":"2026-11-12#1","platform":"douyin","title":"被限了"}],
         "messages":[],"agentBusy":false,"generating":false,"autoPublish":false}
        """
        let detail = try JSONDecoder().decode(OpsPlanDetail.self, from: Data(json.utf8))
        XCTAssertEqual(detail.plan.perDay, 3)
        XCTAssertEqual(detail.plan.slots?.weekday, ["12:00", "20:00"])
        XCTAssertEqual(detail.plan.categories, ["历史", "经济"])
        XCTAssertEqual(detail.plan.planAt, "18:30")
        XCTAssertEqual(detail.direction, "今天多讲经济\n第二行")
        XCTAssertEqual(detail.stats["douyin"]?.views7d, [1, 2, 3])
        XCTAssertEqual(detail.stats["douyin"]?.median30d, 800)
        XCTAssertEqual(detail.best.first?.views, 12000)
        XCTAssertEqual(detail.limits.first?.itemId, "2026-11-12#1")
    }

    func testStatusSaysWhetherItWaitsForTheUser() throws {
        let review = try item("2026-11-13#1", status: "review")
        XCTAssertEqual(OpsBoard.statusLabel(review, auto: false), "等你确认")
        XCTAssertEqual(OpsBoard.statusLabel(review, auto: true), "将自动发布")
        let redoing = try item("2026-11-13#2", status: "planned", extra: #","redoFrom":"v001""#)
        XCTAssertEqual(OpsBoard.statusLabel(redoing, auto: false), "重做排队中")
        XCTAssertEqual(OpsBoard.statusLabel(try item("2026-11-13#3", status: "generating"), auto: false), "做视频中")
        XCTAssertEqual(OpsBoard.statusLabel(try item("2026-11-13#4", status: "failed"), auto: false), "没做出来", "the video was never made")
        XCTAssertEqual(OpsBoard.statusLabel(try item("2026-11-13#5", status: "failed", posts: #"{"douyin":\#(post("failed"))}"#), auto: false), "没发成")
    }

    func testWhatAnItemNeedsFromTheUser() throws {
        let review = try item("2026-11-13#1", status: "review")
        XCTAssertEqual(OpsBoard.nextAction(review, auto: false), .confirm)
        XCTAssertEqual(OpsBoard.nextAction(review, auto: true), .none)

        let halfPosted = try item("2026-11-13#2", status: "failed",
                                  posts: #"{"douyin":\#(post("posted")),"channels":\#(post("failed")),"bilibili":\#(post("unclear"))}"#)
        XCTAssertEqual(OpsBoard.retryable(halfPosted), ["bilibili", "channels"])
        XCTAssertEqual(OpsBoard.nextAction(halfPosted, auto: false), .retry)

        let noVideo = try item("2026-11-13#3", status: "failed")
        XCTAssertEqual(OpsBoard.nextAction(noVideo, auto: false), .redo)
        XCTAssertEqual(OpsBoard.needsYou([review, halfPosted, noVideo], auto: false), 3)
        XCTAssertEqual(OpsBoard.needsYou([review, halfPosted, noVideo], auto: true), 2)
    }

    func testRedoOnlyBeforeAnyPlatformWentOut() throws {
        XCTAssertTrue(OpsBoard.canRedo(try item("2026-11-13#1", status: "review")))
        XCTAssertTrue(OpsBoard.canRedo(try item("2026-11-13#1", status: "confirmed", posts: #"{"douyin":\#(post("planned"))}"#)))
        XCTAssertFalse(OpsBoard.canRedo(try item("2026-11-13#1", status: "failed", posts: #"{"douyin":\#(post("posted"))}"#)))
        XCTAssertFalse(OpsBoard.canRedo(try item("2026-11-13#1", status: "generating")))
    }

    func testSwapOnlyForTomorrowOnAndNotStarted() throws {
        let today = "2026-11-13"
        XCTAssertTrue(OpsBoard.canSwap(try item("2026-11-14#1", status: "planned"), today: today))
        XCTAssertFalse(OpsBoard.canSwap(try item("2026-11-13#1", status: "planned"), today: today), "today's is being made")
        XCTAssertFalse(OpsBoard.canSwap(try item("2026-11-14#1", status: "planned", project: "p"), today: today))
        XCTAssertFalse(OpsBoard.canSwap(try item("2026-11-14#1", status: "review"), today: today))
    }

    func testScheduleGroupsByTheDayItNowGoesOut() throws {
        let moved = try item("2026-11-12#2", status: "review", postAt: "2026-11-13T09:00")
        let a = try item("2026-11-13#1", status: "planned", postAt: "2026-11-13T20:00")
        let b = try item("2026-11-14#1", status: "planned")
        let old = try item("2026-11-10#1", status: "posted")
        let days = OpsBoard.schedule([b, a, old, moved], from: "2026-11-12")
        XCTAssertEqual(days.map(\.date), ["2026-11-13", "2026-11-14"])
        XCTAssertEqual(days[0].items.map(\.id), ["2026-11-12#2", "2026-11-13#1"], "a moved item shows on its new day, by time")
        XCTAssertEqual(OpsBoard.itemsOn([b, a, moved], date: "2026-11-13").map(\.id), ["2026-11-12#2", "2026-11-13#1"])
    }

    func testPublishedListsItemsWithAPostNewestFirst() throws {
        let one = try item("2026-11-10#1", status: "posted", posts: #"{"douyin":\#(post("posted", url: "https://d/1"))}"#)
        let two = try item("2026-11-11#1", status: "failed", posts: #"{"douyin":\#(post("posted")),"channels":\#(post("failed"))}"#)
        let none = try item("2026-11-12#1", status: "failed", posts: #"{"douyin":\#(post("failed"))}"#)
        XCTAssertEqual(OpsBoard.posted([one, none, two]).map(\.id), ["2026-11-11#1", "2026-11-10#1"])
    }

    func testVersionLineSaysWhichVersionWasConfirmed() throws {
        let d = try item("2026-11-13#1", status: "confirmed", extra: #","confirmedVersion":"v001","latestVersion":"v003""#)
        XCTAssertEqual(OpsBoard.versionLine(d), "确认的是第 1 版（最新是第 3 版）")
        let latest = try item("2026-11-13#1", status: "review", extra: #","latestVersion":"v002""#)
        XCTAssertEqual(OpsBoard.versionLine(latest), "最新是第 2 版")
        XCTAssertEqual(OpsBoard.versionLine(try item("2026-11-13#1", status: "planned")), "")
    }

    func testTheCopyFormHasEveryPlatformTheTopicPostsTo() throws {
        let d = try item("2026-11-13#1", status: "review", posts: #"{"bilibili":\#(post("planned"))}"#)
        let accounts = [OpsAccount(platform: "douyin", accountId: "d", nickname: ""), OpsAccount(platform: "channels", accountId: "c", nickname: "")]
        let copy = OpsBoard.copyForm(d, accounts: accounts)
        XCTAssertEqual(copy.keys.sorted(), ["bilibili", "channels", "douyin"])
        XCTAssertEqual(copy["douyin"], OpsCopy(title: "抖音标题", desc: "正文"))
        XCTAssertEqual(copy["channels"], OpsCopy(title: "", desc: ""), "a platform added since is empty to fill")
        let bad = OpsBoard.badTitles(copy)
        XCTAssertEqual(bad, ["bilibili", "channels"], "empty titles are too short")
    }

    func testTheSettingsFormRoundTripsAndSendsOnlyItsFields() throws {
        let plan = OpsPlan(
            name: "qz", product: "全占说", productPath: "/p", accountId: "", nickname: "", postAt: "", template: "p-x", direction: "",
            accounts: [OpsAccount(platform: "douyin", accountId: "douyin:1", nickname: "旧名")], autoPublish: true, positioning: "定位",
            voice: "", perDay: 4, slots: OpsSlots(weekday: ["12:00", "20:00"], weekend: ["10:30"]), categories: ["历史", "经济"], planAt: "18:00"
        )
        var form = OpsTopicForm(plan: plan)
        XCTAssertEqual(form.weekday, "12:00、20:00")
        XCTAssertEqual(form.categories, "历史、经济")
        XCTAssertEqual(form.accounts, ["douyin": "douyin:1"])
        XCTAssertEqual(form, OpsTopicForm(plan: plan), "unchanged form is not dirty")

        form.weekday = "12:00, 17:30，20:00"
        form.accounts["channels"] = "channels:2"
        form.accounts["douyin"] = ""
        let known = [try JSONDecoder().decode(PublishAccount.self, from: Data(
            #"{"platform":"channels","accountId":"channels:2","nickname":"视频号名","status":"ok","statusLabel":"正常","selectable":true}"#.utf8))]
        let body = form.fields(known: known, current: plan.accounts ?? [])
        XCTAssertEqual(body["slots"] as? [String: [String]], ["weekday": ["12:00", "17:30", "20:00"], "weekend": ["10:30"]])
        XCTAssertEqual(body["perDay"] as? Int, 4)
        let accounts = body["accounts"] as? [[String: String]]
        XCTAssertEqual(accounts, [["platform": "channels", "accountId": "channels:2", "nickname": "视频号名"]], "不发 drops the platform")
        XCTAssertNil(body["autoPublish"], "the switch is not the form's")
        XCTAssertNil(body["productPath"])
    }

    func testANewTopicSaysWhatIsMissing() {
        var form = OpsTopicForm()
        XCTAssertEqual(form.missing(new: true), ["选题名", "英文短名", "至少一个账号", "照着做的项目"])
        form.product = "柯南"; form.name = "Conan"; form.accounts = ["douyin": "d"]; form.template = "p-1"
        XCTAssertEqual(form.missing(new: true), ["英文短名"], "short names are a-z, 0-9 and -")
        form.name = "conan"
        XCTAssertEqual(form.missing(new: true), [])
        XCTAssertEqual(form.weekday, "12:00、17:30、20:00、21:45")
        XCTAssertEqual(form.perDay, "4")
    }
}
