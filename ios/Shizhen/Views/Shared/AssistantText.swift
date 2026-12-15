import SwiftUI

/// 把助手的 Markdown 回复拆成段落/列表、标题、分隔线和表格块渲染（从早期版本搬来），
/// 流式输出中的未闭合行内标记与半成品表格也会稳定住，避免闪烁跳版。
struct AssistantText: View {
  struct Table: Equatable, Sendable {
    enum Alignment: Equatable, Sendable {
      case leading, center, trailing
    }

    let headers: [AttributedString]
    let alignments: [Alignment]
    let rows: [[AttributedString]]
  }

  enum Block: Equatable, Sendable {
    case prose(AttributedString)
    case heading(level: Int, text: AttributedString)
    case rule
    case table(Table)
  }

  let source: String
  let streaming: Bool

  init(_ source: String, streaming: Bool = false) {
    self.source = source
    self.streaming = streaming
  }

  nonisolated static func hasVisibleContent(_ source: String, streaming: Bool = false) -> Bool {
    !parse(source, streaming: streaming).isEmpty
  }

  /// 保留按行 inline 渲染入口供既有调用与单测使用。
  nonisolated static func render(_ source: String, streaming: Bool = false) -> AttributedString {
    var rawLines = source.components(separatedBy: "\n")
    if streaming {
      trimTrailingIncompleteLines(&rawLines, hidePendingTableHeader: false)
    }
    return renderProseLines(rawLines, stabilizeLastLine: streaming)
  }

  /// 把回复拆成结构化块：段落/列表、标题、分隔线、表格。
  nonisolated static func parse(_ source: String, streaming: Bool = false) -> [Block] {
    let normalized = source.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\r", with: "\n")
    let endedWithNewline = normalized.hasSuffix("\n")
    var lines = normalized.components(separatedBy: "\n")
    let originalLineCount = lines.count
    if streaming {
      trimTrailingIncompleteLines(&lines, hidePendingTableHeader: true)
    }
    let lastLineClosed = endedWithNewline || lines.count < originalLineCount

    var blocks: [Block] = []
    var proseBuffer: [String] = []
    var inCodeBlock = false
    var i = 0

    func flushProse(isAtDocumentEnd: Bool) {
      guard !proseBuffer.isEmpty else { return }
      let rendered = renderProseLines(proseBuffer, stabilizeLastLine: streaming && isAtDocumentEnd)
      if !rendered.characters.isEmpty {
        blocks.append(.prose(rendered))
      }
      proseBuffer.removeAll(keepingCapacity: true)
    }

    while i < lines.count {
      let raw = lines[i]
      let trimmed = raw.trimmingCharacters(in: .whitespaces)
      let isLastLine = i == lines.count - 1

      if trimmed.hasPrefix("```") {
        inCodeBlock.toggle()
        proseBuffer.append(raw)
        i += 1
        continue
      }

      if inCodeBlock {
        proseBuffer.append(raw)
        i += 1
        continue
      }

      // 段落间空行：切分相邻普通段落，避免整篇回复粘成一大块。
      if trimmed.isEmpty {
        flushProse(isAtDocumentEnd: false)
        i += 1
        continue
      }

      // 表格识别：优先于分隔线与普通段落；流式下半截分隔行先按表头表格显示，不露出 |---|。
      if let (table, nextIndex) = parseTable(
        lines: lines,
        start: i,
        streaming: streaming,
        lastLineClosed: lastLineClosed
      ) {
        flushProse(isAtDocumentEnd: false)
        blocks.append(.table(table))
        i = nextIndex
        continue
      }

      // 标题：# ~ ###### 后紧跟空白（避免把 #标签 误判为标题）。
      if let (level, headingContent) = parseHeading(trimmed) {
        flushProse(isAtDocumentEnd: false)
        let text = streaming && isLastLine ? stabilizeInline(headingContent) : headingContent
        if !text.trimmingCharacters(in: .whitespaces).isEmpty {
          blocks.append(.heading(level: level, text: renderInline(text)))
        }
        i += 1
        continue
      }

      // 分隔线：--- / *** / ___
      if isHorizontalRule(trimmed) {
        flushProse(isAtDocumentEnd: false)
        blocks.append(.rule)
        i += 1
        continue
      }

      proseBuffer.append(raw)
      i += 1
    }

    flushProse(isAtDocumentEnd: true)
    return blocks
  }

