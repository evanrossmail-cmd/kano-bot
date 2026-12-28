import AVFoundation
import SwiftUI

// The same ephemeral session and server-mediated tool calls as the web client. The server picks the
// provider (xAI or OpenAI, from the agent's voice) and says how to present the short-lived secret.
@MainActor final class VoiceCall: ObservableObject {
    struct Session: Decodable {
        let callId, clientSecret:String
        let websocketUrl:URL
        let protocols:[String]?
        let sampleRate:Double
        let session:Value
    }
    /// The only places a call may connect to.
    static let realtimeHosts:Set<String> = ["api.x.ai","api.openai.com"]
    struct ToolOutput:Decodable { let output:String }
    @Published var label = "Connecting…"
    @Published var captions:[String] = []
    @Published var muted = false
    private let engine = AVAudioEngine(), player = AVAudioPlayerNode()
    private var session:Session?
    private var ws:URLSessionWebSocketTask?
    private var recording = false
    private var ended = false
    private var playbackGeneration = 0
    private var scheduled = 0
    private var agentID:String?
    func listening(_ model:ChatStore) {
        guard let id = agentID, !ended else { return }
        label = muted ? "Microphone muted" : "Listening"
        model.voiceActivity[id] = muted ? nil : "listening"
    }
    private var transcript:[[String:String]] = []
    private let pcm = AVAudioFormat(commonFormat:.pcmFormatInt16,sampleRate:24000,channels:1,interleaved:false)!
    func send(_ event:[String:Any]) async throws {
        guard let ws else { throw URLError(.networkConnectionLost) }
        try await ws.send(.string(String(decoding:try JSONSerialization.data(withJSONObject:event),as:UTF8.self)))
    }
    func start(_ model:ChatStore,chat:Chat) async {
        agentID = chat.agentId
        do {
            guard await AVCaptureDevice.requestAccess(for:.audio) else { throw NSError(domain:"Kanto",code:1,userInfo:[NSLocalizedDescriptionKey:"Microphone access is required."]) }
            try Task.checkCancellation()
            let s:Session = try await model.request("voice/session",["agentId":chat.agentId,"chatId":chat.id])
            session = s
            guard !ended else { await finish(model); return }
            guard s.websocketUrl.scheme == "wss", let host = s.websocketUrl.host, Self.realtimeHosts.contains(host), s.sampleRate == 24000 else { throw URLError(.badServerResponse) }
            let protocols = s.protocols?.isEmpty == false ? s.protocols! : ["xai-client-secret." + s.clientSecret]
            let sock = URLSession.shared.webSocketTask(with:s.websocketUrl,protocols:protocols)
            ws = sock; sock.resume()
            try await send(["type":"session.update","session":try JSONSerialization.jsonObject(with:JSONEncoder().encode(s.session))])
            // Echo cancellation keeps the agent from hearing itself through the Mac's speakers. With
            // Bluetooth headphones there is no echo, and macOS refuses to start it (-10875) anyway.
            #if os(iOS)
            let audio = AVAudioSession.sharedInstance()
            try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .allowBluetoothHFP])
            try audio.setActive(true)
            try? engine.inputNode.setVoiceProcessingEnabled(true)
            #else
            if model.useVoiceProcessing { try? engine.inputNode.setVoiceProcessingEnabled(true) }
            #endif
            engine.attach(player)
            do { try startAudio() } catch where engine.inputNode.isVoiceProcessingEnabled {
                try? engine.inputNode.setVoiceProcessingEnabled(false)
                try startAudio()
            }
            // Bluetooth headphones switch modes once the mic opens, and macOS reconfigures the engine,
            // which stops it. Restart the audio each time, or the call goes deaf about a second in.
            configObserver = NotificationCenter.default.addObserver(forName:.AVAudioEngineConfigurationChange,object:engine,queue:.main) { [weak self] _ in
                Task { @MainActor in
                    guard let self, !self.ended else { return }
                    do { try self.startAudio() } catch { model.report(error); await self.finish(model) }
                }
            }
            var seen = Set<String>()
            while !ended {
                let response = try await sock.receive()
                guard case .string(let text) = response,
                      let event = try JSONSerialization.jsonObject(with:Data(text.utf8)) as? [String:Any],
                      let type = event["type"] as? String else { continue }
                switch type {
                case "session.updated": listening(model); try await send(["type":"response.create"])
                case "input_audio_buffer.speech_started": playbackGeneration += 1; scheduled = 0; player.stop(); player.play(); listening(model)
                case "response.output_audio.delta","response.audio.delta":
                    if let b64 = event["delta"] as? String, let data = Data(base64Encoded:b64), data.count >= 2,
                       let buff = AVAudioPCMBuffer(pcmFormat:playbackFormat,frameCapacity:UInt32(data.count/2)), let samples = buff.floatChannelData?[0] {
                        buff.frameLength = buff.frameCapacity
                        data.withUnsafeBytes { raw in for i in 0..<Int(buff.frameLength) { samples[i] = Float(raw.loadUnaligned(fromByteOffset:i*2,as:Int16.self))/32768 } }
                        let generation = playbackGeneration
                        scheduled += 1; label = "Speaking"; model.voiceActivity[chat.agentId] = "speaking"
                        player.scheduleBuffer(buff,completionCallbackType:.dataPlayedBack) { [weak self] _ in
                            Task { @MainActor in
                                guard let self, !self.ended, self.playbackGeneration == generation else { return }
                                self.scheduled -= 1
                                if self.scheduled == 0 { self.listening(model) }
                            }
                        }
                    }
                case "conversation.item.input_audio_transcription.completed","response.output_audio_transcript.done","response.audio_transcript.done":
                    if let words = event["transcript"] as? String, !words.isEmpty {
                        let user = type.hasPrefix("conversation.")
                        captions.append((user ? "You: " : "") + words); transcript.append(["role":user ? "user" : "assistant","text":words])
                    }
                case "response.done":
                    if scheduled == 0 { listening(model) }
                    let response = event["response"] as? [String:Any]
                    let tools = (response?["output"] as? [[String:Any]] ?? []).filter { ($0["type"] as? String) == "function_call" }
                    var answered = false
                    for tool in tools {
                        guard let id = tool["call_id"] as? String, seen.insert(id).inserted, let name = tool["name"] as? String else { continue }
                        let args = (try? JSONSerialization.jsonObject(with:Data((tool["arguments"] as? String ?? "{}").utf8))) as? [String:Any] ?? [:]
                        // One failed step is something for the agent to say, not a reason to hang up.
                        let output: String
                        do { let result: ToolOutput = try await model.request("voice/tool",["callId":s.callId,"name":name,"args":args]); output = result.output }
                        catch { if ended || Task.isCancelled { throw error }; output = "Error: " + error.localizedDescription }
                        try await send(["type":"conversation.item.create","item":["type":"function_call_output","call_id":id,"output":output]])
                        if name == "end_the_call" { await finish(model); return }
                        answered = true
                    }
                    if answered { try await send(["type":"response.create"]) }
                case "error":
                    let err = event["error"] as? [String:Any]
                    let code = (err?["code"] as? String ?? "") + " " + (err?["message"] as? String ?? "")
                    // Harmless races (cancelling a reply that already ended, asking while one is running) do not end the call.
                    if code.localizedCaseInsensitiveContains("cancel") || code.localizedCaseInsensitiveContains("active response") || code.localizedCaseInsensitiveContains("active_response") { continue }
                    throw NSError(domain:"Kanto",code:1,userInfo:[NSLocalizedDescriptionKey:err?["message"] as? String ?? "Voice service error"])
                default: break
                }
            }
        } catch {
            if !ended && !Task.isCancelled { model.report(error) }
            await finish(model)
        }
    }
    private var configObserver:NSObjectProtocol?
    private let playbackFormat = AVAudioFormat(standardFormatWithSampleRate:24000,channels:1)!
    /// Connects the speaker, taps the microphone in its current format, and starts the engine.
    private func startAudio() throws {
        let node = engine.inputNode
        if recording { node.removeTap(onBus:0); recording = false }
        let format = node.outputFormat(forBus:0)
        guard format.sampleRate > 0, format.channelCount > 0, let converter = AVAudioConverter(from:format,to:pcm) else { throw URLError(.cannotDecodeContentData) }
        engine.connect(player,to:engine.mainMixerNode,format:playbackFormat)
        let target = pcm
        node.installTap(onBus:0,bufferSize:2048,format:format) { [weak self] input,_ in
            let capacity = AVAudioFrameCount(ceil(Double(input.frameLength)*target.sampleRate/format.sampleRate))+16
            guard let out = AVAudioPCMBuffer(pcmFormat:target,frameCapacity:capacity) else { return }
            var available = true, err:NSError?
            converter.convert(to:out,error:&err) { _,status in
                if available { available = false; status.pointee = .haveData; return input }
                status.pointee = .noDataNow; return nil
            }
            guard err == nil, out.frameLength > 0, let bytes = out.int16ChannelData?[0] else { return }
            let data = Data(bytes:bytes,count:Int(out.frameLength)*2)
            Task { @MainActor in guard let self, !self.muted, !self.ended else { return }; try? await self.send(["type":"input_audio_buffer.append","audio":data.base64EncodedString()]) }
        }
        recording = true
        if !engine.isRunning { engine.prepare(); try engine.start() }
        player.play()
    }
    func finish(_ model:ChatStore) async {
        if let o = configObserver { NotificationCenter.default.removeObserver(o); configObserver = nil }
        if let id = agentID { model.voiceActivity[id] = nil }; ended = true; label = "Call ended"; ws?.cancel(with:.normalClosure,reason:nil); ws = nil
        if recording { engine.inputNode.removeTap(onBus:0); recording = false }
        player.stop()
        engine.stop()
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
        guard let s = session else { return }; session = nil
        let savedTranscript = transcript
        Task { @MainActor in
            let _: Receipt? = try? await model.request("voice/end",["callId":s.callId,"transcript":savedTranscript])
        }
    }
}

