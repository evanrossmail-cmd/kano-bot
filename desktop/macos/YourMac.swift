import AppKit
import AVFoundation
import Carbon
import Combine
import SwiftUI

// Your Mac: let agents see this Mac's screen and work in its apps, with the agent's character
// showing where it is about to act. Off until the owner turns it on here, on this Mac: the server
// only ever hears what this Mac reports. Hold ⌃⌥Space to talk to an agent about what is on screen.

struct YourMacRequestDTO: Decodable {
    struct AgentDTO: Decodable { let id, name, avatarShape, avatarColor: String }
    let id: String
    let op: String
    let args: [String: Value]
    let agent: AgentDTO?
    let chatId: String?
    let label: String?
}

private struct HeardSpeech: Decodable { let text: String }
private struct TalkReply: Decodable { let runId, chatId, agentId: String }
private struct StopReply: Decodable { let stopped: Int }

enum YourMacMode: String, CaseIterable { case look, background, drive
    var title: String { switch self { case .look: "Look only"; case .background: "Background"; case .drive: "Drive" } }
    var detail: String {
        switch self {
        case .look: "Agents can see the screen and point at things. They never click or type."
        case .background: "Agents press buttons and fill fields through Accessibility. Your pointer stays where it is, and you can keep working."
        case .drive: "Agents use the real mouse and keyboard, like a person. Touching the mouse or keyboard takes over."
        }
    }
}

@MainActor
final class YourMac: ObservableObject {
    static let shared = YourMac()
    static let enabledKey = "kano.yourMac.enabled"
    static let modeKey = "kano.yourMac.mode"
    static let talkAgentKey = "kano.yourMac.talkAgent"
    static let talkKey = "kano.yourMac.talk"

    @Published var enabled = UserDefaults.standard.bool(forKey: enabledKey) { didSet { save(); reportSoon() } }
    @Published var mode = YourMacMode(rawValue: UserDefaults.standard.string(forKey: modeKey) ?? "") ?? .background { didSet { save(); reportSoon() } }
    @Published var talkAgentId = UserDefaults.standard.string(forKey: talkAgentKey) ?? "" { didSet { save(); reportSoon() } }
    @Published var talkEnabled = UserDefaults.standard.object(forKey: talkKey) as? Bool ?? true { didSet { save(); updateHotKey() } }
    @Published private(set) var screenGranted = YourMacPermissions.screen
    @Published private(set) var accessibilityGranted = YourMacPermissions.accessibility
    @Published private(set) var microphoneGranted = YourMacPermissions.microphone
    @Published private(set) var lastActivity = ""
    @Published private(set) var talking = false

    private weak var model: Model?
    private let engine = YourMacEngine()
    private var started = false
    private var heartbeat: Task<Void, Never>?
    private var reportTask: Task<Void, Never>?
    private var monitors: [Any] = []
    private var lastEsc: Date = .distantPast
    private var stoppedUntil: Date = .distantPast
    private var ownerInputAt: Date = .distantPast
    private var queue: [YourMacRequestDTO] = []
    private var working = false
    private var hotKeyRef: EventHotKeyRef?
    private var hotKeyHandler: EventHandlerRef?
    private var recorder: AVAudioRecorder?
    private var recordStarted = Date()
    private var talkChat: (chatId: String, runId: String, token: UUID)?
    private var liveWatch: AnyCancellable?
    private var frontObserver: NSObjectProtocol?
    private var signedIn: AnyCancellable?

    private func save() {
        let d = UserDefaults.standard
        d.set(enabled, forKey: Self.enabledKey)
        d.set(mode.rawValue, forKey: Self.modeKey)
        d.set(talkAgentId, forKey: Self.talkAgentKey)
        d.set(talkEnabled, forKey: Self.talkKey)
    }

