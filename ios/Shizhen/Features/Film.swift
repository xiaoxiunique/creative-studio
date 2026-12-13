import SwiftUI

struct FilmBrief: Encodable {
  let brief: String
  let materialIds: [String]
}

struct FilmMessage: Encodable {
  let message: String
  let versionN: Int?
  let at: Double?
  let materialIds: [String]
}

struct FilmMaterials: View {
  @Environment(Studio.self) private var studio
  let project: String
  @Binding var ids: [String]

  var body: some View {
    let items = studio.materials.filter { $0.projectId == project }
    if !items.isEmpty {
      Section {
        DisclosureGroup("添加素材 · 已选 \(ids.count) 份") {
          ForEach(items) { item in
            Button {
              if let i = ids.firstIndex(of: item.id) { ids.remove(at: i) }
              else { ids.append(item.id) }
            } label: {
              HStack {
                if [.photo, .screenshot].contains(item.kind) {
                  RemoteImage(path: "/api/materials/" + item.id + "/file").frame(width: 42, height: 42).clipped()
                } else {
                  Image(systemName: item.kind.icon)
                }
                VStack(alignment: .leading) {
                  Text(item.text ?? item.filename ?? item.kind.label).lineLimit(2)
                  Text(item.capturedAt.prefix(16)).font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if let i = ids.firstIndex(of: item.id) { Text(String(i + 1)).bold() }
              }
            }.buttonStyle(.borderless)
          }
        }
      }
    }
  }
}

struct VideoTask: View {
  @Environment(Studio.self) private var studio
  let work: Work
  let job: Job
  @State private var confirm = false
  @State private var cancelling = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      if job.active {
        ProgressView(cancelling ? "正在取消…" : studio.status(work))
        if job.videoAction != nil {
          Text("可以离开此页，Mac 会继续制作。").font(.footnote).foregroundStyle(.secondary)
        }
        if job.canCancel {
          Button("取消制作", role: .destructive) { confirm = true }
            .disabled(!studio.online || cancelling)
            .confirmationDialog("取消本次制作？", isPresented: $confirm, titleVisibility: .visible) {
              Button("取消并删除未完成的版本", role: .destructive) {
                Task {
                  cancelling = true
                  defer { cancelling = false }
                  do {
                    let _: Job? = try await studio.api?.post("/api/jobs/" + job.id + "/cancel", [String: String]())
                  } catch { studio.report(error) }
                  await studio.refresh()
                }
              }
              Button("继续制作", role: .cancel) {}
            } message: { Text("已完成的版本、素材和批注都会保留。") }
        }
      } else if job.status == "failed" {
        Text(studio.status(work)).foregroundStyle(.red)
      } else if job.status == "cancelled" {
        Text("已取消制作，未新增版本。").foregroundStyle(.secondary)
      }
    }
  }
}

