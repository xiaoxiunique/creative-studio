import Foundation
import Testing
@testable import Shizhen

@Test func streamingSnapshotsAndStopDoNotRegressOrDuplicateTheOutgoingBatch() throws {
  let first = ProjectReply(status: "pending", revision: 0, userText: "写一段", batchId: "batch",
    id: "rep", projectId: "p", text: "", createdAt: "", materialIds: [])
  #expect(!first.isSilent)
  let partial = ProjectReply(status: "pending", revision: 2, userText: first.userText, batchId: first.batchId,
    id: first.id, projectId: first.projectId, text: "海风", createdAt: "", materialIds: [])
  var replies = [partial]
  replies.mergeReply(first)
  #expect(replies == [partial])
  let upload = Upload(id: "batch", projectId: "p", kind: .note, capturedAt: "", file: nil, text: first.userText, workId: nil)
  let entries = ConversationEntry.timeline(media: [], uploads: [upload], replies: replies)
  #expect(entries.map(\.id) == ["batch"])
  var stopped = partial
  stopped.status = "stopped"
  replies.mergeReply(stopped)
  replies.mergeReply(partial)
  #expect(replies == [stopped])
  var failed = first
  failed.status = "failed"
  #expect(failed.interrupted && !failed.isSilent)
}

@Test @MainActor func optimisticBatchIdSurvivesDurableQueueReload() async throws {
  let directory = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: directory) }
  let queue = UploadQueue(directory: directory)
  try await queue.enqueueMessage(id: "first", project: "p", text: "海", files: [], conversationId: "a")
  try await queue.enqueueMessage(id: "second", project: "p", text: "风", files: [], conversationId: "a")
  let restored = UploadQueue(directory: directory)
  #expect(restored.pending.map(\.id) == ["first", "second"])
}

@Test func streamingMarkdownHidesDanglingMarkersAndMatchesClosedResult() {
  // 孤立列表前缀 / 标题 / 围栏不露出
  for partial in ["-", "- ", "* ", "+", "#", "##", "1.", "**", "```", "```swift", "`", "``"] {
    let rendered = AssistantText.render(partial, streaming: true)
    #expect(String(rendered.characters).isEmpty)
  }

  // 多行末尾孤立列表符号不显示也不留多余空行，且紧邻的上一行未闭合粗体也能稳定化
  let danglingList = AssistantText.render("先看两点：\n- **第一点\n-", streaming: true)
  #expect(String(danglingList.characters) == "先看两点：\n•  第一点")
  #expect(danglingList.runs.last?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)

  // 未闭合粗体与闭合后完全一致，无跳版
  let openBold = AssistantText.render("这是 **重点", streaming: true)
  let halfCloseBold = AssistantText.render("这是 **重点*", streaming: true)
  let closedBold = AssistantText.render("这是 **重点**", streaming: false)
  #expect(String(openBold.characters) == "这是 重点")
  #expect(String(halfCloseBold.characters) == "这是 重点")
  #expect(openBold == closedBold)
  #expect(halfCloseBold == closedBold)

  // 未闭合代码块与闭合代码块渲染完全一致，半截闭围栏不露反引号
  let openFenceOnly = AssistantText.render("示例：\n```swift", streaming: true)
  #expect(String(openFenceOnly.characters) == "示例：")
  let openCode = AssistantText.render("示例：\n```swift\nlet a = 1", streaming: true)
  let halfCloseFence = AssistantText.render("示例：\n```swift\nlet a = 1\n``", streaming: true)
  let closedCode = AssistantText.render("示例：\n```swift\nlet a = 1\n```", streaming: false)
  #expect(String(openCode.characters) == "示例：\nlet a = 1")
  #expect(openCode == closedCode)
  #expect(halfCloseFence == closedCode)
  #expect(closedCode.runs.last?.inlinePresentationIntent?.contains(.code) == true)

  // 未闭合行内代码和链接不露孤立标记
  let inlineCode = AssistantText.render("运行 `bun test", streaming: true)
  #expect(inlineCode == AssistantText.render("运行 `bun test`", streaming: false))
  let unclosedLink = AssistantText.render("打开 [拾帧](https://example.com/a", streaming: true)
  #expect(String(unclosedLink.characters) == "打开 拾帧")
}

