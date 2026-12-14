import SwiftUI

extension View {
    /// Keeps a bar in the window's top-leading corner clear of the close,
    /// minimise and resize buttons iPadOS 26 draws there for windowed apps.
    /// Anywhere else — and for full-screen apps, or on iPhone — the inset is zero.
    func avoidsWindowControls() -> some View {
        modifier(WindowControlsInset())
    }
}

private struct WindowControlsInset: ViewModifier {
    @State private var leading: CGFloat = 0

    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .padding(.leading, leading)
                // Measured on the padded view, whose frame the padding does not
                // move, so the inset settles instead of feeding back.
                .onGeometryChange(for: CGFloat.self) { proxy in
                    proxy.containerCornerInsets.topLeading.width
                } action: { width in
                    leading = width
                }
        } else {
            content
        }
    }
}
