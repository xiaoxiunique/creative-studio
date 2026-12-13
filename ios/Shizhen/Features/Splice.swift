import SwiftUI

struct SpliceRequest: Encodable, Sendable {
  let versionN: Int
  var picks: [Int]
  var mixed: Bool { Set(picks).count > 1 }
}

struct SpliceView: View {
  @Environment(Studio.self) private var studio
  @Environment(\.dismiss) private var dismiss
  let work: Work
  @State private var request: SpliceRequest
  @State private var sending = false

  init(work: Work, base: Version) {
    self.work = work
    _request = State(initialValue: SpliceRequest(versionN: base.n, picks: base.edit.segments.map { _ in base.n }))
  }

  var body: some View {
    NavigationStack {
      List {
        Text("按段号匹配，不识别插段或换序，请先预览。只拼接已有音画，保留原版。")
          .font(.subheadline).foregroundStyle(.secondary)
        ForEach(request.picks.indices, id: \.self) { i in
          Section("第 \(i + 1) 段") {
            ScrollView(.horizontal, showsIndicators: false) {
              LazyHStack(spacing: 10) {
                ForEach(work.versions) { v in
                  if v.shotBased == true, v.edit.segments.indices.contains(i) {
                    choice(v, index: i)
                  }
                }
              }
            }
          }
        }
      }
      .listSectionSpacing(.compact)
      .navigationTitle("挑段拼版").navigationBarTitleDisplayMode(.inline)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() }.disabled(sending) }
      }
      .safeAreaInset(edge: .bottom) {
        Button(sending ? "正在提交…" : request.mixed ? "拼成新版本" : "请从至少两个版本中选段") {
          sending = true
          Task {
            let job = await studio.run(work.path("splice"), payload: request, label: "正在拼版")
            sending = false
            if job != nil { dismiss() }
          }
        }.buttonStyle(Primary()).disabled(sending || !studio.online || !request.mixed)
          .padding(.horizontal).padding(.vertical, 8).background(.regularMaterial)
      }
      .disabled(sending).interactiveDismissDisabled(sending)
    }
  }

  private func choice(_ version: Version, index: Int) -> some View {
    let shot = version.edit.segments[index]
    let frame = Int((shot.src.start + shot.src.end) * 15)
    let selected = request.picks[index] == version.n
    return Button {
      request.picks[index] = version.n
    } label: {
      VStack {
        RemoteImage(fit: true, path: work.path("versions/\(version.n)/frames/\(frame)"))
          .frame(width: 127, height: 70).background(.black).clipShape(RoundedRectangle(cornerRadius: 9))
        HStack {
          Image(systemName: selected ? "checkmark.circle.fill" : "circle")
          Text("v\(version.n) · \(shot.duration, specifier: "%.1f") 秒")
        }.font(.subheadline.bold())
      }
      .padding(6).foregroundStyle(selected ? Color.ember : Color.secondary)
      .background(Color.ember.opacity(selected ? 0.12 : 0), in: RoundedRectangle(cornerRadius: 12))
    }.buttonStyle(.plain).accessibilityLabel("第 \(index + 1) 段用 v\(version.n)")
      .accessibilityAddTraits(selected ? .isSelected : [])
  }
}
