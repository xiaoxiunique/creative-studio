import SwiftUI

/// 口播提词器：只展示从助手口播稿带来的原文。
/// 录制时才动——有本机语音识别就跟着你念到的地方走，没有就按速度滚。
/// 面板可以收起成一颗小胶囊，随时再展开。
struct Prompter: View {
  let script: String
  var maxHeight: CGFloat = 150
  let follower: SpeechFollower
  let rolling: Bool
  var resetTrigger = 0

  @AppStorage("prompter.rate") private var rate = 1.0
  @AppStorage("prompter.size") private var size = 24.0
  @AppStorage("prompter.mirrored") private var mirrored = false
  @State private var open = true
  @State private var playing = false
  @State private var offset = 0.0
  @State private var textHeight = 0.0
  @State private var frames: [Int: CGRect] = [:]
  @State private var reached = 0
  @State private var parsed: ParsedScript
  @State private var dragging = false
  @State private var dragStartOffset = 0.0
  @State private var resumeTask: Task<Void, Never>?
  @GestureState private var gestureActive = false

  init(script: String, maxHeight: CGFloat = 150, follower: SpeechFollower, rolling: Bool, resetTrigger: Int = 0) {
    self.script = script
    self.maxHeight = maxHeight
    self.follower = follower
    self.rolling = rolling
    self.resetTrigger = resetTrigger
    _parsed = State(initialValue: ParsedScript(script))
  }

  private static let rates = [0.7, 1.0, 1.4, 1.9]

  var body: some View {
    panel
      .frame(maxWidth: .infinity, alignment: .top)
      .foregroundStyle(.white)
      .animation(.snappy(duration: 0.22), value: open)
      .onChange(of: script) {
        parsed = ParsedScript(script)
        restart()
      }
      .onChange(of: resetTrigger) { restart() }
      .onChange(of: gestureActive) { _, active in
        if !active && dragging { endDrag() }
      }
      .onChange(of: rolling) { handleRollingChange() }
      .onChange(of: open) { handleOpenChange() }
      .onChange(of: follower.state) {
        if open && rolling && !follower.following && !dragging {
          playing = offset < max(0, textHeight - maxHeight)
        }
      }
      .onChange(of: follower.spoken) { followSpoken() }
      .onDisappear { stopAll() }
      .task(id: playing) { await runAutoScroll() }
  }

  private var panel: some View {
    VStack(spacing: 0) {
      if open {
        VStack(spacing: 10) {
          scriptView
          controls
        }
        .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 8)
        .background(Color(white: 0.09).opacity(0.82), in: RoundedRectangle(cornerRadius: 22))
        .overlay(RoundedRectangle(cornerRadius: 22).stroke(.white.opacity(0.18)))
        .transition(.opacity.combined(with: .scale(scale: 0.97, anchor: .top)))
      } else {
        Button { open = true } label: {
          Label("提词", systemImage: "text.alignleft")
            .font(.footnote.weight(.semibold))
            .padding(.horizontal, 13).padding(.vertical, 8)
            .background(.black.opacity(0.62), in: Capsule())
            .frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("展开提词")
      }
    }
  }

  private func handleRollingChange() {
    resumeTask?.cancel()
    resumeTask = nil
    if rolling && open {
      if !dragging {
        if fills {
          resumeTask = Task {
            await follower.restart()
            if dragging || !rolling || !open || Task.isCancelled { follower.stop() }
          }
        } else {
          playing = offset < max(0, textHeight - maxHeight)
        }
      }
    } else {
      playing = false
      follower.stop()
    }
  }

  private func handleOpenChange() {
    resumeTask?.cancel()
    resumeTask = nil
    if !open {
      dragging = false
      playing = false
      follower.stop()
    } else if rolling && !dragging {
      if fills {
        resumeTask = Task {
          await follower.start()
          if dragging || !rolling || !open || Task.isCancelled { follower.stop() }
        }
      } else {
        playing = offset < max(0, textHeight - maxHeight)
      }
    }
  }

