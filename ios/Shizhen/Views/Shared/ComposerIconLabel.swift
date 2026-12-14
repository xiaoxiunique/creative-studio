import SwiftUI

struct ComposerIconLabel: View {
    enum Variant {
        case plain
        case softCircle
        case filledCircle
    }

    let systemImage: String
    let isLoading: Bool
    var variant: Variant = .plain
    var isActive = true

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        ZStack {
            iconBackground

            Group {
                if isLoading {
                    ProgressView()
                        .progressViewStyle(.circular)
                        .scaleEffect(0.9)
                        .controlSize(.small)
                        .tint(iconForegroundColor)
                } else {
                    Image(systemName: systemImage)
                        .font(.system(size: iconSize, weight: .semibold))
                        .symbolRenderingMode(.hierarchical)
                }
            }
            .foregroundColor(iconForegroundColor)
            .frame(width: innerSize, height: innerSize)
        }
        .frame(width: 40, height: 44)
        .alignmentGuide(.firstTextBaseline) { dimensions in
            dimensions[VerticalAlignment.center]
        }
        .contentShape(Rectangle())
    }

    @ViewBuilder
    private var iconBackground: some View {
        switch variant {
        case .plain:
            Color.clear
        case .softCircle:
            Circle()
                .fill(softCircleFill)
                .overlay(
                    Circle()
                        .stroke(AgentMonitorTheme.separator(for: colorScheme).opacity(0.82), lineWidth: 1)
                )
                .frame(width: innerSize, height: innerSize)
        case .filledCircle:
            Circle()
                .fill(isActive ? Color.accentColor : AgentMonitorTheme.softFill(for: colorScheme))
                .frame(width: innerSize, height: innerSize)
        }
    }

    private var innerSize: CGFloat {
        switch variant {
        case .plain:
            34
        case .softCircle, .filledCircle:
            32
        }
    }

    private var iconForegroundColor: Color {
        switch variant {
        case .plain:
            .primary.opacity(0.7)
        case .softCircle:
            if systemImage == "stop.fill" && isActive {
                .red
            } else {
                .primary.opacity(isActive ? 0.76 : 0.34)
            }
        case .filledCircle:
            isActive ? .white : .secondary.opacity(0.46)
        }
    }

    private var softCircleFill: Color {
        if colorScheme == .dark {
            return Color.white.opacity(isActive ? 0.08 : 0.045)
        }
        return Color.black.opacity(isActive ? 0.055 : 0.032)
    }

    private var iconSize: CGFloat {
        switch systemImage {
        case "keyboard":
            18
        case "arrow.up":
            16
        case "camera":
            16
        case "waveform":
            17
        default:
            18
        }
    }
}
