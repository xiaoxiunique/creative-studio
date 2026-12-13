import SwiftUI

/// Parse inline styles natively and supply list markers, which SwiftUI Text omits.
struct AssistantText: View {
  let source: String
  init(_ source: String) { self.source = source }

  nonisolated static func render(_ source: String) -> AttributedString {
    var result = AttributedString()
    for (i, raw) in source.components(separatedBy: "\n").enumerated() {
      if i > 0 { result.append(AttributedString("\n")) }
      var line = raw.trimmingCharacters(in: .whitespaces)
      if ["- ", "* ", "+ "].contains(where: { line.hasPrefix($0) }) {
        result.append(AttributedString("•  "))
        line.removeFirst(2)
      }
      let parsed = try? AttributedString(markdown: line, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
      var text = parsed ?? AttributedString(line)
      text.link = nil
      result.append(text)
    }
    return result
  }
  var body: some View { Text(Self.render(source)) }
}