  var body: some View {
    let blocks = Self.parse(source, streaming: streaming)
    VStack(alignment: .leading, spacing: 10) {
      ForEach(Array(blocks.enumerated()), id: \.offset) { index, block in
        blockView(block, isFirst: index == 0)
      }
    }
  }

  @ViewBuilder
  private func blockView(_ block: Block, isFirst: Bool) -> some View {
    switch block {
    case .prose(let attributed):
      Text(attributed)
        .font(.callout)
        .lineSpacing(4)
        .fixedSize(horizontal: false, vertical: true)
    case .heading(let level, let text):
      Text(text)
        .font(headingFont(for: level))
        .lineSpacing(3)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, isFirst ? 0 : 4)
    case .rule:
      Rectangle()
        .fill(CreationTheme.stroke)
        .frame(height: 1)
        .padding(.vertical, 2)
    case .table(let table):
      MarkdownTableView(table: table)
        .padding(.vertical, 2)
    }
  }

  private func headingFont(for level: Int) -> Font {
    switch level {
    case 1: return .title3.weight(.semibold)
    case 2: return .headline
    default: return .callout.weight(.semibold)
    }
  }

  // MARK: - 块级解析辅助

  private nonisolated static func trimTrailingIncompleteLines(
    _ rawLines: inout [String],
    hidePendingTableHeader: Bool
  ) {
    while let last = rawLines.last {
      let trimmed = last.trimmingCharacters(in: .whitespaces)
      let preceding = rawLines.dropLast()
      if isInsideCodeBlock(preceding) {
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
      // 流式输出刚写到表头行（尚未进入分隔行）时暂缓显示，避免先闪出 "| 列1 | 列2 |" 原文再跳变成表格。
      if hidePendingTableHeader && isPendingTableHeaderLine(trimmed, preceding: preceding) {
        rawLines.removeLast()
        continue
      }
      break
    }
  }

  private nonisolated static func isPendingTableHeaderLine(
    _ trimmed: String,
    preceding: ArraySlice<String>
  ) -> Bool {
    guard trimmed.hasPrefix("|") else { return false }
    // 如果前面已经是表格的一部分（表头或数据行），交给 parseTable 接管，不在这里误删。
    if let prev = preceding.last?.trimmingCharacters(in: .whitespaces), !prev.isEmpty {
      if prev.contains("|") && !isHeadingOrRule(prev) {
        return false
      }
    }
    return true
  }

  private nonisolated static func isHeadingOrRule(_ trimmed: String) -> Bool {
    parseHeading(trimmed) != nil || isHorizontalRule(trimmed)
  }

  private nonisolated static func parseHeading(_ trimmed: String) -> (Int, String)? {
    var hashes = 0
    var idx = trimmed.startIndex
    while idx < trimmed.endIndex && trimmed[idx] == "#" {
      hashes += 1
      idx = trimmed.index(after: idx)
    }
    guard (1...6).contains(hashes), idx < trimmed.endIndex, trimmed[idx].isWhitespace else {
      return nil
    }
    var content = trimmed[idx...].trimmingCharacters(in: .whitespaces)
    // 去掉可选的闭合井号（例如 "## 标题 ##"）
    if content.hasSuffix("#") {
      let withoutTrailingHashes = content.reversed().drop(while: { $0 == "#" })
      let candidate = String(withoutTrailingHashes.reversed())
      if candidate.isEmpty || candidate.last?.isWhitespace == true {
        content = candidate.trimmingCharacters(in: .whitespaces)
      }
    }
    return (hashes, content)
  }

  private nonisolated static func isHorizontalRule(_ trimmed: String) -> Bool {
    let compact = trimmed.filter { !$0.isWhitespace }
    guard compact.count >= 3, let first = compact.first, first == "-" || first == "*" || first == "_" else {
      return false
    }
    return compact.allSatisfy { $0 == first }
  }

  private nonisolated static func parseTable(
    lines: [String],
    start: Int,
    streaming: Bool,
    lastLineClosed: Bool
  ) -> (Table, Int)? {
    guard start + 1 < lines.count else { return nil }
    let headerRaw = lines[start].trimmingCharacters(in: .whitespaces)
    guard headerRaw.contains("|"), !isHeadingOrRule(headerRaw) else { return nil }

    let headerCells = splitTableCells(headerRaw)
    guard !headerCells.isEmpty, headerCells.contains(where: { !$0.isEmpty }) else { return nil }

    let delimiterRaw = lines[start + 1].trimmingCharacters(in: .whitespaces)
    let isDelimiterLastLine = start + 1 == lines.count - 1

    let alignments: [Table.Alignment]
    let delimiterComplete: Bool
    if let parsed = parseTableDelimiterRow(delimiterRaw, expectedColumns: headerCells.count) {
      alignments = parsed
      delimiterComplete = true
    } else if streaming && isDelimiterLastLine && isPartialTableDelimiterRow(delimiterRaw) {
      alignments = parsePartialTableAlignments(delimiterRaw, columnCount: headerCells.count)
      delimiterComplete = false
    } else {
      return nil
    }

    let renderedHeaders = headerCells.map { renderInline($0) }
    guard delimiterComplete else {
      return (Table(headers: renderedHeaders, alignments: alignments, rows: []), start + 2)
    }

    var rawBodyRows: [String] = []
    var cursor = start + 2
    while cursor < lines.count {
      let rowTrimmed = lines[cursor].trimmingCharacters(in: .whitespaces)
      if rowTrimmed.isEmpty || rowTrimmed.hasPrefix("```") || isHeadingOrRule(rowTrimmed) || !rowTrimmed.contains("|") {
        break
      }
      rawBodyRows.append(rowTrimmed)
      cursor += 1
    }

    // 流式输出正停在表格最后一行且未换行结束时，若该行尚不完整则暂缓显示，先保留已完成的行。
    let tableReachesEnd = cursor == lines.count
    if streaming && tableReachesEnd && !lastLineClosed, let lastRow = rawBodyRows.last {
      let headerFenced = headerRaw.hasPrefix("|") && hasUnescapedTrailingPipe(headerRaw)
      if !isCompleteStreamingTableRow(lastRow, expectedColumns: headerCells.count, fenced: headerFenced) {
        rawBodyRows.removeLast()
      }
    }

    let columnCount = headerCells.count
    let renderedRows: [[AttributedString]] = rawBodyRows.map { rowLine in
      var cells = splitTableCells(rowLine)
      if cells.count < columnCount {
        cells.append(contentsOf: Array(repeating: "", count: columnCount - cells.count))
      } else if cells.count > columnCount {
        cells = Array(cells.prefix(columnCount))
      }
      return cells.map { renderInline($0) }
    }

    return (Table(headers: renderedHeaders, alignments: alignments, rows: renderedRows), cursor)
  }

  private nonisolated static func splitTableCells(_ trimmed: String) -> [String] {
    var slice = trimmed[...]
    if slice.first == "|" {
      slice = slice.dropFirst()
    }
    if hasUnescapedTrailingPipe(String(slice)) {
      slice = slice.dropLast()
    }

    var cells: [String] = []
    var current = ""
    var escaped = false
    var inCode = false

    for ch in slice {
      if escaped {
        if ch == "|" {
          current.append("|")
        } else {
          current.append("\\")
          current.append(ch)
        }
        escaped = false
      } else if ch == "\\" {
        escaped = true
      } else if ch == "`" {
        inCode.toggle()
        current.append(ch)
      } else if !inCode && ch == "|" {
        cells.append(current.trimmingCharacters(in: .whitespaces))
        current = ""
      } else {
        current.append(ch)
      }
    }
    if escaped { current.append("\\") }
    cells.append(current.trimmingCharacters(in: .whitespaces))
    return cells
  }

  private nonisolated static func hasUnescapedTrailingPipe(_ s: String) -> Bool {
    guard s.last == "|" else { return false }
    var backslashes = 0
    var idx = s.index(before: s.endIndex)
    while idx > s.startIndex {
      idx = s.index(before: idx)
      if s[idx] == "\\" {
        backslashes += 1
      } else {
        break
      }
    }
    return backslashes.isMultiple(of: 2)
  }

  private nonisolated static func parseTableDelimiterRow(
    _ trimmed: String,
    expectedColumns: Int
  ) -> [Table.Alignment]? {
    guard trimmed.contains("|") else { return nil }
    let cells = splitTableCells(trimmed)
    guard cells.count == expectedColumns else { return nil }

    var alignments: [Table.Alignment] = []
    alignments.reserveCapacity(cells.count)
    for cell in cells {
      guard let alignment = parseDelimiterCell(cell) else { return nil }
      alignments.append(alignment)
    }
    return alignments
  }

  private nonisolated static func parseDelimiterCell(_ cell: String) -> Table.Alignment? {
    guard !cell.isEmpty else { return nil }
    let leftColon = cell.first == ":"
    let rightColon = cell.count > 1 && cell.last == ":"
    var core = cell[...]
    if leftColon { core = core.dropFirst() }
    if rightColon { core = core.dropLast() }
    guard !core.isEmpty, core.allSatisfy({ $0 == "-" }) else { return nil }
    switch (leftColon, rightColon) {
    case (true, true): return .center
    case (false, true): return .trailing
    default: return .leading
    }
  }

  private nonisolated static func isPartialTableDelimiterRow(_ trimmed: String) -> Bool {
    guard !trimmed.isEmpty else { return false }
    let allowed: Set<Character> = ["|", "-", ":", " ", "\t"]
    guard trimmed.allSatisfy({ allowed.contains($0) }) else { return false }
    guard trimmed.contains("|") || trimmed.contains("-") else { return false }

    // 已经闭合的单元格必须符合分隔符语法（最后一截允许还在输入中）。
    var body = trimmed[...]
    if body.first == "|" { body = body.dropFirst() }
    let parts = body.split(separator: "|", omittingEmptySubsequences: false)
    if parts.count > 1 {
      for finished in parts.dropLast() {
        let cell = finished.trimmingCharacters(in: .whitespaces)
        if parseDelimiterCell(cell) == nil {
          return false
        }
      }
    }
    return true
  }

  private nonisolated static func parsePartialTableAlignments(
    _ trimmed: String,
    columnCount: Int
  ) -> [Table.Alignment] {
    var result = Array(repeating: Table.Alignment.leading, count: columnCount)
    var body = trimmed[...]
    if body.first == "|" { body = body.dropFirst() }
    let parts = body.split(separator: "|", omittingEmptySubsequences: false)
    for (idx, part) in parts.enumerated() where idx < columnCount {
      let cell = part.trimmingCharacters(in: .whitespaces)
      if let alignment = parseDelimiterCell(cell) {
        result[idx] = alignment
      }
    }
    return result
  }

  private nonisolated static func isCompleteStreamingTableRow(
    _ trimmed: String,
    expectedColumns: Int,
    fenced: Bool
  ) -> Bool {
    guard fenced, trimmed.count >= 2 else { return false }
    guard trimmed.hasPrefix("|"), hasUnescapedTrailingPipe(trimmed) else { return false }
    return splitTableCells(trimmed).count >= expectedColumns
  }

  // MARK: - 段落与行内渲染

  private nonisolated static func renderProseLines(
    _ rawLines: [String],
    stabilizeLastLine: Bool
  ) -> AttributedString {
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

      if stabilizeLastLine && isLast {
        line = stabilizeInline(line)
        if line.trimmingCharacters(in: .whitespaces).isEmpty {
          continue
        }
      }

      var rendered = AttributedString(prefix)
      rendered.append(renderInline(line))
      output.append(rendered)
    }

    var result = AttributedString()
    for (i, line) in output.enumerated() {
      if i > 0 { result.append(AttributedString("\n")) }
      result.append(line)
    }
    return result
  }

  private nonisolated static func renderInline(_ text: String) -> AttributedString {
    let parsed = try? AttributedString(
      markdown: text,
      options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    var attributed = parsed ?? AttributedString(text)
    attributed.link = nil
    return attributed
  }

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

/// 在横向 ScrollView 内给单元格提供有上限的自然宽度：
/// 短内容贴合文字不挤压成一字一行，长内容在上限处自然折行并上报精确高度。
private struct CappedWidth: Layout {
  let maxWidth: CGFloat

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    guard let child = subviews.first else { return .zero }
    let limit = proposal.width.map { min($0, maxWidth) } ?? maxWidth
    let ideal = child.sizeThatFits(.unspecified)
    if ideal.width <= limit {
      return ideal
    }
    return child.sizeThatFits(ProposedViewSize(width: limit, height: nil))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    guard let child = subviews.first else { return }
    child.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
  }
}

