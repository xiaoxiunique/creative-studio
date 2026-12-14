import SwiftUI

/// Creation mode's iPad sidebar beside an open page, like coding's session
/// tree: the project list, home, and one tap back to coding.
struct CreationDrawer: View {
    @Binding var path: [CreationRoute]
    let onClose: () -> Void
    let onSwitch: () -> Void

    @Environment(CreationStore.self) private var creation

    private var current: String? {
        path.reversed().lazy.compactMap { route -> String? in
            switch route {
            case .project(let name), .materials(let name): name
            default: nil
            }
        }.first
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Text("创作")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(AppMode.creation.tint)
                Text("\(creation.state.projects.count)")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(.secondary)
                Spacer()
                Button {
                    path = []
                    onClose()
                } label: {
                    Image(systemName: "house")
                        .font(.system(size: 15, weight: .semibold))
                }
                .tint(AppMode.creation.tint)
                .accessibilityLabel("回到项目列表")
            }
            .padding(.leading, 14)
            .padding(.trailing, 16)
            .frame(height: 38)
            Divider()
            ScrollView {
                LazyVStack(spacing: 2) {
                    ForEach(creation.state.projects) { project in
                        Button {
                            path = [.project(project.name)]
                            onClose()
                        } label: {
                            HStack(spacing: 8) {
                                Text(project.title)
                                    .font(.system(size: 13, weight: project.name == current ? .semibold : .regular))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                                if project.run?.status.isActive == true {
                                    ProgressView().controlSize(.mini)
                                } else if creation.hasUnseen(project) {
                                    Circle().fill(Color.red).frame(width: 6, height: 6)
                                }
                            }
                            .padding(.horizontal, 12)
                            .padding(.vertical, 9)
                            .background(
                                project.name == current ? AppMode.creation.tint.opacity(0.12) : Color.clear,
                                in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                            )
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(6)
            }
            Divider()
            DrawerModeSwitchButton(target: .coding, action: onSwitch)
        }
    }
}
