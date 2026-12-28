import AppKit
import ApplicationServices
import AVFoundation
import Carbon.HIToolbox
import ScreenCaptureKit

// Your Mac: the parts that see and touch this Mac for an agent. Screen capture, the Accessibility
// tree and posted input. Adapted from Freefall (github.com/walidboulanouar/freefall, MIT): AX first,
// events second; password fields are never read or typed into.

struct YourMacError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// The main display, and how a screenshot of it maps to screen points.
struct YourMacDisplay {
    /// Quartz global points, top-left origin.
    let bounds: CGRect
    let imageWidth: Int
    let imageHeight: Int
    var scale: CGFloat { CGFloat(imageWidth) / max(1, bounds.width) }

    static let maxImageWidth: CGFloat = 1440

    static var main: YourMacDisplay {
        let b = CGDisplayBounds(CGMainDisplayID())
        let s = min(1, maxImageWidth / max(1, b.width))
        return YourMacDisplay(bounds: b, imageWidth: Int((b.width * s).rounded()), imageHeight: Int((b.height * s).rounded()))
    }

    func toScreen(_ x: Double, _ y: Double) -> CGPoint {
        CGPoint(x: bounds.minX + CGFloat(x) / scale, y: bounds.minY + CGFloat(y) / scale)
    }
    func toImage(_ r: CGRect) -> CGRect {
        CGRect(x: (r.minX - bounds.minX) * scale, y: (r.minY - bounds.minY) * scale, width: r.width * scale, height: r.height * scale)
    }
}

enum YourMacPermissions {
    static var screen: Bool { CGPreflightScreenCaptureAccess() }
    static var accessibility: Bool { AXIsProcessTrusted() }
    static var microphone: Bool { AVCaptureDevice.authorizationStatus(for: .audio) == .authorized }

    static func requestScreen() {
        if !CGRequestScreenCaptureAccess() { open("Privacy_ScreenCapture") }
    }
    static func requestAccessibility() {
        let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
        if !AXIsProcessTrustedWithOptions([key: true] as CFDictionary) { open("Privacy_Accessibility") }
    }
    static func requestMicrophone() {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .notDetermined:
            // macOS can refuse without asking (for example, a stale grant from an older signature of this app);
            // then the only place left to allow it is System Settings, so never leave the button doing nothing.
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                Task { @MainActor in
                    if !granted { YourMacPermissions.open("Privacy_Microphone") }
                    YourMac.shared.refreshPermissions()
                }
            }
        case .authorized: break
        default: open("Privacy_Microphone")
        }
    }
    static func open(_ pane: String) {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") { NSWorkspace.shared.open(url) }
    }
}

// MARK: - Accessibility

struct AXItem {
    let element: AXUIElement

