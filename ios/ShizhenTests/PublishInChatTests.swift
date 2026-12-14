import XCTest
@testable import Shizhen

final class PublishInChatTests: XCTestCase {
    private func run(_ id: String, at: String) throws -> CreationRun {
        try JSONDecoder().decode(CreationRun.self, from: Data("""
        {"id":"\(id)","kind":"feedback","text":"改","quotes":[],"mergedFrom":[],"status":"done","ack":"",
         "stage":null,"progress":1,"etaSeconds":null,"changes":[],"reply":"","version":"v001","durationDelta":null,
         "error":null,"retryable":false,"startedAt":"\(at)","endedAt":null}
        """.utf8))
    }

    private func publication(_ id: String, created: String, entries: String?, status: String = "drafted") throws -> CreationPublication {
        let e = entries.map { ",\"entries\":[\($0)]" } ?? ""
        return try JSONDecoder().decode(CreationPublication.self, from: Data("""
        {"id":"\(id)","version":"v001","platform":"xiaohongshu","accountId":"a","nickname":"全占","status":"\(status)",
         "title":"t","desc":"d","noteId":null,"url":null,"error":null,"createdAt":"\(created)",
         "publishStartedAt":null,"publishedAt":null\(e)}
        """.utf8))
    }

    private func entry(_ kind: String, _ at: String, text: String = "", title: String = "") -> String {
        "{\"kind\":\"\(kind)\",\"text\":\"\(text)\",\"title\":\"\(title)\",\"desc\":\"\",\"at\":\"\(at)\"}"
    }

    func testPublicationTurnsInterleaveWithRunsByTime() throws {
        let runs = [try run("r1", at: "2026-10-31T01:00:00.000Z"), try run("r2", at: "2026-10-31T03:00:00.000Z")]
        let p = try publication("p1", created: "2026-10-31T02:00:00.000Z", entries: [
            entry("request", "2026-10-31T02:00:00.000Z", text: "发到小红书"),
            entry("draft", "2026-10-31T02:00:30.000Z", title: "一"),
            entry("request", "2026-10-31T02:01:00.000Z", text: "短一点"),
            entry("draft", "2026-10-31T02:01:30.000Z", title: "二"),
        ].joined(separator: ","))
        let ids = ChatLayout.rows(for: runs, publications: [p]).map(\.id)
        XCTAssertEqual(ids, [
            "mine-r1", "card-r1",
            "pub-request-p1-0", "pub-old-p1-1", "pub-request-p1-2", "pub-live-p1",
            "mine-r2", "card-r2",
        ])
    }

    func testOnlyTheNewestDraftIsLiveAndDraftingShowsALiveCard() throws {
        let p = try publication("p1", created: "2026-10-31T02:00:00.000Z", entries: entry("request", "2026-10-31T02:00:00.000Z", text: "发"), status: "drafting")
        XCTAssertEqual(ChatLayout.rows(for: [], publications: [p]).map(\.id), ["pub-request-p1-0", "pub-live-p1"])
    }

    func testTheLastDraftGreysOutOnceARevisionIsAsked() throws {
        let p = try publication("p1", created: "2026-10-31T02:00:00.000Z", entries: [
            entry("request", "2026-10-31T02:00:00.000Z", text: "发"),
            entry("draft", "2026-10-31T02:00:30.000Z", title: "一"),
            entry("request", "2026-10-31T02:01:00.000Z", text: "短一点"),
        ].joined(separator: ","), status: "drafting")
        XCTAssertEqual(ChatLayout.rows(for: [], publications: [p]).map(\.id),
                       ["pub-request-p1-0", "pub-old-p1-1", "pub-request-p1-2", "pub-live-p1"])
    }

    func testOldRecordsWithoutTurnsShowOneCard() throws {
        let p = try publication("p1", created: "2026-10-31T02:00:00.000Z", entries: nil, status: "published")
        XCTAssertEqual(ChatLayout.rows(for: [], publications: [p]).map(\.id), ["pub-live-p1"])
    }

    func testSayingPublishStartsOne() {
        XCTAssertTrue(PublishIntent.matches("发到小红书"))
        XCTAssertTrue(PublishIntent.matches("把这一版发布到小红书，用全占"))
        XCTAssertTrue(PublishIntent.matches("发小红书吧"))
        XCTAssertFalse(PublishIntent.matches("参考小红书的风格改一下"))
        XCTAssertFalse(PublishIntent.matches("节奏再快一点"))
    }

    func testSayingWhichPlatformPicksIt() {
        XCTAssertEqual(PublishIntent.platform(in: "发到视频号"), "channels")
        XCTAssertEqual(PublishIntent.platform(in: "发视频号吧"), "channels")
        XCTAssertEqual(PublishIntent.platform(in: "把这一版发布到小红书"), "xiaohongshu")
        XCTAssertNil(PublishIntent.platform(in: "参考视频号的风格改一下"))
        XCTAssertTrue(PublishIntent.matches("投视频号"))
        XCTAssertEqual(PublishIntent.platform(in: "发到抖音"), "douyin")
        XCTAssertEqual(PublishIntent.platform(in: "这一版发抖音"), "douyin")
        XCTAssertNil(PublishIntent.platform(in: "学学抖音的剪法"))
    }

