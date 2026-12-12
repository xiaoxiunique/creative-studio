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

@Test func motionJobControls() throws {
  let raw = """
    [{"id":"a","kind":"produce","videoAction":"motion","status":"running","log":["制作 · 正在逐帧渲染草稿","制作 · rendered 1"]},
     {"id":"b","kind":"produce","videoAction":"motion-final","status":"failed","resumeFrom":"review","log":[]},
     {"id":"c","kind":"produce","status":"running","log":[]},
     {"id":"d","kind":"produce","videoAction":"motion-shot","status":"running","log":[]}]
    """
  let jobs = try JSONDecoder().decode([Job].self, from: Data(raw.utf8))
  #expect(jobs[0].canCancel && jobs[0].label == "正在逐帧渲染草稿")
  #expect(!jobs[1].canCancel && jobs[1].canResume)
  #expect(!jobs[2].canCancel && !jobs[2].canResume)
  #expect(jobs[3].canCancel && jobs[3].label == "正在重做这一镜")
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

@Test func recommendationKeepsEvidenceTimeSeparateFromClipRange() throws {
  let payload = """
    {"scanned":2,"skipped":1,"matches":[{
      "clip":{"materialId":"video","kind":"video","start":5,"end":10},
      "time":7.5,"quote":"打开会话监控","evidence":"会话监控"
    }],"note":{"materialId":"note","evidence":"我把列表放在首页"}}
    """
  let result = try JSONDecoder().decode(FootageResult.self, from: Data(payload.utf8))
  let pick = try #require(result.matches.first)
  #expect(pick.clip.valid(for: 10))
  #expect(pick.time == 7.5)
  #expect(pick.clip.start == 5)
  #expect(result.note?.materialId == "note")
  let none = try JSONDecoder().decode(FootageResult.self, from: Data(#"{"scanned":0,"skipped":0,"matches":[]}"#.utf8))
  #expect(none.matches.isEmpty && none.note == nil)
}

@Test func sentencePlacementPreservesOtherClipsAndDecodesLegacy() throws {
  let legacy = #"{"materialId":"old","kind":"image","start":0,"end":2}"#
  let first = try JSONDecoder().decode(Original.self, from: Data(legacy.utf8))
  let next = Original(materialId: "a", kind: "video", start: 2, end: 4, sentence: 0)
  let replaced = Original(materialId: "b", kind: "image", start: 0, end: 2, sentence: 0)
  #expect(first.sentence == nil)
  #expect(replaced.placed(in: [first, next]) == [first, replaced])
  #expect(try JSONDecoder().decode(Original.self, from: JSONEncoder().encode(next)).sentence == 0)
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
  let messages = ConversationEntry.timeline(media: [saved], uploads: items, works: [])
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

@Test func storyboardArrivesInStages() throws {
  let fields = #""id":"job_test","workId":"w","kind":"produce","videoAction":"motion","status":"running","log":[]"#
  let early = try JSONDecoder().decode(Job.self, from: Data("{\(fields)}".utf8))
  #expect(early.preview == nil)
  let json = """
    {\(fields),"preview":{"concept":"从早到晚","shots":[
      {"visual":"朝阳","caption":"天亮了。","voice":true,"frame":true},
      {"visual":"晚霞","caption":"天黑了。","voice":true,"frame":false}
    ]}}
    """
  let current = try JSONDecoder().decode(Job.self, from: Data(json.utf8))
  let plan = try #require(current.preview)
  #expect(plan.shots.filter(\.frame).count == 1)
  #expect(plan.shots.last?.voice == true)
  #expect(current.canCancel)
}
