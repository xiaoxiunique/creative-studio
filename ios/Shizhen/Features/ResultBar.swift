import SwiftUI

/// 结果页统一底栏：左侧浅底辅助操作，右侧唯一实心主操作。删除等危险操作不放入底栏。
struct ResultBar<Actions: View>: View {
  @ViewBuilder let actions: () -> Actions

  var body: some View {
    HStack(spacing: 10, content: actions)
      .buttonStyle(ResultControl())
      .padding(.horizontal, 16).padding(.vertical, 10)
      .background(.bar)
      .overlay(alignment: .top) { Divider() }
  }
}

struct ResultControl: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var primary = false

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.callout.weight(.semibold))
      .multilineTextAlignment(.center)
      .foregroundStyle(primary ? Color.onInk : Color.ink)
      .padding(.horizontal, 8)
      .frame(maxWidth: .infinity, minHeight: 50)
      .background(primary ? Color.ink : Color.wash, in: Capsule())
      .contentShape(Rectangle())
      .opacity(!enabled ? 0.45 : configuration.isPressed ? 0.65 : 1)
  }
}
