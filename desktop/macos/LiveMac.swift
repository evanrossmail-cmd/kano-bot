import AppKit
import AVFoundation
import Carbon

// Live: talk to an agent while it watches this Mac's screen and works in its apps, like someone
// sitting next to you. Press ⌃⌥Space to start, talk normally, press it again (or Esc twice) to stop.
//
// Speed comes from keeping every hop short. The Mac connects straight to the realtime voice model
// with a short-lived key the server mints (the API key never leaves the server). The model hears you
// directly (no separate transcription step), and its clicks and typing run here on the Mac, not
// through the server and a full agent run. Before each reply the Mac shows the model the screen:
// a screenshot (OpenAI) and the front app's controls with ids, so it can press the right one.
// Only bigger work (research, email, anything off this screen) goes to the agent via send_task.

@MainActor
final class LiveMac: ObservableObject {
    static let shared = LiveMac()

    struct Start: Decodable {
        struct AgentDTO: Decodable { let id, name, avatarShape, avatarColor: String }
        let callId: String
        let agent: AgentDTO
        let clientSecret: String
        let websocketUrl: URL
        let protocols: [String]?
        let sampleRate: Double
        let session: Value
        let vision: Bool
        let manualTurns: Bool
    }
    private struct ToolOutput: Decodable { let output: String }
    struct Screen { let text: String; let image: String? }

    enum Phase { case off, connecting, live }
    @Published private(set) var phase: Phase = .off

    private weak var model: Model?
    private var start: Start?
    private var ws: URLSessionWebSocketTask?
    private var audio: LiveAudio?
    private var loop: Task<Void, Never>?
    private var toolChain: Task<Void, Never>?
    private var idleWatch: Task<Void, Never>?
    private var prefetch: (at: Date, task: Task<Screen, Never>)?
    private var screenSeq = 0
    private var screenItem: String?
    private var transcript: [[String: String]] = []
    private var seenCalls = Set<String>()
    private var lastActivity = Date()
    private var userSpeaking = false
    private var toolsRunning = 0
    /// Counts starts, so what is left of a stopped session cannot touch the next one.
    private var generation = 0
    private var agent: CompanionAgent?
    private var approval: CheckedContinuation<Bool, Never>?
    private var approvalKey: EventHotKeyRef?
    private var approvalHandler: EventHandlerRef?

    /// Live ends by itself after this long with nobody talking and nothing happening.
    private let idleLimit: TimeInterval = 120

    func toggle(_ model: Model) {
        if phase == .off { begin(model) } else { stop(say: "live off") }
    }

    // MARK: Starting