    func testEachPlatformHasItsWordsAndRules() {
        XCTAssertEqual(PublishPlatform.label("channels"), "视频号")
        XCTAssertEqual(PublishPlatform.label("xiaohongshu"), "小红书")
        XCTAssertEqual(PublishPlatform.titleRange("channels"), 6...16)
        XCTAssertEqual(PublishPlatform.titleRange("xiaohongshu"), 1...20)
        XCTAssertEqual(PublishPlatform.titleName("channels"), "短标题")
        XCTAssertEqual(PublishPlatform.label("douyin"), "抖音")
        XCTAssertEqual(PublishPlatform.badge("douyin"), "抖")
        XCTAssertEqual(PublishPlatform.titleRange("douyin"), 1...30)
        XCTAssertEqual(PublishPlatform.titleName("douyin"), "标题")
        XCTAssertEqual(PublishPlatform.all, ["xiaohongshu", "channels", "douyin", "bilibili", "youtube", "kuaishou", "toutiao", "weibo"])
        XCTAssertEqual(["kuaishou", "toutiao", "weibo"].map(PublishPlatform.label), ["快手", "今日头条", "微博"])
        XCTAssertEqual(["kuaishou", "toutiao", "weibo"].map(PublishPlatform.badge), ["快", "头", "微"])
        XCTAssertEqual(PublishPlatform.titleRange("toutiao"), 1...30)
        XCTAssertEqual(PublishIntent.platform(in: "发到快手"), "kuaishou")
        XCTAssertEqual(PublishIntent.platform(in: "投今日头条"), "toutiao")
        XCTAssertEqual(PublishIntent.platform(in: "发微博"), "weibo")
    }

    func testBilibiliHasItsWordsRulesAndTags() throws {
        XCTAssertEqual(PublishPlatform.label("bilibili"), "哔哩哔哩")
        XCTAssertEqual(PublishPlatform.badge("bilibili"), "B")
        XCTAssertEqual(PublishPlatform.titleRange("bilibili"), 1...80)
        XCTAssertEqual(PublishPlatform.descMax("bilibili"), 2000)
        XCTAssertEqual(PublishPlatform.descMax("douyin"), 1000)
        XCTAssertEqual(PublishPlatform.descName("bilibili"), "简介")
        XCTAssertTrue(PublishPlatform.takesTags("bilibili"))
        XCTAssertFalse(PublishPlatform.takesTags("douyin"))
        XCTAssertEqual(PublishPlatform.tags(from: " 手相 #科普，手相,知识、 "), ["手相", "科普", "知识"])
        XCTAssertTrue(PublishPlatform.tagsOK(["手相"]))
        XCTAssertFalse(PublishPlatform.tagsOK([]))
        XCTAssertFalse(PublishPlatform.tagsOK(Array(repeating: "t", count: 11)))
        XCTAssertFalse(PublishPlatform.tagsOK([String(repeating: "字", count: 21)]))
        XCTAssertEqual(PublishIntent.platform(in: "发到B站"), "bilibili")
        XCTAssertEqual(PublishIntent.platform(in: "这一版投b站"), "bilibili")
        XCTAssertEqual(PublishIntent.platform(in: "发布到哔哩哔哩"), "bilibili")
        XCTAssertNil(PublishIntent.platform(in: "参考B站的风格改一下"))
        let p = try JSONDecoder().decode(CreationPublication.self, from: Data("""
        {"id":"p","version":"v001","platform":"bilibili","accountId":"bilibili:1","nickname":"全占","status":"drafted",
         "title":"t","desc":"d","tags":["手相","科普"],"noteId":null,"url":null,"error":null,"createdAt":"2026-10-31T02:00:00.000Z",
         "publishStartedAt":null,"publishedAt":null,
         "entries":[{"kind":"draft","text":"","title":"t","desc":"d","tags":["手相","科普"],"at":"2026-10-31T02:00:00.000Z"}]}
        """.utf8))
        XCTAssertEqual(p.tags, ["手相", "科普"])
        XCTAssertEqual(p.turns.first?.tags, ["手相", "科普"])
        XCTAssertEqual(PublishPlatform.audience(p), "仅自己可见", "哔哩哔哩 is private unless a 运营 plan posts it")
    }