    func configure(model: Model) {
        self.model = model
        engine.hiddenWindowNumbers = { YourMacCompanion.shared.windowNumbers }
        guard !started else { return }
        started = true
        installMonitors()
        updateHotKey()
        // Report as soon as the owner is signed in, not at the next heartbeat.
        signedIn = model.$workspace.map { $0 != nil }.removeDuplicates().filter { $0 }.sink { [weak self] _ in
            Task { @MainActor in self?.reportSoon(delay: 0.5) }
        }
        frontObserver = NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] _ in
            Task { @MainActor in self?.reportSoon(delay: 1.5) }
        }
        heartbeat = Task { [weak self] in
            while !Task.isCancelled {
                self?.refreshPermissions()
                await self?.report()
                try? await Task.sleep(for: .seconds(55))
            }
        }
    }

    func refreshPermissions() {
        let s = YourMacPermissions.screen, a = YourMacPermissions.accessibility, m = YourMacPermissions.microphone
        if s != screenGranted || a != accessibilityGranted || m != microphoneGranted {
            screenGranted = s; accessibilityGranted = a; microphoneGranted = m
            reportSoon()
        }
    }

    // MARK: Reporting to the server

    func reportSoon(delay: Double = 0.3) {
        reportTask?.cancel()
        reportTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled else { return }
            await self?.report()
        }
    }

    private func report() async {
        guard let model, model.workspace != nil else { return }
        let geo = YourMacDisplay.main
        let body: [String: Any] = [
            "name": ClientDeviceIdentity.name,
            "enabled": enabled,
            "mode": mode.rawValue,
            "permissions": ["screen": screenGranted, "accessibility": accessibilityGranted, "microphone": microphoneGranted],
            "display": ["width": geo.imageWidth, "height": geo.imageHeight],
            "frontApp": enabled ? (YourMacApps.front?.localizedName ?? "") : "",
            "talkAgentId": talkAgentId,
            "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
        ]
        let _: Receipt? = try? await model.request("your-mac/status", body)
    }

    // MARK: Requests from agents

    func handle(_ request: YourMacRequestDTO) {
        queue.append(request)
        guard !working else { return }
        Task { await drain() }
    }

    private func drain() async {
        working = true
        defer { working = false }
        while !queue.isEmpty {
            let r = queue.removeFirst()
            let reply = await run(r)
            await post(reply)
        }
    }

    private func companionAgent(_ r: YourMacRequestDTO) -> CompanionAgent? {
        r.agent.map { CompanionAgent(id: $0.id, name: $0.name, shape: $0.avatarShape, color: $0.avatarColor) }
    }

    private func run(_ r: YourMacRequestDTO) async -> [String: Any] {
        func failure(_ message: String) -> [String: Any] { ["id": r.id, "ok": false, "error": message] }
        guard enabled else { return failure("\(ClientDeviceIdentity.name) is switched off for agents.") }
        if Date() < stoppedUntil { return failure("The owner pressed Esc twice to stop. Stop now, and only continue on their Mac if they ask again.") }
        do {
            switch r.op {
            case "describe":
                return ["id": r.id, "ok": true, "result": engine.describe(r.args)]
            case "look":
                lastActivity = "\(r.agent?.name ?? "An agent") looked at the screen"
                var result = engine.frontInfo()
                if r.args["elements"]?.flag == true, accessibilityGranted, let found = try? engine.find(query: "", app: "") {
                    result["elements"] = found["elements"]
                }
                let shot = try await engine.screenshot()
                result["width"] = shot.display.imageWidth
                result["height"] = shot.display.imageHeight
                return ["id": r.id, "ok": true, "result": result, "image": shot.dataURL]
            case "find":
                lastActivity = "\(r.agent?.name ?? "An agent") read the window"
                let result = try engine.find(query: r.args["query"]?.text ?? "", app: r.args["app"]?.text ?? "")
                return ["id": r.id, "ok": true, "result": result]
            case "point":
                guard let p = engine.targetPoint(r.args) else { return failure("Give element_id, or x and y.") }
                YourMacCompanion.shared.show(agent: companionAgent(r), at: p, mood: .pointing, label: r.args["label"]?.text ?? r.label ?? "here", reticle: true, hideAfter: 6)
                lastActivity = "\(r.agent?.name ?? "An agent") pointed at \(r.args["label"]?.text ?? "something")"
                return ["id": r.id, "ok": true, "result": ["shown": true]]
            case "act":
                return try await act(r)
            default:
                return failure("This Kano app does not know how to \(r.op). Update Kano on this Mac.")
            }
        } catch {
            YourMacCompanion.shared.say(error.localizedDescription, mood: .problem, hideAfter: 4)
            return failure(error.localizedDescription)
        }
    }

    private func act(_ r: YourMacRequestDTO) async throws -> [String: Any] {
        guard mode != .look else { throw YourMacError("\(ClientDeviceIdentity.name) is set to look only.") }
        guard accessibilityGranted else { throw YourMacError("Kano on this Mac does not have Accessibility permission yet, so it cannot click or type. The owner allows it in Kano: Settings → Your Mac.") }
        let drive = mode == .drive
        if drive && Date().timeIntervalSince(ownerInputAt) < 1.5 {
            throw YourMacError("The owner is using the mouse or keyboard right now. Wait a few seconds, then look again before acting.")
        }
        let action = r.args["action"]?.text ?? ""
        let label = r.label ?? action
        let point = engine.targetPoint(r.args)
        YourMacCompanion.shared.show(agent: companionAgent(r), at: point, mood: .working, label: label.lowercased(), reticle: point != nil)
        await YourMacCompanion.shared.landing()
        if Date() < stoppedUntil { throw YourMacError("The owner pressed Esc twice to stop.") }
        var result = try await engine.act(r.args, drive: drive)
        lastActivity = "\(r.agent?.name ?? "An agent"): \(label)"
        YourMacCompanion.shared.say(label.lowercased(), mood: .working, hideAfter: 8)
        var reply: [String: Any] = ["id": r.id, "ok": true]
        if r.args["look_after"]?.flag ?? true {
            try? await Task.sleep(for: .milliseconds(action.hasPrefix("open") ? 1200 : 450))
            result.merge(engine.frontInfo()) { _, new in new }
            if let shot = try? await engine.screenshot() {
                result["width"] = shot.display.imageWidth
                result["height"] = shot.display.imageHeight
                reply["image"] = shot.dataURL
            }
        }
        reply["result"] = result
        return reply
    }

    private func post(_ reply: [String: Any]) async {
        guard let model else { return }
        let _: Receipt? = try? await model.request("your-mac/result", reply)
    }

    // MARK: Stop and take over

    private func installMonitors() {
        let marker = YourMacEngine.eventMarker
        // Event monitors run on the main thread.
        let ownerTouch: (NSEvent) -> Void = { [weak self] e in
            if e.cgEvent?.getIntegerValueField(.eventSourceUserData) == marker { return }
            MainActor.assumeIsolated { self?.ownerInputAt = Date() }
        }
        let keys: (NSEvent) -> Void = { [weak self] e in
            if e.cgEvent?.getIntegerValueField(.eventSourceUserData) == marker { return }
            MainActor.assumeIsolated {
                self?.ownerInputAt = Date()
                if e.keyCode == UInt16(kVK_Escape) { self?.escape() }
            }
        }
        let mouse: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDown, .rightMouseDown, .scrollWheel, .leftMouseDragged]
        if let m = NSEvent.addGlobalMonitorForEvents(matching: mouse, handler: ownerTouch) { monitors.append(m) }
        if let m = NSEvent.addGlobalMonitorForEvents(matching: .keyDown, handler: keys) { monitors.append(m) }
        if let m = NSEvent.addLocalMonitorForEvents(matching: .keyDown, handler: { e in keys(e); return e }) { monitors.append(m) }
    }

    private func escape() {
        let now = Date()
        defer { lastEsc = now }
        guard now.timeIntervalSince(lastEsc) < 1.0, enabled else { return }
        lastEsc = .distantPast
        stopEverything()
    }

    func stopEverything() {
        stoppedUntil = Date().addingTimeInterval(15)
        queue.removeAll()
        YourMacCompanion.shared.show(agent: nil, at: nil, mood: .stopped, label: "stopped", hideAfter: 2)
        lastActivity = "You stopped the agents (Esc twice)"
        Task { [weak self] in
            guard let model = self?.model else { return }
            let _: StopReply? = try? await model.request("your-mac/stop", [:])
        }
    }

    // MARK: Push to talk (⌃⌥Space, hold)

    private func updateHotKey() {
        if let ref = hotKeyRef { UnregisterEventHotKey(ref); hotKeyRef = nil }
        guard talkEnabled else { return }
        if hotKeyHandler == nil {
            var specs = [EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
                         EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased))]
            let handler: EventHandlerUPP = { _, event, _ in
                guard let event else { return OSStatus(eventNotHandledErr) }
                var id = EventHotKeyID()
                GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
                guard id.signature == YourMac.hotKeySignature else { return OSStatus(eventNotHandledErr) }
                let pressed = GetEventKind(event) == UInt32(kEventHotKeyPressed)
                Task { @MainActor in pressed ? YourMac.shared.talkDown() : YourMac.shared.talkUp() }
                return noErr
            }
            InstallEventHandler(GetApplicationEventTarget(), handler, 2, &specs, nil, &hotKeyHandler)
        }
        RegisterEventHotKey(UInt32(kVK_Space), UInt32(controlKey | optionKey), EventHotKeyID(signature: Self.hotKeySignature, id: 1), GetApplicationEventTarget(), 0, &hotKeyRef)
    }
    nonisolated static let hotKeySignature: OSType = 0x4B4D4143 // 'KMAC'

    private var talkAgent: CompanionAgent? {
        let agents = model?.workspace?.agents ?? []
        let a = agents.first { $0.id == talkAgentId } ?? agents.first { $0.isMain } ?? agents.first
        return a.map { CompanionAgent(id: $0.id, name: $0.name, shape: $0.avatarShape, color: $0.avatarColor) }
    }

    func talkDown() {
        guard !talking, model?.workspace != nil else { return }
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            YourMacCompanion.shared.show(agent: talkAgent, at: nil, mood: .problem, label: "kano needs the microphone. settings → your mac", hideAfter: 4)
            YourMacPermissions.requestMicrophone()
            return
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("kano-talk-\(UUID().uuidString).m4a")
        guard let r = try? AVAudioRecorder(url: url, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1]), r.record() else {
            YourMacCompanion.shared.show(agent: talkAgent, at: nil, mood: .problem, label: "could not start the microphone", hideAfter: 3)
            return
        }
        recorder = r
        recordStarted = Date()
        talking = true
        YourMacCompanion.shared.show(agent: talkAgent, at: nil, mood: .listening, label: "listening")
    }

    func talkUp() {
        guard talking, let r = recorder, let model else { return }
        talking = false
        recorder = nil
        r.stop()
        let url = r.url
        guard Date().timeIntervalSince(recordStarted) > 0.35 else {
            try? FileManager.default.removeItem(at: url)
            YourMacCompanion.shared.hide()
            return
        }
        YourMacCompanion.shared.say("…", mood: .thinking)
        Task { [weak self] in
            defer { try? FileManager.default.removeItem(at: url) }
            do {
                let heard: HeardSpeech = try await model.upload("voice/stt", file: url, limit: 25 * 1024 * 1024)
                let text = heard.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { YourMacCompanion.shared.say("didn't catch that", mood: .problem, hideAfter: 2.5); return }
                YourMacCompanion.shared.say("“\(text)”", mood: .thinking)
                let reply: TalkReply = try await model.request("your-mac/talk", ["text": text, "agentId": self?.talkAgentId ?? "", "deviceName": ClientDeviceIdentity.name])
                self?.follow(reply)
            } catch {
                YourMacCompanion.shared.say(model.friendlyError(error).lowercased(), mood: .problem, hideAfter: 4)
            }
        }
    }

    /// Shows the agent's progress and its answer next to its character.
    private func follow(_ reply: TalkReply) {
        guard let model else { return }
        if let old = talkChat { model.unsubscribeChat(old.chatId, token: old.token) }
        let runId = reply.runId
        let token = model.subscribeChat(reply.chatId, onRows: { rows in
            Task { @MainActor in YourMac.shared.talkRows(rows, runId: runId) }
        }, onReconnect: {})
        talkChat = (reply.chatId, runId, token)
        liveWatch = model.$live.sink { list in
            guard let a = list.first(where: { $0.runId == runId }) else { return }
            Task { @MainActor in
                if let text = a.activity?.text, ["running", "waiting"].contains(a.state ?? "") {
                    YourMacCompanion.shared.say(text.lowercased(), mood: .working)
                } else if ["failed", "interrupted", "cancelled"].contains(a.state ?? "") {
                    YourMacCompanion.shared.say("that did not work. details are in kano", mood: .problem, hideAfter: 5)
                    YourMac.shared.endTalk()
                }
            }
        }
    }

    fileprivate func talkRows(_ rows: [Line], runId: String) {
        for row in rows where row.kind == "message" && row.body.role == "assistant" {
            guard let text = row.body.text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { continue }
            guard row.body.runId == runId else { continue }
            if row.body.streaming == true {
                YourMacCompanion.shared.say(String(text.suffix(220)), mood: .thinking)
            } else if row.body.interim != true {
                YourMacCompanion.shared.say(String(text.prefix(280)), mood: .done, hideAfter: 9)
                endTalk()
            }
        }
    }

    fileprivate func endTalk() {
        if let t = talkChat { model?.unsubscribeChat(t.chatId, token: t.token) }
        talkChat = nil
        liveWatch = nil
    }

    /// Flies the talk agent around the screen once, so the owner sees what agents will look like.
    func preview() {
        let b = CGDisplayBounds(CGMainDisplayID())
        let agent = talkAgent
        Task {
            YourMacCompanion.shared.show(agent: agent, at: CGPoint(x: b.midX - 160, y: b.midY - 60), mood: .working, label: "this is where i'd click", reticle: true)
            try? await Task.sleep(for: .seconds(1.6))
            YourMacCompanion.shared.show(agent: agent, at: CGPoint(x: b.midX + 180, y: b.midY + 80), mood: .pointing, label: "and here's what i'm doing", reticle: true)
            try? await Task.sleep(for: .seconds(1.8))
            YourMacCompanion.shared.say("esc twice stops me", mood: .done, hideAfter: 2.2)
        }
    }
}

