import XCTest
@testable import Shizhen

final class OpsTests: XCTestCase {
    private let planJSON = """
    {"name":"bxs","product":"搬小书","productPath":"/p/xhshub","accountId":"xiaohongshu:b","nickname":"全能薯薯",
     "postAt":"20:00","template":"bxs-shorts","direction":"一天讲一个功能"}
    """

    private func day(_ date: String, _ status: String, project: String? = nil) -> String {
        let p = project.map { "\"\($0)\"" } ?? "null"
        return """
        {"id":"\(date)#1","date":"\(date)","slot":1,"postAt":"\(date)T20:00","topic":"收藏导出","title":"小红书收藏怎么导出","titleWhy":"联想第 2","brief":"b",
         "copy":{"xiaohongshu":{"title":"小红书收藏怎么导出","desc":"正文"}},"posts":{},
         "queries":[{"q":"小红书收藏怎么导出","suggestRank":2,"competition":"低","inTitle":true,"inDesc":true,"ourRank":null}],
         "project":\(p),"status":"\(status)","confirmedVersion":null,"publication":null,"noteUrl":null,"error":null}
        """
    }

    func testDecodesAPlanWithDaysAndMessages() throws {
        let json = """
        {"plan":\(planJSON),"items":[\(day("2026-11-01", "review", project: "bxs-1101"))],
         "messages":[{"role":"user","text":"排下周","at":"2026-10-31T12:00:00.000Z","status":null},
                     {"role":"agent","text":"","at":"2026-10-31T12:00:01.000Z","status":"working"}],
         "agentBusy":true,"generating":false}
        """
        let d = try JSONDecoder().decode(OpsPlanDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.plan.nickname, "全能薯薯")
        XCTAssertEqual(d.days[0].status, .review)
        XCTAssertEqual(d.days[0].queries[0].suggestRank, 2)
        XCTAssertTrue(d.days[0].queries[0].inTitle)
        XCTAssertEqual(d.messages.last?.status, "working")
        XCTAssertTrue(d.agentBusy)
    }

    func testDecodesAnItemWithItsPlatforms() throws {
        let json = """
        {"id":"2026-11-11#2","date":"2026-11-11","slot":2,"postAt":"2026-11-11T17:30","category":"真假之谜","topic":"t",
         "titleWhy":"因为","brief":"b","copy":{"douyin":{"title":"抖音标题","desc":"抖音正文"},"channels":{"title":"视频号标题","desc":"视频号正文"}},
         "queries":[],"project":"qz-1111-2","status":"failed","confirmedVersion":"v001",
         "posts":{"douyin":{"due":"2026-11-11T17:30","status":"posted","accountId":"douyin:1","nickname":"全占说","publication":"p1","url":"https://douyin/1","error":null},
                  "channels":{"due":"2026-11-11T17:40","status":"failed","accountId":"channels:2","nickname":"全占说","publication":null,"url":null,"error":"账号已失效"}},
         "error":"视频号：账号已失效","title":"抖音标题","latestVersion":"v001"}
        """
        let d = try JSONDecoder().decode(OpsDay.self, from: Data(json.utf8))
        XCTAssertEqual(d.id, "2026-11-11#2")
        XCTAssertEqual(d.date, "2026-11-11")
        XCTAssertEqual(d.title, "抖音标题")
        XCTAssertEqual(d.desc, "抖音正文")
        XCTAssertEqual(d.platforms, ["channels", "douyin"])
        XCTAssertEqual(d.noteUrl, "https://douyin/1")
        XCTAssertEqual(d.failedPlatforms, ["channels"])
        XCTAssertEqual(d.postTime, "17:30")
        XCTAssertEqual(d.latestVersion, "v001")
    }

    func testConfirmingKeepsEachPlatformsCopyUnlessEdited() throws {
        let json = """
        {"id":"2026-11-11#2","date":"2026-11-11","status":"review",
         "copy":{"douyin":{"title":"抖音的长标题","desc":"抖音正文"},"channels":{"title":"视频号短标题","desc":"视频号正文"}},
         "title":"抖音的长标题"}
        """
        let d = try JSONDecoder().decode(OpsDay.self, from: Data(json.utf8))
        XCTAssertTrue(d.confirmCopy(title: d.title, desc: d.desc).isEmpty, "unchanged: the scheduled copy stays")
        let edited = d.confirmCopy(title: "改过的", desc: "新正文")
        XCTAssertEqual(edited, ["douyin": ["title": "改过的", "desc": "新正文"]], "only the platform shown is edited")
    }