    func attr(_ name: String) -> CFTypeRef? {
        var v: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &v) == .success ? v : nil
    }
    func string(_ name: String) -> String? {
        guard let v = attr(name) else { return nil }
        if let s = v as? String { return s }
        if let n = v as? NSNumber { return n.stringValue }
        return nil
    }
    func node(_ name: String) -> AXItem? {
        guard let v = attr(name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
        return AXItem(element: v as! AXUIElement)
    }
    var role: String { string(kAXRoleAttribute) ?? "" }
    var subrole: String { string(kAXSubroleAttribute) ?? "" }
    var children: [AXItem] { (attr(kAXChildrenAttribute) as? [AXUIElement] ?? []).map(AXItem.init) }
    var parent: AXItem? { node(kAXParentAttribute) }
    var pid: pid_t { var p: pid_t = 0; AXUIElementGetPid(element, &p); return p }
    var isSecure: Bool { subrole == "AXSecureTextField" || role == "AXSecureTextField" }
    var actions: [String] {
        var names: CFArray?
        return AXUIElementCopyActionNames(element, &names) == .success ? (names as? [String] ?? []) : []
    }
    var frame: CGRect? {
        guard let p = attr(kAXPositionAttribute), let s = attr(kAXSizeAttribute),
              CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
        var point = CGPoint.zero, size = CGSize.zero
        AXValueGetValue(p as! AXValue, .cgPoint, &point)
        AXValueGetValue(s as! AXValue, .cgSize, &size)
        return CGRect(origin: point, size: size)
    }
    /// The words a person would use for it. A password field's value is never read.
    var name: String {
        let candidates = [string(kAXTitleAttribute), string(kAXDescriptionAttribute),
                          isSecure ? nil : string(kAXValueAttribute).map { String($0.prefix(120)) },
                          string(kAXPlaceholderValueAttribute), string(kAXHelpAttribute)]
        if let first = candidates.compactMap({ $0?.trimmingCharacters(in: .whitespacesAndNewlines) }).first(where: { !$0.isEmpty }) { return first }
        if let label = node("AXTitleUIElement")?.string(kAXValueAttribute) { return label }
        return ""
    }
    var isText: Bool { Self.textRoles.contains(role) }
    var isPressable: Bool { Self.pressRoles.contains(role) || (actions.contains(kAXPressAction) && role != "AXWindow" && role != "AXApplication") }
    func perform(_ action: String) -> Bool { AXUIElementPerformAction(element, action as CFString) == .success }
    func set(_ name: String, _ value: CFTypeRef) -> Bool { AXUIElementSetAttributeValue(element, name as CFString, value) == .success }
    func settable(_ name: String) -> Bool {
        var ok = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, name as CFString, &ok) == .success && ok.boolValue
    }
    /// Text inside a button reports the text; the button is what gets pressed.
    var pressTarget: AXItem {
        var node: AXItem? = self
        for _ in 0..<4 {
            guard let n = node else { break }
            if n.isPressable { return n }
            node = n.parent
        }
        return self
    }
    var appName: String {
        NSRunningApplication(processIdentifier: pid)?.localizedName ?? ""
    }

    static let textRoles: Set<String> = ["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox", "AXSecureTextField"]
    static let pressRoles: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuButton", "AXPopUpButton",
                                          "AXLink", "AXDisclosureTriangle", "AXMenuBarItem", "AXTab"]
    static let listedRoles: Set<String> = textRoles.union(pressRoles).union(["AXSlider", "AXIncrementor", "AXCell", "AXRow", "AXStaticText", "AXImage", "AXSwitch", "AXToggle"])

    static func at(_ p: CGPoint) -> AXItem? {
        var out: AXUIElement?
        guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(p.x), Float(p.y), &out) == .success, let e = out else { return nil }
        return AXItem(element: e)
    }
    static var focused: AXItem? { AXItem(element: AXUIElementCreateSystemWide()).node(kAXFocusedUIElementAttribute) }
}

enum YourMacApps {
    static let ownPid = ProcessInfo.processInfo.processIdentifier
    static let vaultApps = ["1password", "bitwarden", "lastpass", "dashlane", "keepass", "keepassxc", "enpass", "nordpass", "keychain access", "passwords"]

    static func running(_ query: String) -> NSRunningApplication? {
        let q = query.lowercased().trimmingCharacters(in: .whitespaces)
        let apps = NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
        return apps.first { $0.bundleIdentifier?.lowercased() == q } ?? apps.first { $0.localizedName?.lowercased() == q }
            ?? apps.first { ($0.localizedName?.lowercased() ?? "").contains(q) }
    }
    static var front: NSRunningApplication? { NSWorkspace.shared.frontmostApplication }

    static func appURL(_ name: String) -> URL? {
        if name.contains("."), let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) { return url }
        let want = name.lowercased().replacingOccurrences(of: ".app", with: "")
        let fm = FileManager.default
        let roots = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities",
                     fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path]
        for root in roots {
            guard let items = try? fm.contentsOfDirectory(atPath: root) else { continue }
            if let hit = items.first(where: { $0.lowercased() == want + ".app" }) { return URL(fileURLWithPath: root).appendingPathComponent(hit) }
        }
        for root in roots {
            guard let items = try? fm.contentsOfDirectory(atPath: root) else { continue }
            if let hit = items.first(where: { $0.lowercased().hasSuffix(".app") && $0.lowercased().contains(want) }) { return URL(fileURLWithPath: root).appendingPathComponent(hit) }
        }
        return nil
    }
}

// MARK: - The engine

@MainActor
final class YourMacEngine {
    static let eventMarker: Int64 = 0x4B414E4F // 'KANO', so our own posted input is not mistaken for the owner's
    private var elements: [String: AXUIElement] = [:]
    private var nextElement = 1
    /// Windows left out of every screenshot (the companion).
    var hiddenWindowNumbers: () -> [Int] = { [] }

    // MARK: Looking