// MARK: - Settings

struct YourMacListingDTO: Decodable, Identifiable {
    let deviceId, name, mode: String
    let enabled, online, ready: Bool
    let problem, frontApp: String?
    var id: String { deviceId }
}
private struct YourMacList: Decodable { let macs: [YourMacListingDTO] }

struct YourMacSettingsView: View {
    @EnvironmentObject private var model: Model
    @ObservedObject private var mac = YourMac.shared
    @State private var others: [YourMacListingDTO] = []

    private func load() async {
        if let list: YourMacList = try? await model.request("your-mac") { others = list.macs.filter { $0.deviceId != ClientDeviceIdentity.id } }
    }

    private func permissionRow(_ title: String, _ why: String, granted: Bool, allow: @escaping () -> Void) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .medium))
                Text(why).font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            if granted {
                Text("ALLOWED").font(.caption.monospaced()).foregroundStyle(.secondary)
            } else {
                Button("Allow", action: allow).accessibilityLabel("Allow \(title)")
            }
        }
    }

    private func section(_ title: String) -> some View {
        Text("# " + title).accessibilityLabel(title).font(.systemLabel).foregroundStyle(.secondary)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 10) {
                    section("This Mac · \(ClientDeviceIdentity.name)")
                    Toggle("Let agents work on this Mac", isOn: $mac.enabled)
                    Text("Agents see this Mac's screen and use its apps when you ask them to. Their character flies to each spot before it acts. Only this Mac can turn this on.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if !mac.lastActivity.isEmpty {
                        Text("> " + mac.lastActivity).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                }.padding(16).detailSurface()

                VStack(alignment: .leading, spacing: 10) {
                    section("How agents work here")
                    SquareSegments(label: "Mode", selection: $mac.mode, options: YourMacMode.allCases.map { ($0, $0.title) })
                    Text(mac.mode.detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }.padding(16).detailSurface().disabled(!mac.enabled).opacity(mac.enabled ? 1 : 0.55)

                VStack(alignment: .leading, spacing: 12) {
                    section("macOS permissions")
                    permissionRow("Screen Recording", "So agents can see the screen. macOS asks you to reopen Kano after allowing it.", granted: mac.screenGranted) { YourMacPermissions.requestScreen() }
                    permissionRow("Accessibility", "So agents can press buttons, fill fields and type.", granted: mac.accessibilityGranted) { YourMacPermissions.requestAccessibility() }
                    permissionRow("Microphone", "For push to talk.", granted: mac.microphoneGranted) { YourMacPermissions.requestMicrophone() }
                }.padding(16).detailSurface()

                VStack(alignment: .leading, spacing: 10) {
                    section("Talk")
                    Toggle("Hold ⌃⌥Space and speak", isOn: $mac.talkEnabled)
                    Text("Say what you want done on screen, then let go. The agent hears it, looks, and does it here. Its answer appears next to its character.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if let agents = model.workspace?.agents, !agents.isEmpty {
                        SquareChoices(label: "Talk to", selection: Binding(
                            get: { agents.contains { $0.id == mac.talkAgentId } ? mac.talkAgentId : (agents.first { $0.isMain }?.id ?? agents[0].id) },
                            set: { mac.talkAgentId = $0 }
                        ), options: agents.map { ($0.id, $0.name) })
                    }
                    Button("Show the character") { mac.preview() }
                }.padding(16).detailSurface()

                VStack(alignment: .leading, spacing: 6) {
                    section("Safety")
                    ForEach(["Press Esc twice to stop every agent on this Mac at once.",
                             "Sending, deleting, paying and anything to do with passwords waits for your approval in Kano.",
                             "Agents never read or type into password fields here.",
                             "In Drive mode, touching the mouse or keyboard takes over."], id: \.self) { line in
                        Text("- " + line).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                }.padding(16).detailSurface()

                if !others.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        section("Your other Macs")
                        ForEach(others) { m in
                            HStack(spacing: 10) {
                                Text(m.name).font(.system(size: 13, weight: .medium))
                                Text(m.ready ? "ON · \(m.mode)" : (m.online ? (m.enabled ? "NEEDS PERMISSION" : "OFF") : "OFFLINE"))
                                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                                Spacer()
                                Button("Forget") {
                                    Task { let _: Receipt? = try? await model.request("your-mac/" + m.deviceId, method: "DELETE"); await load() }
                                }
                            }
                        }
                        Text("Each Mac is turned on in Kano on that Mac.").font(.caption).foregroundStyle(.secondary)
                    }.padding(16).detailSurface()
                }
            }.padding(2).padding(.bottom, 28)
        }
        .task {
            await load()
            while !Task.isCancelled {
                mac.refreshPermissions()
                try? await Task.sleep(for: .seconds(2))
            }
        }
        .onChange(of: model.deviceTick) { _, _ in Task { await load() } }
    }
}