    private func begin(_ model: Model) {
        guard model.workspace != nil else { return }
        self.model = model
        let mac = YourMac.shared
        let who = mac.talkCompanion
        guard mac.enabled else {
            YourMacCompanion.shared.show(agent: who, at: nil, mood: .problem, label: "turn on \"let agents work on this mac\" in kanto: settings → your mac", hideAfter: 5)
            return
        }
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
            YourMacCompanion.shared.show(agent: who, at: nil, mood: .problem, label: "kanto needs the microphone. settings → your mac", hideAfter: 4)
            YourMacPermissions.requestMicrophone()
            return
        }
        guard YourMacPermissions.screen else {
            YourMacCompanion.shared.show(agent: who, at: nil, mood: .problem, label: "kanto needs screen recording to see your screen. settings → your mac", hideAfter: 5)
            YourMacPermissions.requestScreen()
            return
        }
        phase = .connecting
        generation += 1
        toolsRunning = 0
        agent = who
        lastActivity = Date()
        YourMacCompanion.shared.show(agent: who, at: nil, mood: .thinking, label: "starting live…")
        loop = Task { [weak self] in await self?.run(model) }
    }

    private func run(_ model: Model) async {
        let mine = generation
        do {
            let mac = YourMac.shared
            let s: Start = try await model.request("voice/live", ["agentId": mac.talkAgentId, "mac": ClientDeviceIdentity.name, "mode": mac.mode.rawValue])
            guard phase == .connecting, generation == mine else { end(s, model); return }
            guard s.websocketUrl.scheme == "wss", let host = s.websocketUrl.host, VoiceCall.realtimeHosts.contains(host), s.sampleRate == 24000 else {
                throw URLError(.badServerResponse)
            }
            start = s
            agent = CompanionAgent(id: s.agent.id, name: s.agent.name, shape: s.agent.avatarShape, color: s.agent.avatarColor)
            let sock = URLSession.shared.webSocketTask(with: s.websocketUrl, protocols: s.protocols?.isEmpty == false ? s.protocols! : ["xai-client-secret." + s.clientSecret])
            ws = sock
            sock.resume()
            try await send(["type": "session.update", "session": try JSONSerialization.jsonObject(with: JSONEncoder().encode(s.session))])
            let a = LiveAudio()
            audio = a
            try a.start { [weak self] data in Task { @MainActor in self?.sendAudio(data) } }
            // Have the first screen ready before the first sentence ends.
            prefetchScreen()
            while phase != .off, generation == mine {
                let message = try await sock.receive()
                guard generation == mine else { return }
                guard case .string(let text) = message,
                      let event = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
                      let type = event["type"] as? String else { continue }
                handle(type, event)
            }
        } catch {
            guard phase != .off, generation == mine else { return }
            let ns = error as NSError
            let message = ns.domain == "Kanto" && ns.code == 404
                ? "the mac running kanto needs the latest update for live"
                : (model.friendlyError(error)).lowercased()
            stop(say: message, problem: true)
        }
    }

    // MARK: Realtime events

    private func handle(_ type: String, _ event: [String: Any]) {
        guard let s = start else { return }
        switch type {
        case "session.updated", "session.created":
            if phase == .connecting {
                phase = .live
                status("listening. talk to me", .listening)
                idleWatch = Task { [weak self] in
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(5))
                        guard let self, self.phase == .live else { return }
                        if self.isIdle, Date().timeIntervalSince(self.lastActivity) > self.idleLimit { self.stop(say: "live off. ⌃⌥space to start again") }
                    }
                }
            }
        case "input_audio_buffer.speech_started":
            lastActivity = Date()
            userSpeaking = true
            audio?.flush()
            if approval == nil { status("listening", .listening) }
            if s.manualTurns { prefetchScreen() }
            else { Task { await self.pushScreen(await self.capture()) } }
        case "input_audio_buffer.speech_stopped":
            userSpeaking = false
            if approval == nil { status("…", .thinking) }
        case "input_audio_buffer.committed":
            // OpenAI waits for the Mac to start each reply, so the model sees the screen as it is now.
            guard s.manualTurns, approval == nil, toolsRunning == 0 else { return }
            Task {
                await self.pushScreen(await self.freshScreen())
                try? await self.send(["type": "response.create"])
            }
        case "conversation.item.input_audio_transcription.completed":
            guard let words = (event["transcript"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty else { return }
            transcript.append(["role": "user", "text": words])
            if approval != nil { resolveApproval(Self.saysYes(words)) }
        case "response.output_audio.delta", "response.audio.delta":
            lastActivity = Date()
            if let b64 = event["delta"] as? String, let data = Data(base64Encoded: b64) { audio?.play(data) }
        case "response.output_audio_transcript.done", "response.audio_transcript.done":
            guard let words = (event["transcript"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty else { return }
            transcript.append(["role": "assistant", "text": words])
            if approval == nil { status(String(words.prefix(220)).lowercased(), .done) }
        case "response.done":
            let response = event["response"] as? [String: Any]
            let calls = (response?["output"] as? [[String: Any]] ?? []).filter { ($0["type"] as? String) == "function_call" }
            guard !calls.isEmpty else { return }
            toolsRunning += 1
            let previous = toolChain, mine = generation
            toolChain = Task {
                await previous?.value
                await self.runTools(calls, s)
                // Stopping has already set this to 0. Counting on from there left the next session deaf.
                if self.phase != .off, self.generation == mine { self.toolsRunning -= 1 }
            }
        case "error":
            let err = event["error"] as? [String: Any]
            let text = (err?["code"] as? String ?? "") + " " + (err?["message"] as? String ?? "")
            let harmless = ["cancel", "active response", "active_response", "item_id", "not found"].contains { text.localizedCaseInsensitiveContains($0) }
            if !harmless { status((err?["message"] as? String ?? "voice service error").lowercased(), .problem) }
        default:
            break
        }
    }

    private var isIdle: Bool { !userSpeaking && !(audio?.isPlaying ?? false) && approval == nil && toolsRunning == 0 }

    // MARK: Tools

    private func runTools(_ calls: [[String: Any]], _ s: Start) async {
        let mine = generation
        var acted = false
        for call in calls {
            guard phase == .live, generation == mine, let id = call["call_id"] as? String, seenCalls.insert(id).inserted, let name = call["name"] as? String else { continue }
            lastActivity = Date()
            let raw = Data((call["arguments"] as? String ?? "{}").utf8)
            let args = (try? JSONDecoder().decode([String: Value].self, from: raw)) ?? [:]
            var output: String
            switch name {
            case "mac_act":
                let r = await act(args)
                output = r.text
                acted = acted || r.changed
            case "mac_point":
                output = await point(args)
            case "mac_find":
                output = find(args)
            case "end_live":
                try? await send(["type": "conversation.item.create", "item": ["type": "function_call_output", "call_id": id, "output": "Ending Live."]])
                await audio?.drain(timeout: 4)
                stop(say: "live off")
                return
            default:
                do {
                    guard let model else { return }
                    let any = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] ?? [:]
                    let r: ToolOutput = try await model.request("voice/tool", ["callId": s.callId, "name": name, "args": any])
                    output = r.output
                    if name == "send_task" { status("on it. the details will be in kanto", .working) }
                } catch {
                    output = "Error: \(error.localizedDescription)"
                }
            }
            guard phase == .live, generation == mine else { return }
            try? await send(["type": "conversation.item.create", "item": ["type": "function_call_output", "call_id": id, "output": output]])
        }
        guard phase == .live, generation == mine else { return }
        if acted || s.vision { await pushScreen(acted ? await settledScreen() : await freshScreen()) }
        try? await send(["type": "response.create"])
    }

    private func act(_ args: [String: Value]) async -> (text: String, changed: Bool) {
        let mac = YourMac.shared
        guard mac.mode != .look else { return ("This Mac is set to look only. Use mac_point to show the owner instead.", false) }
        let target = mac.liveDescribe(args)
        let verb = LiveRisk.verb(args, target)
        if let reason = LiveRisk.reason(args, target: target) {
            let app = target["app"] as? String ?? ""
            let ok = await askApproval("\(verb)\(app.isEmpty ? "" : " in \(app)")", at: mac.livePoint(args))
            guard ok else { return ("Not done: the owner did not approve it (\(reason)). Do not try another way; ask what they want.", false) }
        }
        var a = args
        a["look_after"] = .bool(false)
        let r = await mac.live("act", a, agent: agent, label: verb)
        guard r["ok"] as? Bool == true else { return ("Failed: \(r["error"] as? String ?? "unknown problem"). Look at the new screen and try another way.", true) }
        return ("Done: \(verb). Check the new screen.", true)
    }

    private func point(_ args: [String: Value]) async -> String {
        let r = await YourMac.shared.live("point", args, agent: agent, label: args["label"]?.text ?? "here")
        return r["ok"] as? Bool == true ? "Shown to the owner." : "Could not point: \(r["error"] as? String ?? "give element_id, or x and y")."
    }

    private func find(_ args: [String: Value]) -> String {
        do {
            let found = try YourMac.shared.liveFind(query: args["query"]?.text ?? "", app: args["app"]?.text ?? "")
            return Self.describe(found) + "\nThese ids replace the ones from the last screen."
        } catch {
            return "Error: \(error.localizedDescription)"
        }
    }

    // MARK: The screen

    private func capture() async -> Screen { await YourMac.shared.liveScreen(vision: start?.vision ?? false) }

    private func prefetchScreen() {
        prefetch?.task.cancel()
        prefetch = (Date(), Task { await self.capture() })
    }

    /// The screen as it is now, reusing one captured while the owner was talking if it is recent.
    private func freshScreen() async -> Screen {
        if let p = prefetch, Date().timeIntervalSince(p.at) < 6 {
            prefetch = nil
            return await p.task.value
        }
        return await capture()
    }

    /// The screen once an action has had a moment to take effect.
    private func settledScreen() async -> Screen {
        try? await Task.sleep(for: .milliseconds(350))
        return await capture()
    }

    /// Adds the newest screen to the conversation and removes the previous one, so the model only
    /// ever sees what is current (and old screenshots do not pile up).
    private func pushScreen(_ screen: Screen) async {
        guard phase != .off else { return }
        screenSeq += 1
        let id = "kano_screen_\(screenSeq)"
        var content: [[String: Any]] = [["type": "input_text", "text": screen.text]]
        if let image = screen.image { content.append(["type": "input_image", "image_url": image]) }
        try? await send(["type": "conversation.item.create", "item": ["id": id, "type": "message", "role": "user", "content": content]])
        if let old = screenItem { try? await send(["type": "conversation.item.delete", "item_id": old]) }
        screenItem = id
    }

    static func describe(_ found: [String: Any]) -> String {
        let elements = found["elements"] as? [[String: Any]] ?? []
        guard !elements.isEmpty else { return found["note"] as? String ?? "No controls found." }
        var lines = ["Controls (id role \"name\" x,y):"]
        for e in elements {
            var line = "\(e["id"] ?? "") \(e["role"] ?? "") \"\(e["name"] ?? "")\" \(e["x"] ?? 0),\(e["y"] ?? 0)"
            if e["disabled"] as? Bool == true { line += " disabled" }
            if e["password_field"] as? Bool == true { line += " password" }
            lines.append(line)
        }
        if found["truncated"] as? Bool == true { lines.append("(more controls exist; use mac_find)") }
        return lines.joined(separator: "\n")
    }

    // MARK: Approval

    /// Sending, deleting, paying and password fields wait for the owner: "yes" out loud (heard from
    /// their own microphone, so nothing on screen can approve it) or ⌃⌥Return.
    private func askApproval(_ what: String, at point: CGPoint?) async -> Bool {
        YourMacCompanion.shared.show(agent: agent, at: point, mood: .pointing, label: "\(what.lowercased())? say yes, or press ⌃⌥return", reticle: point != nil)
        installApprovalKey()
        let timeout = Task { [weak self] in
            try? await Task.sleep(for: .seconds(45))
            guard !Task.isCancelled else { return }
            self?.resolveApproval(false)
        }
        let ok = await withCheckedContinuation { approval = $0 }
        timeout.cancel()
        removeApprovalKey()
        if phase == .live { status(ok ? "ok" : "not doing that", ok ? .working : .done) }
        return ok
    }

    fileprivate func resolveApproval(_ ok: Bool) {
        guard let c = approval else { return }
        approval = nil
        c.resume(returning: ok)
    }

    static func saysYes(_ words: String) -> Bool {
        let w = " " + words.lowercased().replacingOccurrences(of: "[^a-z' ]", with: " ", options: .regularExpression) + " "
        if [" no ", " don't ", " dont ", " stop ", " wait ", " cancel ", " not "].contains(where: w.contains) { return false }
        return [" yes ", " yeah ", " yep ", " yup ", " sure ", " ok ", " okay ", " go ahead ", " do it ", " send it ", " approve", " confirm", " please do ", " go for it ", " fine "].contains(where: w.contains)
    }

    nonisolated static let approvalSignature: OSType = 0x4B415050 // 'KAPP'

    private func installApprovalKey() {
        if approvalHandler == nil {
            var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
            let handler: EventHandlerUPP = { _, event, _ in
                guard let event else { return OSStatus(eventNotHandledErr) }
                var id = EventHotKeyID()
                GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &id)
                guard id.signature == LiveMac.approvalSignature else { return OSStatus(eventNotHandledErr) }
                Task { @MainActor in LiveMac.shared.resolveApproval(true) }
                return noErr
            }
            InstallEventHandler(GetApplicationEventTarget(), handler, 1, &spec, nil, &approvalHandler)
        }
        if approvalKey == nil {
            RegisterEventHotKey(UInt32(kVK_Return), UInt32(controlKey | optionKey), EventHotKeyID(signature: Self.approvalSignature, id: 1), GetApplicationEventTarget(), 0, &approvalKey)
        }
    }

    private func removeApprovalKey() {
        if let k = approvalKey { UnregisterEventHotKey(k); approvalKey = nil }
    }

    // MARK: Plumbing

    private func status(_ label: String, _ mood: CompanionState.Mood) {
        if YourMacCompanion.shared.state.visible { YourMacCompanion.shared.say(label, mood: mood) }
        else { YourMacCompanion.shared.show(agent: agent, at: nil, mood: mood, label: label) }
    }

    private func send(_ event: [String: Any]) async throws {
        guard let ws else { throw URLError(.networkConnectionLost) }
        try await ws.send(.string(String(decoding: try JSONSerialization.data(withJSONObject: event), as: UTF8.self)))
    }

    private func sendAudio(_ data: Data) {
        guard phase != .off, let ws else { return }
        ws.send(.string("{\"type\":\"input_audio_buffer.append\",\"audio\":\"\(data.base64EncodedString())\"}")) { _ in }
    }

    /// Ends Live. `say` is shown next to the character; nil leaves the character alone (Esc twice
    /// already shows "stopped").
    func stop(say: String? = nil, problem: Bool = false) {
        guard phase != .off else { return }
        phase = .off
        resolveApproval(false)
        removeApprovalKey()
        loop?.cancel(); loop = nil
        toolChain?.cancel(); toolChain = nil
        idleWatch?.cancel(); idleWatch = nil
        prefetch?.task.cancel(); prefetch = nil
        ws?.cancel(with: .normalClosure, reason: nil); ws = nil
        audio?.stop(); audio = nil
        userSpeaking = false; toolsRunning = 0
        if let say { YourMacCompanion.shared.show(agent: agent, at: nil, mood: problem ? .problem : .done, label: say, hideAfter: problem ? 5 : 1.8) }
        if let s = start, let model { end(s, model) }
        start = nil; screenItem = nil; seenCalls = []
    }

    private func end(_ s: Start, _ model: Model) {
        let lines = transcript
        transcript = []
        Task { let _: Receipt? = try? await model.request("voice/end", ["callId": s.callId, "transcript": lines]) }
    }
}