    func testDetailReadsItemsAndTheAutoSwitch() throws {
        let json = """
        {"plan":{"name":"qz","product":"全占说","productPath":"","accountId":"","nickname":"","postAt":"","template":"p-x","direction":"",
                 "accounts":[{"platform":"douyin","accountId":"douyin:1","nickname":"全占说"},{"platform":"channels","accountId":"channels:2","nickname":"全占说"}],
                 "autoPublish":true,"positioning":"一口气讲清楚"},
         "items":[\(day("2026-11-11", "review"))],"messages":[],"agentBusy":false,"generating":false,"autoPublish":true}
        """
        let d = try JSONDecoder().decode(OpsPlanDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.days.count, 1)
        XCTAssertTrue(d.autoPublish)
        XCTAssertEqual(d.plan.accounts?.count, 2)
        XCTAssertEqual(d.plan.positioning, "一口气讲清楚")
    }

    func testAProjectKnowsItsDay() throws {
        let json = """
        {"name":"bxs-1101","tier":"demo","title":"t","kind":"video","versions":1,"latest":null,"finalVersion":null,
         "run":null,"lastMessage":null,"updatedAt":"2026-10-31T02:00:00.000Z","brief":"","versionList":[],
         "opsDay":{"plan":"bxs","postAt":"20:00","nickname":"全能薯薯",\(day("2026-11-01", "confirmed", project: "bxs-1101").dropFirst())}
        """
        let d = try JSONDecoder().decode(CreationProjectDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.opsDay?.plan, "bxs")
        XCTAssertEqual(d.opsDay?.day.status, .confirmed)
        XCTAssertEqual(d.opsDay?.postAt, "20:00")
        let plain = json.replacingOccurrences(of: #""opsDay":"#, with: #""notOps":"#)
        XCTAssertNil(try JSONDecoder().decode(CreationProjectDetail.self, from: Data(plain.utf8)).opsDay)
    }

    func testAnUnclearDayNeedsTheUser() throws {
        let d = try JSONDecoder().decode(OpsDay.self, from: Data(day("2026-11-01", "unclear").utf8))
        XCTAssertEqual(d.status, .unclear)
        XCTAssertEqual(OpsCalendar.label(.unclear).0, "结果不明")
    }

    func testAnItemKeepsItsNumberedSlotAndKnowsWhenItIsAShort() throws {
        let json = #"{"id":"2026-11-18#1","date":"2026-11-18","slot":1,"status":"planned","copy":{},"posts":{}}"#
        let item = try JSONDecoder().decode(OpsDay.self, from: Data(json.utf8))
        XCTAssertEqual(item.slot, 1)
        var plan = try JSONDecoder().decode(OpsPlan.self, from: Data(planJSON.utf8))
        plan.slots = OpsSlots(weekday: ["17:30", "12:00"], weekend: ["10:30"])
        plan.shortSlots = OpsSlots(weekday: ["12:00"], weekend: [])
        // 2026-11-18 is a Wednesday: slot 1 is the earliest time, 12:00.
        XCTAssertTrue(plan.isShort(item))
        var second = item
        second.slot = 2
        XCTAssertFalse(plan.isShort(second))
        var saturday = item
        saturday.date = "2026-11-21"
        XCTAssertFalse(plan.isShort(saturday))
    }

    func testABlankAdvancedFieldLeavesTheServersValue() {
        var form = OpsTopicForm()
        var fields = form.fields(known: [], current: [])
        XCTAssertNil(fields["minSamples"], "blank: amux keeps its default (4)")
        XCTAssertNil(fields["explore"])
        XCTAssertNil(fields["diskMinGb"])
        form.explore = "2"
        form.diskMinGb = "50"
        fields = form.fields(known: [], current: [])
        XCTAssertEqual(fields["explore"] as? Int, 2)
        XCTAssertEqual(fields["diskMinGb"] as? Int, 50)
    }
}