struct VoiceCallPanel<Portrait: View>: View {
    let chat: Chat
    let agentName: String
    @ViewBuilder let portrait: () -> Portrait
    @StateObject private var call = VoiceCall()
    @ChatModel private var model: ChatStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(spacing: 14) {
            portrait()
            Text(agentName).font(.title2.bold())
            Text(call.label).font(.system(size: 13, design: .monospaced)).foregroundStyle(.secondary)
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    if call.captions.isEmpty {
                        Text("Live captions appear here once you speak.")
                            .font(.caption).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .center)
                    }
                    ForEach(Array(call.captions.enumerated()), id: \.offset) { _, line in
                        Text(line)
                            .font(.system(size: 13.5, design: .monospaced))
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .textSelection(.enabled)
                    }
                }.padding(10)
            }
            .defaultScrollAnchor(.bottom)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.floating)
            .border(Color.primary.opacity(0.18))
            HStack(spacing: 12) {
                Toggle("Mute microphone", isOn: $call.muted).toggleStyle(TerminalToggle())
                Spacer(minLength: 8)
                Button("End call") {
                    Task { await call.finish(model); dismiss() }
                }
                .buttonStyle(RoomControlStyle(primary: true))
                .keyboardShortcut(.cancelAction)
            }
        }
        .padding(22)
        .background(Color.canvas)
        .onChange(of: call.muted) { _, _ in
            if call.label == "Listening" || call.label == "Microphone muted" { call.listening(model) }
        }
        .task { await call.start(model, chat: chat) }
        .onDisappear { Task { await call.finish(model) } }
    }
}
