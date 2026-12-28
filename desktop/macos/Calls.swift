import AVFoundation
import SwiftUI

/// How a stored voice id reads: "openai:marin" → "Marin · OpenAI"; "eve" → "Eve".
func voiceDisplayName(_ id:String,fallback:String = "Default voice") -> String {
    guard !id.isEmpty else { return fallback }
    let openai = id.lowercased().hasPrefix("openai:")
    return (openai ? String(id.dropFirst(7)) : id).capitalized + (openai ? " · OpenAI" : "")
}

struct CallView:View {
    let chat:Chat, agent:Agent
    var body:some View {
        VoiceCallPanel(chat: chat, agentName: agent.name) {
            CharacterPortrait(agent:agent,size:100,still:true)
        }
        #if os(macOS)
        .frame(width:460,height:390)
        #endif
    }
}

/// Which provider transcribes dictation, and which OpenAI speech models Kanto uses. Each agent's
/// voice (in its settings) decides who speaks for it on calls and in voice memos.
struct SpeechSetupView:View {
    @ChatModel var model: ChatStore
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
            SettingsHeading("Voice & speech", symbol: "waveform").accessibilityLabel("Voice and speech")
            Text("Each agent's voice, in its settings, decides who speaks for it on calls and in voice memos: an xAI (Grok) voice or an OpenAI voice.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            if let data {
                let providers = data["providers"].elements
                let dictationOptions:[(value:String,title:String)] = [("auto","Automatic")] + providers.map { ($0.identifier,$0.string("name") + ($0["configured"].display == "true" ? "" : " (no key)")) }
                let openai = providers.first { $0.identifier == "openai" }?["configured"].display == "true"
                SquareSegments(label:"Dictation and push to talk",selection:Binding(get:{ data["setup"]["dictation"].display },set:{ save(["dictation":$0]) }),
                               options:dictationOptions, icon: ChoiceIcon.provider)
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