private struct MarkdownTableView: View {
  let table: AssistantText.Table
  @ScaledMetric(relativeTo: .subheadline) private var scaledMaxCellWidth: CGFloat = 180
  @ScaledMetric(relativeTo: .subheadline) private var hPad: CGFloat = 10
  @ScaledMetric(relativeTo: .subheadline) private var vPad: CGFloat = 7
  @State private var headerHeight: CGFloat = 0
  @State private var contentWidth: CGFloat = 0
  @State private var viewportWidth: CGFloat = 0
  @State private var spaceId = UUID()

  /// 大字体下上限封顶，确保单列始终落在手机一屏宽内，多列则整表顺畅横滑。
  private var cellMaxWidth: CGFloat { min(scaledMaxCellWidth, 240) }
  private var columnCount: Int { table.headers.count }
  private var overflowsHorizontally: Bool { contentWidth > viewportWidth + 1 }

  private func columnAlignment(at index: Int) -> HorizontalAlignment {
    guard table.alignments.indices.contains(index) else { return .leading }
    switch table.alignments[index] {
    case .leading: return .leading
    case .center: return .center
    case .trailing: return .trailing
    }
  }

  private func textAlignment(at index: Int) -> TextAlignment {
    guard table.alignments.indices.contains(index) else { return .leading }
    switch table.alignments[index] {
    case .leading: return .leading
    case .center: return .center
    case .trailing: return .trailing
    }
  }

