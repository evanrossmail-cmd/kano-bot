import SwiftUI
import AVFoundation

struct AgentEditor:View {
    let agent:Agent
    @EnvironmentObject var model:Model
    @Environment(\.dismiss) var dismiss
    @State private var tab = "Identity"
    @State private var fields:[String:String]
    @State private var soul = ""
    @State private var providers:[Value] = []
    @State private var skills:[Value] = []
    @State private var toolsets:Value?
    @State private var voices:Value?
    @State private var sample:AVAudioPlayer?
    @State private var providerKey = ""
    @State private var onlyAgent = true
    @State private var oauthFlow: ModelProviderOAuthFlowDTO?
    @State private var oauthCode = ""
    @State private var copiedOAuthCode = false
    @State private var customEndpoint:String?
    @State private var speed:Double
    @State private var skillQuery = ""
    @State private var skillRef = ""
    @State private var skillOutput = ""
    @State private var installSkill = false
    @State private var pendingLocal = false
    @State private var busy = false
    @State private var loadedSoul = false
    @State private var loadedSkills = false
    init(agent:Agent,initial:String = "Identity") {
        _tab = State(initialValue:initial)
        self.agent = agent; _speed = State(initialValue:agent.voiceSpeed)
        _fields = State(initialValue:["name":agent.name,"role":agent.role,"description":agent.description,"avatarShape":agent.avatarShape,"avatarColor":agent.avatarColor,"provider":agent.provider,"model":agent.model,"execTarget":agent.execTarget,"effort":agent.effort,"voice":agent.voice,"voiceLanguage":agent.voiceLanguage])
    }
    func binding(_ key:String) -> Binding<String> { Binding(get:{fields[key] ?? ""},set:{fields[key] = $0}) }
    var path:String { "agents/" + agent.id }
    func save(_ confirmed:Bool = false) async {
        if tab == "Access", let target = fields["execTarget"], ["local","host"].contains(target), agent.execTarget != target, !confirmed { pendingLocal = true; return }
        busy = true; defer { busy = false }
        do {
            if tab == "Personality" {
                let _:Receipt = try await model.request(path + "/soul",["text":soul],method:"PUT")
            } else {
                let keys:[String]
                switch tab {
                case "Model": keys = ["provider","model","effort"]
                case "Access": keys = ["execTarget"]
                case "Voice": keys = ["voice","voiceLanguage"]
                default: keys = ["name","role","description","avatarShape","avatarColor"]
                }
                var update:[String:Any] = fields.filter { keys.contains($0.key) }
                if tab == "Identity" {
                    let trimmedName = (fields["name"] ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
                    guard !trimmedName.isEmpty else { return }
                    update["name"] = trimmedName
                }
                if tab == "Model" {
                    let validation:Value = try await model.request(path + "/models/validate",["provider":fields["provider"] ?? "","model":fields["model"] ?? ""])
                    guard validation["ok"].display == "true" else { model.error = validation.string("error"); return }
                    if fields["provider"] == "custom", let customEndpoint { update["customBaseUrl"] = customEndpoint }
                    if !validation.string("warning").isEmpty { model.error = validation.string("warning") }
                }
                if tab == "Voice" { update["voiceSpeed"] = speed }
                if confirmed { update["confirmLocal"] = true }
                let _:Receipt = try await model.request(path,update,method:"PATCH")
            }
            await model.connect(); dismiss()
        } catch { model.report(error) }
    }
    func operate(_ operation:@escaping () async throws -> Void) {
        busy = true; Task { defer { busy = false }; do { try await operation() } catch { model.report(error) } }
    }
    func loadModels() async throws {
        let data:Value = try await model.request(path + "/models?refresh=1")
        providers = data["providers"].elements; customEndpoint = data.string("customBaseUrl")
    }
    var providerOptions:[(value:String,title:String)] {
        var seen = Set<String>()
        var list:[(value:String,title:String)] = []
        for item in providers {
            let slug = item.string("slug")
            guard !slug.isEmpty, seen.insert(slug).inserted else { continue }
            let name = item.string("name")
            list.append((value:slug,title:name.isEmpty ? slug : name))
        }
        if !agent.provider.isEmpty, seen.insert(agent.provider).inserted {
            list.append((value:agent.provider,title:agent.provider))
        }
        return list
    }
    var unavailableProviders:Set<String> {
        Set(providers.filter { $0.string("access") == "unsupported" }.map { $0.string("slug") })
    }
    func voiceOptions(from data:Value) -> [(value:String,title:String)] {
        var seen = Set<String>()
        var list:[(value:String,title:String)] = []
        for item in data["voices"].elements {
            let id = item.identifier
            guard !id.isEmpty, seen.insert(id).inserted else { continue }
            let name = item.string("name")
            let provider = item.string("provider") == "openai" ? "OpenAI" : "xAI"
            list.append((value:id,title:(name.isEmpty ? id.capitalized : name) + " · " + provider))
        }
        if !agent.voice.isEmpty, seen.insert(agent.voice).inserted {
            list.append((value:agent.voice,title:voiceDisplayName(agent.voice)))
        }
        // xAI's voices, then OpenAI's, each in name order.
        let openai = { (v:(value:String,title:String)) in v.value.lowercased().hasPrefix("openai:") }
        return list.sorted { openai($0) != openai($1) ? !openai($0) : $0.title.localizedCaseInsensitiveCompare($1.title) == .orderedAscending }
    }
    var skillsPanel:some View {
        VStack(alignment:.leading,spacing:10) {
            if !loadedSkills {
                ProgressView("Loading skills…").controlSize(.small)
            } else if skills.isEmpty {
                Text("No skills installed for " + agent.name + " yet.").foregroundStyle(.secondary)
            }
            ForEach(Array(skills.enumerated()),id:\.offset) { _, skill in
                HStack { Toggle(skill.string("name"),isOn:Binding(get:{skill["enabled"].display == "true"},set:{ enabled in operate {
                    skills = try await model.request(path + "/skills/toggle",["name":skill.string("name"),"enabled":enabled])
                } }))
                Button("Read") { operate {
                    var query = URLComponents(); query.queryItems = [URLQueryItem(name:"path",value:skill.string("path"))]
                    let result:Value = try await model.request(path + "/skills/read?" + (query.percentEncodedQuery ?? "")); skillOutput = result.string("text")
                } }.disabled(skill.string("path").isEmpty) }
                Text(skill.string("description")).font(.caption).foregroundStyle(.secondary)
            }
            TextField("Search skill hub",text:$skillQuery)
            Button("Search") { operate { var query = URLComponents(); query.queryItems = [URLQueryItem(name:"q",value:skillQuery)]; let r:Value = try await model.request(path + "/skills/search?" + (query.percentEncodedQuery ?? "")); skillOutput = r.string("output") } }.disabled(skillQuery.count < 2)
            if !skillOutput.isEmpty { Text(skillOutput).font(.caption.monospaced()).textSelection(.enabled) }
            TextField("Skill reference",text:$skillRef)
            Button("Install skill") { installSkill = true }.disabled(skillRef.isEmpty)
        }.disabled(busy).confirmationDialog("Install this third-party skill for " + agent.name + "?",isPresented:$installSkill) {
            Button("Install") { operate {
                let r:Value = try await model.request(path + "/skills/install",["ref":skillRef,"confirm":true]); skillOutput = r.string("output"); skills = try await model.request(path + "/skills")
            } }
        }
    }
    func picker(_ title:String,_ key:String,_ choices:[String]) -> some View {
        SquareChoices(label:title,selection:binding(key),options:choices.map { ($0,$0) })
    }
    var body:some View {
        VStack(alignment:.leading) {
            HStack(spacing:10) { CharacterPortrait(agent:agent,size:36,still:true); Text(agent.name + " settings").font(.system(size:19,weight:.semibold)); Spacer(); Button("Close") { dismiss() }.keyboardShortcut(.cancelAction) }
            ViewThatFits(in:.horizontal) {
                SquareSegments(label:"Agent settings section",selection:$tab,options:["Identity","Personality","Model","Access","Skills","Voice"].map { ($0,$0) }).fixedSize(horizontal:true,vertical:false)
                SquareChoices(label:"",selection:$tab,options:["Identity","Personality","Model","Access","Skills","Voice"].map { ($0,$0) }).accessibilityLabel("Agent settings section")
            }
            Form {
                switch tab {
                case "Identity":
                    LabelledField(label:"Name",text:binding("name")); LabelledField(label:"Role",text:binding("role")); LabelledField(label:"Description",text:binding("description"),axis:.vertical)
                    CharacterPicker(shape:binding("avatarShape"),colour:binding("avatarColor"))
                case "Personality":
                    if !loadedSoul {
                        ProgressView("Loading personality…").controlSize(.small)
                    } else {
                        TextEditor(text:$soul).scrollContentBackground(.hidden).padding(8).frame(minHeight:180).background(Color.floating).border(Color.primary.opacity(0.22))
                    }
                case "Model":
                    SquareChoices(label:"Provider",selection:binding("provider"),options:providerOptions,unavailable:unavailableProviders)
                    if let provider = providers.first(where:{$0.string("slug") == fields["provider"]}) {
                        let slug = provider.string("slug")
                        let oauthSlugs: Set<String> = ["antigravity", "openai-codex", "nous", "xai-oauth", "minimax-oauth", "qwen-oauth"]
                        if provider["authenticated"].display != "true" {
                            if !provider.string("keyEnv").isEmpty {
                                Text(provider.string("setupHint")).font(.caption).textSelection(.enabled)
                                SecureField(provider.string("keyEnv"),text:$providerKey)
                                Toggle("Only " + agent.name + " may use this key",isOn:$onlyAgent)
                                Button("Store key in Keychain") { operate {
                                    let _:Receipt = try await model.request("vault/env",["name":provider.string("keyEnv"),"scope":onlyAgent ? agent.profile : "shared","value":providerKey],method:"PUT"); providerKey = ""; try await loadModels()
                                } }.disabled(providerKey.count < 8 || busy)
                            } else if oauthSlugs.contains(slug) {
                                if let f = oauthFlow, f.slug == slug, f.status == "starting" || f.status == "waiting" {
                                    if let msg = f.message { Text(msg).font(.caption).foregroundStyle(.secondary) }
                                    if let code = f.userCode, !code.isEmpty {
                                        HStack(spacing: 8) {
                                            Text(code).font(.system(size: 15, weight: .bold, design: .monospaced)).textSelection(.enabled)
                                            Button(copiedOAuthCode ? "Copied" : "Copy code") {
                                                NSPasteboard.general.clearContents()
                                                NSPasteboard.general.setString(code, forType: .string)
                                                copiedOAuthCode = true
                                            }
                                        }
                                    }
                                    HStack(spacing: 8) {
                                        if let u = f.verificationUrl, let url = URL(string: u) {
                                            Button("Open sign-in page") { NSWorkspace.shared.open(url) }.buttonStyle(RoomControlStyle(primary: true))
                                        }
                                        Button("Check sign-in") { operate {
                                            let st: ModelProviderOAuthStatusDTO = try await model.request("model-providers/\(slug)/oauth/status")
                                            oauthFlow = st.flow
                                            try await loadModels()
                                        } }.disabled(busy)
                                        Button("Cancel") { operate {
                                            let _: Receipt = try await model.request("model-providers/\(slug)/oauth/cancel", [:])
                                            oauthFlow = nil
                                            oauthCode = ""
                                        } }.disabled(busy)
                                    }
                                    if f.requiresCodeInput == true && f.status == "waiting" {
                                        HStack(spacing: 8) {
                                            TextField("Paste authorization code or callback URL…", text: $oauthCode)
                                            Button("Complete sign-in") { operate {
                                                let next: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(slug)/oauth/code", ["code": oauthCode.trimmingCharacters(in: .whitespacesAndNewlines)])
                                                oauthFlow = next
                                                oauthCode = ""
                                                if next.status == "succeeded" { try await loadModels() }
                                            } }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || oauthCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                        }
                                    }
                                } else {
                                    Text("Sign in directly with \(provider.string("name")), or link providers in Settings → Models & AI.").font(.caption).foregroundStyle(.secondary)
                                    HStack(spacing: 8) {
                                        Button("Sign in to \(provider.string("name"))") { operate {
                                            oauthCode = ""
                                            let started: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(slug)/oauth/start", ["profile": agent.profile])
                                            oauthFlow = started
                                            if started.status == "succeeded" { try await loadModels() }
                                        } }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                                        Button("Check sign-in again") { operate { try await loadModels() } }.disabled(busy)
                                    }
                                }
                            } else {
                                Text(provider.string("setupHint")).font(.caption).textSelection(.enabled)
                                Button("Check sign-in again") { operate { try await loadModels() } }.disabled(busy)
                            }
                        }
                    }
                    if fields["provider"] == "custom", customEndpoint != nil { LabelledField(label:"Model server URL",text:Binding(get:{customEndpoint ?? ""},set:{customEndpoint = $0})) }
                    LabelledField(label:"Model",text:binding("model"))
                    SquareChoices(label:"Available models",selection:binding("model"),options:(providers.first(where:{ $0.string("slug") == fields["provider"] })?["models"].elements ?? []).map { ($0.display,$0.display) })
                    SquareChoices(label:"Effort",selection:binding("effort"),options:[("none","None"),("minimal","Minimal"),("low","Low"),("medium","Medium"),("high","High"),("xhigh","Extra high")])
                case "Access":
                    SquareChoices(label:"Execution target",selection:binding("execTarget"),options:[("remote","Remote desktop"),("local","Mac folder"),("host","This Mac (Host)"),("none","None")])
                    if fields["execTarget"] == "host" { Text("Host grants Hermes terminal, file and desktop access on the Mac running Kano. Linux remains available separately.").font(.caption) }; if let sets = toolsets {
                        let enabled = sets["enabled"].elements.map(\.display), local = sets["local"].elements.map(\.display)
                        ForEach(sets["base"].elements.map(\.display) + sets["optional"].elements.map(\.display) + local,id:\.self) { group in
                            Toggle(group,isOn:Binding(get:{enabled.contains(group)},set:{ on in operate {
                                let next = on ? Array(Set(enabled + [group])) : enabled.filter{$0 != group}
                                let _:Receipt = try await model.request(path,["toolsets":next],method:"PATCH"); toolsets = try await model.request(path + "/toolsets")
                            } })).disabled(group == "kano" || local.contains(group) || busy)
                        }
                    }
                    Button("Rewrite Hermes profile") { operate { let _:Receipt = try await model.request(path + "/reprovision",[:]) } }.disabled(busy)
                case "Voice":
                    if let voices {
                        Text("Pick an xAI (Grok) or OpenAI voice. It speaks on calls, in voice memos and in samples. Add either key under Settings → Platform.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                        SquareChoices(label:"Voice",selection:binding("voice"),options:voiceOptions(from:voices))
                        SquareChoices(label:"Language",selection:binding("voiceLanguage"),options:voices["languages"].elements.map { ($0.string("code"),$0.string("name")) })
                        SquareChoices(label:"Speaking speed",selection:$speed,options:voices["speeds"].elements.map { (Double($0.display) ?? 1,$0.display + "×") })
                        Button("Hear a sample") { operate {
                            sample?.stop(); sample = nil
                            var req = URLRequest(url:model.endpoint("voice/preview")); req.httpMethod = "POST"; req.setValue("application/json",forHTTPHeaderField:"Content-Type"); req.httpBody = try JSONSerialization.data(withJSONObject:["agentId":agent.id,"voice":fields["voice"] ?? agent.voice,"speed":speed,"language":fields["voiceLanguage"] ?? agent.voiceLanguage])
                            let (data,response) = try await URLSession.shared.data(for:req)
                            guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                            sample = try AVAudioPlayer(data:data); sample?.play()
                        } }.disabled(voices["configured"].display != "true" || busy)
                    } else { ProgressView() }
                default: skillsPanel
                }
            }.formStyle(SquareForm())
            if tab != "Skills" {
                Divider()
                HStack {
                    Spacer()
                    Button("Save") { Task { await save() } }
                        .buttonStyle(RoomControlStyle(primary:true))
                        .disabled(busy || (fields["name"] ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || (tab == "Personality" && (!loadedSoul || soul.isEmpty)))
                }
            }
        }.settingsTypography().padding(22).background(Color.detailBody).frame(minWidth:580,idealWidth:780,minHeight:460,idealHeight:680)
        .onDisappear { sample?.stop(); sample = nil }
        .task(id:tab) {
            do {
                switch tab {
                case "Personality" where !loadedSoul: let data:Value = try await model.request(path + "/soul"); soul = data.string("text"); loadedSoul = true
                case "Model": try await loadModels()
                case "Voice": voices = try await model.request("voice/options")
                case "Access": toolsets = try await model.request(path + "/toolsets")
                case "Skills": skills = try await model.request(path + "/skills"); loadedSkills = true
                default: break
                }
            } catch { if !Task.isCancelled { model.report(error) } }
        }.confirmationDialog("Allow this agent to use the selected Mac access? Host mode includes files, commands and desktop control on the Mac running Kano.",isPresented:$pendingLocal) {
            Button("Allow local execution") { Task { await save(true) } }
        }
    }
}