// MARK: - Sound

/// Microphone in, the agent's voice out, at 24 kHz.
///
/// With Bluetooth headphones the built-in microphone listens (through a capture session, so the
/// headphones never switch into their low-quality headset mode) and the engine only plays. Otherwise
/// the engine does both, with echo cancellation so the agent does not hear itself from the speakers.
@MainActor
final class LiveAudio {
    private let engine = AVAudioEngine()
    private let player = AVAudioPlayerNode()
    private var mic: MicRecorder?
    private var tapping = false
    private var observer: NSObjectProtocol?
    private let pcm = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000, channels: 1, interleaved: false)!
    private let playFormat = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
    private var onAudio: (@Sendable (Data) -> Void)?
    private var generation = 0
    private var scheduled = 0
    var isPlaying: Bool { scheduled > 0 }

    func start(_ onAudio: @escaping @Sendable (Data) -> Void) throws {
        self.onAudio = onAudio
        engine.attach(player)
        if MicDevices.preferred() != nil {
            let r = MicRecorder()
            r.onChunk = { samples in
                let data = samples.withUnsafeBufferPointer { Data(buffer: $0) }
                onAudio(data)
            }
            try r.start()
            mic = r
            try startEngine(input: false)
        } else {
            if !MicDevices.headphonesOut { try? engine.inputNode.setVoiceProcessingEnabled(true) }
            do { try startEngine(input: true) } catch where engine.inputNode.isVoiceProcessingEnabled {
                try? engine.inputNode.setVoiceProcessingEnabled(false)
                try startEngine(input: true)
            }
        }
        // Devices change (headphones in or out) and macOS reconfigures the engine, which stops it.
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                try? self.startEngine(input: self.mic == nil)
            }
        }
    }

    private func startEngine(input: Bool) throws {
        if input {
            let node = engine.inputNode
            if tapping { node.removeTap(onBus: 0); tapping = false }
            let format = node.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0, let converter = AVAudioConverter(from: format, to: pcm), let onAudio else { throw URLError(.cannotDecodeContentData) }
            let target = pcm
            node.installTap(onBus: 0, bufferSize: 1024, format: format) { input, _ in
                let capacity = AVAudioFrameCount(ceil(Double(input.frameLength) * target.sampleRate / format.sampleRate)) + 16
                guard let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
                var available = true, err: NSError?
                converter.convert(to: out, error: &err) { _, status in
                    if available { available = false; status.pointee = .haveData; return input }
                    status.pointee = .noDataNow; return nil
                }
                guard err == nil, out.frameLength > 0, let bytes = out.int16ChannelData?[0] else { return }
                onAudio(Data(bytes: bytes, count: Int(out.frameLength) * 2))
            }
            tapping = true
        }
        engine.connect(player, to: engine.mainMixerNode, format: playFormat)
        if !engine.isRunning { engine.prepare(); try engine.start() }
        player.play()
    }

    func play(_ data: Data) {
        guard data.count >= 2, let buffer = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: UInt32(data.count / 2)), let samples = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = buffer.frameCapacity
        data.withUnsafeBytes { raw in for i in 0..<Int(buffer.frameLength) { samples[i] = Float(raw.loadUnaligned(fromByteOffset: i * 2, as: Int16.self)) / 32768 } }
        let g = generation
        scheduled += 1
        if !player.isPlaying { player.play() }
        player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == g else { return }
                self.scheduled = max(0, self.scheduled - 1)
            }
        }
    }

    /// The owner started talking: stop speaking at once.
    func flush() {
        generation += 1
        scheduled = 0
        player.stop()
        player.play()
    }

    /// Waits for what is already queued to finish playing.
    func drain(timeout: Double) async {
        let until = Date().addingTimeInterval(timeout)
        while isPlaying && Date() < until { try? await Task.sleep(for: .milliseconds(100)) }
    }

    func stop() {
        if let o = observer { NotificationCenter.default.removeObserver(o); observer = nil }
        mic?.onChunk = nil
        mic?.cancel(); mic = nil
        if tapping { engine.inputNode.removeTap(onBus: 0); tapping = false }
        generation += 1
        player.stop()
        engine.stop()
    }
}