@Test func proposalMaterialIdsAreNotRenderedAsUserAttachments() {
  let proposalLegacy = ProjectReply(
    userText: "做条 15 秒短片", batchId: "b1", brief: "用刚才两张图",
    id: "r1", projectId: "p", text: "好的", createdAt: "", materialIds: ["m1", "m2"])
  #expect(Conversation.userAttachmentIDs(for: proposalLegacy).isEmpty)

  let proposalWithNewPhoto = ProjectReply(
    attachmentIds: ["m3"], userText: "加上这张", batchId: "b2", brief: "三张一起剪",
    id: "r2", projectId: "p", text: "好的", createdAt: "", materialIds: ["m1", "m2", "m3"])
  #expect(Conversation.userAttachmentIDs(for: proposalWithNewPhoto) == ["m3"])

  let ordinaryLegacy = ProjectReply(
    userText: nil, batchId: "b3", id: "r3", projectId: "p", text: "", createdAt: "", materialIds: ["m1"])
  #expect(Conversation.userAttachmentIDs(for: ordinaryLegacy) == ["m1"])
}

@Test func markdownBlocksParseHeadingsRulesAndCodeBlockSafety() {
  let source = """
    # 总览
    ## **核心**建议 ##
    ### 第三步

    这里保留 #旅行vlog 标签，不是标题。

    ---
    * * *
    ___

    ```markdown
    # 代码里的井号
    ---
    | 不是 | 表格 |
    ```
    """
  let blocks = AssistantText.parse(source)
  #expect(blocks.count == 8)

  guard case .heading(let l1, let t1) = blocks[0] else { Issue.record("期望一级标题"); return }
  #expect(l1 == 1 && String(t1.characters) == "总览")

  guard case .heading(let l2, let t2) = blocks[1] else { Issue.record("期望二级标题"); return }
  #expect(l2 == 2 && String(t2.characters) == "核心建议")
  #expect(t2.runs.first?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)

  guard case .heading(let l3, let t3) = blocks[2] else { Issue.record("期望三级标题"); return }
  #expect(l3 == 3 && String(t3.characters) == "第三步")

  guard case .prose(let hashtagProse) = blocks[3] else { Issue.record("期望普通段落"); return }
  #expect(String(hashtagProse.characters) == "这里保留 #旅行vlog 标签，不是标题。")

  #expect(blocks[4] == .rule)
  #expect(blocks[5] == .rule)
  #expect(blocks[6] == .rule)

  guard case .prose(let codeProse) = blocks[7] else { Issue.record("期望代码块段落"); return }
  #expect(String(codeProse.characters).contains("| 不是 | 表格 |"))
  #expect(codeProse.runs.first?.inlinePresentationIntent?.contains(.code) == true)

  // 正文紧跟 --- 应拆成段落 + 分隔线，不误判成表格
  let paraThenRule = AssistantText.parse("先看第一版\n---")
  #expect(paraThenRule.count == 2)
  if case .prose(let p) = paraThenRule[0] {
    #expect(String(p.characters) == "先看第一版")
  } else {
    Issue.record("首块应为段落")
  }
  #expect(paraThenRule[1] == .rule)

  // 流式未闭合标题粗体与闭合后一致，孤立井号隐藏
  #expect(AssistantText.parse("##", streaming: true).isEmpty)
  let openHeading = AssistantText.parse("## **第一步", streaming: true)
  let closedHeading = AssistantText.parse("## **第一步**", streaming: false)
  #expect(openHeading == closedHeading)
}