  private func stopAll() {
    resumeTask?.cancel()
    resumeTask = nil
    dragging = false
    follower.stop()
    playing = false
  }

  private func runAutoScroll() async {
    while playing && !dragging && !follower.listening && !Task.isCancelled {
      try? await Task.sleep(for: .milliseconds(33))
      guard !Task.isCancelled, !dragging else { return }
      let limit = max(0, textHeight - maxHeight)
      // 一屏约一行，rate 1.0 时每秒滚一行。
      if offset < limit { offset = min(limit, offset + 36 * rate / 30) } else { playing = false }
    }
  }

  private var scriptView: some View {
    VStack(alignment: .leading, spacing: size * 0.35) {
      ForEach(parsed.chunks) { chunk in
        Text(chunk.text)
          .font(.system(size: size, weight: .semibold))
          .lineSpacing(size * 0.35)
          .foregroundStyle(tone(of: chunk))
          .frame(maxWidth: .infinity, alignment: .leading)
          .fixedSize(horizontal: false, vertical: true)
          .onGeometryChange(for: CGRect.self) { $0.frame(in: .named("script")) } action: { frames[chunk.id] = $0 }
      }
    }
    .fixedSize(horizontal: false, vertical: true)
    .scaleEffect(x: mirrored ? -1 : 1, y: 1)
    .coordinateSpace(name: "script")
    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { textHeight = $0 }
    .offset(y: -offset)
    .frame(maxWidth: .infinity, maxHeight: maxHeight, alignment: .topLeading)
    .clipped()
    .mask(
      LinearGradient(stops: [
        .init(color: offset > 0 ? .clear : .black, location: 0),
        .init(color: .black, location: 0.1),
        .init(color: .black, location: 0.82),
        .init(color: offset + maxHeight < textHeight ? .clear : .black, location: 1),
      ], startPoint: .top, endPoint: .bottom)
    )
    .contentShape(Rectangle())
    .gesture(
      DragGesture(minimumDistance: 4)
        .updating($gestureActive) { _, state, _ in state = true }
        .onChanged { value in
          if !dragging { beginDrag() }
          applyDrag(translation: value.translation.height)
        }
        .onEnded { value in
          applyDrag(translation: value.translation.height)
          endDrag()
        }
    )
    .accessibilityElement(children: .combine)
    .accessibilityLabel("台词")
    .accessibilityHint(status)
  }