  var body: some View {
    let space = spaceId
    let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
    ScrollView(.horizontal, showsIndicators: true) {
      Grid(alignment: .topLeading, horizontalSpacing: 0, verticalSpacing: 0) {
        GridRow {
          ForEach(0..<columnCount, id: \.self) { col in
            if col > 0 {
              Rectangle()
                .fill(CreationTheme.stroke)
                .frame(width: 1)
                .gridCellUnsizedAxes(.vertical)
            }
            CappedWidth(maxWidth: cellMaxWidth) {
              Text(table.headers[col])
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Color.primary)
                .lineSpacing(2)
                .multilineTextAlignment(textAlignment(at: col))
            }
            .padding(.horizontal, hPad)
            .padding(.vertical, vPad)
            .gridColumnAlignment(columnAlignment(at: col))
          }
        }

        ForEach(Array(table.rows.enumerated()), id: \.offset) { rowIndex, row in
          Rectangle()
            .fill(CreationTheme.stroke)
            .frame(height: 1)
            .gridCellUnsizedAxes(.horizontal)
            .onGeometryChange(for: CGFloat.self) { proxy in
              rowIndex == 0 ? proxy.frame(in: .named(space)).minY : 0
            } action: { y in
              if rowIndex == 0 && y > 0 { headerHeight = y }
            }

          GridRow {
            ForEach(0..<columnCount, id: \.self) { col in
              if col > 0 {
                Rectangle()
                  .fill(CreationTheme.stroke)
                  .frame(width: 1)
                  .gridCellUnsizedAxes(.vertical)
              }
              let cell = col < row.count ? row[col] : AttributedString()
              CappedWidth(maxWidth: cellMaxWidth) {
                Text(cell)
                  .font(.subheadline)
                  .foregroundStyle(Color.primary)
                  .lineSpacing(3)
                  .multilineTextAlignment(textAlignment(at: col))
              }
              .padding(.horizontal, hPad)
              .padding(.vertical, vPad)
              .gridColumnAlignment(columnAlignment(at: col))
            }
          }
        }
      }
      .coordinateSpace(name: space)
      .background(alignment: .top) {
        ZStack(alignment: .top) {
          CreationTheme.card
          if table.rows.isEmpty {
            CreationTheme.fill
          } else if headerHeight > 0 {
            CreationTheme.fill.frame(height: headerHeight)
          }
        }
      }
      .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { contentWidth = $0 }
    }
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { viewportWidth = $0 }
    .frame(maxWidth: contentWidth > 0 ? contentWidth : .infinity)
    .overlay(alignment: .trailing) {
      if overflowsHorizontally {
        LinearGradient(
          colors: [CreationTheme.card.opacity(0), CreationTheme.card.opacity(0.88)],
          startPoint: .leading,
          endPoint: .trailing
        )
        .frame(width: 18)
        .allowsHitTesting(false)
      }
    }
    .clipShape(shape)
    .overlay(shape.stroke(CreationTheme.stroke, lineWidth: 1))
  }
}
