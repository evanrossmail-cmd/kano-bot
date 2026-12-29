import SwiftUI
import AVFoundation

struct AgentEditor:View {
    let agent:Agent
    @ChatModel var model: ChatStore
    @Environment(\.dismiss) var dismiss
    @State private var tab = "Identity"
    @State private var autoModel: Bool
    @State private var fields:[String:String]
    @State private var original:[String:String]
    @State private var soul = ""
    @State private var savedSoul = ""
    @State private var providers:[Value] = []
    @State private var skills:[Value] = []
    @State private var toolsets:Value?
    @State private var voices:Value?
    @State private var sample:AVAudioPlayer?
    @State private var providerKey = ""
    @State private var onlyAgent = false
    @State private var loadingModels = false
    @State private var oauthFlow: ModelProviderOAuthFlowDTO?
    @State private var oauthCode = ""
    @State private var copiedOAuthCode = false
    @State private var customEndpoint:String?
    @State private var savedEndpoint:String?
    @State private var endpointKey = ""
    @State private var hasEndpointKey = false
    /// False with a server too old to keep a key for a model server.
    @State private var endpointTakesKey = false
    @State private var speed:Double
    @State private var skillQuery = ""
    @State private var skillRef = ""
    @State private var skillOutput = ""
    @State private var installSkill = false
    @State private var pendingLocal = false
    @State private var busy = false
    @State private var loadedSoul = false
    @State private var loadedSkills = false
    @State private var presets:[AgentPreset] = []
    @State private var specialists:[String]
    @State private var choosingSpecialists = false
    init(agent:Agent,initial:String = "Identity") {
        let mapped: String
        switch initial.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "", "identity", "profile": mapped = "Identity"
        case "personality", "soul": mapped = "Personality"
        case "model": mapped = "Model"
        case "access", "tools": mapped = "Access"
        case "skills": mapped = "Skills"
        case "voice": mapped = "Voice"
        default: mapped = initial
        }
        _tab = State(initialValue: mapped)
        self.agent = agent; _autoModel = State(initialValue: agent.autoModel == true); _specialists = State(initialValue:agent.specialists ?? []); _speed = State(initialValue:agent.voiceSpeed)
        let fields = ["name":agent.name,"role":agent.role,"description":agent.description,"avatarShape":agent.avatarShape,"avatarColor":agent.avatarColor,"provider":agent.provider,"model":agent.model,"execTarget":agent.execTarget,"effort":agent.effort,"voice":agent.voice,"voiceLanguage":agent.voiceLanguage]
        _fields = State(initialValue:fields); _original = State(initialValue:fields)
    }
    func binding(_ key:String) -> Binding<String> { Binding(get:{fields[key] ?? ""},set:{fields[key] = $0}) }
    var path:String { "agents/" + agent.id }
    /// Saves what was edited in every tab, not only the open one: the editor closes afterwards.
    func save(_ confirmed:Bool = false) async {
        let edited = Set(fields.keys.filter { fields[$0] != original[$0] })
        let name = (fields["name"] ?? "").trimmingCharacters(in:.whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        if edited.contains("execTarget"), ["local","host"].contains(fields["execTarget"] ?? ""), !confirmed { pendingLocal = true; return }
        busy = true; defer { busy = false }
        do {
            var update:[String:Any] = fields.filter { edited.contains($0.key) }
            if edited.contains("name") { update["name"] = name }
            let endpointEdited = fields["provider"] == "custom" && customEndpoint != nil && (customEndpoint != savedEndpoint || !newEndpointKey.isEmpty)
            if edited.contains("provider") || edited.contains("model") || endpointEdited {
                let validation:Value = try await model.request(path + "/models/validate",["provider":fields["provider"] ?? "","model":fields["model"] ?? ""])
                guard validation["ok"].display == "true" else { model.error = validation.string("error"); return }
                update["provider"] = fields["provider"] ?? ""; update["model"] = fields["model"] ?? ""
                if fields["provider"] == "custom", let customEndpoint {
                    update["customBaseUrl"] = customEndpoint
                    if !newEndpointKey.isEmpty { update["customApiKey"] = newEndpointKey }
                }
                if !validation.string("warning").isEmpty { model.error = validation.string("warning") }
            }
            if speed != agent.voiceSpeed { update["voiceSpeed"] = speed }
            if !update.isEmpty {
                if confirmed { update["confirmLocal"] = true }
                let _:Receipt = try await model.request(path,update,method:"PATCH")
            }
            if loadedSoul, soul != savedSoul, !soul.isEmpty {
                let _:Receipt = try await model.request(path + "/soul",["text":soul],method:"PUT")
            }
            await model.syncWorkspace(); dismiss()
        } catch { model.report(error) }
    }
    func operate(_ operation:@escaping () async throws -> Void) {
        busy = true; Task { defer { busy = false }; do { try await operation() } catch { model.report(error) } }
    }
    func loadModels(refresh: Bool = true) async throws {
        loadingModels = true
        defer { loadingModels = false }
        let data:Value = try await model.request(path + "/models" + (refresh ? "?refresh=1" : ""))
        providers = data["providers"].elements
        if customEndpoint == savedEndpoint { customEndpoint = data.string("customBaseUrl") }
        savedEndpoint = data.string("customBaseUrl")
        endpointTakesKey = ["true","false"].contains(data["hasCustomKey"].display)
        hasEndpointKey = data["hasCustomKey"].display == "true"
        syncSelectedModelAfterLoad()
    }
    private func syncSelectedModelAfterLoad() {
        let slug = fields["provider"] ?? ""
        if slug.isEmpty, let first = providers.first(where: { $0["authenticated"].display == "true" && $0.string("access") != "unsupported" }) {
            let nextSlug = first.string("slug")
            fields["provider"] = nextSlug
            if (fields["model"] ?? "").isEmpty, let m = first["models"].elements.first?.display, !m.isEmpty {
                fields["model"] = m
            }
            return
        }
        if let p = providers.first(where: { $0.string("slug") == slug }) {
            let models = p["models"].elements.map(\.display).filter { !$0.isEmpty }
            if (fields["model"] ?? "").isEmpty, let first = models.first {
                fields["model"] = first
            }
        }
    }
    var newEndpointKey:String { endpointKey.trimmingCharacters(in:.whitespacesAndNewlines) }
    var providerDropdownOptions:[DropdownOption<String>] {
        var seen = Set<String>()
        var list:[DropdownOption<String>] = []
        for item in providers {
            let slug = item.string("slug")
            guard !slug.isEmpty, seen.insert(slug).inserted else { continue }
            let name = item.string("name")
            let authed = item["authenticated"].display == "true"
            let access = item.string("access")
            let count = item["models"].elements.count
            let badge: String?
            if access == "unsupported" { badge = "Unsupported" }
            else if access == "local" { badge = count > 0 ? "\(count) model\(count == 1 ? "" : "s")" : "Local" }
            else if authed { badge = count > 0 ? "Connected · \(count)" : "Connected" }
            else { badge = "Needs sign-in" }
            list.append(DropdownOption(
                value: slug,
                title: name.isEmpty ? slug : name,
                badge: badge,
                badgeGreen: authed && access != "local" && access != "unsupported",
                disabled: access == "unsupported"
            ))
        }
        if !agent.provider.isEmpty, seen.insert(agent.provider).inserted {
            list.append(DropdownOption(value: agent.provider, title: agent.provider))
        }
        return list
    }
    private var providerSelectionBinding: Binding<String> {
        Binding(
            get: { fields["provider"] ?? "" },
            set: { nextSlug in
                let prev = fields["provider"] ?? ""
                fields["provider"] = nextSlug
                if nextSlug != prev {
                    let nextModels = providers.first(where: { $0.string("slug") == nextSlug })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                    let cur = fields["model"] ?? ""
                    if !nextModels.contains(cur) {
                        fields["model"] = nextModels.first ?? ""
                    }
                    if let f = oauthFlow, f.slug != nextSlug { oauthFlow = nil; oauthCode = "" }
                }
            }
        )
    }
    private var oauthPollingKey: String {
        guard let f = oauthFlow, f.status == "starting" || f.status == "waiting" else { return "" }
        return "\(f.slug):\(f.id)"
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
                VStack(alignment:.leading,spacing:2) { HStack { Toggle(skill.string("name"),isOn:Binding(get:{skill["enabled"].display == "true"},set:{ enabled in operate {
                    skills = try await model.request(path + "/skills/toggle",["name":skill.string("name"),"enabled":enabled])
                } }))
                Button("Read") { operate {
                    var query = URLComponents(); query.queryItems = [URLQueryItem(name:"path",value:skill.string("path"))]
                    let result:Value = try await model.request(path + "/skills/read?" + (query.percentEncodedQuery ?? "")); skillOutput = result.string("text")
                } }.disabled(skill.string("path").isEmpty) }
                Text(skill.string("description")).font(.caption).foregroundStyle(.secondary) }
            }
            TextField("Search skill hub",text:$skillQuery)
            Button("Search") { operate { var query = URLComponents(); query.queryItems = [URLQueryItem(name:"q",value:skillQuery)]; let r:Value = try await model.request(path + "/skills/search?" + (query.percentEncodedQuery ?? "")); skillOutput = r.string("output") } }.disabled(skillQuery.count < 2)
            if !skillOutput.isEmpty { Text(skillOutput).font(.caption.monospaced()).textSelection(.enabled) }
            TextField("Skill reference",text:$skillRef).verbatimInput()
            Button("Install skill") { installSkill = true }.disabled(skillRef.isEmpty)
        }.disabled(busy).confirmationDialog("Install this third-party skill for " + agent.name + "?",isPresented:$installSkill) {
            Button("Install") { operate {
                let r:Value = try await model.request(path + "/skills/install",["ref":skillRef,"confirm":true]); skillOutput = r.string("output"); skills = try await model.request(path + "/skills")
            } }
        }
    }
    var specialistRow:some View {
        let current = presets.chosen(specialists)
        return VStack(alignment:.leading,spacing:8) {
            Text("Specialists").font(.system(size:13,weight:.medium))
            // One sits beside its name. Several get a line of their own, so the names keep their width on a phone.
            if current.count > 1 {
                HStack(spacing:4) { ForEach(current.prefix(7)) { SpecialistPortrait(shape:$0.avatarShape,colour:$0.avatarColor) } }
            }
            HStack(spacing:12) {
                if current.count < 2 { SpecialistPortrait(shape:current.first?.avatarShape,colour:current.first?.avatarColor) }
                VStack(alignment:.leading,spacing:2) {
                    Text(current.isEmpty ? "None yet" : current.names).font(.system(size:13,weight:.semibold)).fixedSize(horizontal:false,vertical:true)
                    Text(current.count > 1 ? agent.name + " works out which one each message needs." : current.first?.summary ?? "Expert knowledge, working habits and the right tools for one or more kinds of work.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                Spacer(minLength:8)
                Button(current.isEmpty ? "Choose" : "Change") { choosingSpecialists = true }.accessibilityLabel("Choose specialists").disabled(busy || soul != savedSoul)
            }
            if soul != savedSoul { Text("Save your changes under Personality first.").font(.caption).foregroundStyle(.secondary) }
        }
        .sheet(isPresented:$choosingSpecialists) {
            #if os(iOS)
            specialistChooser(compact:true)
            #else
            specialistChooser(compact:false)
            #endif
        }
    }
    func specialistChooser(compact:Bool) -> some View {
        SpecialistChooser(name:agent.name,current:presets.chosen(specialists).map(\.id),hasMac:["local","host"].contains(original["execTarget"] ?? ""),presets:presets,compact:compact) { ids, allowMac in
            var body:[String:Any] = ["specialists":ids]
            if allowMac { body["allowLocal"] = true }
            let next:Agent = try await model.request(path + "/specialists",body,method:"PUT")
            specialists = next.specialists ?? []
            // Show what it filled in, without touching anything edited here and not saved yet.
            for (key,value) in ["role":next.role,"description":next.description,"effort":next.effort,"execTarget":next.execTarget] {
                if fields[key] == original[key] { fields[key] = value }
                original[key] = value
            }
            loadedSoul = false; loadedSkills = false
            await model.syncWorkspace()
        }
    }
    func picker(_ title:String,_ key:String,_ choices:[String]) -> some View {
        SquareChoices(label:title,selection:binding(key),options:choices.map { ($0,$0) })
    }
    /// The key of the owner's own model server. The saved one is never sent back here.
    private var endpointKeyField: some View {
        VStack(alignment:.leading,spacing:6) {
            Text("Model server key (optional)").font(.system(size:13,weight:.medium)).accessibilityHidden(true)
            HStack(spacing:8) {
                SecureField("",text:$endpointKey,prompt:Text(hasEndpointKey ? "A key is saved. Enter a new one to replace it." : "No key saved").foregroundStyle(Color.primary.opacity(0.45))).accessibilityLabel("Model server key")
                if hasEndpointKey {
                    Button("Remove key") { operate {
                        let _:Receipt = try await model.request(path,["customApiKey":NSNull()],method:"PATCH")
                        endpointKey = ""; try await loadModels()
                    } }.disabled(busy)
                }
            }
            Text("Only if your server asks for one. It is stored securely, for " + agent.name + " only, and removed if you change to a server on another computer.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
    /// Provider, model and effort for an agent whose model is fixed, with sign-in where the provider still needs it.
    @ViewBuilder private var modelFields: some View {
        let selectedProvider = providers.first(where: { $0.string("slug") == fields["provider"] })
        let selectedModels = (selectedProvider?["models"].elements ?? []).map(\.display).filter { !$0.isEmpty }
        let selectedTotal = Int(selectedProvider?["totalModels"].display ?? "") ?? selectedModels.count

        SquareDropdown(
            label: "Provider",
            selection: providerSelectionBinding,
            options: providerDropdownOptions,
            placeholder: "Choose a provider…",
            icon: ChoiceIcon.provider,
            refreshing: loadingModels,
            onRefresh: { operate { try await loadModels(refresh: true) } }
        )

        if let provider = selectedProvider {
            let slug = provider.string("slug")
            let oauthSlugs: Set<String> = ["antigravity", "openai-codex", "nous", "xai-oauth", "minimax-oauth", "qwen-oauth"]
            if provider["authenticated"].display != "true" {
                VStack(alignment: .leading, spacing: 8) {
                    if !provider.string("keyEnv").isEmpty {
                        Text(provider.string("setupHint").isEmpty ? "Paste your \(provider.string("name")) API key to unlock its models." : provider.string("setupHint"))
                            .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                        SecureField(provider.string("keyEnv"), text: $providerKey)
                        Toggle("Only " + agent.name + " may use this key", isOn: $onlyAgent).toggleStyle(TerminalToggle())
                        FlowLayout(spacing: 8) {
                            Button("Store key & load models") { operate {
                                let _:Receipt = try await model.request("vault/env",["name":provider.string("keyEnv"),"scope":onlyAgent ? agent.profile : "shared","value":providerKey.trimmingCharacters(in: .whitespacesAndNewlines)],method:"PUT")
                                providerKey = ""
                                try await loadModels(refresh: true)
                                let fresh = providers.first(where: { $0.string("slug") == slug })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                                if let first = fresh.first, !fresh.contains(fields["model"] ?? "") { fields["model"] = first }
                            } }.buttonStyle(RoomControlStyle(primary: true)).disabled(providerKey.trimmingCharacters(in: .whitespaces).count < 8 || busy)
                            if let u = URL(string: provider.string("docsUrl")), !provider.string("docsUrl").isEmpty {
                                Button("Get API key") { openExternalURL(u) }.buttonStyle(RoomControlStyle())
                            }
                        }
                    } else if oauthSlugs.contains(slug) {
                        if let f = oauthFlow, f.slug == slug, f.status == "starting" || f.status == "waiting" {
                            if let msg = f.message { Text(msg).font(.caption).foregroundStyle(.secondary) }
                            if let code = f.userCode, !code.isEmpty {
                                FlowLayout(spacing: 8) {
                                    Text(code)
                                        .font(.system(size: 15, weight: .bold, design: .monospaced))
                                        .padding(.horizontal, 9).padding(.vertical, 5)
                                        .background(Color.floating)
                                        .border(Color.primary.opacity(0.28))
                                        .textSelection(.enabled)
                                    Button(copiedOAuthCode ? "Copied" : "Copy code") {
                                        copyChatText(code)
                                        copiedOAuthCode = true
                                    }.buttonStyle(RoomControlStyle())
                                }
                            }
                            FlowLayout(spacing: 8) {
                                if let u = f.verificationUrl, let url = URL(string: u) {
                                    Button("Open sign-in page") { openExternalURL(url) }.buttonStyle(RoomControlStyle(primary: true))
                                }
                                Button("Cancel") { operate {
                                    let _: Receipt = try await model.request("model-providers/\(slug)/oauth/cancel", [:])
                                    oauthFlow = nil
                                    oauthCode = ""
                                } }.buttonStyle(RoomControlStyle()).disabled(busy)
                            }
                            if f.requiresCodeInput == true && f.status == "waiting" {
                                HStack(spacing: 8) {
                                    TextField("Paste authorization code or callback URL…", text: $oauthCode).verbatimInput()
                                    Button("Complete sign-in") { operate {
                                        let next: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(slug)/oauth/code", ["code": oauthCode.trimmingCharacters(in: .whitespacesAndNewlines)])
                                        oauthFlow = next
                                        oauthCode = ""
                                        if next.status == "succeeded" {
                                            try await loadModels(refresh: true)
                                            let fresh = providers.first(where: { $0.string("slug") == slug })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                                            if let first = fresh.first, !fresh.contains(fields["model"] ?? "") { fields["model"] = first }
                                        }
                                    } }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || oauthCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                }
                            }
                        } else {
                            Text("Sign in with \(provider.string("name")) to load its models into the dropdown below.").font(.caption).foregroundStyle(.secondary)
                            FlowLayout(spacing: 8) {
                                Button("Sign in to \(provider.string("name"))") { operate {
                                    oauthCode = ""
                                    let started: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(slug)/oauth/start", ["profile": agent.profile])
                                    oauthFlow = started
                                    if started.status == "succeeded" { try await loadModels(refresh: true) }
                                } }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                                Button("Refresh") { operate { try await loadModels(refresh: true) } }.buttonStyle(RoomControlStyle()).disabled(busy)
                            }
                        }
                    } else {
                        Text(provider.string("setupHint")).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                        Button("Check sign-in again") { operate { try await loadModels(refresh: true) } }.buttonStyle(RoomControlStyle()).disabled(busy)
                    }
                }
                .padding(12).detailSurface()
            }
        }

        if fields["provider"] == "custom", customEndpoint != nil {
            VStack(alignment: .leading, spacing: 8) {
                LabelledField(label:"Model server URL",text:Binding(get:{customEndpoint ?? ""},set:{customEndpoint = $0}), prompt: "http://127.0.0.1:11434/v1").verbatimInput()
                if endpointTakesKey { endpointKeyField }
                Button("Save server & load models") { operate {
                    var body: [String: Any] = ["customBaseUrl": (customEndpoint ?? "").trimmingCharacters(in: .whitespacesAndNewlines)]
                    if !newEndpointKey.isEmpty { body["customApiKey"] = newEndpointKey }
                    let _: Receipt = try await model.request(path, body, method: "PATCH")
                    endpointKey = ""
                    try await loadModels(refresh: true)
                    let fresh = providers.first(where: { $0.string("slug") == "custom" })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                    if let first = fresh.first, !fresh.contains(fields["model"] ?? "") { fields["model"] = first }
                } }.buttonStyle(RoomControlStyle()).disabled(busy || (customEndpoint ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(12).detailSurface()
        }

        ModelDropdown(
            label: "Model",
            selection: binding("model"),
            models: selectedModels,
            totalCount: selectedTotal,
            emptyHint: fields["provider"] == "custom"
                ? "Enter your server URL above and press Save server & load models, or type a model ID."
                : "Sign in or add a key above to load this provider's models.",
            refreshing: loadingModels,
            onRefresh: { operate { try await loadModels(refresh: true) } }
        )

        SquareDropdown(
            label: "Effort",
            selection: binding("effort"),
            options: [("none","None"),("minimal","Minimal"),("low","Low"),("medium","Medium"),("high","High"),("xhigh","Extra high")]
        )
    }
    private static let sections = ["Identity", "Personality", "Model", "Access", "Skills", "Voice"].map { ($0, $0) }
    private func sectionIcon(_ section: String) -> ChoiceIcon {
        switch section {
        case "Identity": .symbol("person")
        case "Personality": .symbol("touchid")
        case "Model": .symbol("cpu")
        case "Access": .symbol("checkmark.shield")
        case "Skills": .symbol("book")
        default: .symbol("waveform")
        }
    }

    var body:some View {
        VStack(alignment:.leading) {
            HStack(spacing:10) { CharacterPortrait(agent:agent,size:36,still:true); Text(agent.name + " settings").font(.system(size:19,weight:.semibold)); Spacer(); Button("Close") { dismiss() }.keyboardShortcut(.cancelAction) }
            SquareSegments(label:"Agent settings section",selection:$tab,options: Self.sections, icon: sectionIcon)
            Form {
                switch tab {
                case "Identity":
                    LabelledField(label:"Name",text:binding("name")); LabelledField(label:"Role",text:binding("role")); LabelledField(label:"Description",text:binding("description"),axis:.vertical)
                    // A server older than the gallery sends no groups, and cannot set up an agent that exists.
                    if presets.first?.group != nil { specialistRow }
                    #if os(iOS)
                    CharacterPicker(shape:binding("avatarShape"),colour:binding("avatarColor"),compact:true)
                    #else
                    CharacterPicker(shape:binding("avatarShape"),colour:binding("avatarColor"))
                    #endif
                case "Personality":
                    if !loadedSoul {
                        ProgressView("Loading personality…").controlSize(.small)
                    } else {
                        TextEditor(text:$soul).scrollContentBackground(.hidden).padding(8).frame(minHeight:180).background(Color.floating).border(Color.primary.opacity(0.22))
                    }
                case "Model":
                    Toggle("Let Kanto choose the model for each message", isOn: Binding(get: { autoModel }, set: { on in operate {
                        let _: Receipt = try await model.request("agents/" + agent.id, ["autoModel": on], method: "PATCH")
                        autoModel = on
                        await model.syncWorkspace()
                    } })).toggleStyle(TerminalToggle()).disabled(busy || (autoModel && agent.model.isEmpty))
                    Text(autoModel ? "Kanto picks from your linked providers by what the task needs, what is left of each allowance and what it costs." : agent.name + " always uses the model below.").font(.caption).foregroundStyle(.secondary)
                    if !autoModel || agent.model.isEmpty { modelFields }
                case "Access":
                    SquareChoices(label:"Execution target",selection:binding("execTarget"),options:[("remote","Remote desktop"),("local","Mac folder"),("host","This Mac (Host)"),("none","None")])
                    if fields["execTarget"] == "host" { Text("Host grants Hermes terminal, file and desktop access on the Mac running Kanto. Linux remains available separately.").font(.caption) }; if let sets = toolsets {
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
                        SquareChoices(label:"Voice",selection:binding("voice"),options:voiceOptions(from:voices), icon: {
                            .provider($0.lowercased().hasPrefix("openai:") ? "openai" : "xai")
                        })
                        SquareChoices(label:"Language",selection:binding("voiceLanguage"),options:voices["languages"].elements.map { ($0.string("code"),$0.string("name")) })
                        SquareChoices(label:"Speaking speed",selection:$speed,options:voices["speeds"].elements.map { (Double($0.display) ?? 1,$0.display + "×") })
                        Button("Hear a sample") { operate {
                            sample?.stop(); sample = nil
                            let data = try await model.requestData("voice/preview", ["agentId": agent.id, "voice": fields["voice"] ?? agent.voice, "speed": speed, "language": fields["voiceLanguage"] ?? agent.voiceLanguage])
                            #if os(iOS)
                            try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
                            try? AVAudioSession.sharedInstance().setActive(true)
                            #endif
                            sample = try AVAudioPlayer(data: data); sample?.play()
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
        }.settingsTypography()
        #if os(iOS)
        .padding(14).background(Color.detailBody)
        #else
        .padding(22).background(Color.detailBody).frame(minWidth:580,idealWidth:780,minHeight:460,idealHeight:680)
        #endif
        .onDisappear { sample?.stop(); sample = nil }
        .task(id:tab) {
            do {
                switch tab {
                case "Identity" where presets.isEmpty: presets = (try? await model.request("agent-presets")) ?? []
                case "Personality" where !loadedSoul: let data:Value = try await model.request(path + "/soul"); soul = data.string("text"); savedSoul = soul; loadedSoul = true
                case "Model": try await loadModels(refresh: true)
                case "Voice": voices = try await model.request("voice/options")
                case "Access": toolsets = try await model.request(path + "/toolsets")
                case "Skills": skills = try await model.request(path + "/skills"); loadedSkills = true
                default: break
                }
            } catch { if !Task.isCancelled { model.report(error) } }
        }
        .task(id: oauthPollingKey) {
            guard !oauthPollingKey.isEmpty, let slug = oauthFlow?.slug else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                do {
                    let st: ModelProviderOAuthStatusDTO = try await model.request("model-providers/\(slug)/oauth/status")
                    if let updated = st.flow {
                        oauthFlow = updated
                        if updated.status == "succeeded" {
                            try? await loadModels(refresh: true)
                            let fresh = providers.first(where: { $0.string("slug") == slug })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                            if let first = fresh.first, !fresh.contains(fields["model"] ?? "") { fields["model"] = first }
                            return
                        }
                        if updated.status != "starting" && updated.status != "waiting" { return }
                    }
                } catch { /* retry */ }
            }
        }
        .confirmationDialog("Allow this agent to use the selected Mac access? Host mode includes files, commands and desktop control on the Mac running Kanto.",isPresented:$pendingLocal) {
            Button("Allow local execution") { Task { await save(true) } }
        }
    }
}
