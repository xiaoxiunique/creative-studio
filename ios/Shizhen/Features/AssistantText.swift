import SwiftUI

/// Parse inline styles natively and supply list markers, which SwiftUI Text omits.
struct AssistantText: View {
  let source: String
  let streaming: Bool

  init(_ source: String, streaming: Bool = false) {
    self.source = source
    self.streaming = streaming
  }

  nonisolated static func render(_ source: String, streaming: Bool = false) -> AttributedString {
    var rawLines = source.components(separatedBy: "\n")
    if streaming {
      while let last = rawLines.last {
        let trimmed = last.trimmingCharacters(in: .whitespaces)
        if isInsideCodeBlock(rawLines.dropLast()) {
          if trimmed.isEmpty || isPartialFence(trimmed) {
            rawLines.removeLast()
            continue
          }
          break
        }
        if trimmed.isEmpty || isIncompleteBlockPrefix(trimmed) || trimmed.hasPrefix("```") {
          rawLines.removeLast()
          continue
        }
        break
      }
    }

    var output: [AttributedString] = []
    var inCodeBlock = false

    for (index, raw) in rawLines.enumerated() {
      let isLast = index == rawLines.count - 1
      let trimmed = raw.trimmingCharacters(in: .whitespaces)

      if trimmed.hasPrefix("```") {
        inCodeBlock.toggle()
        continue
      }

      if inCodeBlock {
        var code = AttributedString(raw)
        code.inlinePresentationIntent = .code
        output.append(code)
        continue
      }

      var line = trimmed
      var prefix = ""
      if ["- ", "* ", "+ "].contains(where: { line.hasPrefix($0) }) {
        prefix = "•  "
        line.removeFirst(2)
      }

      if streaming && isLast {
        line = stabilizeInline(line)
        if line.trimmingCharacters(in: .whitespaces).isEmpty {
          continue
        }
      }

      var rendered = AttributedString(prefix)
      let parsed = try? AttributedString(
        markdown: line,
        options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
      var text = parsed ?? AttributedString(line)
      text.link = nil
      rendered.append(text)
      output.append(rendered)
    }

    var result = AttributedString()
    for (i, line) in output.enumerated() {
      if i > 0 { result.append(AttributedString("\n")) }
      result.append(line)
    }
    return result
  }

  var body: some View { Text(Self.render(source, streaming: streaming)) }

  private nonisolated static func isInsideCodeBlock<S: Sequence>(_ lines: S) -> Bool where S.Element == String {
    var inside = false
    for line in lines where line.trimmingCharacters(in: .whitespaces).hasPrefix("```") {
      inside.toggle()
    }
    return inside
  }

  private nonisolated static func isPartialFence(_ trimmed: String) -> Bool {
    trimmed == "`" || trimmed == "``"
  }

  private nonisolated static func isIncompleteBlockPrefix(_ trimmed: String) -> Bool {
    if ["-", "--", "*", "**", "***", "+", ">", "`", "``", "~~", "__"].contains(trimmed) {
      return true
    }
    if (1...6).contains(trimmed.count), trimmed.allSatisfy({ $0 == "#" }) {
      return true
    }
    if trimmed.count >= 2, trimmed.last == ".", trimmed.dropLast().allSatisfy(\.isNumber) {
      return true
    }
    return false
  }

  /// 对流式最后一行未闭合的行内 Markdown 做稳定化，避免露出孤立标记或闭合时跳版。
  private nonisolated static func stabilizeInline(_ input: String) -> String {
    var s = input

    let backticks = unescapedIndices(of: "`", in: s)
    if backticks.count.isMultiple(of: 2) == false, let last = backticks.last {
      let after = s.index(after: last)
      if after == s.endIndex {
        s.remove(at: last)
      } else {
        s.append("`")
        return s
      }
    }

    if hasUnclosedMarkdownLink(in: s) {
      s.append(")")
    }

    s = stabilizeDoubleMarker("**", single: "*", in: s)
    s = stabilizeDoubleMarker("~~", single: "~", in: s)
    s = stabilizeSingleAsterisk(in: s)

    return s
  }

  private nonisolated static func unescapedIndices(of char: Character, in s: String) -> [String.Index] {
    var result: [String.Index] = []
    var escaped = false
    var i = s.startIndex
    while i < s.endIndex {
      let c = s[i]
      if escaped {
        escaped = false
      } else if c == "\\" {
        escaped = true
      } else if c == char {
        result.append(i)
      }
      i = s.index(after: i)
    }
    return result
  }

  private nonisolated static func hasUnclosedMarkdownLink(in s: String) -> Bool {
    var inCode = false
    var escaped = false
    var i = s.startIndex
    var openBracket = false
    var openParen = false
    while i < s.endIndex {
      let c = s[i]
      if escaped {
        escaped = false
      } else if c == "\\" {
        escaped = true
      } else if c == "`" {
        inCode.toggle()
      } else if !inCode {
        if c == "[" {
          openBracket = true
          openParen = false
        } else if openBracket && c == "]" {
          let next = s.index(after: i)
          if next < s.endIndex && s[next] == "(" {
            openParen = true
            i = next
          } else {
            openBracket = false
          }
        } else if openParen && c == ")" {
          openBracket = false
          openParen = false
        }
      }
      i = s.index(after: i)
    }
    return openParen
  }

  private nonisolated static func stabilizeDoubleMarker(_ marker: String, single: Character, in input: String) -> String {
    var positions: [String.Index] = []
    var inCode = false
    var escaped = false
    var i = input.startIndex
    while i < input.endIndex {
      let c = input[i]
      if escaped {
        escaped = false
        i = input.index(after: i)
        continue
      }
      if c == "\\" {
        escaped = true
        i = input.index(after: i)
        continue
      }
      if c == "`" {
        inCode.toggle()
        i = input.index(after: i)
        continue
      }
      if !inCode && input[i...].hasPrefix(marker) {
        positions.append(i)
        i = input.index(i, offsetBy: marker.count)
        continue
      }
      i = input.index(after: i)
    }
    guard positions.count.isMultiple(of: 2) == false, let last = positions.last else { return input }
    let after = input.index(last, offsetBy: marker.count)
    var s = input
    if after == s.endIndex {
      s.removeSubrange(last..<after)
      return s
    }
    if s.last == single {
      s.append(single)
    } else {
      s.append(marker)
    }
    return s
  }

  private nonisolated static func stabilizeSingleAsterisk(in input: String) -> String {
    var positions: [String.Index] = []
    var inCode = false
    var escaped = false
    var i = input.startIndex
    while i < input.endIndex {
      let c = input[i]
      if escaped {
        escaped = false
        i = input.index(after: i)
        continue
      }
      if c == "\\" {
        escaped = true
        i = input.index(after: i)
        continue
      }
      if c == "`" {
        inCode.toggle()
        i = input.index(after: i)
        continue
      }
      if !inCode && c == "*" {
        let next = input.index(after: i)
        if next < input.endIndex && input[next] == "*" {
          i = input.index(after: next)
          continue
        }
        positions.append(i)
      }
      i = input.index(after: i)
    }
    guard positions.count.isMultiple(of: 2) == false, let last = positions.last else { return input }
    let after = input.index(after: last)
    var s = input
    if after == s.endIndex {
      let precededBySpaceOrStart = last == s.startIndex || s[s.index(before: last)].isWhitespace
      if precededBySpaceOrStart { s.remove(at: last) }
      return s
    }
    if !s[after].isWhitespace {
      s.append("*")
    }
    return s
  }
}
