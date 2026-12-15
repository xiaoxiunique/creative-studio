import XCTest
@testable import Shizhen

final class OpsAssistantTests: XCTestCase {
    func testDecodesTheConversation() throws {
        let json = """
        {"agent":"codex","busy":true,"progress":"在看「全占说」的排期",
         "messages":[{"role":"user","text":"这周怎么样","at":"2026-12-15T02:00:00.000Z"},
                     {"role":"agent","text":"**三个选题**都正常","at":"2026-12-15T02:00:05.000Z","status":"done","agent":"claude"},
                     {"role":"agent","text":"","at":"2026-12-15T02:01:00.000Z","status":"working","agent":"codex"}]}
        """
        let a = try JSONDecoder().decode(OpsAssistant.self, from: Data(json.utf8))
        XCTAssertEqual(a.agent, "codex")
        XCTAssertTrue(a.busy)
        XCTAssertEqual(a.progress, "在看「全占说」的排期")
        XCTAssertEqual(a.messages.count, 3)
        XCTAssertTrue(a.messages[0].isMine)
        XCTAssertNil(a.messages[0].status)
        XCTAssertEqual(a.messages[1].agent, "claude")
        XCTAssertTrue(a.messages[2].isWorking)
        XCTAssertFalse(a.messages[2].isMine)
    }

    func testDecodesAnEmptyOrSparseReply() throws {
        let a = try JSONDecoder().decode(OpsAssistant.self, from: Data(#"{"messages":[{"role":"agent","status":"failed"}]}"#.utf8))
        XCTAssertEqual(a.agent, "claude")
        XCTAssertFalse(a.busy)
        XCTAssertNil(a.progress)
        XCTAssertEqual(a.messages[0].text, "")
        XCTAssertTrue(a.messages[0].failed)

        let empty = try JSONDecoder().decode(OpsAssistant.self, from: Data(#"{"agent":"claude","busy":false,"progress":null,"messages":[]}"#.utf8))
        XCTAssertTrue(empty.messages.isEmpty)
    }

    func testAgentNamesAndCaption() throws {
        XCTAssertEqual(OpsAssistantChat.agentName("claude"), "Claude")
        XCTAssertEqual(OpsAssistantChat.agentName("codex"), "Codex")
        XCTAssertNil(OpsAssistantChat.agentName(nil))
        XCTAssertEqual(OpsAssistantChat.agents.compactMap(OpsAssistantChat.agentName), ["Claude", "Codex"])

        let json = #"{"role":"agent","text":"好","at":"2026-12-15T02:00:00.000Z","agent":"codex"}"#
        let m = try JSONDecoder().decode(OpsAssistantMessage.self, from: Data(json.utf8))
        let now = try XCTUnwrap(CreationFormat.date("2026-12-15T02:00:30.000Z"))
        XCTAssertEqual(OpsAssistantChat.caption(m, now: now), "Codex · 刚刚")

        let anon = try JSONDecoder().decode(OpsAssistantMessage.self, from: Data(#"{"role":"agent","text":"好","at":""}"#.utf8))
        XCTAssertEqual(OpsAssistantChat.caption(anon), "运营助手")
    }

    func testSuggestionsWaitingAndPolling() {
        XCTAssertTrue((3...4).contains(OpsAssistantChat.suggestions.count))
        XCTAssertTrue(OpsAssistantChat.suggestions.contains("这周各选题情况怎么样"))
        XCTAssertTrue(OpsAssistantChat.suggestions.contains("帮我新建一个选题"))
        XCTAssertEqual(Set(OpsAssistantChat.suggestions).count, OpsAssistantChat.suggestions.count)

        XCTAssertEqual(OpsAssistantChat.waiting(nil), "在想…")
        XCTAssertEqual(OpsAssistantChat.waiting("  \n"), "在想…")
        XCTAssertEqual(OpsAssistantChat.waiting("在查排期"), "在查排期")

        XCTAssertEqual(OpsAssistantChat.pollSeconds(busy: true), 2)
        XCTAssertEqual(OpsAssistantChat.pollSeconds(busy: false), 15)
    }

    func testAnswersWithTablesAndListsRenderAsBlocks() {
        let text = "3 个选题：\n\n| 选题 | 每天几条 |\n|---|---|\n| kandong | 10 |\n\n- 全占说开着自动发布"
        let blocks = AssistantText.parse(text)
        guard blocks.count == 3, case .table(let table) = blocks[1] else {
            return XCTFail("\(blocks)")
        }
        XCTAssertEqual(table.rows.count, 1)
        XCTAssertEqual(String(table.rows[0][1].characters), "10")
    }
}
