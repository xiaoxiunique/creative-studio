// 锁屏时自动解锁 / 重新锁屏的助手（做法照网易 UU 远程：辅助功能把密码写进锁屏密码框的 AXValue，再按回车）。
// 改写自 reverse/macos/uuremote-unlock-demo/main.swift。
//   screen-unlock unlock [--timeout 20]   密码从 stdin 读一行（不走命令行参数，ps 看不到）
//   screen-unlock lock
//   screen-unlock locked                 屏幕锁着退出码 0，没锁 1（App 锁着屏时启动，Electron 认不出锁屏）
// 只在「有已登录用户、屏幕锁着、焦点是安全密码框」时写密码；不是就不写，退出码非 0，最后一行是原因。
// 执行辅助功能的是桌面版自己（负责进程），授权给「薯薯桌面版」即可。
import AppKit
import ApplicationServices
import CoreGraphics
import IOKit.pwr_mgt

setvbuf(stdout, nil, _IOLBF, 0)

func fail(_ reason: String) -> Never {
    print(reason)
    exit(1)
}

func asBool(_ value: Any?) -> Bool {
    (value as? Bool) ?? (value as? NSNumber)?.boolValue ?? false
}

func session() -> (locked: Bool, loginDone: Bool) {
    guard let d = CGSessionCopyCurrentDictionary() as? [String: Any] else { return (false, false) }
    return (asBool(d["CGSSessionScreenIsLocked"]), asBool(d["kCGSessionLoginDoneKey"]))
}

func axAttr(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success ? value : nil
}

func isPasswordField(_ element: AXUIElement) -> Bool {
    axAttr(element, kAXSubroleAttribute) as? String == (kAXSecureTextFieldSubrole as String)
}

/// 按一下 Shift（不打出字）：屏幕刚亮时锁屏只显示时钟，焦点在锁屏窗口上，按个键密码框才出来
func pressShift() {
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 0x38, keyDown: down)?.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}

/// 锁屏界面上有焦点的控件，等到它是密码框为止；焦点一直不在密码框就隔几秒按一下 Shift。
/// 超时返回最后看到的焦点控件（不是密码框时调用方不写密码），一个都没有返回 nil
func focusedLoginField(timeout: TimeInterval) -> AXUIElement? {
    guard let pid = NSWorkspace.shared.runningApplications.first(where: { $0.bundleIdentifier == "com.apple.loginwindow" })?.processIdentifier else {
        return nil
    }
    let app = AXUIElementCreateApplication(pid)
    let started = Date()
    var lastPress = Date.distantPast
    var focused: AXUIElement?
    repeat {
        if let value = axAttr(app, kAXFocusedUIElementAttribute), CFGetTypeID(value) == AXUIElementGetTypeID() {
            focused = (value as! AXUIElement)
            if isPasswordField(focused!) { return focused }
        }
        if Date().timeIntervalSince(started) >= 1, Date().timeIntervalSince(lastPress) >= 3 {
            pressShift()
            lastPress = Date()
        }
        Thread.sleep(forTimeInterval: 0.3)
    } while Date().timeIntervalSince(started) < timeout
    return focused
}

/// 屏幕黑着（显示器睡了）时锁屏界面不出来：报一次用户活动把屏幕叫亮
func wakeDisplay() {
    var id: IOPMAssertionID = 0
    _ = IOPMAssertionDeclareUserActivity("shushu screen unlock" as CFString, kIOPMUserActiveLocal, &id)
    IOPMAssertionRelease(id)
}

func pressReturn() {
    for down in [true, false] {
        CGEvent(keyboardEventSource: nil, virtualKey: 0x24, keyDown: down)?.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}

func waitUnlocked(_ timeout: TimeInterval) -> Bool {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if !session().locked { return true }
        Thread.sleep(forTimeInterval: 0.3)
    }
    return !session().locked
}

func unlock(timeout: TimeInterval) {
    let state = session()
    guard state.loginDone else { fail("没有已登录的用户（开机登录界面没法这样解锁）") }
    guard state.locked else {
        print("屏幕没锁")
        exit(0)
    }
    guard AXIsProcessTrusted() else { fail("没有辅助功能权限：系统设置 → 隐私与安全性 → 辅助功能，打开「薯薯桌面版」") }
    guard let password = readLine(strippingNewline: true), !password.isEmpty else { fail("没收到密码") }

    wakeDisplay()
    guard let field = focusedLoginField(timeout: 12) else { fail("锁屏界面上找不到密码框") }
    // 只往安全密码框里写：焦点在别的控件上时绝不把密码打出去
    guard isPasswordField(field) else {
        let role = axAttr(field, kAXRoleAttribute) as? String ?? "-"
        let subrole = axAttr(field, kAXSubroleAttribute) as? String ?? "-"
        fail("锁屏焦点不是密码框（\(role) / \(subrole)），没写密码")
    }
    let error = AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, password as CFString)
    guard error == .success else { fail("写不进密码框（AXError \(error.rawValue)）") }
    usleep(150_000)
    pressReturn()
    guard waitUnlocked(timeout) else { fail("按了回车还是锁着（密码不对，或者锁屏界面变了）") }
    print("已解锁")
}

func lock() {
    let path = "/System/Library/PrivateFrameworks/login.framework/Versions/Current/login"
    guard let handle = dlopen(path, RTLD_NOW), let symbol = dlsym(handle, "SACLockScreenImmediate") else {
        fail("系统里找不到锁屏接口")
    }
    typealias Lock = @convention(c) () -> Void
    unsafeBitCast(symbol, to: Lock.self)()
    print("已锁屏")
}

let args = Array(CommandLine.arguments.dropFirst())
switch args.first {
case "unlock":
    let timeout = args.firstIndex(of: "--timeout").flatMap { args.indices.contains($0 + 1) ? Double(args[$0 + 1]) : nil } ?? 20
    unlock(timeout: timeout)
case "lock":
    lock()
case "locked":
    exit(session().locked ? 0 : 1)
default:
    print("用法：screen-unlock unlock [--timeout 秒] < 密码 | screen-unlock lock | screen-unlock locked")
    exit(2)
}