  private var controls: some View {
    HStack(spacing: 8) {
      Image(systemName: symbol)
        .font(.system(size: 14, weight: .bold))
        .accessibilityHidden(true)

      Text(status)
        .font(.caption.monospacedDigit())
        .foregroundStyle(.white.opacity(0.9))
        .lineLimit(2)

      Spacer(minLength: 8)

      Menu {
        Button("从头开始", systemImage: "arrow.counterclockwise") { restart() }
        Section("速度") {
          ForEach(Self.rates, id: \.self) { value in
            Button {
              rate = value
            } label: {
              Text("×\(String(format: "%.1f", value))")
              if value == rate { Image(systemName: "checkmark") }
            }
          }
        }
        Section("字号") {
          Button("小一点", systemImage: "textformat.size.smaller") { size = max(16, size - 2) }
          Button("大一点", systemImage: "textformat.size.larger") { size = min(40, size + 2) }
        }
        Toggle("镜像", isOn: $mirrored)
      } label: {
        Image(systemName: "slider.horizontal.3").frame(width: 44, height: 44).contentShape(Rectangle())
      }
      .accessibilityLabel("提词设置")

      Button { open = false } label: {
        Label("收起", systemImage: "chevron.up")
          .font(.footnote.weight(.semibold))
          .padding(.horizontal, 11).padding(.vertical, 7)
          .background(.white.opacity(0.16), in: Capsule())
          .frame(minHeight: 44).contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel("收起提词器")
    }
    .foregroundStyle(.white)
  }

  private var fills: Bool { follower.following }

  private var symbol: String {
    if rolling { return fills ? "waveform" : "text.alignleft" }
    return "record.circle"
  }

  private var status: String {
    if !rolling { return fills ? "开录后跟读" : "开录后匀速滚动" }
    if fills { return "正在跟读" }
    return "匀速滚动 · \(String(format: "%.1f", rate))×"
  }

  private func tone(of chunk: ScriptChunk) -> Color {
    guard reached > 0 else { return .white }
    if chunk.range.upperBound <= reached { return .white.opacity(0.34) }
    if chunk.range.lowerBound <= reached { return .white }
    return .white.opacity(0.6)
  }

  private func restart() {
    resumeTask?.cancel()
    resumeTask = nil
    dragging = false
    reached = 0
    withAnimation(.smooth(duration: 0.3)) { offset = 0 }
    if rolling && open {
      if fills {
        resumeTask = Task {
          await follower.restart()
          if dragging || !rolling || !open || Task.isCancelled { follower.stop() }
        }
      } else {
        playing = textHeight > maxHeight
      }
    }
  }

  private func beginDrag() {
    dragging = true
    dragStartOffset = offset
    resumeTask?.cancel()
    resumeTask = nil
    playing = false
    if follower.listening { follower.stop() }
  }

  private func applyDrag(translation: CGFloat) {
    let next = Self.clampOffset(dragStartOffset - translation, textHeight: textHeight, maxHeight: maxHeight)
    offset = next
    reached = Self.characterIndex(for: next, maxHeight: maxHeight, chunks: parsed.chunks, frames: frames)
  }

  private func endDrag() {
    guard dragging else { return }
    dragging = false
    guard rolling && open else { return }
    if fills {
      resumeTask?.cancel()
      resumeTask = Task {
        await follower.restart()
        if dragging || !rolling || !open || Task.isCancelled { follower.stop() }
      }
    } else if offset < max(0, textHeight - maxHeight) {
      playing = true
    }
  }

  private func followSpoken() {
    guard !dragging else { return }
    let said = ScriptAligner.normalize(follower.spoken)
    guard !said.isEmpty else { return }
    let next = ScriptAligner.advance(template: parsed.template, spoken: said, from: reached)
    guard next != reached else { return }
    reached = next
    scrollToCharacter(next)
  }

  nonisolated static func clampOffset(_ value: Double, textHeight: Double, maxHeight: Double) -> Double {
    let limit = max(0, textHeight - maxHeight)
    return min(max(0, value), limit)
  }

  /// 根据当前滚动偏移推算台词里的字符位置，供松手后从新位置继续跟读。
  nonisolated static func characterIndex(
    for offset: Double,
    maxHeight: Double,
    chunks: [ScriptChunk],
    frames: [Int: CGRect]
  ) -> Int {
    guard offset > 1 else { return 0 }
    let anchorY = offset + maxHeight * 0.16
    for chunk in chunks {
      guard let frame = frames[chunk.id], frame.maxY > anchorY else { continue }
      if frame.height > maxHeight && anchorY > frame.minY && chunk.range.count > 0 {
        let ratio = min(1, max(0, (anchorY - frame.minY) / frame.height))
        return chunk.range.lowerBound + Int((Double(chunk.range.count) * ratio).rounded(.down))
      }
      return chunk.range.lowerBound
    }
    return chunks.last?.range.lowerBound ?? 0
  }

  private func scrollToCharacter(_ position: Int) {
    guard let chunk = parsed.chunks.last(where: { $0.range.lowerBound < position }),
      chunk.range.count > 0, let frame = frames[chunk.id] else { return }
    let inside = Double(min(chunk.range.count, position - chunk.range.lowerBound)) / Double(chunk.range.count)
    // 一句一屏时就停在这句开头，整句都看得见；句子比屏幕还长才按念到的位置慢慢推。
    let point = min(frame.minY + inside * frame.height, frame.minY + max(0, frame.height - maxHeight))
    let limit = max(0, textHeight - maxHeight)
    let target = min(max(0, point - maxHeight * 0.16), limit)
    withAnimation(.smooth(duration: 0.45)) { offset = target }
  }
}
