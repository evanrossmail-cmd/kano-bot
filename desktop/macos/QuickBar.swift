import AppKit
import Carbon
import QuartzCore
import SwiftUI

private final class QuickBarPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private struct ProactiveReadyDTO: Decodable {
    let total: Int
    let headline: String
    let primaryChatId: String?
}

struct AutoContextAttachment: Equatable {
    let kind: String
    let label: String
    let payload: String
}

private struct QuickBarHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        let next = nextValue()
        if next > 0 { value = next }
    }
}

@MainActor
final class KantoQuickBar: NSObject, ObservableObject, NSWindowDelegate {
    static let shared = KantoQuickBar()

    private weak var model: Model?
    private var panel: QuickBarPanel?
    private var statusItem: NSStatusItem?
    private var statusDotLayer: CALayer?
    private var hotKeyRef: EventHotKeyRef?
    private var eventHandlerRef: EventHandlerRef?
    private var started = false
    private var previousApp: NSRunningApplication?
    private var readyRefreshTask: Task<Void, Never>?
    private var autoContextTask: Task<Void, Never>?
    private var wakeObserver: NSObjectProtocol?
    private var unlockObserver: NSObjectProtocol?
    private var suppressAutoHide = false
    private var lastContentHeight: CGFloat = 284

    var showGeneration: Int = 0
    var previousAppName: String? { previousApp?.localizedName }

    @Published var isVisible = false
    @Published var pendingPrefill: String = ""
    @Published var readyCount: Int = 0
    @Published var readyHeadline: String = ""
    @Published var readyPrimaryChatId: String?
    @Published var autoContext: AutoContextAttachment?

    private static let sensitiveApps: Set<String> = [
        "1password", "1password 7", "1password 8", "keychain access", "passwords",
        "bitwarden", "lastpass", "dashlane", "keepassxc", "enpass", "nordpass",
        "system settings", "system preferences", "kano bot", "kanto bot",
    ]
    nonisolated private static let sensitiveUrlTokens = [
        "login", "signin", "sign-in", "auth", "oauth", "password", "vault",
        "bank", "chase.com", "wellsfargo", "bankofamerica", "citi.com", "paypal",
        "stripe.com", "checkout", "billing", "creditcard", "1password", "bitwarden",
    ]

    func configure(model: Model) {
        self.model = model
        guard !started else { return }
        started = true
        installMenuBarItem()
        registerGlobalHotKey()
        registerSystemPresenceObservers()
    }

