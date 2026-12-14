import SwiftUI

/// 对话滚动位置：在底部才跟着新消息走，往上翻超过一屏才出现「回到最新」。
@MainActor @Observable final class ChatScrollState {
  private(set) var atBottom = true
  private(set) var scrolledUp = false

  func update(remaining: CGFloat, viewport: CGFloat) {
    atBottom = remaining < 72
    scrolledUp = remaining > viewport + 24
  }

  /// 新消息或版本卡撑高内容时（未主动向上滑动），保持原本贴底状态以便自动跟随。
  func update(
    remaining: CGFloat,
    viewport: CGFloat,
    contentHeight: CGFloat,
    previousContentHeight: CGFloat,
    offsetY: CGFloat,
    previousOffsetY: CGFloat
  ) {
    let grew = contentHeight > previousContentHeight + 1
    let userScrolledUp = offsetY < previousOffsetY - 4
    if grew && atBottom && !userScrolledUp {
      scrolledUp = false
      return
    }
    update(remaining: remaining, viewport: viewport)
  }

  /// 自己点了「回到最新」或开始输入时，先按在底部算。
  func arriving() {
    atBottom = true
    scrolledUp = false
  }
}

private struct ScrollMetrics: Equatable {
  let remaining: CGFloat
  let viewport: CGFloat
  let contentHeight: CGFloat
  let offsetY: CGFloat
}

extension View {
  func chatScrollTracking(_ state: ChatScrollState) -> some View {
    onScrollGeometryChange(for: ScrollMetrics.self) { geometry in
      ScrollMetrics(
        remaining: max(0, geometry.contentSize.height - geometry.visibleRect.maxY),
        viewport: geometry.containerSize.height,
        contentHeight: geometry.contentSize.height,
        offsetY: geometry.contentOffset.y)
    } action: { old, metrics in
      state.update(
        remaining: metrics.remaining,
        viewport: metrics.viewport,
        contentHeight: metrics.contentHeight,
        previousContentHeight: old.contentHeight,
        offsetY: metrics.offsetY,
        previousOffsetY: old.offsetY)
    }
  }
}

extension View {
  /// 键盘弹起、收起都会改变对话区高度。输入时贴着最新一条；键盘收起时原本就在底部的，也重新贴回底部，不留一块空白。
  func keepsLatestVisible(_ state: ChatScrollState, typing: Bool, reader: ScrollViewProxy) -> some View {
    onGeometryChange(for: CGFloat.self) { $0.size.height } action: { old, new in
      guard (typing && new < old) || (new > old && state.atBottom) else { return }
      state.arriving()
      reader.scrollTo("latest", anchor: .bottom)
    }
  }
}

struct ScrollToLatestButton: View {
  let show: Bool
  let action: () -> Void
  @Environment(\.dynamicTypeSize) private var typeSize

  var body: some View {
    if show {
      Button {
        action()
      } label: {
        Group {
          if typeSize.isAccessibilitySize {
            // 最大字号时只留图标，别让这个浮动按钮吃掉半屏对话。
            Image(systemName: "arrow.down").font(.system(size: 16, weight: .semibold))
              .frame(width: 44, height: 44)
          } else {
            Label("回到最新", systemImage: "arrow.down")
              .font(.footnote.weight(.semibold))
              .padding(.horizontal, 12).padding(.vertical, 8).frame(minHeight: 40)
          }
        }
        .foregroundStyle(Color.onInk)
        .background(Color.ink, in: Capsule())
        .shadow(color: .black.opacity(0.18), radius: 8, y: 2)
        .contentShape(Capsule())
      }
      .buttonStyle(.plain)
      .padding(.trailing, 16).padding(.bottom, 12)
      .transition(.scale(scale: 0.7, anchor: .bottomTrailing).combined(with: .opacity))
      .accessibilityLabel("回到最新")
      .accessibilityHint("滚到对话最底部")
    }
  }
}
