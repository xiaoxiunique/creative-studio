// 视频号 / 快手用微信登录时自动确认微信授权窗（从 Swift Mac 版 WeChatAuthorizationClicker 移植成命令行助手）。
// 参数是授权窗上的应用名（默认「视频号创作平台」，快手传「快手」）。
// 只处理浮动小窗（层级 > 0，尺寸接近授权窗），不识别微信主窗口的聊天内容；
// 同时认出应用名、「申请使用」和唯一的「允许」按钮才点（英文系统的微信是 requests access / Allow），每个窗口最多点三次（第一下常常只是把微信叫到前面）。识别不明确时留给用户手动确认。
// 每行输出一条状态给桌面版显示；被结束或运行满 10 分钟退出。
import AppKit
import ApplicationServices
import ImageIO
import Vision

setvbuf(stdout, nil, _IOLBF, 0)

func status(_ text: String) { print(text) }

let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
guard AXIsProcessTrustedWithOptions(options) else {
    status("开启辅助功能权限后可自动确认；现在请在微信中手动点允许")
    exit(2)
}
guard CGRequestScreenCaptureAccess() else {
    status("开启屏幕录制权限后可自动确认；现在请在微信中手动点允许")
    exit(3)
}
let app = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "视频号创作平台"
status("等待微信弹出「\(app)」授权窗…")

func authorizationButton(_ lines: [(String, CGRect)]) -> CGRect? {
    let text = lines.map(\.0).joined().replacingOccurrences(of: " ", with: "")
    // 英文系统的微信写「<应用名> requests access」和「Allow」
    guard text.contains(app), text.contains("申请使用") || text.contains("requestsaccess") else { return nil }
    let buttons = lines.filter { ["允许", "Allow"].contains($0.0.trimmingCharacters(in: .whitespacesAndNewlines)) }
    return buttons.count == 1 ? buttons[0].1 : nil
}

func recognize(_ image: CGImage) -> [(String, CGRect)] {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    guard (try? VNImageRequestHandler(cgImage: image).perform([request])) != nil, let results = request.results else { return [] }
    return results.compactMap { result in result.topCandidates(1).first.map { ($0.string, result.boundingBox) } }
}

var attempts: [CGWindowID: Int] = [:]
let started = Date()
// 第一次点之前的前台应用：第一下常常只是把微信叫到前面，所以等授权窗关掉再还回去（后台自动续登录时用户可能正在用别的应用）
var previousFront: NSRunningApplication? = nil

while Date().timeIntervalSince(started) < 600 {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let onScreen = Set(windows.compactMap { $0[kCGWindowNumber as String] as? CGWindowID })
    if let front = previousFront, attempts.keys.allSatisfy({ !onScreen.contains($0) }) {
        front.activate(options: [])
        previousFront = nil
    }
    for window in windows {
        guard ["WeChat", "微信"].contains(window[kCGWindowOwnerName as String] as? String ?? ""),
              (window[kCGWindowLayer as String] as? Int ?? 0) > 0,
              let id = window[kCGWindowNumber as String] as? CGWindowID,
              attempts[id, default: 0] < 3,
              let pid = window[kCGWindowOwnerPID as String] as? pid_t,
              let raw = window[kCGWindowBounds as String] as? [String: Any],
              let x = (raw["X"] as? NSNumber)?.doubleValue, let y = (raw["Y"] as? NSNumber)?.doubleValue,
              let width = (raw["Width"] as? NSNumber)?.doubleValue, let height = (raw["Height"] as? NSNumber)?.doubleValue,
              (200...600).contains(width), (120...450).contains(height),
              let image = CGWindowListCreateImage(.null, .optionIncludingWindow, id, [.boundsIgnoreFraming, .bestResolution])
        else { continue }
        let lines = recognize(image)
        if let dir = ProcessInfo.processInfo.environment["WECHAT_CLICKER_DEBUG"] {
            // 排查用：存下抓到的授权窗、认出的字和要点的位置
            let url = URL(fileURLWithPath: dir).appendingPathComponent("window-\(id)-\(attempts[id, default: 0]).png")
            if let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) {
                CGImageDestinationAddImage(dest, image, nil)
                CGImageDestinationFinalize(dest)
            }
            status("调试 窗口 \(id) 位置 \(x),\(y) \(width)x\(height) 图 \(image.width)x\(image.height) 字 \(lines.map { "\($0.0)@\($0.1)" })")
        }
        guard let button = authorizationButton(lines) else { continue }
        attempts[id, default: 0] += 1
        if previousFront == nil, let front = NSWorkspace.shared.frontmostApplication, front.processIdentifier != pid { previousFront = front }
        let mouse = CGEvent(source: nil)?.location
        NSRunningApplication(processIdentifier: pid)?.activate(options: [])
        Thread.sleep(forTimeInterval: 0.35)
        let point = CGPoint(x: x + button.midX * width, y: y + (1 - button.midY) * height)
        // 微信的按钮是自己画的：要先有鼠标移进来（悬停），按下、抬起之间也要隔一下，才认这一下点击
        let source = CGEventSource(stateID: .hidSystemState)
        CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.12)
        CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.08)
        CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
        Thread.sleep(forTimeInterval: 0.15)
        if let mouse { CGWarpMouseCursorPosition(mouse) }
        status("已定位授权窗并点击允许（\(attempts[id] ?? 1)/3），正在核对登录结果…")
        break
    }
    Thread.sleep(forTimeInterval: 1)
}