    private func installMenuBarItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            button.target = self
            button.action = #selector(statusItemClicked)
            button.wantsLayer = true
            let dot = CALayer()
            dot.backgroundColor = NSColor(calibratedRed: 0.851, green: 0.608, blue: 0.149, alpha: 1.0).cgColor
            dot.isHidden = true
            button.layer?.addSublayer(dot)
            statusDotLayer = dot
        }
        statusItem = item
        updateStatusIcon()
    }

    /// Crisp 18x18 template pixel Kanto mark; overlays a dedicated 5x5 square amber CALayer ONLY when proactive items are ready.
    private func updateStatusIcon() {
        guard let button = statusItem?.button else { return }
        let hasReady = readyCount > 0
        let image = NSImage(size: NSSize(width: 18, height: 18), flipped: true) { _ in
            NSColor.labelColor.setFill()
            // Crisp pixel-grid "K" mark (2px pixel blocks centered in 18x18)
            let blocks: [(CGFloat, CGFloat, CGFloat, CGFloat)] = [
                (3, 3, 2, 12),   // vertical spine
                (5, 8, 2, 2),    // center join
                (7, 6, 2, 2),    // upper arm
                (9, 4, 2, 2),
                (11, 3, 2, 2),
                (7, 10, 2, 2),   // lower arm
                (9, 12, 2, 2),
            ]
            for (x, y, w, h) in blocks {
                NSRect(x: x, y: y, width: w, height: h).fill()
            }
            if !hasReady {
                // Complete the bottom-right pixel of the K when idle
                NSRect(x: 11, y: 13, width: 2, height: 2).fill()
            }
            return true
        }
        image.isTemplate = true
        button.image = image
        if let dot = statusDotLayer {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            dot.isHidden = !hasReady
            let b = button.bounds
            if b.width > 0 && b.height > 0 {
                let originX = floor((b.width - 18) / 2) + 12
                let originY = button.isFlipped
                    ? floor((b.height - 18) / 2) + 12
                    : floor((b.height - 18) / 2) + 1
                dot.frame = CGRect(x: originX, y: originY, width: 5, height: 5)
            } else {
                dot.frame = CGRect(x: 14, y: 14, width: 5, height: 5)
            }
            CATransaction.commit()
        }
        button.toolTip = hasReady
            ? "Kanto Bot · \(readyCount) ready (\(readyHeadline)) · ⌘⇧Space"
            : "Kanto Bot Quick-Bar (⌘⇧Space)"
    }

    func resetReadyStatus() {
        readyRefreshTask?.cancel()
        readyRefreshTask = nil
        readyCount = 0
        readyHeadline = ""
        readyPrimaryChatId = nil
        updateStatusIcon()
    }

    func refreshReadyStatus() {
        guard let model, model.workspace != nil else {
            resetReadyStatus()
            return
        }
        readyRefreshTask?.cancel()
        readyRefreshTask = Task { [weak self] in
            guard let self, let model = self.model, model.workspace != nil else { return }
            do {
                let dto: ProactiveReadyDTO = try await model.request("proactive/ready")
                guard !Task.isCancelled else { return }
                self.readyCount = dto.total
                self.readyHeadline = dto.headline
                self.readyPrimaryChatId = dto.primaryChatId
                self.updateStatusIcon()
            } catch {
                // Silent when signed out or offline
            }
        }
    }

    private func registerSystemPresenceObservers() {
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.notifyServerPresence("wake")
            }
        }
        unlockObserver = DistributedNotificationCenter.default().addObserver(
            forName: Notification.Name("com.apple.screenIsUnlocked"),
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor in
                self?.notifyServerPresence("unlock")
            }
        }
    }

    private func notifyServerPresence(_ reason: String) {
        guard let model, model.workspace != nil else { return }
        Task {
            guard self.model?.workspace != nil else { return }
            let _: Receipt? = try? await model.request("proactive/presence", ["reason": reason])
            refreshReadyStatus()
        }
    }

    @objc private func statusItemClicked() {
        toggle()
    }

    private func registerGlobalHotKey() {
        var eventSpec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let handler: EventHandlerUPP = { _, event, _ in
            // Other Kanto hotkeys (push to talk) share this event target; only answer our own.
            var id = EventHotKeyID()
            if let event {
                GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
                if id.signature != 0x4B414E4F { return OSStatus(eventNotHandledErr) }
            }
            Task { @MainActor in
                KantoQuickBar.shared.toggle()
            }
            return noErr
        }
        InstallEventHandler(GetApplicationEventTarget(), handler, 1, &eventSpec, nil, &eventHandlerRef)

        let hotKeyID = EventHotKeyID(signature: 0x4B414E4F, id: 1) // 'KANO'
        RegisterEventHotKey(
            UInt32(kVK_Space),
            UInt32(cmdKey | shiftKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    func toggle() {
        if let panel, panel.isVisible {
            hide()
        } else {
            show()
        }
    }

    func updatePanelHeight(_ contentHeight: CGFloat) {
        guard contentHeight > 40 else { return }
        lastContentHeight = contentHeight
        guard let panel else { return }
        let screenMax = (panel.screen ?? NSScreen.main ?? NSScreen.screens.first)?.visibleFrame.height ?? 900
        let clamped = min(max(ceil(contentHeight), 200), floor(screenMax * 0.8))
        let oldFrame = panel.frame
        if abs(oldFrame.height - clamped) < 1 { return }
        let newY = oldFrame.maxY - clamped
        panel.setFrame(NSRect(x: oldFrame.origin.x, y: newY, width: oldFrame.width, height: clamped), display: true)
    }

    func windowDidResignKey(_ notification: Notification) {
        guard !suppressAutoHide, isVisible else { return }
        hide()
    }

    func show(prefill: String? = nil) {
        guard let model else { return }
        showGeneration &+= 1
        if let front = NSWorkspace.shared.frontmostApplication, front.bundleIdentifier != Bundle.main.bundleIdentifier {
            previousApp = front
        }
        if let prefill, !prefill.isEmpty {
            pendingPrefill = prefill
        }
        if panel == nil {
            let p = QuickBarPanel(
                contentRect: NSRect(x: 0, y: 0, width: 620, height: 284),
                styleMask: [.nonactivatingPanel, .borderless],
                backing: .buffered,
                defer: false
            )
            p.level = .floating
            p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            p.hidesOnDeactivate = false
            p.delegate = self
            p.isOpaque = true
            p.backgroundColor = NSColor.windowBackgroundColor
            p.hasShadow = true
            p.isMovableByWindowBackground = true

            let host = NSHostingView(rootView: QuickBarView(
                quickBar: self,
                close: { [weak self] in self?.hide() },
                openMainWindow: { [weak self] chatId in
                    self?.hide()
                    NSApp.activate(ignoringOtherApps: true)
                    if let chatId { model.destination = chatId }
                    if let main = NSApp.windows.first(where: { !($0 is QuickBarPanel) && $0.canBecomeMain }) {
                        main.makeKeyAndOrderFront(nil)
                    }
                },
                captureScreenshot: { [weak self] in
                    await self?.captureScreenSilently()
                },
                captureSelection: { [weak self] in
                    await self?.captureSelectionFromPreviousApp()
                }
            ).environmentObject(model))
            p.contentView = host
            panel = p
        }

        if let panel {
            if let screen = NSScreen.main ?? NSScreen.screens.first {
                let frame = screen.visibleFrame
                let w: CGFloat = 620
                let fallbackH: CGFloat = readyCount > 0 ? 316 : 284
                let h = min(max(ceil(lastContentHeight > 0 ? lastContentHeight : fallbackH), 200), floor(frame.height * 0.8))
                let x = frame.midX - w / 2
                let y = frame.maxY - h - 120
                panel.setFrame(NSRect(x: x, y: y, width: w, height: h), display: true)
            }
            NSApp.activate(ignoringOtherApps: true)
            panel.makeKeyAndOrderFront(nil)
            isVisible = true
        }

        if model.workspace != nil {
            refreshReadyStatus()
        }
        detectAutoContext()
    }

    func hide() {
        autoContextTask?.cancel()
        panel?.orderOut(nil)
        isVisible = false
    }

    /// Quietly captures active browser tab (title + URL) or Finder selected file from `previousApp`,
    /// strictly skipping password managers, system settings, and banking/login URLs.
    private func detectAutoContext() {
        autoContextTask?.cancel()
        autoContext = nil
        guard let target = previousApp, !target.isTerminated else { return }
        let appName = (target.localizedName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !appName.isEmpty, !Self.sensitiveApps.contains(appName.lowercased()) else { return }

        let supportedBrowsers = ["Safari", "Google Chrome", "Arc", "Brave Browser"]
        guard supportedBrowsers.contains(appName) || appName == "Finder" else { return }

        autoContextTask = Task { [weak self] in
            let detected: AutoContextAttachment? = await Task.detached(priority: .userInitiated) {
                let script: String
                if appName == "Safari" {
                    script = """
                    tell application "Safari"
                        if (count of windows) > 0 then
                            return (URL of current tab of front window) & " || " & (name of current tab of front window)
                        end if
                    end tell
                    return ""
                    """
                } else if appName == "Google Chrome" || appName == "Arc" || appName == "Brave Browser" {
                    script = """
                    tell application "\(appName)"
                        if (count of windows) > 0 then
                            return (URL of active tab of front window) & " || " & (title of active tab of front window)
                        end if
                    end tell
                    return ""
                    """
                } else {
                    script = """
                    tell application "Finder"
                        set sel to selection
                        if (count of sel) > 0 then
                            set f to item 1 of sel as alias
                            return (POSIX path of f) & " || " & (name of (info for f))
                        end if
                    end tell
                    return ""
                    """
                }

                let proc = Process()
                let pipe = Pipe()
                proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
                proc.arguments = ["-e", script]
                proc.standardOutput = pipe
                proc.standardError = Pipe()
                do {
                    try proc.run()
                    // Read first: a long address fills the pipe, and the script would never exit.
                    let data = pipe.fileHandleForReading.readDataToEndOfFile()
                    proc.waitUntilExit()
                    let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    guard !raw.isEmpty else { return nil }
                    let parts = raw.components(separatedBy: " || ")
                    let primary = parts.first?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    let title = (parts.count > 1 ? parts[1] : primary).trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !primary.isEmpty else { return nil }

                    if appName == "Finder" {
                        let shortTitle = title.count > 38 ? String(title.prefix(38)) + "…" : title
                        return AutoContextAttachment(
                            kind: "auto_finder",
                            label: "Finder: \(shortTitle)",
                            payload: "Active Finder selection: \(title)\nPath: \(primary)"
                        )
                    } else {
                        let lower = (primary + " " + title).lowercased()
                        if Self.sensitiveUrlTokens.contains(where: { lower.contains($0) }) {
                            return nil
                        }
                        let shortTitle = title.count > 38 ? String(title.prefix(38)) + "…" : title
                        return AutoContextAttachment(
                            kind: "auto_browser",
                            label: "\(appName): \(shortTitle)",
                            payload: "Active \(appName) tab: \(title)\nURL: \(primary)"
                        )
                    }
                } catch {
                    return nil
                }
            }.value

            guard !Task.isCancelled else { return }
            self?.autoContext = detected
        }
    }

    private func captureSelectionFromPreviousApp() async -> (app: String, text: String)? {
        guard let target = previousApp, !target.isTerminated else { return nil }
        let appName = target.localizedName ?? "App"

        // 1. Try Accessibility AXSelectedText directly (no clipboard touch needed)
        let pid = target.processIdentifier
        let appElem = AXUIElementCreateApplication(pid)
        var focusedRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElem, kAXFocusedUIElementAttribute as CFString, &focusedRef) == .success,
           let focused = focusedRef {
            var selRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(focused as! AXUIElement, kAXSelectedTextAttribute as CFString, &selRef) == .success,
               let text = selRef as? String {
                let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    return (appName, String(trimmed.prefix(6000)))
                }
            }
        }

        // 2. Safe fallback: temporarily activate previous app, send Cmd+C, read & restore clipboard
        let pb = NSPasteboard.general
        // Everything on it: a copied picture or file must still be there afterwards.
        let prior: [NSPasteboardItem] = (pb.pasteboardItems ?? []).map { item in
            let copy = NSPasteboardItem()
            for type in item.types { if let data = item.data(forType: type) { copy.setData(data, forType: type) } }
            return copy
        }
        let priorCount = pb.changeCount
        suppressAutoHide = true
        defer { suppressAutoHide = false }
        panel?.orderOut(nil)
        target.activate()
        try? await Task.sleep(for: .milliseconds(120))

        await Task.detached(priority: .userInitiated) {
            let script = """
            tell application "System Events"
                keystroke "c" using command down
            end tell
            """
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            proc.arguments = ["-e", script]
            proc.standardOutput = Pipe()
            proc.standardError = Pipe()
            do { try proc.run() } catch { return }
            proc.waitUntilExit()
        }.value

        try? await Task.sleep(for: .milliseconds(140))
        let newCount = pb.changeCount
        let grabbed = newCount != priorCount ? pb.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        if newCount != priorCount, !prior.isEmpty {
            pb.clearContents()
            pb.writeObjects(prior)
        }
        if isVisible {
            NSApp.activate(ignoringOtherApps: true)
            panel?.makeKeyAndOrderFront(nil)
        }
        if let grabbed, !grabbed.isEmpty {
            return (appName, String(grabbed.prefix(6000)))
        }
        return nil
    }

    private func captureScreenSilently() async -> URL? {
        suppressAutoHide = true
        defer { suppressAutoHide = false }
        panel?.orderOut(nil)
        try? await Task.sleep(for: .milliseconds(180))
        let out = FileManager.default.temporaryDirectory.appendingPathComponent("kano-quick-\(UUID().uuidString).png")
        let ok: Bool = await Task.detached(priority: .userInitiated) {
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            proc.arguments = ["-x", out.path]
            do {
                try proc.run()
                proc.waitUntilExit()
                return proc.terminationStatus == 0 && FileManager.default.fileExists(atPath: out.path)
            } catch {
                return false
            }
        }.value
        if isVisible {
            NSApp.activate(ignoringOtherApps: true)
            panel?.makeKeyAndOrderFront(nil)
        }
        return ok ? out : nil
    }
}

private struct QuickContextItem: Identifiable {
    let id = UUID()
    let kind: String
    let label: String
    let payload: String
    var isAuto: Bool = false
}

private struct QuickBarView: View {
    @EnvironmentObject private var model: Model
    @ObservedObject var quickBar: KantoQuickBar
    let close: () -> Void
    let openMainWindow: (String?) -> Void
    let captureScreenshot: () async -> URL?
    let captureSelection: () async -> (app: String, text: String)?

    @State private var selectedAgentId = ""
    @State private var prompt = ""
    @State private var contextItems: [QuickContextItem] = []
    @State private var screenshotURL: URL?
    @State private var openAfterSend = true
    @State private var busy = false
    @State private var statusMessage = ""
    @FocusState private var inputFocused: Bool

    private static let amberAccent = Color(hex24: 0xD99B26)

    private var agents: [Agent] { model.workspace?.agents ?? [] }
    private var activeAgent: Agent? {
        agents.first(where: { $0.id == selectedAgentId })
            ?? agents.first(where: { $0.isMain })
            ?? agents.first
    }

    private func addClipboard() {
        let clip = NSPasteboard.general.string(forType: .string)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !clip.isEmpty else {
            statusMessage = "Clipboard is empty."
            return
        }
        let preview = clip.count > 44 ? String(clip.prefix(44)) + "…" : clip
        contextItems.append(QuickContextItem(kind: "clipboard", label: "Clipboard: " + preview, payload: "Clipboard:\n```\n\(clip)\n```"))
        statusMessage = ""
    }

    private func addSelection() {
        Task {
            if let sel = await captureSelection() {
                let preview = sel.text.count > 40 ? String(sel.text.prefix(40)) + "…" : sel.text
                contextItems.append(QuickContextItem(
                    kind: "selection",
                    label: "\(sel.app): " + preview,
                    payload: "Selected text from \(sel.app):\n```\n\(sel.text)\n```"
                ))
                statusMessage = ""
            } else {
                statusMessage = "No selected text found in the previous app (check Accessibility permission)."
            }
        }
    }

    private func addActiveBrowserURL() {
        let supported: [(name: String, bundleId: String)] = [
            ("Safari", "com.apple.Safari"),
            ("Google Chrome", "com.google.Chrome"),
            ("Arc", "company.thebrowser.Browser"),
            ("Brave Browser", "com.brave.Browser"),
        ]
        let running = NSWorkspace.shared.runningApplications
        let runningNames = Set(running.compactMap(\.localizedName))
        let runningBundleIds = Set(running.compactMap(\.bundleIdentifier))
        let runningBrowsers = supported.filter { runningNames.contains($0.name) || runningBundleIds.contains($0.bundleId) }.map(\.name)

        var ordered: [String] = []
        if let prev = quickBar.previousAppName, runningBrowsers.contains(prev) {
            ordered.append(prev)
        }
        for name in runningBrowsers where !ordered.contains(name) {
            ordered.append(name)
        }

        guard !ordered.isEmpty else {
            statusMessage = "No open browser tab found."
            return
        }

        Task {
            let result: String? = await Task.detached(priority: .userInitiated) {
                for browser in ordered {
                    let script: String
                    switch browser {
                    case "Safari":
                        script = """
                        tell application "Safari"
                            if (count of windows) > 0 then
                                set u to URL of current tab of front window
                                set t to name of current tab of front window
                                set bodyTxt to ""
                                try
                                    set bodyTxt to do JavaScript "(document.body ? document.body.innerText : '').slice(0, 3500)" in current tab of front window
                                end try
                                return u & " || " & t & " || " & bodyTxt
                            end if
                        end tell
                        return ""
                        """
                    case "Google Chrome":
                        script = """
                        tell application "Google Chrome"
                            if (count of windows) > 0 then
                                set u to URL of active tab of front window
                                set t to title of active tab of front window
                                set bodyTxt to ""
                                try
                                    set bodyTxt to execute active tab of front window javascript "(document.body ? document.body.innerText : '').slice(0, 3500)"
                                end try
                                return u & " || " & t & " || " & bodyTxt
                            end if
                        end tell
                        return ""
                        """
                    case "Arc":
                        script = """
                        tell application "Arc"
                            if (count of windows) > 0 then
                                set u to URL of active tab of front window
                                set t to title of active tab of front window
                                set bodyTxt to ""
                                try
                                    set bodyTxt to execute active tab of front window javascript "(document.body ? document.body.innerText : '').slice(0, 3500)"
                                end try
                                return u & " || " & t & " || " & bodyTxt
                            end if
                        end tell
                        return ""
                        """
                    case "Brave Browser":
                        script = """
                        tell application "Brave Browser"
                            if (count of windows) > 0 then
                                set u to URL of active tab of front window
                                set t to title of active tab of front window
                                set bodyTxt to ""
                                try
                                    set bodyTxt to execute active tab of front window javascript "(document.body ? document.body.innerText : '').slice(0, 3500)"
                                end try
                                return u & " || " & t & " || " & bodyTxt
                            end if
                        end tell
                        return ""
                        """
                    default:
                        continue
                    }

                    let proc = Process()
                    let pipe = Pipe()
                    proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
                    proc.arguments = ["-e", script]
                    proc.standardOutput = pipe
                    proc.standardError = Pipe()
                    do {
                        try proc.run()
                        let data = pipe.fileHandleForReading.readDataToEndOfFile()
                        proc.waitUntilExit()
                        guard proc.terminationStatus == 0 else { continue }
                        let text = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        if !text.isEmpty { return text }
                    } catch {
                        continue
                    }
                }
                return nil
            }.value

            if let result, !result.isEmpty {
                let parts = result.components(separatedBy: " || ")
                let url = parts.first ?? result
                let title = parts.count > 1 ? parts[1] : url
                let pageText = parts.count > 2
                    ? parts.dropFirst(2).joined(separator: " || ").trimmingCharacters(in: .whitespacesAndNewlines)
                    : ""
                let payload = pageText.isEmpty
                    ? "Active browser page: \(title)\nURL: \(url)"
                    : "Active browser page: \(title)\nURL: \(url)\n\nVisible page excerpt:\n```\n\(pageText.prefix(3500))\n```"
                contextItems.removeAll { $0.isAuto && $0.kind == "auto_browser" }
                contextItems.append(QuickContextItem(
                    kind: "url",
                    label: "Page: " + (title.count > 40 ? String(title.prefix(40)) + "…" : title),
                    payload: payload
                ))
                statusMessage = ""
            } else {
                statusMessage = "No open browser tab found."
            }
        }
    }

    private func clearScreenshot() {
        if let old = screenshotURL {
            try? FileManager.default.removeItem(at: old)
            screenshotURL = nil
        }
    }

    private func addScreenshot() {
        Task {
            if let url = await captureScreenshot() {
                clearScreenshot()
                screenshotURL = url
                statusMessage = ""
            } else {
                statusMessage = "Could not capture screen (check Screen Recording permission)."
            }
        }
    }

    private func send() {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, (!trimmed.isEmpty || !contextItems.isEmpty || screenshotURL != nil) else { return }
        guard let agent = activeAgent,
              let mainChat = model.workspace?.chats[agent.id]?.first(where: { $0.kind == "main" }) else {
            statusMessage = "Sign in to Kanto Bot first."
            return
        }

        let gen = quickBar.showGeneration
        busy = true
        statusMessage = ""
        Task {
            defer { busy = false }
            do {
                var attachmentIds: [String] = []
                if let file = screenshotURL {
                    let uploaded: [FileAttachment] = try await model.upload("chats/\(mainChat.id)/attachments", file: file, limit: 20 * 1024 * 1024)
                    attachmentIds = uploaded.map(\.id)
                }

                var pieces: [String] = []
                if !trimmed.isEmpty { pieces.append(trimmed) }
                for ctx in contextItems { pieces.append(ctx.payload) }
                let finalText = pieces.joined(separator: "\n\n")

                let _: Receipt = try await model.request("chats/\(mainChat.id)/messages", [
                    "text": finalText,
                    "attachmentIds": attachmentIds
                ])

                prompt = ""
                contextItems = []
                clearScreenshot()
                if openAfterSend {
                    openMainWindow(mainChat.id)
                } else {
                    statusMessage = "Sent to " + agent.name
                    try? await Task.sleep(for: .milliseconds(700))
                    if quickBar.showGeneration == gen {
                        close()
                    }
                }
            } catch {
                statusMessage = error.localizedDescription
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("# KANTO QUICK-BAR").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                Text("⌘⇧Space").font(.system(size: 10.5, design: .monospaced)).foregroundStyle(.secondary)
                    .padding(.horizontal, 6).padding(.vertical, 2).background(Color.canvas).border(Color.primary.opacity(0.2))
                Spacer()
                Button("Open app") { openMainWindow(nil) }
                    .font(.system(size: 11, design: .monospaced))
                    .buttonStyle(RoomControlStyle())
                Button { close() } label: {
                    Image(systemName: "xmark").frame(width: 24, height: 24).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
                }.buttonStyle(.plain).keyboardShortcut(.cancelAction)
            }

            // 1-line Ready strip — appears ONLY when drafts/approvals/staged actions/overdue loops are waiting
            if quickBar.readyCount > 0 {
                HStack(spacing: 8) {
                    Rectangle()
                        .fill(Self.amberAccent)
                        .frame(width: 6, height: 6)
                    Text("READY:")
                        .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                        .foregroundStyle(Self.amberAccent)
                    Text(quickBar.readyHeadline.isEmpty ? "\(quickBar.readyCount) \(quickBar.readyCount == 1 ? "item" : "items") waiting" : quickBar.readyHeadline)
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Button("Open in Chat ↗") {
                        openMainWindow(quickBar.readyPrimaryChatId)
                    }
                    .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Self.amberAccent)
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 9).padding(.vertical, 6)
                .background(Self.amberAccent.opacity(0.08))
                .border(Self.amberAccent.opacity(0.4))
            }

            if !agents.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(agents) { agent in
                            let on = agent.id == activeAgent?.id
                            Button { selectedAgentId = agent.id } label: {
                                Text(agent.name)
                                    .font(.system(size: 11.5, weight: on ? .semibold : .regular, design: .monospaced))
                                    .padding(.horizontal, 9).padding(.vertical, 4)
                                    .foregroundStyle(on ? Color.canvas : Color.primary)
                                    .background(on ? Color.primary : Color.floating)
                                    .border(Color.primary.opacity(0.25))
                                    .contentShape(Rectangle())
                            }.buttonStyle(.plain)
                        }
                    }
                }
            }

            TextField("Ask \(activeAgent?.name ?? "Kanto") anything…", text: $prompt, axis: .vertical)
                .lineLimit(2...4)
                .textFieldStyle(.plain)
                .font(.system(size: 14, design: .monospaced))
                .padding(10)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.28))
                .focused($inputFocused)
                .onSubmit { send() }

            if !contextItems.isEmpty || screenshotURL != nil {
                FlowLayout(spacing: 6) {
                    ForEach(contextItems) { item in
                        HStack(spacing: 5) {
                            if item.isAuto {
                                Text("AUTO")
                                    .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                    .foregroundStyle(Self.amberAccent)
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(Self.amberAccent.opacity(0.14))
                            }
                            Text(item.label).font(.system(size: 11, design: .monospaced)).lineLimit(1)
                            Button { contextItems.removeAll { $0.id == item.id } } label: {
                                Image(systemName: "xmark").font(.system(size: 9))
                            }.buttonStyle(.plain)
                        }
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .background(Color.canvas)
                        .border(item.isAuto ? Self.amberAccent.opacity(0.45) : Color.primary.opacity(0.22))
                    }
                    if screenshotURL != nil {
                        HStack(spacing: 5) {
                            Image(systemName: "camera").font(.system(size: 10))
                            Text("Screenshot attached").font(.system(size: 11, design: .monospaced))
                            Button { clearScreenshot() } label: {
                                Image(systemName: "xmark").font(.system(size: 9))
                            }.buttonStyle(.plain)
                        }
                        .padding(.horizontal, 7).padding(.vertical, 4)
                        .background(Color.canvas).border(Color.primary.opacity(0.22))
                    }
                }
            }

            HStack(spacing: 6) {
                Button("+ Selection") { addSelection() }.buttonStyle(RoomControlStyle())
                Button("+ Page") { addActiveBrowserURL() }.buttonStyle(RoomControlStyle())
                Button("+ Clipboard") { addClipboard() }.buttonStyle(RoomControlStyle())
                Button("+ Screen") { addScreenshot() }.buttonStyle(RoomControlStyle())
                Spacer()
                Toggle("Open chat", isOn: $openAfterSend)
                    .font(.system(size: 11.5, design: .monospaced))
                    .toggleStyle(TerminalToggle())
                Button(busy ? "Sending…" : "Send") { send() }
                    .buttonStyle(RoomControlStyle(primary: true))
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(busy || (prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && contextItems.isEmpty && screenshotURL == nil))
            }

            if !statusMessage.isEmpty {
                Text(statusMessage).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
            }
        }
        .padding(16)
        .frame(width: 620, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .background(
            GeometryReader { geo in
                Color.clear.preference(key: QuickBarHeightKey.self, value: geo.size.height)
            }
        )
        .onPreferenceChange(QuickBarHeightKey.self) { height in
            quickBar.updatePanelHeight(height)
        }
        .background(Color.floating)
        .border(Color.primary.opacity(0.45))
        .fontDesign(.monospaced)
        .onAppear {
            if selectedAgentId.isEmpty {
                selectedAgentId = agents.first(where: { $0.isMain })?.id ?? agents.first?.id ?? ""
            }
            if !quickBar.pendingPrefill.isEmpty {
                prompt = quickBar.pendingPrefill
                quickBar.pendingPrefill = ""
            }
            inputFocused = true
        }
        .onChange(of: quickBar.autoContext) { _, next in
            contextItems.removeAll { $0.isAuto }
            if let next {
                contextItems.insert(QuickContextItem(kind: next.kind, label: next.label, payload: next.payload, isAuto: true), at: 0)
            }
        }
        .onChange(of: quickBar.pendingPrefill) { _, val in
            if !val.isEmpty {
                prompt = val
                quickBar.pendingPrefill = ""
                inputFocused = true
            }
        }
        .onChange(of: quickBar.isVisible) { _, visible in
            if visible {
                statusMessage = ""
                Task { @MainActor in
                    inputFocused = true
                }
            } else {
                statusMessage = ""
                if !busy {
                    clearScreenshot()
                    contextItems.removeAll { $0.isAuto }
                }
            }
        }
    }
}