// MARK: - What needs the owner's OK

/// The same rules the server applies to agents acting on a Mac (your-mac.ts classifyMacAction).
enum LiveRisk {
    private static func re(_ p: String) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: [.caseInsensitive]) }
    private static let send = re(#"\b(send|post|reply|reply all|forward|submit|publish|tweet|share|comment|invite|respond|rsvp)\b"#)
    private static let delete = re(#"\b(delete|remove|trash|erase|discard|destroy|uninstall|empty|wipe|unsubscribe|deactivate|revoke|cancel (my )?(subscription|order|account|plan|membership)|clear (all|history|data)|format|reset)\b"#)
    private static let purchase = re(#"\b(buy|pay|purchase|checkout|check out|place (your )?order|order now|subscribe|donate|confirm (payment|purchase|order)|add (a )?(card|payment)|upgrade|book now|reserve|transfer)\b"#)
    private static let sensitive = re(#"\b(password|passcode|passphrase|pin|card number|cvv|cvc|security code|ssn|social security|one[- ]time|otp|2fa|verification code|recovery|seed|private key|api key|secret)\b"#)
    private static let messaging = re(#"\b(messages|mail|outlook|slack|discord|whatsapp|telegram|signal|teams|messenger|spark|superhuman|airmail|mimestream|thunderbird|wechat|line)\b"#)
    private static let vault = re(#"\b(1password|bitwarden|lastpass|dashlane|keepass|keepassxc|enpass|nordpass|keychain access|passwords)\b"#)
    private static let sendingKeys = re(#"^(cmd\+)?(enter|return)$|^(cmd|ctrl)\+(shift\+)?(enter|return|d)$"#)
    private static let deletingKeys = re(#"^(cmd\+)(delete|backspace)$|^(cmd\+shift\+)(delete|backspace)$|^shift\+delete$"#)
    private static func has(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }

    /// Why this step needs the owner's OK, or nil when it does not.
    static func reason(_ a: [String: Value], target: [String: Any]) -> String? {
        let action = a["action"]?.text ?? ""
        let app = target["app"] as? String ?? YourMacApps.front?.localizedName ?? ""
        let name = (target["name"] as? String ?? "").replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
        if has(vault, app) { return "it acts in \(app)" }
        switch action {
        case "type":
            if target["secure"] as? Bool == true || has(sensitive, target["field"] as? String ?? "") || has(sensitive, name) { return "it types into a password or security field" }
            if has(messaging, app), (a["text"]?.text ?? "").contains("\n") { return "a new line in \(app) can send" }
        case "key":
            let k = (a["key"]?.text ?? "").lowercased().replacingOccurrences(of: " ", with: "")
            if has(sendingKeys, k), has(messaging, app) { return "\(k) in \(app) sends" }
            if has(deletingKeys, k) { return "\(k) deletes" }
        case "click", "double_click", "right_click":
            if name.isEmpty { return a["element_id"] == nil && has(messaging, app) ? "Kanto could not check what is there" : nil }
            if has(purchase, name) { return "\"\(name)\" may spend money" }
            if has(delete, name) { return "\"\(name)\" may delete something" }
            if has(send, name) { return "\"\(name)\" may send something" }
        default: break
        }
        return nil
    }

    /// A few words for what the step does, shown next to the character.
    static func verb(_ a: [String: Value], _ target: [String: Any]) -> String {
        let name = (target["name"] as? String).flatMap { $0.isEmpty ? nil : "\"\(String($0.prefix(40)))\"" } ?? ""
        let text = (a["text"]?.text ?? "").replacingOccurrences(of: "\n", with: " ")
        switch a["action"]?.text ?? "" {
        case "click": return "click \(name)".trimmingCharacters(in: .whitespaces)
        case "double_click": return "double-click \(name)".trimmingCharacters(in: .whitespaces)
        case "right_click": return "right-click \(name)".trimmingCharacters(in: .whitespaces)
        case "type": return "type \"\(text.count > 40 ? String(text.prefix(40)) + "…" : text)\""
        case "key": return "press \(a["key"]?.text ?? "")"
        case "scroll": return "scroll \(a["direction"]?.text ?? "")"
        case "drag": return "drag"
        case "open_app": return "open \(a["app"]?.text ?? "")"
        case "open_url": return "open \(String((a["url"]?.text ?? "").prefix(60)))"
        default: return a["action"]?.text ?? "act"
        }
    }
}