@Test func markdownBlocksParseCompleteTablesWithInlineFormattingAndEscapes() {
  let source = """
    先对比三个方案：

    | 方向 | 产品 | 核心卖点 |
    | :--- | :---: | ---: |
    | **剪辑** | `拾帧` | 本地渲染 \\| 隐私 |
    | 提词 | [口播](https://example.com) | *自动跟读* |

    ---
    - 推荐从第一条开始
    """
  let blocks = AssistantText.parse(source)
  #expect(blocks.count == 4)

  guard case .table(let table) = blocks[1] else { Issue.record("期望表格块"); return }
  #expect(table.headers.map { String($0.characters) } == ["方向", "产品", "核心卖点"])
  #expect(table.alignments == [.leading, .center, .trailing])
  #expect(table.rows.count == 2)
  #expect(table.rows[0].map { String($0.characters) } == ["剪辑", "拾帧", "本地渲染 | 隐私"])
  #expect(table.rows[0][0].runs.first?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)
  #expect(table.rows[0][1].runs.first?.inlinePresentationIntent?.contains(.code) == true)
  #expect(table.rows[1].map { String($0.characters) } == ["提词", "口播", "自动跟读"])
  #expect(table.rows[1][1].runs.allSatisfy { $0.link == nil })
  #expect(table.rows[1][2].runs.first?.inlinePresentationIntent?.contains(.emphasized) == true)

  #expect(blocks[2] == .rule)

  // 无首尾竖线与单元格缺列补齐 / 超列截断
  let borderless = """
    方向 | 产品 | 评分
    --- | :---: | ---:
    剪辑 | 拾帧
    提词 | 口播 | 9.5 | 多余列
    """
  let parsedBorderless = AssistantText.parse(borderless)
  guard case .table(let simple) = parsedBorderless.first else { Issue.record("期望无边竖线表格"); return }
  #expect(simple.headers.map { String($0.characters) } == ["方向", "产品", "评分"])
  #expect(simple.alignments == [.leading, .center, .trailing])
  #expect(simple.rows.map { $0.map { String($0.characters) } } == [["剪辑", "拾帧", ""], ["提词", "口播", "9.5"]])
}

@Test func streamingIncompleteTablesHideDelimiterAndPartialRowsWithoutFlicker() {
  // 1) 只有表头（未闭合 / 已闭合 / 刚换行）：暂缓显示，不闪出 | 方向 | 原文
  for headerOnly in ["| 方向", "| 方向 | 产品 |", "| 方向 | 产品 |\n"] {
    #expect(!AssistantText.hasVisibleContent(headerOnly, streaming: true))
    #expect(AssistantText.parse(headerOnly, streaming: true).isEmpty)
  }

  // 2) 分隔行还没写完：立即按表头表格渲染，0 数据行，绝不露出 |---| 原文
  for partialDelim in [
    "| 方向 | 产品 |\n|",
    "| 方向 | 产品 |\n|---",
    "| 方向 | 产品 |\n| --- |",
    "| 方向 | 产品 |\n| --- | :--",
    "方向 | 产品\n--- | -",
  ] {
    let blocks = AssistantText.parse(partialDelim, streaming: true)
    #expect(blocks.count == 1)
    guard case .table(let t) = blocks[0] else { Issue.record("期望表头表格: \(partialDelim)"); continue }
    #expect(t.headers.map { String($0.characters) } == ["方向", "产品"])
    #expect(t.rows.isEmpty)
  }

  // 3) 数据行最后一行写到一半：先按已完成的行显示
  let partialBody = """
    对比如下：

    | 方向 | 产品 | 特点 |
    | --- | --- | --- |
    | 剪辑 | 拾帧 | **本地**渲染 |
    | 提词 | 口播 | **自
    """
  let blocksPartial = AssistantText.parse(partialBody, streaming: true)
  #expect(blocksPartial.count == 2)
  guard case .table(let partialTable) = blocksPartial[1] else { Issue.record("期望表格"); return }
  #expect(partialTable.rows.count == 1)
  #expect(partialTable.rows[0].map { String($0.characters) } == ["剪辑", "拾帧", "本地渲染"])

  // 只有第一格竖线或半截单元格同样不露出
  let danglingRow = "| 方向 | 产品 |\n| --- | --- |\n| 剪辑 | 拾帧 |\n| 提词 |"
  let blocksDangling = AssistantText.parse(danglingRow, streaming: true)
  guard case .table(let danglingTable) = blocksDangling.first else { Issue.record("期望表格"); return }
  #expect(danglingTable.rows.count == 1)

  // 4) 最后一行闭合后立即出现，与非流式结果完全一致
  let closedRow = "| 方向 | 产品 |\n| --- | --- |\n| 剪辑 | 拾帧 |\n| 提词 | 口播 |"
  #expect(AssistantText.parse(closedRow, streaming: true) == AssistantText.parse(closedRow, streaming: false))

  // 5) 表格后紧跟新的未完成列表前缀（无首尾竖线表格也不误吞最后一行）
  let afterTable = "方向 | 产品\n--- | ---\n剪辑 | 拾帧\n-"
  let blocksAfter = AssistantText.parse(afterTable, streaming: true)
  guard case .table(let completeTable) = blocksAfter.first else { Issue.record("期望保留完整表格"); return }
  #expect(completeTable.rows.map { $0.map { String($0.characters) } } == [["剪辑", "拾帧"]])
}
