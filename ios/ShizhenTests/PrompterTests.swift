import CoreGraphics
import Testing
@testable import Shizhen

@Test func scriptSplitsIntoReadableChunks() {
  let parsed = ParsedScript("先说一句。再说一句，还没完！\n第三段")
  #expect(parsed.chunks.map(\.text) == ["先说一句。", "再说一句，还没完！", "第三段"])
  #expect(parsed.chunks[0].range == 0..<4)
  #expect(parsed.chunks[1].range == 4..<11)
  #expect(parsed.chunks[2].range == 11..<14)
  #expect(parsed.template == Array("先说一句再说一句还没完第三段"))
}

@Test func followIgnoresPunctuationAndSpacing() {
  let parsed = ParsedScript("大家好，今天聊一下剪辑。")
  var reached = ScriptAligner.advance(template: parsed.template,
    spoken: ScriptAligner.normalize("大家好，今天"), from: 0)
  #expect(reached == 5)
  reached = ScriptAligner.advance(template: parsed.template,
    spoken: ScriptAligner.normalize("大家好，今天聊一下剪辑。"), from: reached)
  #expect(reached == 10)
  // 只在识别出的文字变短（改写）时停在原处，不倒退。
  #expect(ScriptAligner.advance(template: parsed.template,
    spoken: ScriptAligner.normalize("大家好"), from: reached) == reached)
}

@Test func wrongTailFallsBackToLongerPrefix() {
  let parsed = ParsedScript("今天我们来聊一聊剪辑。")
  let reached = ScriptAligner.advance(template: parsed.template,
    spoken: ScriptAligner.normalize("今天我们来聊一聊剪几"), from: 0)
  #expect(reached == 9)
}

@Test func repeatedWordsKeepMoving() {
  let parsed = ParsedScript("对。对。对。")
  #expect(ScriptAligner.advance(template: parsed.template, spoken: ScriptAligner.normalize("对对"), from: 0) == 0)
  #expect(ScriptAligner.advance(template: parsed.template, spoken: ScriptAligner.normalize("对对对"), from: 0) == 3)
  #expect(ScriptAligner.advance(template: parsed.template, spoken: ScriptAligner.normalize("对"), from: 3) == 3)
}

@Test func shortScriptsAndEmptySpeechStayPut() {
  let parsed = ParsedScript("嗯。")
  #expect(parsed.template == ["嗯"])
  #expect(ScriptAligner.advance(template: parsed.template, spoken: [], from: 0) == 0)
  #expect(ScriptAligner.advance(template: [], spoken: ["嗯", "嗯", "嗯"], from: 0) == 0)
}

@Test func prompterDragClampsOffsetAndMapsCharacterPosition() {
  #expect(Prompter.clampOffset(-20, textHeight: 400, maxHeight: 150) == 0)
  #expect(Prompter.clampOffset(120, textHeight: 400, maxHeight: 150) == 120)
  #expect(Prompter.clampOffset(500, textHeight: 400, maxHeight: 150) == 250)
  #expect(Prompter.clampOffset(30, textHeight: 100, maxHeight: 150) == 0)

  let parsed = ParsedScript("第一句台词。第二句台词内容。第三句比较长的结尾台词。")
  let frames: [Int: CGRect] = [
    0: CGRect(x: 0, y: 0, width: 300, height: 60),
    1: CGRect(x: 0, y: 70, width: 300, height: 60),
    2: CGRect(x: 0, y: 140, width: 300, height: 260),
  ]
  #expect(Prompter.characterIndex(for: 0, maxHeight: 150, chunks: parsed.chunks, frames: frames) == 0)
  #expect(Prompter.characterIndex(for: 65, maxHeight: 150, chunks: parsed.chunks, frames: frames) == parsed.chunks[1].range.lowerBound)
  let insideLong = Prompter.characterIndex(for: 246, maxHeight: 150, chunks: parsed.chunks, frames: frames)
  #expect(insideLong > parsed.chunks[2].range.lowerBound && insideLong < parsed.chunks[2].range.upperBound)
}
