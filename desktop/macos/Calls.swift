import AVFoundation
import SwiftUI

// The same ephemeral xAI session and server-mediated tool calls as the web client.
@MainActor final class VoiceCall: ObservableObject {
    struct Session: Decodable {
        let callId, clientSecret:String
        let websocketUrl:URL
        let sampleRate:Double
        let session:Value
    }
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
            guard s.websocketUrl.scheme == "wss", s.websocketUrl.host == "api.x.ai", s.sampleRate == 24000 else { throw URLError(.badServerResponse) }
            let sock = URLSession.shared.webSocketTask(with:s.websocketUrl,protocols:["xai-client-secret." + s.clientSecret])
            ws = sock; sock.resume()
            try await send(["type":"session.update","session":try JSONSerialization.jsonObject(with:JSONEncoder().encode(s.session))])
            let node = engine.inputNode
            try node.setVoiceProcessingEnabled(true)
            let format = node.outputFormat(forBus:0)
            guard format.sampleRate > 0, let converter = AVAudioConverter(from:format,to:pcm) else { throw URLError(.cannotDecodeContentData) }
            engine.attach(player)
            let playbackFormat = AVAudioFormat(standardFormatWithSampleRate:24000,channels:1)!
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
            try engine.start(); player.play()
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
                case "error": throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:(event["error"] as? [String:Any])?["message"] as? String ?? "Voice service error"])
                default: break
                }
            }
        } catch {
            if !ended && !Task.isCancelled { model.report(error) }
            await finish(model)
        }
    }
    func finish(_ model:Model) async {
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
