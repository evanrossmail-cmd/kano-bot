import SwiftUI

struct Administration:View {
    let section:String
    @EnvironmentObject var model:Model
    @State private var data:Value?
    @State private var days = 30
    @State private var name = ""
    @State private var value = ""
    @State private var target = ""
    @State private var busy = false
    @State private var removing = ""
    @State private var factSearch = ""
    @State private var newFact = ""
    @State private var effect = "ask"
    @State private var agentScope = ""
    @State private var match = ""
    @State private var loadError = ""
    @State private var vaultTab = "vault"
    @State private var vaultAddOpen = false
    @State private var permTab = "autonomy"
    @State private var ruleAddOpen = false
    @State private var memoryAddOpen = false
    func endpoint() -> String {
        ["Platform":"integrations","Permissions":"rules","Usage":"usage?days=" + String(days),"History":"history","Related":"related","Vault":"vault","Secrets":"vault","Memory":"memory","Runtime":"runtime"][section] ?? "runtime"
    }
    func load() async {
        loadError = ""
        do { data = try await model.request(endpoint()) } catch { if !Task.isCancelled { loadError = error.localizedDescription; model.report(error) } }
    }
    func operate(_ path:String,_ input:[String:Any],method:String = "POST") {
        busy = true
        Task { defer { busy = false }; do {
            let _:Receipt = try await model.request(path,input,method:method)
            name = ""; value = ""; target = ""; match = ""; if path == "memory" { newFact = ""; memoryAddOpen = false }; if path == "rules" { ruleAddOpen = false }; await load()
        } catch { if !Task.isCancelled { model.report(error) } } }
    }
    @ViewBuilder func privilegeRows(_ rows:[Value]) -> some View {
        VStack(alignment:.leading,spacing:0) {
            ForEach(Array(rows.enumerated()),id:\.offset) { idx,row in
                if idx > 0 { Divider() }
                let owner = model.workspace?.agents.first { $0.id == row.string("agentId") }?.name ?? "Every agent"
                let note = row.string("note")
                HStack(alignment:.top,spacing:10) {
                    VStack(alignment:.leading,spacing:3) {
                        HStack(spacing:8) {
                            Text(row.string("tool")).font(.system(size:13,weight:.semibold,design:.monospaced))
                            Text(row.string("effect").capitalized)
                                .font(.caption.monospaced())
                                .padding(.horizontal,6).padding(.vertical,2)
                                .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                            Text(owner).font(.caption).foregroundStyle(.secondary)
                        }
                        if !note.isEmpty { Text(note).font(.caption).foregroundStyle(.secondary) }
                        if case .object = row["match"] { Text(row["match"].display).font(.caption.monospaced()).foregroundStyle(.secondary) }
                    }
                    Spacer()
                    Button("Remove") { removing = "rules/" + row.identifier }
                }.padding(.horizontal,14).padding(.vertical,10)
            }
        }.detailSurface()
    }
    @ViewBuilder func platformSection(_ data:Value) -> some View {
        VStack(alignment:.leading,spacing:0) {
            ForEach(Array(data.elements.enumerated()),id:\.element.identifier) { idx, service in
                let configured = service["configured"].display == "true"
                let editing = target == service.identifier
                if idx > 0 { Divider() }
                VStack(alignment:.leading,spacing:8) {
                    HStack(alignment:.top,spacing:10) {
                        VStack(alignment:.leading,spacing:2) {
                            HStack(spacing:8) {
                                Text(service.string("name")).font(.system(size:14,weight:.semibold))
                                Text(service.string("health").capitalized)
                                    .font(.caption.monospaced())
                                    .foregroundStyle(configured ? Color.primary : Color.secondary)
                                    .padding(.horizontal,6).padding(.vertical,2)
                                    .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                            }
                            Text(service.string("purpose")).font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer()
                        HStack(spacing:6) {
                            if configured {
                                Button("Check") { operate("integrations/" + service.identifier + "/check",[:]) }
                            }
                            Button(editing ? "Cancel" : (configured ? "Change key" : "Set key")) {
                                if editing { target = ""; value = "" } else { target = service.identifier; value = "" }
                            }
                            if configured {
                                Button("Remove",role:.destructive) { removing = "integrations/" + service.identifier }
                            }
                        }
                    }
                    if editing || !configured {
                        if service.identifier == "composio" {
                            Text("In Composio Platform, open Project Settings → API Keys (use your ak_ key, not a ck_ client key).").font(.caption).foregroundStyle(.secondary)
                        }
                        if let link = URL(string:service.string("docsUrl")), link.scheme == "https" {
                            Link("Where to get a key",destination:link).font(.caption)
                        }
                    }
                    if editing {
                        HStack(spacing:8) {
                            SecureField("API key",text:$value)
                            Button("Save key") { operate("integrations/" + target,["key":value],method:"PUT") }
                                .buttonStyle(RoomControlStyle(primary:true))
                                .disabled(value.isEmpty)
                        }
                    }
                }.padding(14)
            }
        }.detailSurface()
    }
    @ViewBuilder func memorySection(_ data:Value) -> some View {
        HStack(spacing:8) {
            TextField("Search facts",text:$factSearch)
            Button(memoryAddOpen ? "Close" : "+ Remember") { memoryAddOpen.toggle() }
                .buttonStyle(RoomControlStyle(primary:!memoryAddOpen))
            Button("Sync") { operate("memory/sync",[:]) }
        }
        if memoryAddOpen {
            VStack(alignment:.leading,spacing:10) {
                Text("# Remember a fact").font(.systemLabel).foregroundStyle(.secondary)
                TextField("New fact",text:$newFact)
                SquareChoices(label:"Who knows this",selection:$agentScope,options:model.agentChoices("All agents"))
                Button("Save fact") { operate("memory",["text":newFact,"scope":agentScope.isEmpty ? "shared" : "agent","agentId":agentScope]) }
                    .buttonStyle(RoomControlStyle(primary:true))
                    .disabled(newFact.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
            }.padding(14).detailSurface()
        }
        let filtered = data["facts"].elements.filter { factSearch.isEmpty || $0.string("text").localizedCaseInsensitiveContains(factSearch) }
        if filtered.isEmpty {
            Text("No facts match.").font(.caption).foregroundStyle(.secondary).padding(14).detailSurface()
        } else {
            VStack(alignment:.leading,spacing:0) {
                ForEach(Array(filtered.enumerated()),id:\.element.identifier) { idx, fact in
                    let editing = target == fact.identifier
                    let scopeLabel = fact.string("scope") == "shared"
                        ? "All agents"
                        : (model.workspace?.agents.first { $0.id == fact.string("agentId") }?.name ?? "Agent")
                    if idx > 0 { Divider() }
                    VStack(alignment:.leading,spacing:8) {
                        HStack(alignment:.top,spacing:10) {
                            VStack(alignment:.leading,spacing:4) {
                                Text(fact.string("text")).font(.system(size:14))
                                HStack(spacing:8) {
                                    Text(scopeLabel).font(.caption.monospaced()).foregroundStyle(.secondary)
                                        .padding(.horizontal,6).padding(.vertical,2)
                                        .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                                    Text(fact.string("basis") == "stated" ? "You said this" : "Agent observed")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                            }
                            Spacer()
                            HStack(spacing:6) {
                                if fact.string("basis") == "inferred" {
                                    Button("Confirm") { operate("memory/" + fact.identifier,["basis":"stated"],method:"PATCH") }
                                }
                                if !fact["source"].string("chatId").isEmpty {
                                    Button("Source") {
                                        let chat = fact["source"].string("chatId"); let seq = Int(fact["source"]["seq"].display)
                                        model.searchChat = seq == nil ? nil : chat; model.searchSequence = seq; model.destination = chat
                                    }
                                }
                                Button(editing ? "Done" : "Edit") {
                                    if editing { target = ""; value = "" } else { target = fact.identifier; value = fact.string("text") }
                                }
                                Button("Forget") { removing = "memory/" + fact.identifier }
                            }
                        }
                        if editing {
                            HStack(spacing:8) {
                                TextField("Correct fact",text:$value)
                                Button("Save") { operate("memory/" + fact.identifier,["text":value],method:"PATCH") }
                                    .buttonStyle(RoomControlStyle(primary:true))
                                    .disabled(value.isEmpty)
                            }
                            SquareChoices(label:"Who knows this",selection:Binding(get:{fact.string("scope") == "shared" ? "" : fact.string("agentId")},set:{ owner in
                                operate("memory/" + fact.identifier,["scope":owner.isEmpty ? "shared" : "agent","agentId":owner.isEmpty ? NSNull() as Any : owner as Any],method:"PATCH")
                            }),options:model.agentChoices("All agents"))
                        }
                    }.padding(12)
                }
            }.detailSurface()
        }
        HonchoDetails()
    }
    @ViewBuilder func vaultSection(_ data:Value) -> some View {
        let secrets = data["secrets"].elements
        let envKeys = data["envKeys"].elements
        SquareSegments(label:"Secrets view",selection:$vaultTab,options:[
            ("vault","Vault (\(secrets.count))"),
            ("profile","Autofill profile"),
            ("keys","Provider keys (\(envKeys.count))"),
        ])

        if vaultTab == "vault" {
            HStack(spacing:10) {
                VStack(alignment:.leading,spacing:2) {
                    Text(data["store"].string("label")).font(.system(size:13,weight:.medium))
                    Text("Secrets stay in Keychain and are injected blindly for Login sites or Allowed API hosts.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Button(vaultAddOpen ? "Close" : "+ Add secret") { vaultAddOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!vaultAddOpen))
            }.padding(12).detailSurface()

            if vaultAddOpen {
                VaultSecretComposer(onSaved:load,onClose:{ vaultAddOpen = false })
            }

            if secrets.isEmpty {
                Text("No secrets saved in Keychain yet.").font(.caption).foregroundStyle(.secondary).padding(14).detailSurface()
            } else {
                VStack(alignment:.leading,spacing:0) {
                    ForEach(Array(secrets.enumerated()),id:\.element.identifier) { idx, secret in
                        let grants = Set(secret["agentIds"].elements.map(\.display))
                        let loginHosts = secret["loginHosts"].elements.map(\.display)
                        let hosts = secret["allowedHosts"].elements.map(\.display)
                        if idx > 0 { Divider() }
                        DisclosureGroup {
                            VStack(alignment:.leading,spacing:10) {
                                VStack(alignment:.leading,spacing:6) {
                                    HStack {
                                        Text("Login sites:").font(.caption.weight(.medium))
                                        Text(loginHosts.isEmpty ? "None" : loginHosts.joined(separator:", "))
                                            .font(.caption.monospaced()).foregroundStyle(.secondary)
                                        Spacer()
                                        if target != "login:" + secret.identifier {
                                            Button("Edit") {
                                                target = "login:" + secret.identifier
                                                value = loginHosts.joined(separator:", ")
                                            }
                                        }
                                    }
                                    if target == "login:" + secret.identifier {
                                        HStack(spacing:8) {
                                            TextField("github.com, *.linear.app",text:$value)
                                            Button("Save") {
                                                let next = value; target = ""; value = ""
                                                operate("vault/secrets/" + secret.identifier,["loginHosts":next],method:"PATCH")
                                            }.buttonStyle(RoomControlStyle(primary:true))
                                            Button("Cancel") { target = ""; value = "" }
                                        }
                                    }
                                }
                                VStack(alignment:.leading,spacing:6) {
                                    HStack {
                                        Text("Allowed API hosts:").font(.caption.weight(.medium))
                                        Text(hosts.isEmpty ? "None (desktop fill only)" : hosts.joined(separator:", "))
                                            .font(.caption.monospaced()).foregroundStyle(.secondary)
                                        Spacer()
                                        if target != "hosts:" + secret.identifier {
                                            Button("Edit") {
                                                target = "hosts:" + secret.identifier
                                                value = hosts.joined(separator:", ")
                                            }
                                        }
                                    }
                                    if target == "hosts:" + secret.identifier {
                                        HStack(spacing:8) {
                                            TextField("api.github.com, *.linear.app",text:$value)
                                            Button("Save") {
                                                let next = value; target = ""; value = ""
                                                operate("vault/secrets/" + secret.identifier,["allowedHosts":next],method:"PATCH")
                                            }.buttonStyle(RoomControlStyle(primary:true))
                                            Button("Cancel") { target = ""; value = "" }
                                        }
                                    }
                                }
                                if let agents = model.workspace?.agents, !agents.isEmpty {
                                    VStack(alignment:.leading,spacing:4) {
                                        Text("Agent access").font(.caption).foregroundStyle(.secondary)
                                        FlowLayout(spacing:10) {
                                            ForEach(agents) { agent in
                                                Toggle(agent.name,isOn:Binding(get:{grants.contains(agent.id)},set:{ allowed in var next = grants; if allowed {next.insert(agent.id)} else {next.remove(agent.id)}; operate("vault/secrets/" + secret.identifier,["agentIds":Array(next)],method:"PATCH") }))
                                            }
                                        }
                                    }
                                }
                                HStack {
                                    Spacer()
                                    Button("Delete secret",role:.destructive) { removing = "vault/secrets/" + secret.identifier }
                                }
                            }.padding(.top,8)
                        } label: {
                            HStack(spacing:8) {
                                Text(secret.string("name")).font(.system(size:14,weight:.medium))
                                if !secret.string("service").isEmpty {
                                    Text(secret.string("service")).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if !loginHosts.isEmpty {
                                    Text("\(loginHosts.count) site\(loginHosts.count == 1 ? "" : "s")")
                                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                                        .padding(.horizontal,6).padding(.vertical,2)
                                        .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                                }
                                if !hosts.isEmpty {
                                    Text("\(hosts.count) API")
                                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                                        .padding(.horizontal,6).padding(.vertical,2)
                                        .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                                }
                                Text("\(grants.count) agent\(grants.count == 1 ? "" : "s")")
                                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                        }.padding(.horizontal,14).padding(.vertical,10)
                    }
                }.detailSurface()
            }
        } else if vaultTab == "profile" {
            OwnerProfilePanel(data:data,reload:load)
        } else {
            ProviderKeysPanel(data:data,reload:load)
        }
    }
    @ViewBuilder func permissionsSection(_ data:Value) -> some View {
        SquareSegments(label:"Permissions view",selection:$permTab,options:[
            ("autonomy","Autonomy"),
            ("rules","Rules & approvals (\(data.elements.count))"),
            ("limits","Limits"),
        ])

        if permTab == "autonomy" {
            AutonomySettingsView()
        } else if permTab == "rules" {
            HStack {
                Text("Standing tool rules override the active autonomy mode for specific tools or agents.").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button(ruleAddOpen ? "Close" : "+ Add rule") { ruleAddOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!ruleAddOpen))
            }.padding(12).detailSurface()

            if ruleAddOpen {
                VStack(alignment:.leading,spacing:10) {
                    Text("# New standing rule").font(.systemLabel).foregroundStyle(.secondary)
                    TextField("Tool name (e.g. terminal, write_file, *)",text:$name)
                    SquareChoices(label:"Agent",selection:$agentScope,options:model.agentChoices("Every agent"))
                    SquareChoices(label:"Effect",selection:$effect,options:["ask","deny","allow"].map { ($0,$0.capitalized) })
                    HStack(spacing:10) {
                        TextField("Only when (key=value, optional)",text:$match)
                        TextField("Reason (optional)",text:$value)
                    }
                    Button("Add rule") {
                        var matches:[String:String] = [:]
                        for clause in match.split(separator:",") {
                            let parts = clause.split(separator:"=",maxSplits:1).map { $0.trimmingCharacters(in:.whitespaces) }
                            guard parts.count == 2 && !parts.contains("") else { model.error = "Each condition needs a key and a value."; return }
                            matches[parts[0]] = parts[1]
                        }
                        operate("rules",["tool":name,"effect":effect,"agentId":agentScope,"note":value,"match":matches])
                    }.buttonStyle(RoomControlStyle(primary:true)).disabled(name.isEmpty)
                }.padding(14).detailSurface()
            }

            if data.elements.isEmpty {
                Text("No standing tool rules configured.").font(.caption).foregroundStyle(.secondary).padding(14).detailSurface()
            } else {
                privilegeRows(data.elements)
            }
            AgentLimits(showApprovals:true,showLimits:false)
        } else {
            AgentLimits(showApprovals:false,showLimits:true)
        }
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:12) {
                if section != "History" && section != "Vault" && section != "Secrets" && section != "Permissions" {
                    HStack { Spacer(); Button("Refresh") { Task { await load() } } }
                }
                if section == "History" { HistoryDetails() } else if let data {
                    switch section {
                    case "Platform": platformSection(data); SpeechSetupView()
                    case "Memory": memorySection(data)
                    case "Vault", "Secrets": vaultSection(data)
                    case "Permissions": permissionsSection(data)
                    case "Related": RelatedDetails(data:data,reload:load)
                    case "Usage": UsageDetails(data:data,days:$days,reload:load)
                    default: RuntimeDetails(report:data,reload:load)
                    }
                } else if !loadError.isEmpty {
                    Text(loadError).foregroundStyle(.secondary)
                    Button("Retry") { Task { await load() } }
                } else { ProgressView() }
            }.frame(maxWidth:.infinity,alignment:.leading).padding(2).padding(.bottom,24).disabled(busy)
        }.task(id:days) { if section != "History" { await load() } }
        .confirmationDialog("Remove this item?",isPresented:Binding(get:{!removing.isEmpty},set:{if !$0 { removing = "" }}),presenting:removing) { path in
            Button("Remove",role:.destructive) { operate(path,[:],method:"DELETE") }
        }

    }
}
extension Value {
    subscript(_ key:String) -> Value { if case .object(let fields) = self { return fields[key] ?? .null }; return .null }
    var elements:[Value] { if case .array(let values) = self { return values }; return [] }
    func string(_ key:String) -> String { if case .string(let value) = self[key] { return value }; return "" }
    var identifier:String { string("id") }
}