    func screenshot() async throws -> (dataURL: String, display: YourMacDisplay) {
        guard YourMacPermissions.screen else { throw YourMacError("Kanto on this Mac does not have Screen Recording permission yet. The owner allows it in Kanto: Settings → Your Mac.") }
        let geo = YourMacDisplay.main
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first(where: { $0.displayID == CGMainDisplayID() }) ?? content.displays.first else {
            throw YourMacError("No display to capture.")
        }
        let hidden = Set(hiddenWindowNumbers())
        let excluded = content.windows.filter { hidden.contains(Int($0.windowID)) }
        let filter = SCContentFilter(display: display, excludingWindows: excluded)
        let config = SCStreamConfiguration()
        config.width = geo.imageWidth
        config.height = geo.imageHeight
        config.showsCursor = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let rep = NSBitmapImageRep(cgImage: image)
        guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.72]) else { throw YourMacError("Could not encode the screenshot.") }
        return ("data:image/jpeg;base64," + jpeg.base64EncodedString(), geo)
    }

    func frontInfo() -> [String: Any] {
        var info: [String: Any] = [:]
        if let app = YourMacApps.front {
            info["app"] = app.localizedName ?? ""
            if YourMacPermissions.accessibility,
               let window = AXItem(element: AXUIElementCreateApplication(app.processIdentifier)).node(kAXFocusedWindowAttribute) {
                let title = window.string(kAXTitleAttribute) ?? ""
                if !title.isEmpty { info["window"] = String(title.prefix(120)) }
            }
        }
        return info
    }

    // MARK: Finding

    /// Controls in the front window (or a named app's), with ids the agent can act on.
    func find(query: String, app: String) throws -> [String: Any] {
        guard YourMacPermissions.accessibility else { throw YourMacError("Kanto on this Mac does not have Accessibility permission yet. The owner allows it in Kanto: Settings → Your Mac.") }
        let target: NSRunningApplication?
        if app.isEmpty { target = YourMacApps.front } else { target = YourMacApps.running(app) }
        guard let running = target else { throw YourMacError(app.isEmpty ? "No app is in front." : "\(app) is not open. Open it with your_mac_act open_app first.") }
        let root = AXItem(element: AXUIElementCreateApplication(running.processIdentifier))
        var roots: [AXItem] = []
        if let w = root.node(kAXFocusedWindowAttribute) { roots.append(w) }
        for w in (root.attr(kAXWindowsAttribute) as? [AXUIElement] ?? []).map(AXItem.init) where !roots.contains(where: { CFEqual($0.element, w.element) }) { roots.append(w) }
        if let menu = root.node(kAXMenuBarAttribute), !query.isEmpty { roots.append(menu) }
        let geo = YourMacDisplay.main
        let words = query.lowercased().split(whereSeparator: { $0.isWhitespace }).map(String.init)
        elements = [:]; nextElement = 1
        var found: [[String: Any]] = []
        var texts = 0
        var stack = Array(roots.reversed())
        var seen = 0
        while let n = stack.popLast(), seen < 4000, found.count < 80 {
            seen += 1
            let role = n.role
            if AXItem.listedRoles.contains(role), let f = n.frame, f.width > 1, f.height > 1, geo.bounds.intersects(f) {
                let name = n.name
                let hay = (name + " " + role.dropFirst(2)).lowercased()
                let matches = words.isEmpty ? true : words.allSatisfy { hay.contains($0) }
                let worthListing = role != "AXStaticText" && role != "AXImage" && role != "AXRow" && role != "AXCell" || !name.isEmpty
                if matches && worthListing && (role != "AXStaticText" || texts < 40) {
                    if role == "AXStaticText" { texts += 1 }
                    let id = "e\(nextElement)"; nextElement += 1
                    elements[id] = n.element
                    let r = geo.toImage(f)
                    var item: [String: Any] = ["id": id, "role": String(role.dropFirst(2)).lowercased(), "name": String(name.prefix(100)),
                                               "x": Int(r.midX.rounded()), "y": Int(r.midY.rounded()), "w": Int(r.width.rounded()), "h": Int(r.height.rounded())]
                    if n.isSecure { item["password_field"] = true }
                    if (n.attr(kAXEnabledAttribute) as? Bool) == false { item["disabled"] = true }
                    found.append(item)
                }
            }
            if role != "AXMenu" || !words.isEmpty { stack.append(contentsOf: n.children.reversed()) }
        }
        return ["app": running.localizedName ?? "", "elements": found, "truncated": found.count >= 80,
                "note": found.isEmpty ? (words.isEmpty ? "This app shows no accessible controls; use the screenshot and coordinates." : "Nothing matched. Try other words, or leave query out to list everything.") : "x and y are each element's centre in screenshot pixels."]
    }

    func element(_ id: String) throws -> AXItem {
        guard let e = elements[id] else { throw YourMacError("Element \(id) is gone. Call your_mac_find again: ids last until the next find.") }
        return AXItem(element: e)
    }

    /// Where an action lands and what it is, for the owner's approval rules and the companion.
    func targetPoint(_ a: [String: Value]) -> CGPoint? {
        if let id = a["element_id"]?.text, let e = elements[id], let f = AXItem(element: e).frame { return CGPoint(x: f.midX, y: f.midY) }
        if let x = a["x"]?.double, let y = a["y"]?.double { return YourMacDisplay.main.toScreen(x, y) }
        return nil
    }

    func describe(_ a: [String: Value]) -> [String: Any] {
        let action = a["action"]?.text ?? ""
        var item: AXItem?
        if let id = a["element_id"]?.text, let e = elements[id] { item = AXItem(element: e) }
        else if ["type", "key"].contains(action) { item = AXItem.focused }
        else if let p = targetPoint(a), YourMacPermissions.accessibility { item = AXItem.at(p)?.pressTarget }
        var out: [String: Any] = ["app": item.map { $0.appName } ?? (YourMacApps.front?.localizedName ?? "")]
        if let item {
            out["role"] = String(item.role.dropFirst(2)).lowercased()
            out["name"] = String(item.name.prefix(100))
            out["secure"] = item.isSecure
            if action == "type" { out["field"] = String(item.name.prefix(80)) }
        }
        return out
    }

    // MARK: Acting

    func act(_ a: [String: Value], drive: Bool) async throws -> [String: Any] {
        let action = a["action"]?.text ?? ""
        let targetApp = YourMacApps.front
        if let name = targetApp?.localizedName?.lowercased(), YourMacApps.vaultApps.contains(where: { name.contains($0) }), action == "type" {
            throw YourMacError("Agents do not type into password managers on the owner's Mac.")
        }
        switch action {
        case "click", "double_click", "right_click":
            return try click(a, action: action, drive: drive)
        case "type":
            return try type(a["text"]?.text ?? "", elementId: a["element_id"]?.text, drive: drive)
        case "key":
            let k = a["key"]?.text ?? ""
            let combo = try KeyCombo.parse(k)
            try post(combo, drive: drive)
            return ["pressed": k]
        case "scroll":
            guard let dir = a["direction"]?.text else { throw YourMacError("scroll needs direction.") }
            let point = targetPoint(a) ?? CGPoint(x: YourMacDisplay.main.bounds.midX, y: YourMacDisplay.main.bounds.midY)
            scroll(at: point, direction: dir, amount: Int(a["amount"]?.double ?? 3), drive: drive)
            return ["scrolled": dir]
        case "drag":
            guard drive else { throw YourMacError("Dragging moves the owner's pointer, so it needs Drive mode (Kanto on that Mac: Settings → Your Mac).") }
            guard let x = a["x"]?.double, let y = a["y"]?.double, let tx = a["to_x"]?.double, let ty = a["to_y"]?.double else { throw YourMacError("drag needs x, y, to_x and to_y.") }
            let geo = YourMacDisplay.main
            drag(from: geo.toScreen(x, y), to: geo.toScreen(tx, ty))
            return ["dragged": true]
        case "open_app":
            let name = a["app"]?.text ?? ""
            if let running = YourMacApps.running(name) {
                running.activate()
                return ["opened": running.localizedName ?? name]
            }
            guard let url = YourMacApps.appURL(name) else { throw YourMacError("No app called \(name) on this Mac.") }
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            _ = try await NSWorkspace.shared.openApplication(at: url, configuration: config)
            return ["opened": url.deletingPathExtension().lastPathComponent]
        case "open_url":
            guard let raw = a["url"]?.text, let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
                throw YourMacError("Only http and https addresses can be opened.")
            }
            NSWorkspace.shared.open(url)
            return ["opened": raw]
        default:
            throw YourMacError("Unknown action \(action).")
        }
    }

    private func click(_ a: [String: Value], action: String, drive: Bool) throws -> [String: Any] {
        var item: AXItem?
        if let id = a["element_id"]?.text { item = try element(id) }
        guard let point = targetPoint(a) else { throw YourMacError("\(action) needs element_id, or x and y.") }
        if item == nil, YourMacPermissions.accessibility { item = AXItem.at(point) }
        let target = item?.pressTarget
        if !drive, let target {
            // Background: press it through Accessibility, so the owner's pointer never moves.
            if action == "click", target.isPressable, target.perform(kAXPressAction) {
                return ["clicked": target.name.isEmpty ? "element" : target.name, "via": "accessibility"]
            }
            if action == "right_click", target.perform(kAXShowMenuAction) {
                return ["opened_menu": target.name, "via": "accessibility"]
            }
            if action == "click", target.isText, target.set(kAXFocusedAttribute, kCFBooleanTrue) {
                return ["focused": target.name.isEmpty ? "field" : target.name, "via": "accessibility"]
            }
        }
        let pid = target?.pid ?? YourMacApps.front?.processIdentifier
        let button: CGMouseButton = action == "right_click" ? .right : .left
        mouseClick(at: point, button: button, count: action == "double_click" ? 2 : 1, pid: drive ? nil : pid)
        return ["clicked": target?.name ?? "point", "via": drive ? "mouse" : "event to app"]
    }

    private func type(_ text: String, elementId: String?, drive: Bool) throws -> [String: Any] {
        guard !text.isEmpty else { throw YourMacError("type needs text.") }
        var field: AXItem?
        if let elementId {
            let e = try element(elementId)
            guard !e.isSecure else { throw YourMacError("That is a password field. Agents never type passwords on the owner's Mac; ask the owner to type it.") }
            _ = e.set(kAXFocusedAttribute, kCFBooleanTrue)
            field = e
        } else {
            field = AXItem.focused
        }
        if let f = field, f.isSecure { throw YourMacError("A password field has focus. Agents never type passwords on the owner's Mac; ask the owner to type it.") }
        if !drive, let f = field, f.isText, f.settable(kAXSelectedTextAttribute), f.set(kAXSelectedTextAttribute, text as CFString) {
            return ["typed_characters": text.count, "via": "accessibility"]
        }
        let pid = drive ? nil : (field?.pid ?? YourMacApps.front?.processIdentifier)
        typeEvents(text, pid: pid)
        return ["typed_characters": text.count, "via": drive ? "keyboard" : "keys to app"]
    }

    // MARK: Posting events

    private func source() -> CGEventSource? { CGEventSource(stateID: .hidSystemState) }
    private func send(_ e: CGEvent?, pid: pid_t?) {
        guard let e else { return }
        e.setIntegerValueField(.eventSourceUserData, value: Self.eventMarker)
        if let pid { e.postToPid(pid) } else { e.post(tap: .cghidEventTap) }
    }

    private func mouseClick(at p: CGPoint, button: CGMouseButton, count: Int, pid: pid_t?) {
        let src = source()
        let (down, up): (CGEventType, CGEventType) = button == .right ? (.rightMouseDown, .rightMouseUp) : (.leftMouseDown, .leftMouseUp)
        if pid == nil { send(CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: button), pid: nil); usleep(30_000) }
        for i in 1...max(1, count) {
            let d = CGEvent(mouseEventSource: src, mouseType: down, mouseCursorPosition: p, mouseButton: button)
            d?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
            send(d, pid: pid)
            usleep(25_000)
            let u = CGEvent(mouseEventSource: src, mouseType: up, mouseCursorPosition: p, mouseButton: button)
            u?.setIntegerValueField(.mouseEventClickState, value: Int64(i))
            send(u, pid: pid)
            if i < count { usleep(60_000) }
        }
    }

    private func drag(from a: CGPoint, to b: CGPoint) {
        let src = source()
        send(CGEvent(mouseEventSource: src, mouseType: .mouseMoved, mouseCursorPosition: a, mouseButton: .left), pid: nil)
        usleep(40_000)
        send(CGEvent(mouseEventSource: src, mouseType: .leftMouseDown, mouseCursorPosition: a, mouseButton: .left), pid: nil)
        for step in 1...12 {
            let t = CGFloat(step) / 12
            let p = CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t)
            send(CGEvent(mouseEventSource: src, mouseType: .leftMouseDragged, mouseCursorPosition: p, mouseButton: .left), pid: nil)
            usleep(16_000)
        }
        send(CGEvent(mouseEventSource: src, mouseType: .leftMouseUp, mouseCursorPosition: b, mouseButton: .left), pid: nil)
    }

    private func scroll(at p: CGPoint, direction: String, amount: Int, drive: Bool) {
        let n = Int32(max(1, min(20, amount)))
        let (dy, dx): (Int32, Int32) = switch direction { case "up": (n, 0); case "down": (-n, 0); case "left": (0, n); default: (0, -n) }
        if drive { send(CGEvent(mouseEventSource: source(), mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left), pid: nil) }
        let e = CGEvent(scrollWheelEvent2Source: source(), units: .line, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)
        e?.location = p
        let pid = drive ? nil : (AXItem.at(p)?.pid ?? YourMacApps.front?.processIdentifier)
        send(e, pid: pid)
    }

    private func typeEvents(_ text: String, pid: pid_t?) {
        let src = source()
        for line in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if line.offset > 0 { try? post(KeyCombo(code: CGKeyCode(kVK_Return), flags: []), drive: pid == nil, pid: pid) }
            let chars = Array(String(line.element).utf16)
            var i = 0
            while i < chars.count {
                let chunk = Array(chars[i..<min(i + 16, chars.count)])
                let d = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: true)
                chunk.withUnsafeBufferPointer { d?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                send(d, pid: pid)
                let u = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: false)
                chunk.withUnsafeBufferPointer { u?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                send(u, pid: pid)
                usleep(12_000)
                i += 16
            }
        }
    }

    func post(_ combo: KeyCombo, drive: Bool, pid explicit: pid_t? = nil) throws {
        let pid: pid_t? = drive ? nil : (explicit ?? AXItem.focused?.pid ?? YourMacApps.front?.processIdentifier)
        let src = source()
        let d = CGEvent(keyboardEventSource: src, virtualKey: combo.code, keyDown: true)
        d?.flags = combo.flags
        send(d, pid: pid)
        usleep(20_000)
        let u = CGEvent(keyboardEventSource: src, virtualKey: combo.code, keyDown: false)
        u?.flags = combo.flags
        send(u, pid: pid)
    }
}

