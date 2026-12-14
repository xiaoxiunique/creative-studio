import Foundation
import Testing

@testable import Shizhen

#if DEBUG
  @Test func developmentLinkIsConsumedOnce() throws {
    let file = URL.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    let link = "shizhen://pair?url=http://100.64.0.10:4411&token=test\n"
    try link.write(to: file, atomically: true, encoding: .utf8)
    var saved: Pairing?
    let result = try Pairing.importDevelopmentLink(at: file) { saved = $0 }
    #expect(saved == result)
    #expect(result.base.host == "100.64.0.10")
    #expect(!FileManager.default.fileExists(atPath: file.path))

    try "invalid".write(to: file, atomically: true, encoding: .utf8)
    #expect(throws: StudioError.self) {
      try Pairing.importDevelopmentLink(at: file) { _ in Issue.record("unexpected pairing") }
    }
    #expect(!FileManager.default.fileExists(atPath: file.path))
  }
#endif

@Test func publicationSummary() throws {
  let raw = #"{"id":"pub_1","workId":"wrk_1","accountId":"acc_1","platform":"xiaohongshu","status":"success","title":"标题","versionN":2,"url":"https://example.test/1","error":null}"#
  let publication = try JSONDecoder().decode(Publication.self, from: Data(raw.utf8))
  #expect(publication.status == "success")
  #expect(publication.statusLabel == "已发出")
  #expect(publication.versionN == 2)
  let account = try JSONDecoder().decode(
    Account.self,
    from: Data(#"{"id":"acc_1","platform":"bilibili","nickname":"号","status":"expired"}"#.utf8))
  #expect(account.platformLabel == "哔哩哔哩")
  #expect(account.statusLabel == "失效")
}

@Test func pairingAndAuth() throws {
  let p = try Pairing(
    link: #require(URL(string: "shizhen://pair?url=http%3A%2F%2F100.64.0.10%3A4411&token=test")))
  let r = APIClient(pairing: p).request("/api/projects")
  #expect(r.url?.absoluteString == "http://100.64.0.10:4411/api/projects")
  #expect(r.value(forHTTPHeaderField: "Authorization") == "Bearer test")
  #expect(throws: StudioError.self) {
    try Pairing(link: URL(string: "shizhen://pair?url=file:///etc&token=foo")!)
  }
}
@Test func desktopMagicDNS() throws {
  let host = "notmac-mini.tail73e096.ts.net"
  for source in [host, "100.92.130.20"] {
    let link = try #require(URL(string: "shizhen://pair?url=http://\(source):4411&token=test"))
    let api = APIClient(pairing: try Pairing(link: link))
    #expect(api.request("/api/materials").url?.absoluteString == "http://\(host):4411/api/materials")
    #expect(api.socket().originalRequest?.url?.host == host)
    #expect(api.pairing.token == "test")
  }
}
@Test func onlyTailnetPairing() throws {
  for ip in ["127.0.0.1", "192.168.0.2", "100.63.255.255", "100.128.0.1", "example.org", "other.tail73e096.ts.net", "notmac-mini.tail73e096.ts.net.example.org"] {
    let url = try #require(URL(string: "shizhen://pair?url=http://\(ip):4411&token=test"))
    #expect(throws: StudioError.self) { try Pairing(link: url) }
  }
}
@Test func workConversation() throws {
  let raw = """
    {"brief":"拍日出","turns":[
      {"seq":1,"message":"不要音乐","reply":"好的"},
      {"seq":3,"versionN":1,"message":"看这里","reply":"看到了","mentions":[{"name":"左上","detail":"橙框"},{"name":"照片"}]},
      {"seq":5,"versionN":2,"shot":2,"at":2.5,"message":"更亮","reply":"好"}
    ]}
    """
  let chat = try JSONDecoder().decode(WorkConversation.self, from: Data(raw.utf8))
  #expect(chat.brief == "拍日出")
  #expect(chat.turns.map(\.id) == [1, 3, 5])
  #expect(chat.turns[1].mentions?.map(\.name) == ["左上", "照片"])
  #expect(chat.turns.last?.at == 2.5)
}

@Test func timeBoundaries() throws {
  let raw =
    #"{"segments":[{"id":"a","src":{"start":3,"end":5},"caption":"第一段","by":{"agent":"manual"},"overlays":[]},{"id":"b","src":{"start":7,"end":10.5},"caption":"第二段","by":{"agent":"codex"},"overlays":[]}]}"#
  let edit = try JSONDecoder().decode(Edit.self, from: Data(raw.utf8))
  #expect(edit.offsets == [0, 2])
  #expect(edit.previewRange(0) == 0..<2)
  #expect(!edit.previewRange(0).contains(2))
  #expect(edit.previewRange(1) == 2..<5.5)
  var segment = edit.segments[0]
  #expect(segment.reviewSummary == "字幕 · 第一段")
  segment.speech = "原声"
  #expect(segment.reviewSummary == "原声")
  segment.speechPending = true
  #expect(segment.reviewSummary == "正在转写…")
  #expect(edit.index(at: 2) == 1)
  #expect(edit.index(at: 5.5) == 1)
  #expect(edit.index(at: 6) == nil)
  #expect(edit.midpoint(1) == 3.75)
  #expect(edit.referenceFrame(at: 0) == 0)
  #expect(edit.referenceFrame(at: 0.333) == 10)
  #expect(edit.referenceFrame(at: 2) == 60)
  #expect(edit.referenceFrame(at: 5.5) == 164)
}
@Test @MainActor func persistentQueue() async throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let q = UploadQueue(directory: root)
  try q.enqueue(project: "one", kind: .note, text: "离线素材")
  let id = try #require(q.items.first?.id)
  do { try await q.drain(projects: ["one"]) { _ in throw StudioError.unauthorized } } catch {
    #expect(error as? StudioError == .unauthorized)
  }
  let restored = UploadQueue(directory: root)
  try await restored.drain(projects: ["other"]) { _ in Issue.record("wrong project") }
  #expect(restored.items.first?.id == id)
  try await restored.drain(projects: ["one"]) { item in #expect(item.fields["clientId"] == id) }
  #expect(UploadQueue(directory: root).items.isEmpty)
}
@Test func caption() {
  let pkg = PublishPackage(
    title: "第一条", body: "正文", videoUrl: "", coverUrl: "", tags: ["开发", "#Mac"])
  #expect(pkg.caption == "第一条\n\n正文\n\n#开发 #Mac")
}

@Test func scriptAndNarrationProgress() throws {
  let raw = #"[{"id":"j1","kind":"script","status":"done","resultWorkId":"w1","log":[]},{"id":"j2","kind":"produce","workId":"w1","status":"running","log":["正在配音 · 2/5"]}]"#
  let jobs = try JSONDecoder().decode([Job].self, from: Data(raw.utf8))
  #expect(jobs[0].resultWorkId == jobs[1].workId)
  #expect(jobs[1].label == "正在配音 · 2/5")
  #expect(Maker(agent: "narration").label == "Mac 配音")
}

@Test func styleSurvivesEditDecoding() throws {
  let raw = ##"{"segments":[],"style":{"name":"纸页手记","layout":"journal","background":"#FAF3E5","ink":"#302822","accent":"#BF4D29","grade":"warm","size":68}}"##
  let edit = try JSONDecoder().decode(Edit.self, from: Data(raw.utf8))
  #expect(edit.style?.name == "纸页手记")
}

@Test func reviewActionsFollowVersionAndQuality() throws {
  func version(_ motion: String) throws -> Version {
    let raw = """
      {"n":1,"edit":{"segments":[]},"by":{"agent":"codex"},"note":"","createdAt":"","changedSegmentIds":[],"motion":\(motion)}
      """
    return try JSONDecoder().decode(Version.self, from: Data(raw.utf8))
  }
  let original = try version("null")
  #expect(original.canPublish && original.motion == nil)
  let layered = try version("""
    {"draft":true,"passed":true,"separateCaptions":true,"images":[],"visuals":[],"voice":"mac","direction":"","report":[]}
    """)
  #expect(layered.motion?.separateCaptions == true)
  for draft in [true, false] {
    for passed in [true, false] {
      let v = try version("""
        {"draft":\(draft),"passed":\(passed),"images":["m"],"visuals":["镜头"],"voice":"mac","direction":"轻松","report":[]}
        """)
      #expect(v.canFinalize == (draft && passed))
      #expect(v.canPublish == (!draft && passed))
      #expect(v.motion?.images == ["m"])
      #expect(v.motion?.separateCaptions == nil)
    }
  }
}

@Test func editNoteTimestamps() throws {
  let raw = """
    {"n":2,"parent":1,"edit":{"segments":[]},"by":{"agent":"codex"},"note":"","createdAt":"","changedSegmentIds":[],
     "editNotes":[{"at":0,"text":"开场淡入"},{"at":12.5,"text":"接上后半句"},{"text":"保留原声"}]}
    """
  let version = try JSONDecoder().decode(Version.self, from: Data(raw.utf8))
  #expect(version.editNotes?.map(\.at) == [0, 12.5, nil])
  #expect(version.editNotes?.last?.text == "保留原声")
}

@Test func workAttachmentLabels() throws {
  func label(_ kind: String, duration: Int?) throws -> String {
    let raw = """
      {"id":"m","filename":"00937ACD-769C-44A5-A010-B2B7897A1020.mov","kind":"\(kind)","capturedAt":"","duration":\(duration.map(String.init) ?? "null")}
      """
    return try JSONDecoder().decode(Material.self, from: Data(raw.utf8)).attachmentName
  }
  #expect(try label("video", duration: 42) == "视频 · 0:42")
  #expect(try label("voice", duration: 8) == "语音 · 0:08")
  #expect(try label("photo", duration: nil) == "照片")
  #expect(try label("video", duration: nil) == "视频")
}

@Test func filmJobControls() throws {
  let raw = #"[{"id":"a","kind":"produce","videoAction":"film","status":"running","log":["正在制作视频 · codex"]},{"id":"b","kind":"produce","videoAction":"film","status":"failed","log":[]}]"#
  let jobs = try JSONDecoder().decode([Job].self, from: Data(raw.utf8))
  #expect(jobs[0].canCancel && jobs[0].label == "正在剪辑")
  #expect(!jobs[1].canCancel)
}

@Test func openingKeepsSourceTimeSeparateFromPlaybackTime() throws {
  let raw = """
    {"segments":[{"id":"original_0","src":{"start":0,"end":3},"original":{"materialId":"m","kind":"video","start":8,"end":11},"caption":"","by":{"agent":"manual"},"overlays":[]},
      {"id":"body","src":{"start":3,"end":5},"caption":"说明","by":{"agent":"codex"},"overlays":[]}]}
    """
  let edit = try JSONDecoder().decode(Edit.self, from: Data(raw.utf8))
  #expect(edit.offsets == [0, 3])
  #expect(edit.segments[1].original == nil)
  let clip = try #require(edit.segments[0].original)
  #expect(clip.start == 8 && clip.end == 11 && clip.materialId == "m")
  #expect(clip.valid(for: 11) && !clip.valid(for: 10))
  #expect(try JSONDecoder().decode(Original.self, from: JSONEncoder().encode(clip)) == clip)
}

@Test func filmMessagesCarryOrderedMaterialsAndTime() throws {
  let body = FilmMessage(message: "这里换成第二张照片", versionN: 2, at: 5.5, materialIds: ["b", "a"])
  let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any]
  #expect(json?["at"] as? Double == 5.5)
  #expect(json?["materialIds"] as? [String] == ["b", "a"])
  #expect(json?["versionN"] as? Int == 2)
}

@Test @MainActor func offlineRecordingStaysPendingUntilAcknowledged() async throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let q = UploadQueue(directory: root)
  let source = URL.temporaryDirectory.appending(path: UUID().uuidString + ".mov")
  try Data("clip".utf8).write(to: source)
  try q.enqueue(project: "one", kind: .video, file: source, workId: "w")
  try FileManager.default.removeItem(at: source)
  let item = try #require(q.items.first)
  #expect(q.status(item).hasPrefix("待同步"))
  do {
    try await q.drain(projects: ["one"]) { upload in
      #expect(q.status(upload) == "正在同步…")
      throw URLError(.networkConnectionLost)
    }
  } catch { #expect((error as? URLError)?.code == .networkConnectionLost) }
  let restored = UploadQueue(directory: root)
  #expect(restored.items.first?.id == item.id)
  #expect(restored.status(item).hasPrefix("待同步"))
  try await restored.drain(projects: ["one"]) { _ in throw StudioError.message("文件不完整") }
  let retry = UploadQueue(directory: root)
  let failed = try #require(retry.items.first)
  #expect(retry.status(failed) == "同步失败 · 文件不完整")
  let file = root.appending(path: try #require(failed.file))
  try await retry.drain(projects: ["one"]) { upload in
    #expect(upload.id == item.id && upload.workId == "w")
    let bytes = try Data(contentsOf: file)
    #expect(bytes == Data("clip".utf8))
  }
  #expect(!FileManager.default.fileExists(atPath: file.path))
  #expect(UploadQueue(directory: root).items.isEmpty)
}

@Test @MainActor func conversationKeepsOrderAndDeduplicatesAcknowledgements() throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let queue = UploadQueue(directory: root)
  for line in ["第一句", "第二句", "第三句"] {
    try queue.enqueue(project: "a", kind: .note, text: line)
  }
  try queue.enqueue(project: "a", kind: .video, workId: "take")
  let items = UploadQueue(directory: root).items
  #expect(items.map(\.text) == ["第一句", "第二句", "第三句", nil])
  let first = try #require(items.first)
  let saved = Material(id: "m", capturedAt: first.capturedAt, kind: .note,
    projectId: "a", file: nil, text: first.text, clientId: first.id)
  let messages = ConversationEntry.timeline(media: [saved], uploads: items)
  #expect(messages.map(\.id) == items.prefix(3).map(\.id))
  #expect(messages.first?.time != Date.distantPast)
  if case .material(let material) = messages.first?.content { #expect(material.id == "m") }
  else { Issue.record("Acknowledged message must show its synced copy") }
}

@Test func versionAssetsKeepMissingAndZeroTimeCues() throws {
  let json = """
    [{"title":"原始素材","items":[
      {"title":"截图 1","kind":"image","missing":true,"cues":[{"atSec":0,"label":"片头","target":{"segmentId":"original_0","action":"image","materialId":"mat_1"}}]},
      {"title":"照片 2","kind":"image","url":"/api/materials/m/file","text":"视觉参考"}
    ]}]
    """
  let groups = try JSONDecoder().decode([AssetGroup].self, from: Data(json.utf8))
  #expect(groups[0].items[0].missing == true)
  #expect(groups[0].items[0].cues?.first?.atSec == 0)
  #expect(groups[0].items[0].cues?.first?.target?.label == "换图")
  #expect(groups[0].items[1].cues == nil)
}

@Test func freeplayDrawAndCache() throws {
  let deck = Inspiration(subjects: ["旧相机", "门铃"], angles: ["倒着讲", "从声音开始"])
  let next = deck.draw(after: ("旧相机", "倒着讲"))
  #expect(next.0 == "门铃")
  #expect(next.1 == "从声音开始")
  let json = """
    {"id":"free_one","name":"路人模式","type":"media",
    "settings":{"goal":"","audience":"","destination":"export","sources":[],"avoid":[],
    "triggers":[{"kind":"manual"}],"review":"","production":{"agent":"codex"}},
    "inspiration":{"subjects":["旧相机","门铃"],"angles":["倒着讲","从声音开始"]}}
    """
  let space = try JSONDecoder().decode(Project.self, from: Data(json.utf8))
  let cached = try JSONDecoder().decode(Project.self, from: JSONEncoder().encode(space))
  #expect(cached.inspiration == deck)
}

@Test func generalProjectsDoNotRequireACreatorProfile() throws {
  let type = try JSONDecoder().decode(ProjectType.self, from: Data(#""general""#.utf8))
  #expect(type.title == "通用创作")
  #expect(ProjectType(rawValue: "personal-ip") == .personalIp)
}

@Test func materialDayGroupDisplayTitles() throws {
  var cal = Calendar(identifier: .gregorian)
  cal.timeZone = TimeZone(secondsFromGMT: 8 * 3600)!
  let now = try #require(cal.date(from: DateComponents(year: 2026, month: 12, day: 13, hour: 11)))
  #expect(MaterialDayGroup.displayTitle(for: "2026-12-13", now: now, calendar: cal) == "今天")
  #expect(MaterialDayGroup.displayTitle(for: "2026-12-12", now: now, calendar: cal) == "昨天")
  #expect(MaterialDayGroup.displayTitle(for: "2026-12-08", now: now, calendar: cal) == "12月8日")
  #expect(MaterialDayGroup.displayTitle(for: "2025-11-05", now: now, calendar: cal) == "2025年11月5日")
  #expect(MaterialDayGroup.displayTitle(for: "未知日期", now: now, calendar: cal) == "未知日期")
}

@Test func materialGroupsFallbackAndDecoding() throws {
  let raw = """
    {"needsOrganize":false,"days":[
      {"date":"2026-12-13","categories":[
        {"name":"人物","source":"ai","materialIds":["m1","m2"]},
        {"name":"语音","source":"ai","materialIds":["m3"]}
      ]}
    ]}
    """
  let decoded = try JSONDecoder().decode(MaterialGroupsResponse.self, from: Data(raw.utf8))
  #expect(!decoded.needsOrganize)
  #expect(decoded.days.count == 1)
  #expect(decoded.days[0].categories.map(\.name) == ["人物", "语音"])

  var cal = Calendar(identifier: .gregorian)
  cal.timeZone = TimeZone(secondsFromGMT: 8 * 3600)!
  let items = [
    Material(id: "a", capturedAt: "2026-12-13T02:00:00Z", kind: .photo, projectId: "p", file: "a.jpg", text: nil, clientId: nil),
    Material(id: "b", capturedAt: "2026-12-13T03:00:00Z", kind: .screenshot, projectId: "p", file: "b.png", text: nil, clientId: nil),
    Material(id: "c", capturedAt: "2026-12-12T05:00:00Z", kind: .voice, projectId: "p", file: "c.m4a", text: "语音转写", clientId: nil),
  ]
  let grouped = MaterialDayGroup.fallback(from: items, calendar: cal)
  #expect(grouped.map(\.date) == ["2026-12-13", "2026-12-12"])
  #expect(grouped[0].categories.map(\.name) == ["照片", "截图"])
  #expect(grouped[1].categories.map(\.name) == ["语音"])
}

@Test func apiClientAppendsQueryItemsWithoutEscapingDelimiter() throws {
  let p = try Pairing(
    link: #require(URL(string: "shizhen://pair?url=http%3A%2F%2F100.64.0.10%3A4411&token=test")))
  let req = APIClient(pairing: p).request(
    "/api/materials/groups",
    query: [URLQueryItem(name: "projectId", value: "prj_1"), URLQueryItem(name: "tzOffset", value: "480")])
  #expect(req.url?.absoluteString == "http://100.64.0.10:4411/api/materials/groups?projectId=prj_1&tzOffset=480")
}

@Test func conversationBundlesMultiPhotosWithNoteAndInterleavesReplies() throws {
  let media = [
    Material(id: "m1", capturedAt: "2026-12-13T03:00:00Z", kind: .photo, projectId: "p", file: "1.jpg", text: nil, clientId: nil),
    Material(id: "m2", capturedAt: "2026-12-13T03:00:05Z", kind: .photo, projectId: "p", file: "2.jpg", text: nil, clientId: nil),
    Material(id: "m3", capturedAt: "2026-12-13T03:00:08Z", kind: .note, projectId: "p", file: nil, text: "帮我整理这组照片", clientId: nil),
  ]
  let reply = ProjectReply(
    id: "rep_1", projectId: "p", text: "已按日期和内容归类好了。",
    createdAt: "2026-12-13T03:00:15Z", materialIds: ["m1", "m2"])
  let entries = ConversationEntry.timeline(media: media, uploads: [], replies: [reply])
  #expect(entries.count == 2)
  if case .bundle(let photos, let note) = entries[0].content {
    #expect(photos.map(\.id) == ["m1", "m2"])
    #expect(note?.text == "帮我整理这组照片")
  } else {
    Issue.record("Expected photos + trailing note to bundle into one chat entry")
  }
  if case .reply(let r) = entries[1].content {
    #expect(r.id == "rep_1")
  } else {
    Issue.record("Expected assistant reply after user bundle")
  }
}

@Test func queuedBatchShowsItsVideoOnlyOnce() {
  let stamp = "2026-12-13T03:00:00.000Z"
  let child = Upload(id: "c1", projectId: "p", kind: .video, capturedAt: stamp, file: "v.mov",
    text: nil, workId: nil)
  let parent = Upload(id: "u1", projectId: "p", kind: .note, capturedAt: stamp, file: nil,
    text: "看看这段", workId: nil, attachments: [child])
  let media = [
    Material(id: "m1", capturedAt: stamp, kind: .video, projectId: "p", file: "v.mov", text: nil,
      clientId: "c1"),
  ]
  let waiting = ConversationEntry.timeline(media: media, uploads: [parent])
  #expect(waiting.count == 1)
  if case .pending(let upload) = waiting[0].content {
    #expect(upload.id == "u1")
  } else {
    Issue.record("附件传完、回复还没到时，视频不该单独占一条")
  }
  let reply = ProjectReply(batchId: "u1", id: "rep_1", projectId: "p", text: "看过了。",
    createdAt: "2026-12-13T03:00:09.000Z", materialIds: ["m1"])
  let answered = ConversationEntry.timeline(media: media, uploads: [parent], replies: [reply])
  #expect(answered.count == 1)
  if case .reply(let r) = answered[0].content {
    #expect(r.materialIds == ["m1"])
  } else {
    Issue.record("回复到了以后，视频随这条回复一起显示")
  }
}

@MainActor @Test func chatBatchesWaitForMatchingReceiptsAndKeepOrderOnRetry() async throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  let source = root.appending(path: "a.jpg")
  try Data([0, 1]).write(to: source)
  let queue = UploadQueue(directory: root)
  let photo = Take(kind: .photo, url: source)
  try await queue.enqueueMessage(project: "p", text: "第一批", files: [photo, photo])
  try await queue.enqueueMessage(project: "p", text: "第二批", files: [photo])
  try await queue.enqueueMessage(project: "p", text: "纯指令", files: [])
  var called = 0
  try await queue.drain(projects: ["p"]) { batch in
    called += 1
    throw StudioError.message("回执缺失")
  }
  #expect(called == 3)
  let restored = UploadQueue(directory: root)
  #expect(restored.items.map(\.id) == queue.items.map(\.id))
  for batch in restored.items { try restored.retry(batch) }
  var messages: [String] = []
  var receipts: [[String]] = []
  let expected = restored.items.map { $0.attachments?.map(\.id) ?? [] }
  try await restored.drain(projects: ["p"]) { batch in
    let ids = try await batch.receipts { child in
      try await Task.sleep(for: .milliseconds(40))
      try await restored.drain(projects: ["p"]) { _ in Issue.record("reentered") }
      return Material(id: child.id, capturedAt: child.capturedAt, kind: child.kind,
        projectId: "p", file: child.file, text: nil, clientId: child.id, stage: nil)
    }
    messages.append(batch.text ?? "")
    receipts.append(ids)
  }
  #expect(messages == ["第一批", "第二批", "纯指令"])
  #expect(receipts == expected)
  #expect(receipts.map(\.count) == [2, 1, 0])
  #expect(UploadQueue(directory: root).items.isEmpty)
}

@Test func phonePublishStatusCoverAndLiveQuestion() throws {
  let account = Account(id: "1", platform: "weibo", nickname: "n", status: "unchecked",
    detail: nil, checkedAt: nil, avatarUrl: nil)
  #expect(!account.canPublish)
  let pkg = try JSONDecoder().decode(PublishPackage.self, from: Data(
    #"{"title":"a","body":"b","coverUrl":"c","videoUrl":"v","coverRatio":"16:9","tags":[],"snapshot":"s","versionN":2}"#.utf8))
  #expect(pkg.coverAspect == 16.0 / 9)
  #expect(pkg.snapshot == "s")
  let job = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j","kind":"produce","videoAction":"film","status":"running","log":["等你回复：横屏？","preview:file.png"]}"#.utf8))
  #expect(job.label == "等你回复：横屏？")
}

@Test func replyMarkdownAndPreferredAgent() throws {
  let text = AssistantText.render("**我的建议**\n- 先看开场\n* 换个结尾")
  #expect(String(text.characters) == "我的建议\n•  先看开场\n•  换个结尾")
  #expect(text.runs.first?.inlinePresentationIntent?.contains(.stronglyEmphasized) == true)
  let agents = [AgentInfo(id: "claude", models: [], loggedIn: false), AgentInfo(id: "codex", models: [], loggedIn: true)]
  #expect(AgentInfo.preferred(agents, current: Maker(agent: "claude")).agent == "codex")
}

@MainActor @Test func rejectedBatchCanBeRevisedOrRemovedAndDoesNotStallUploads() async throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let q = UploadQueue(directory: root)
  try await q.enqueueMessage(project: "p", text: "旧任务", files: [])
  try await q.prepare(projects: ["p"]) { _ in nil }
  let file = root.appending(path: "image.jpg")
  try Data([0,1]).write(to: file)
  var sent: [String] = []
  try await q.drain(projects: ["p"], preparedOnly: true) { item in
    if item.text == "旧任务" {
      try await q.enqueueMessage(project: "p", text: "", files: [Take(kind: .photo, url: file)])
      try await q.prepare(projects: ["p"]) { child in
        #expect(q.sending == item.id)
        return Material(id: "image", capturedAt: child.capturedAt, kind: child.kind,
          projectId: "p", file: child.file, text: nil, clientId: child.id, stage: nil)
      }
      throw StudioError.rejected("任务已变化")
    }
    sent = item.uploadedIds ?? []
  }
  #expect(sent == ["image"])
  let restored = UploadQueue(directory: root)
  let failed = try #require(restored.items.first)
  #expect(failed.rejected == true)
  #expect(throws: StudioError.self) { try restored.retry(failed, text: "") }
  let revised = String(repeating: "字", count: 3999) + "😀"
  try restored.retry(failed, text: revised)
  #expect(UploadQueue(directory: root).items.first?.text == revised)
  try restored.remove(failed)
  #expect(UploadQueue(directory: root).items.isEmpty)
}

@MainActor @Test func aMissingPhotoDoesNotBlockTheNextMessageOrRetryOnRestart() async throws {
  let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  let q = UploadQueue(directory: root)
  let file = root.appending(path: "image.jpg")
  try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
  try Data([0]).write(to: file)
  try await q.enqueueMessage(project: "p", text: "", files: [Take(kind: .photo, url: file)])
  try await q.enqueueMessage(project: "p", text: "下一条", files: [])
  try await q.prepare(projects: ["p"]) { _ in throw CocoaError(.fileReadNoSuchFile) }
  let restored = UploadQueue(directory: root)
  try await restored.prepare(projects: ["p"]) { _ in Issue.record("不应自动重试"); return nil }
  try await restored.drain(projects: ["p"], preparedOnly: true) { item in
    #expect(item.text == "下一条")
  }
  #expect(restored.items.count == 1)
  #expect(restored.items.first?.rejected == true)
}

@Test func splicePreservesTheOrderOfVersionNumbers() throws {
  var request = SpliceRequest(versionN: 2, picks: [2, 2, 2])
  #expect(!request.mixed)
  request.picks[0] = 1
  request.picks[1] = 1
  #expect(request.mixed)
  let payload = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
  #expect(payload?["picks"] as? [Int] == [1, 1, 2])
  #expect(payload?["versionN"] as? Int == 2)
}

@Test @MainActor func liveAttachmentsAndSpokenLines() throws {
  for (ext, kind) in [("wav", MaterialKind.voice),("mp4",.video),("heic",.photo),("pdf",.note)] {
    #expect(ComposerFiles.kind(URL(filePath: "/tmp/take." + ext)) == kind)
  }
  let data = try JSONEncoder().encode(FilmMessage(message: "", versionN: nil, at: nil, materialIds: ["voice","photo"]))
  #expect((try JSONSerialization.jsonObject(with: data) as? [String: Any])?["materialIds"] as? [String] == ["voice","photo"])
  let json = #"{"id":"1","src":{"start":0,"end":1},"overlays":[],"caption":"描述","by":{"agent":"manual"},"narration":"原声","subtitle":"字幕"}"#
  let shot = try JSONDecoder().decode(Segment.self, from: Data(json.utf8))
  #expect(shot.narration == "原声" && shot.subtitle == "字幕")
}

@Test func reviewMatchesBySourceAndTimeAndReportsMissingTail() throws {
  let json = """
  {"n":2,"parent":1,"by":{"agent":"manual"},"note":"","createdAt":"",
   "changedSegmentIds":["a"],"outsideSegmentIds":["a","b"],"outsideBoxSegmentIds":["b"],
   "removedSegments":1,"missingTailSeconds":2,"edit":{"segments":[
   {"id":"a","sourceId":"A","speech":"实话","caption":"","overlays":[],"by":{"agent":"manual"},"src":{"start":0,"end":1}},
   {"id":"b","sourceId":"B","speech":"另段","caption":"","overlays":[],"by":{"agent":"manual"},"src":{"start":1,"end":2}}]}}
  """
  let version = try JSONDecoder().decode(Version.self, from: Data(json.utf8))
  let clips = version.edit.segments
  #expect(clips[0].match(in: clips.reversed())?.speech == "实话")
  var other = clips[0]
  other.sourceId = "B"
  #expect(other.match(in: clips) == nil)
  for part in ["框外变化：第 2 段","引用范围外变化：第 1 段","少了 1 段","片尾比原片短 2.0 秒"] {
    #expect(version.changeSummary.contains(part))
  }
}

@Test @MainActor func offlineJobMessagePersistsBatchAndOnlyDrainsToItsJob() async throws {
  let dir = URL.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let file = dir.appending(path: "voice.wav")
  let queue = UploadQueue(directory: dir)
  try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
  try Data([1,2,3]).write(to: file)
  try await queue.enqueueMessage(project:"p", text:"先听这段", files:[Take(kind:.voice,url:file)],
    ids:["old"], workId:"w", jobId:"j", interrupt:true)
  try FileManager.default.removeItem(at: file)
  let restored = UploadQueue(directory: dir)
  let batch = try #require(restored.items.first)
  try await restored.prepare(projects:["p"]) { item in
    #expect(item.kind == .voice)
    let name = try #require(item.file)
    #expect(try Data(contentsOf: dir.appending(path:name)) == Data([1,2,3]))
    return Material(id:"saved", capturedAt:"",kind:.voice,projectId:"p",file:"upload.wav",text:nil,clientId:item.id,stage:nil)
  }
  try await restored.drain(projects:["p"],preparedOnly:true) { _ in throw StudioError.message("重试") }
  try restored.retry(try #require(restored.items.first))
  try await restored.drain(projects:["p"],preparedOnly:true) { item in
    #expect(item.id == batch.id)
    #expect(item.uploadedIds == ["old","saved"])
    #expect(item.workId == "w" && item.jobId == "j" && item.interrupt == true)
  }
  #expect(restored.items.isEmpty)
}

@Test @MainActor func lateInterjectionBecomesDraftWithReceiptsAndDoesNotAutoSend() async throws {
  let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: dir) }
  let queue = UploadQueue(directory: dir)
  try await queue.enqueueMessage(project:"p", text:"补充", files:[], ids:["m"], workId:"w", jobId:"j", interrupt:true)
  try await queue.prepare(projects:["p"]) { _ in nil }
  try await queue.drain(projects:["p"], preparedOnly:true) { _ in throw StudioError.rejected("助手不在对话中") }
  let restored = UploadQueue(directory: dir)
  let item = try #require(restored.items.first)
  try await restored.enqueueMessage(project:"p", text:"未发送", files:[], workId:"w", jobId:"j", nextDraft:true)
  try await restored.prepare(projects:["p"]) { _ in Issue.record("草稿不自动上传"); return nil }
  #expect(restored.items.last?.uploadedIds == nil)
  #expect(item.nextDraft == true && item.interrupt == false)
  #expect(item.uploadedIds == ["m"] && item.text == "补充")
  try await restored.drain(projects:["p"]) { _ in Issue.record("不应自动发送下一轮草稿") }
}

@Test func speechMismatchIgnoresPunctuationButMarksNames() throws {
  let data = """
  {"id":"s","src":{"start":0,"end":2},"speech":"时针很好","caption":"","overlays":[],"by":{"agent":"manual"}}
  """
  let shot = try JSONDecoder().decode(Segment.self, from:Data(data.utf8))
  #expect(shot.marked("时针很好。") == AttributedString("时针很好。"))
  #expect(shot.marked("拾帧很好") != AttributedString("拾帧很好"))
}

@Test func materialStageComesFromServer() throws {
  let json = #"{"id":"m1","capturedAt":"","kind":"photo","file":"a.jpg","stage":"working"}"#
  let m = try JSONDecoder().decode(Material.self, from: Data(json.utf8))
  #expect(m.stage == "working")
  #expect(m.analyzing)
  let ready = try JSONDecoder().decode(Material.self,
    from: Data(#"{"id":"m2","capturedAt":"","kind":"note","stage":"ready"}"#.utf8))
  #expect(ready.processed)
}

@Test func mergedTimelineCarriesTurnsQuestionsAndVersions() throws {
  let turn = try JSONDecoder().decode(ProjectReply.self, from: Data("""
    {"id":"turn:w:2","projectId":"p","workId":"w","entry":"turn","userText":"开头短一点",
      "text":"改好了","question":"横屏还是竖屏？","createdAt":"2026-12-14T08:00:00Z","seq":2}
    """.utf8))
  #expect(turn.isTurn)
  #expect(!turn.isSilent)
  #expect(turn.question == "横屏还是竖屏？")
  let card = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"version:w:2","projectId":"p","workId":"w","entry":"version","versionN":2,"text":"","createdAt":"2026-12-14T08:01:00Z"}"#.utf8))
  #expect(card.isVersion)
  #expect(card.versionN == 2)
  let work = try JSONDecoder().decode(Work.self, from: Data(
    #"{"id":"w","projectId":"p","conversationId":"cnv_1","title":"落日","script":"海面","currentVersion":1,"versions":[],"comments":[]}"#.utf8))
  #expect(work.conversationId == "cnv_1")
  let entries = ConversationEntry.timeline(media: [], uploads: [], replies: [turn, card])
  #expect(entries.map(\.id) == ["turn:w:2", "version:w:2"])
}

@Test func materialUnderstandingStatesAndCorrection() throws {
  for (stage, label) in [("pending", "待理解"), ("working", "理解中"), ("ready", "已理解"), ("failed", "无法理解")] {
    let json = """
      {"id":"m","capturedAt":"","kind":"link","stage":"\(stage)","understanding":"潮汐","understandingError":"账号登录已失效"}
      """
    let m = try JSONDecoder().decode(Material.self, from: Data(json.utf8))
    #expect(m.stageLabel == label)
    #expect(m.understanding == "潮汐")
    #expect(m.understandingError == "账号登录已失效")
  }
}

@Test func refreshStaysOnAFreshEmptyConversation() {
  let old = ConversationSummary(id: "cnv_old", title: "海边", updatedAt: "", workId: nil)
  // 新对话还没说话，服务端列表里没有它；刷新时不能被拽回第一个对话。
  let fresh = Studio.pickConversation([old], preferred: "cnv_new", selected: "cnv_new")
  #expect(fresh.summary == nil && fresh.emptyID == "cnv_new")
  // 记住的对话已经不在（比如换了项目），照旧回到第一个。
  let gone = Studio.pickConversation([old], preferred: "cnv_gone", selected: nil)
  #expect(gone.summary == old && gone.emptyID == nil)
}

@Test func responseSheetSubmissionFailureMatchesFilmDraft() throws {
  let failed = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j1","kind":"revise","status":"failed","error":"渲染出错","log":[]}"#.utf8))
  let running = try JSONDecoder().decode(Job.self, from: Data(
    #"{"id":"j2","kind":"revise","status":"running","log":[]}"#.utf8))
  #expect(ResponseSheet.submissionFailure(for: nil, studioError: nil) == "还未提交，请稍后重试。")
  #expect(ResponseSheet.submissionFailure(for: nil, studioError: "请求被拒") == "请求被拒")
  #expect(ResponseSheet.submissionFailure(for: failed, studioError: nil) == "渲染出错")
  #expect(ResponseSheet.submissionFailure(for: running, studioError: "旧错误") == nil)
}

@Test func materialLocalTimestampUsesLocalTimezoneWithoutT() throws {
  let shanghai = try #require(TimeZone(secondsFromGMT: 8 * 3600))
  #expect(Material.localTimestamp("2026-12-13T18:30:00Z", timeZone: shanghai) == "2026-12-14 02:30")
  #expect(Material.localTimestamp("2026-12-14T08:05:12.345Z", timeZone: shanghai) == "2026-12-14 16:05")
  #expect(!Material.localTimestamp("2026-12-14T08:05", timeZone: shanghai).contains("T"))
  #expect(Material.localTimestamp("", timeZone: shanghai).isEmpty)
}

@Test func clockShowsHoursPastAnHour() {
  #expect(clock(65) == "1:05")
  #expect(clock(32827) == "9:07:07")
}

@Test func displayItemsGroupsVersionNotesHidesForwardAckAndKeepsSingleProgressCard() throws {
  let work = try JSONDecoder().decode(Work.self, from: Data("""
    {"id":"w","projectId":"p","conversationId":"p","title":"海边的午后","script":"拍海","currentVersion":1,
     "versions":[{"n":1,"parent":null,"by":{"agent":"codex"},"note":"","createdAt":"2026-12-14T10:00:00Z",
       "changedSegmentIds":[],"edit":{"segments":[{"id":"s1","src":{"start":0,"end":6},"caption":"","overlays":[],"by":{"agent":"codex"}}]}}],
     "comments":[]}
    """.utf8))
  let running = try JSONDecoder().decode(Job.self, from: Data("""
    {"id":"j1","kind":"produce","status":"running","workId":"w","projectId":"p","canInterject":true,"log":["等你回复：要海浪声吗？"]}
    """.utf8))
  let receipt = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"start","projectId":"p","workId":"w","entry":"receipt","text":"已开始制作","createdAt":"2026-12-14T10:00:00Z"}"#.utf8))
  let ack = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"ack","projectId":"p","workId":"w","jobId":"j0","userText":"保留原声","text":"收到，已转给制作助手。","createdAt":"2026-12-14T10:01:00Z"}"#.utf8))
  let note = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"turn:w:2","projectId":"p","workId":"w","entry":"turn","versionN":2,"text":"开头压到 3 秒。","createdAt":"2026-12-14T10:02:00Z"}"#.utf8))
  let version = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"version:w:2","projectId":"p","workId":"w","entry":"version","versionN":2,"text":"","createdAt":"2026-12-14T10:02:00Z"}"#.utf8))

  #expect(ConversationEntry.isForwardAck(ack))
  #expect(!ConversationEntry.isForwardAck(note))

  let entries = ConversationEntry.timeline(media: [], uploads: [], replies: [receipt, ack, note, version])
  let items = ConversationEntry.displayItems(entries: entries, works: [work], jobs: [running])
  // 上方原作品卡切为静态成片态，末尾仅追加一张活跃进度卡；v2 说明与版本卡合并成一组。
  #expect(items.count == 4)
  if case .work(_, let workId, let mode) = items[0] {
    #expect(workId == "w" && mode == .staticCard)
  } else {
    Issue.record("首项应为静态作品卡")
  }
  if case .versionGroup(_, let workId, let versionN, let noteReply, _) = items[2] {
    #expect(workId == "w" && versionN == 2 && noteReply?.text == "开头压到 3 秒。")
  } else {
    Issue.record("修改说明和版本卡应成组")
  }
  if case .activeProgress(let workId) = items[3] {
    #expect(workId == "w")
  } else {
    Issue.record("改版中应在末尾保留唯一一张进度卡")
  }
}

@Test @MainActor func awaitingQuestionAppearsWhileWaitingAndClearsWhenAnswered() throws {
  let cache = ChatCache(fileURL: URL.temporaryDirectory.appending(path: UUID().uuidString + ".json"))
  let studio = Studio(cache: cache, api: nil)
  let pid = "p_" + UUID().uuidString
  studio.state = .online
  studio.choose(pid)
  studio.openConversation(pid)
  let work = try JSONDecoder().decode(Work.self, from: Data("""
    {"id":"w","projectId":"\(pid)","conversationId":"\(pid)","title":"海边的午后","script":"拍海","currentVersion":null,"versions":[],"comments":[]}
    """.utf8))
  studio.works = [work]
  studio.jobs = [try JSONDecoder().decode(Job.self, from: Data("""
    {"id":"j1","kind":"produce","status":"running","workId":"w","projectId":"\(pid)","canInterject":true,"log":["等你回复：要海浪声吗？"]}
    """.utf8))]
  #expect(studio.awaitingQuestion?.question == "要海浪声吗？")
  #expect(studio.status(work) == "等你回复")

  studio.jobs = [try JSONDecoder().decode(Job.self, from: Data("""
    {"id":"j1","kind":"produce","status":"running","workId":"w","projectId":"\(pid)","canInterject":true,"log":["你：要的"]}
    """.utf8))]
  #expect(studio.awaitingQuestion == nil)
}

@Test @MainActor func chatScrollKeepsAtBottomWhenNewContentArrivesWithoutScrollingUp() {
  let scroll = ChatScrollState()
  #expect(scroll.atBottom)
  // 新消息到来把内容撑高 300pt，用户未向上滑动：仍应视为贴底以触发自动跟随。
  scroll.update(remaining: 300, viewport: 600, contentHeight: 900, previousContentHeight: 600, offsetY: 0, previousOffsetY: 0)
  #expect(scroll.atBottom)
  // 用户主动往上滑时，取消贴底跟随。
  scroll.update(remaining: 300, viewport: 600, contentHeight: 900, previousContentHeight: 900, offsetY: -120, previousOffsetY: 0)
  #expect(!scroll.atBottom)
}

@Test @MainActor func drawerTitlesReplaceAutoCountAndStatusesStayQuietHumanLanguage() throws {
  let cache = ChatCache(fileURL: URL.temporaryDirectory.appending(path: UUID().uuidString + ".json"))
  let studio = Studio(cache: cache, api: nil)
  let pid = "p_" + UUID().uuidString
  studio.choose(pid)
  let draftWork = try JSONDecoder().decode(Work.self, from: Data("""
    {"id":"w_draft","projectId":"\(pid)","conversationId":"c1","title":"我们是熊猫血家庭","script":"","currentVersion":3,
     "versions":[{"n":3,"parent":2,"by":{"agent":"codex"},"note":"","createdAt":"","changedSegmentIds":[],
       "motion":{"draft":true,"passed":true,"voice":"","direction":"","images":[],"visuals":[],"report":[]},
       "edit":{"segments":[{"id":"s1","src":{"start":0,"end":3},"caption":"","overlays":[],"by":{"agent":"codex"}}]}}],
     "comments":[]}
    """.utf8))
  let readyWork = try JSONDecoder().decode(Work.self, from: Data("""
    {"id":"w_ready","projectId":"\(pid)","conversationId":"c2","title":"海边的午后","script":"","currentVersion":1,
     "versions":[{"n":1,"parent":null,"by":{"agent":"codex"},"note":"","createdAt":"","changedSegmentIds":[],
       "edit":{"segments":[{"id":"s1","src":{"start":0,"end":3},"caption":"","overlays":[],"by":{"agent":"codex"}}]}}],
     "comments":[]}
    """.utf8))
  #expect(Studio.displayConversationTitle("1 段语音", work: draftWork) == "我们是熊猫血家庭")
  #expect(Studio.displayConversationTitle("6 张照片", work: nil) == "6 张照片")
  #expect(Studio.displayConversationTitle("生辰八字，哪来的八个字？", work: draftWork) == "生辰八字，哪来的八个字？")
  // 历史草稿不需要行动，副标题为空，不堆叠「v3 · 草稿 v3 · 历史版本」。
  #expect(studio.listActionStatus(for: draftWork) == nil)
  #expect(studio.listActionStatus(for: readyWork) == Studio.ListActionStatus(text: "待审片", tone: .normal))

  studio.jobs = [try JSONDecoder().decode(Job.self, from: Data("""
    {"id":"j1","kind":"produce","status":"running","workId":"w_ready","projectId":"\(pid)","log":[]}
    """.utf8))]
  #expect(studio.listActionStatus(for: readyWork) == Studio.ListActionStatus(text: "制作中", tone: .active))

  studio.jobs = [try JSONDecoder().decode(Job.self, from: Data("""
    {"id":"j1","kind":"produce","status":"failed","error":"出错","workId":"w_ready","projectId":"\(pid)","log":[]}
    """.utf8))]
  #expect(studio.listActionStatus(for: readyWork) == Studio.ListActionStatus(text: "制作失败", tone: .failed))
}

@Test func silentReceiptClearsSilentFlagOnceForcedAnswerStartsAndFinishes() throws {
  let silent = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"rep_s1","projectId":"p","text":"","attachmentIds":["m1"],"materialIds":["m1"],"createdAt":"2026-12-14T10:00:00Z","status":"done"}"#.utf8))
  #expect(silent.isSilent)

  var list = [silent]
  let pending = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"rep_s1","projectId":"p","text":"","attachmentIds":["m1"],"materialIds":["m1"],"createdAt":"2026-12-14T10:00:00Z","status":"pending","activity":"正在想…","revision":1}"#.utf8))
  list.mergeReply(pending)
  #expect(list.count == 1)
  #expect(!list[0].isSilent)
  #expect(list[0].pending)

  let done = try JSONDecoder().decode(ProjectReply.self, from: Data(
    #"{"id":"rep_s1","projectId":"p","text":"这张光线很适合开场。","attachmentIds":["m1"],"materialIds":["m1"],"createdAt":"2026-12-14T10:00:00Z","status":"done","revision":2}"#.utf8))
  list.mergeReply(done)
  #expect(list.count == 1)
  #expect(!list[0].isSilent)
  #expect(list[0].text == "这张光线很适合开场。")
}
