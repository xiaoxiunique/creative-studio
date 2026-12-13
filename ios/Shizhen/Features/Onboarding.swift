import AVFoundation
import Photos
import SwiftUI
import VisionKit

struct Intro: View {
  let finish: () -> Void
  @State private var page = 0
  private let pages = [
    ("camera.fill", "随手收，随时录", "随手拍一段、发张照片，\n也可以只记下一句话。"),
    ("desktopcomputer", "剪辑留给电脑", "把素材交给 Mac，你可以先去忙。\n暂时连不上，素材就先留在手机。"),
    ("play.rectangle.fill", "你来拍板", "看片、圈出想改的地方、对比前后版本。\n准备好以后，由你决定什么时候发。"),
  ]
  var body: some View {
    VStack {
      HStack {
        Label("拾帧", systemImage: "video.fill").font(.headline)
        Spacer()
        Button("跳过", action: finish).foregroundStyle(.secondary)
      }
      TabView(selection: $page) {
        ForEach(pages.indices, id: \.self) { i in
          VStack(spacing: 18) {
            FrameArt(symbol: pages[i].0).scaleEffect(1.55).frame(height: 235)
            Text(pages[i].1).font(.largeTitle.bold())
            Text(pages[i].2).foregroundStyle(.secondary).multilineTextAlignment(.center)
              .lineSpacing(6)
          }.tag(i)
        }
      }.tabViewStyle(.page(indexDisplayMode: .never))
      HStack {
        ForEach(pages.indices, id: \.self) { i in
          Capsule().fill(i == page ? Color.primary : Color.hairline).frame(
            width: i == page ? 22 : 7, height: 7)
        }
      }.padding(.bottom, 24)
      Button(page == 2 ? "连接电脑" : "下一步") {
        if page == 2 { finish() } else { withAnimation { page += 1 } }
      }.buttonStyle(Primary())
    }.padding(24).background(Color.canvas)
  }
}

struct PairingView: View {
  @Environment(Studio.self) private var studio
  @State private var link = ""
  @State private var scanner = false
  @State private var busy = false
  @State private var problem = ""
  private func connect() {
    guard let url = URL(string: link.trimmingCharacters(in: .whitespacesAndNewlines)) else {
      problem = "请粘贴完整配对链接"
      return
    }
    busy = true
    Task {
      defer { busy = false }
      do {
        try await studio.connect(url)
        studio.showPermissions = true
      } catch { problem = error.localizedDescription }
    }
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 20) {
      Spacer()
      Image(systemName: "qrcode.viewfinder").font(.system(size: 68)).foregroundStyle(Color.ink)
      Text(studio.state == .unauthorized ? "配对口令已失效" : "连接你的 Mac").font(.largeTitle.bold())
      Text("让 iPhone 和 Mac 连接同一个 Tailscale 网络。打开 Mac 上的拾帧，进入「设置 → 连上手机」，扫描配对码。").foregroundStyle(
        .secondary
      ).lineSpacing(5)
      Spacer()
      if !problem.isEmpty { Text(problem).font(.footnote).foregroundStyle(.red) }
      Button("扫描配对码") {
        Task {
          guard await AVCaptureDevice.requestAccess(for: .video),
            DataScannerViewController.isSupported, DataScannerViewController.isAvailable
          else {
            problem = "当前设备无法扫码，请粘贴配对链接。"
            return
          }
          scanner = true
        }
      }.buttonStyle(Primary())
      HStack {
        SecureField("粘贴 shizhen:// 配对链接", text: $link).textInputAutocapitalization(.never)
          .autocorrectionDisabled()
        Button(busy ? "连接中…" : "连接", action: connect).disabled(link.isEmpty)
      }.padding().background(Color.card, in: RoundedRectangle(cornerRadius: 15))
    }.disabled(busy).padding(24).background(Color.canvas)
      .sheet(isPresented: $scanner) {
        NavigationStack {
          Scanner { value in
            scanner = false
            if let value {
              link = value
              connect()
            } else {
              problem = "扫码没有启动，请使用配对链接。"
            }
          }.navigationTitle("扫描配对码").navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("取消") { scanner = false } } }
        }
      }
  }
}
private struct Scanner: UIViewControllerRepresentable {
  let result: (String?) -> Void
  func makeCoordinator() -> Coordinator { Coordinator(result) }
  func makeUIViewController(context: Context) -> DataScannerViewController {
    let scanner = DataScannerViewController(
      recognizedDataTypes: [.barcode(symbologies: [.qr])], recognizesMultipleItems: false,
      isHighlightingEnabled: true)
    scanner.delegate = context.coordinator
    do { try scanner.startScanning() } catch { Task { result(nil) } }
    return scanner
  }
  func updateUIViewController(_ controller: DataScannerViewController, context: Context) {}
  final class Coordinator: NSObject, DataScannerViewControllerDelegate {
    let result: (String?) -> Void
    init(_ result: @escaping (String?) -> Void) { self.result = result }
    func dataScanner(
      _ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem],
      allItems: [RecognizedItem]
    ) {
      for case .barcode(let code) in addedItems {
        guard let text = code.payloadStringValue, text.hasPrefix("shizhen://pair") else { continue }
        dataScanner.stopScanning()
        result(text)
        break
      }
    }
  }
}

struct Permissions: View {
  @Environment(\.dismiss) var dismiss
  @State private var allowed: [String: Bool] = [:]
  var body: some View {
    NavigationStack {
      content.toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
    }.presentationDetents([.height(480), .large])
  }
  private var content: some View {
    VStack(alignment: .leading, spacing: 24) {
      Image(systemName: "checkmark.circle.fill").font(.largeTitle).foregroundStyle(.green)
      Text("已连上电脑").font(.title.bold())
      Text("按需开启，稍后也能在系统设置中更改。").foregroundStyle(.secondary)
      permission("相机", "拍摄照片和视频") { await AVCaptureDevice.requestAccess(for: .video) }
      permission("麦克风", "录制语音和视频声音") { await AVCaptureDevice.requestAccess(for: .audio) }
      permission("照片", "保存视频和封面") {
        await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized
      }
      Spacer()
    }.padding(24)
  }
  func permission(_ name: String, _ info: String, request: @escaping @MainActor () async -> Bool)
    -> some View
  {
    HStack {
      VStack(alignment: .leading) {
        Text(name).bold()
        Text(info).font(.caption).foregroundStyle(.secondary)
      }
      Spacer()
      if let granted = allowed[name] {
        Text(granted ? "已允许" : "已关闭").foregroundStyle(.secondary)
      } else {
        Button("允许") { Task { allowed[name] = await request() } }.buttonStyle(.bordered)
      }
    }
  }
}