/// "cmd+shift+t", "enter", "esc", "down" … as a key code and modifier flags (US layout key positions).
struct KeyCombo: Equatable {
    let code: CGKeyCode
    let flags: CGEventFlags

    static let names: [String: Int] = [
        "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "spacebar": kVK_Space,
        "delete": kVK_Delete, "backspace": kVK_Delete, "forwarddelete": kVK_ForwardDelete, "del": kVK_ForwardDelete,
        "escape": kVK_Escape, "esc": kVK_Escape, "left": kVK_LeftArrow, "right": kVK_RightArrow, "up": kVK_UpArrow, "down": kVK_DownArrow,
        "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8,
        "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
        "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
        "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
        "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
        "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6,
        "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "-": kVK_ANSI_Minus, "minus": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "equal": kVK_ANSI_Equal, "plus": kVK_ANSI_Equal,
        "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote,
        ",": kVK_ANSI_Comma, "comma": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "period": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "slash": kVK_ANSI_Slash,
        "\\": kVK_ANSI_Backslash, "`": kVK_ANSI_Grave,
    ]

    static func parse(_ raw: String) throws -> KeyCombo {
        let parts = raw.lowercased().replacingOccurrences(of: " ", with: "").split(separator: "+").map(String.init)
        guard let last = parts.last, !last.isEmpty else { throw YourMacError("No key given.") }
        var flags: CGEventFlags = []
        for m in parts.dropLast() {
            switch m {
            case "cmd", "command", "⌘", "meta", "super": flags.insert(.maskCommand)
            case "ctrl", "control", "⌃": flags.insert(.maskControl)
            case "alt", "opt", "option", "⌥": flags.insert(.maskAlternate)
            case "shift", "⇧": flags.insert(.maskShift)
            case "fn": flags.insert(.maskSecondaryFn)
            default: throw YourMacError("Unknown modifier \"\(m)\" in \(raw). Use cmd, ctrl, option, shift or fn.")
            }
        }
        guard let code = names[last] else { throw YourMacError("Unknown key \"\(last)\" in \(raw).") }
        return KeyCombo(code: CGKeyCode(code), flags: flags)
    }
}

extension Value {
    var text: String? { if case .string(let s) = self, !s.isEmpty { return s }; return nil }
    var double: Double? { if case .number(let n) = self { return n }; return nil }
    var flag: Bool { if case .bool(let b) = self { return b }; return false }
}