    func testYouTubeHasItsWordsRulesAndTags() throws {
        XCTAssertEqual(PublishPlatform.label("youtube"), "YouTube")
        XCTAssertEqual(PublishPlatform.badge("youtube"), "Y")
        XCTAssertEqual(PublishPlatform.titleRange("youtube"), 1...100)
        XCTAssertEqual(PublishPlatform.descMax("youtube"), 5000)
        XCTAssertEqual(PublishPlatform.descName("youtube"), "说明")
        XCTAssertTrue(PublishPlatform.takesTags("youtube"))
        XCTAssertTrue(PublishPlatform.textOK("youtube", title: "Palm reading", desc: "Lines"))
        XCTAssertFalse(PublishPlatform.textOK("youtube", title: "a <b>", desc: "d"))
        XCTAssertFalse(PublishPlatform.textOK("youtube", title: "t", desc: "a > b"))
        XCTAssertTrue(PublishPlatform.textOK("bilibili", title: "a <b>", desc: "d"))
        // A YouTube tag may hold a space: only commas part them.
        let tags = PublishPlatform.tags(from: " palm reading, #palmistry，palm reading、手相 ", for: "youtube")
        XCTAssertEqual(tags, ["palm reading", "palmistry", "手相"])
        XCTAssertEqual(PublishPlatform.tagsText(tags, for: "youtube"), "palm reading, palmistry, 手相")
        XCTAssertEqual(PublishPlatform.tags(from: "手相 科普", for: "bilibili"), ["手相", "科普"])
        // YouTube's count: 12 + 2 quotes, 9, 2, and two commas.
        XCTAssertEqual(PublishPlatform.youtubeTagsLength(tags), 27)
        XCTAssertEqual(PublishPlatform.youtubeTagsLength([]), 0)
        XCTAssertTrue(PublishPlatform.tagsOK([], for: "youtube"), "YouTube takes no tags at all too")
        var many = Array(repeating: "abcdefghi", count: 50)
        XCTAssertEqual(PublishPlatform.youtubeTagsLength(many), 499)
        many[0] += "j"
        XCTAssertTrue(PublishPlatform.tagsOK(many, for: "youtube"))
        many[1] += "j"
        XCTAssertFalse(PublishPlatform.tagsOK(many, for: "youtube"))
        XCTAssertFalse(PublishPlatform.tagsOK(["a<b"], for: "youtube"))
        XCTAssertFalse(PublishPlatform.tagsOK([], for: "bilibili"))
        XCTAssertEqual(PublishIntent.platform(in: "发到YouTube"), "youtube")
        XCTAssertEqual(PublishIntent.platform(in: "这一版发布到 youtube"), "youtube")
        XCTAssertEqual(PublishIntent.platform(in: "投油管"), "youtube")
        XCTAssertNil(PublishIntent.platform(in: "参考YouTube的风格改一下"))
        let p = try JSONDecoder().decode(CreationPublication.self, from: Data("""
        {"id":"p","version":"v001","platform":"youtube","accountId":"youtube:UC1","nickname":"全占","status":"published",
         "title":"t","desc":"d","tags":["palm reading"],"noteId":"dQw4w9WgXcQ","url":"https://www.youtube.com/watch?v=dQw4w9WgXcQ",
         "error":null,"createdAt":"2026-10-31T02:00:00.000Z","publishStartedAt":null,"publishedAt":null,"audience":"public",
         "entries":[{"kind":"draft","text":"","title":"t","desc":"d","tags":["palm reading"],"at":"2026-10-31T02:00:00.000Z"}]}
        """.utf8))
        XCTAssertEqual(p.tags, ["palm reading"])
        XCTAssertEqual(p.turns.first?.tags, ["palm reading"])
        XCTAssertEqual(PublishPlatform.audience(p), "公开")
    }

    func testWhoSeesAPost() throws {
        var p = try publication("p1", created: "2026-10-31T02:00:00.000Z", entries: nil, status: "published")
        XCTAssertEqual(PublishPlatform.audience(p), "仅自己可见")
        p.platform = "channels"
        XCTAssertEqual(PublishPlatform.audience(p), "公开", "视频号 has no private posts")
        // Since every post goes out public the server says so; that wins over the old rule.
        p.platform = "bilibili"
        p.public = nil
        p.audience = "public"
        XCTAssertEqual(PublishPlatform.audience(p), "公开")
        p.platform = "xiaohongshu"
        XCTAssertEqual(PublishPlatform.audience(p), "公开")
        p.audience = nil
        p.platform = "douyin"
        XCTAssertEqual(PublishPlatform.audience(p), "仅自己可见", "抖音 is private unless a 运营 plan posts it")
        p.platform = "xiaohongshu"
        p.public = true
        XCTAssertEqual(PublishPlatform.audience(p), "公开")
    }

    func testAccountsSayTheirPlatform() throws {
        struct Body: Decodable { let accounts: [PublishAccount] }
        let data = Data(#"{"accounts":[{"platform":"channels","accountId":"channels:1","nickname":"yryic","status":"ok","statusLabel":"有效","selectable":true},{"accountId":"xiaohongshu:a","nickname":"全占","status":"ok","statusLabel":"有效","selectable":true}]}"#.utf8)
        let accounts = try JSONDecoder().decode(Body.self, from: data).accounts
        XCTAssertEqual(accounts.map(\.platform), ["channels", "xiaohongshu"], "older hubs send no platform")
    }
}
