import AVFoundation
import SwiftUI

/// How a stored voice id reads: "openai:marin" → "Marin · OpenAI"; "eve" → "Eve".
func voiceDisplayName(_ id:String,fallback:String = "Default voice") -> String {
    guard !id.isEmpty else { return fallback }
    let openai = id.lowercased().hasPrefix("openai:")
    return (openai ? String(id.dropFirst(7)) : id).capitalized + (openai ? " · OpenAI" : "")
}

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
    func listening(_ model:Model) {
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
    func start(_ model:Model,chat:Chat) async {
        agentID = chat.agentId
        do {
            guard await AVCaptureDevice.requestAccess(for:.audio) else { throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:"Microphone access is required."]) }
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
            if !MicDevices.headphonesOut { try? engine.inputNode.setVoiceProcessingEnabled(true) }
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
                        let result: ToolOutput = try await model.request("voice/tool",["callId":s.callId,"name":name,"args":args])
                        try await send(["type":"conversation.item.create","item":["type":"function_call_output","call_id":id,"output":result.output]])
                        if name == "end_the_call" { await finish(model); return }
                        answered = true
                    }
                    if answered { try await send(["type":"response.create"]) }
                case "error":
                    let err = event["error"] as? [String:Any]
                    let code = (err?["code"] as? String ?? "") + " " + (err?["message"] as? String ?? "")
                    // Harmless races (cancelling a reply that already ended, asking while one is running) do not end the call.
                    if code.localizedCaseInsensitiveContains("cancel") || code.localizedCaseInsensitiveContains("active response") || code.localizedCaseInsensitiveContains("active_response") { continue }
                    throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:err?["message"] as? String ?? "Voice service error"])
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
    func finish(_ model:Model) async {
        if let o = configObserver { NotificationCenter.default.removeObserver(o); configObserver = nil }
        if let id = agentID { model.voiceActivity[id] = nil }; ended = true; label = "Call ended"; ws?.cancel(with:.normalClosure,reason:nil); ws = nil
        if recording { engine.inputNode.removeTap(onBus:0); recording = false }
        player.stop()
        engine.stop()
        guard let s = session else { return }; session = nil
        let savedTranscript = transcript
        Task { @MainActor in
            let _: Receipt? = try? await model.request("voice/end",["callId":s.callId,"transcript":savedTranscript])
        }
    }
}
struct CallView:View {
    let chat:Chat, agent:Agent
    @StateObject private var call = VoiceCall()
    @EnvironmentObject var model:Model
    @Environment(\.dismiss) var dismiss
    var body:some View {
        VStack {
            CharacterPortrait(agent:agent,size:100,still:true); Text(agent.name).font(.title.bold()); Text(call.label)
            ScrollView { ForEach(Array(call.captions.enumerated()),id:\.offset) { _,line in Text(line).frame(maxWidth:.infinity,alignment:.leading) } }.defaultScrollAnchor(.bottom)
            HStack {
                Toggle("Mute microphone",isOn:$call.muted)
                Button("End call") { Task { await call.finish(model); dismiss() } }.keyboardShortcut(.cancelAction)
            }
        }.onChange(of:call.muted) { _,_ in if call.label == "Listening" || call.label == "Microphone muted" { call.listening(model) } }.padding(24).frame(width:460,height:390).task { await call.start(model,chat:chat) }.onDisappear { Task { await call.finish(model) } }
    }
}

/// Which provider transcribes dictation, and which OpenAI speech models Kano uses. Each agent's
/// voice (in its settings) decides who speaks for it on calls and in voice memos.
struct SpeechSetupView:View {
    @EnvironmentObject var model:Model
    @State private var data:Value?
    @State private var problem = ""
    private func load() async {
        do { data = try await model.request("voice/setup"); problem = "" } catch { problem = error.localizedDescription }
    }
    private func save(_ patch:[String:Any]) {
        Task { do { data = try await model.request("voice/setup",patch,method:"PUT"); problem = "" } catch { problem = error.localizedDescription } }
    }
    private func choice(_ key:String) -> Binding<String> {
        Binding(get:{ data?["setup"]["openai"][key].display ?? "" },set:{ save(["openai":[key:$0]]) })
    }
    private func models(_ kind:String) -> [(value:String,title:String)] {
        (data?["models"][kind].elements ?? []).map { ($0.identifier,$0.string("name") + " · " + $0.string("note")) }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("# Voice & speech").accessibilityLabel("Voice and speech").font(.systemLabel).foregroundStyle(.secondary)
            Text("Each agent's voice, in its settings, decides who speaks for it on calls and in voice memos: an xAI (Grok) voice or an OpenAI voice.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            if let data {
                let providers = data["providers"].elements
                let dictationOptions:[(value:String,title:String)] = [("auto","Automatic")] + providers.map { ($0.identifier,$0.string("name") + ($0["configured"].display == "true" ? "" : " (no key)")) }
                let openai = providers.first { $0.identifier == "openai" }?["configured"].display == "true"
                SquareSegments(label:"Dictation and push to talk",selection:Binding(get:{ data["setup"]["dictation"].display },set:{ save(["dictation":$0]) }),
                               options:dictationOptions)
                let uses = data["dictationUses"].display
                Text(uses == "openai" ? "Dictation uses OpenAI right now." : uses == "xai" ? "Dictation uses xAI right now." : "Dictation needs an xAI or OpenAI key.")
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                if !openai {
                    Text("Add an OpenAI key above to use OpenAI voices and models. It is the same key agents use for OpenAI models.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                Group {
                    SquareChoices(label:"OpenAI call voice model",selection:choice("realtime"),options:models("realtime"))
                    SquareChoices(label:"OpenAI transcription model",selection:choice("transcribe"),options:models("transcribe"))
                    SquareChoices(label:"OpenAI speech model",selection:choice("tts"),options:models("tts"))
                }.disabled(!openai).opacity(openai ? 1 : 0.55)
            } else if problem.isEmpty { ProgressView().controlSize(.small) }
            if !problem.isEmpty { Text(problem).font(.caption).foregroundStyle(.red) }
        }.padding(16).frame(maxWidth:.infinity,alignment:.leading).detailSurface().task { await load() }
    }
}
