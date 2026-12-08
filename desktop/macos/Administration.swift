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
            name = ""; value = ""; target = ""; if path == "memory" { newFact = "" }; await load()
        } catch { if !Task.isCancelled { model.report(error) } } }
    }
    @ViewBuilder func privilegeRows(_ rows:[Value]) -> some View {
        ForEach(Array(rows.enumerated()),id:\.offset) { _,row in
            VStack(alignment:.leading) {
                Text(row.string("tool")).font(.headline)
                let owner = model.workspace?.agents.first { $0.id == row.string("agentId") }?.name ?? "Every agent"
                Text([row.string("effect").capitalized,owner,row.string("note")].joined(separator:" · "))
                if case .object = row["match"] { Text(row["match"].display).font(.caption.monospaced()) }; Button("Remove rule") { removing = "rules/" + row.identifier }
            }.padding(.vertical,4)
        }
    }
    @ViewBuilder func platformSection(_ data:Value) -> some View {

        ForEach(data.elements,id:\.identifier) { service in
            VStack(alignment:.leading) {
                Text(service.string("name")).font(.headline); Text(service.string("purpose")).foregroundStyle(.secondary); Text(service.string("health").capitalized).font(.caption.weight(.medium)).padding(.horizontal,8).padding(.vertical,4).background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                HStack {
                    if service["configured"].display == "true" { Button("Remove key…",role:.destructive) { removing = "integrations/" + service.identifier } }
                    Button("Check connection") { operate("integrations/" + service.identifier + "/check",[:]) }
                    Button("Change key") { target = service.identifier; value = "" }
                }
                if let link = URL(string:service.string("docsUrl")), link.scheme == "https" { Link("Where to get a key",destination:link) }
                if service.identifier == "composio" { Text("In Composio Platform, select the project and open Settings → API Keys.").font(.caption) }
                if target == service.identifier { SecureField("API key",text:$value); Button("Save key") { operate("integrations/" + target,["key":value],method:"PUT") }.disabled(value.isEmpty) }
            }.padding(14).detailSurface()
        }
    }
    @ViewBuilder func memorySection(_ data:Value) -> some View {

        TextField("Search facts",text:$factSearch)
        ForEach(data["facts"].elements.filter { factSearch.isEmpty || $0.string("text").localizedCaseInsensitiveContains(factSearch) },id:\.identifier) { fact in
            Text(fact.string("text"))
            Text(fact.string("basis") == "stated" ? "You said this" : "Worked out by an agent").font(.caption)
            SquareChoices(label:"Who knows this",selection:Binding(get:{fact.string("scope") == "shared" ? "" : fact.string("agentId")},set:{ owner in
                operate("memory/" + fact.identifier,["scope":owner.isEmpty ? "shared" : "agent","agentId":owner.isEmpty ? NSNull() as Any : owner as Any],method:"PATCH")
            }),options:model.agentChoices("All agents"))
            if fact.string("basis") == "inferred" { Button("Confirm it is right") { operate("memory/" + fact.identifier,["basis":"stated"],method:"PATCH") } }
            if !fact["source"].string("chatId").isEmpty { Button("See where") {
                let chat = fact["source"].string("chatId"); let seq = Int(fact["source"]["seq"].display); model.searchChat = seq == nil ? nil : chat; model.searchSequence = seq; model.destination = chat
            } }
            if target == fact.identifier { TextField("Correct fact",text:$value); Button("Save correction") { operate("memory/" + fact.identifier,["text":value],method:"PATCH") }.disabled(value.isEmpty) }
            else { HStack { Button("Correct") { target = fact.identifier; value = fact.string("text") }; Button("Forget") { removing = "memory/" + fact.identifier } } }
            Divider()
        }
        SquareChoices(label:"Remember for",selection:$agentScope,options:model.agentChoices("All agents"))
        TextField("New fact",text:$newFact)
        Button("Remember") { operate("memory",["text":newFact,"scope":agentScope.isEmpty ? "shared" : "agent","agentId":agentScope]) }.disabled(newFact.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
        Button("Sync memory") { operate("memory/sync",[:]) }
        HonchoDetails()
    }
    @ViewBuilder func vaultSection(_ data:Value) -> some View {

        Text(data["store"].string("label")).foregroundStyle(.secondary)
        Text("Agents can match website logins by Login sites, autofill usernames/passwords blindly on the desktop, autofill your non-secret Owner contact profile, or make HTTPS API calls restricted to Allowed API hosts.")
            .font(.caption).foregroundStyle(.secondary)
        ForEach(data["secrets"].elements,id:\.identifier) { secret in DisclosureGroup(secret.string("name") + " · " + secret.string("service")) {
            let grants = Set(secret["agentIds"].elements.map(\.display))
            let loginHosts = secret["loginHosts"].elements.map(\.display)
            let hosts = secret["allowedHosts"].elements.map(\.display)
            VStack(alignment:.leading,spacing:6) {
                Text("Login sites: " + (loginHosts.isEmpty ? "None" : loginHosts.joined(separator:", ")))
                    .font(.caption).foregroundStyle(.secondary)
                if target == "login:" + secret.identifier {
                    HStack {
                        TextField("github.com, *.linear.app",text:$value)
                        Button("Save sites") {
                            let next = value
                            target = ""; value = ""
                            operate("vault/secrets/" + secret.identifier,["loginHosts":next],method:"PATCH")
                        }
                        Button("Cancel") { target = ""; value = "" }
                    }
                } else {
                    Button("Edit login sites") {
                        target = "login:" + secret.identifier
                        value = loginHosts.joined(separator:", ")
                    }
                }
            }
            VStack(alignment:.leading,spacing:6) {
                Text("Allowed API hosts: " + (hosts.isEmpty ? "None (desktop fill only)" : hosts.joined(separator:", ")))
                    .font(.caption).foregroundStyle(.secondary)
                if target == "hosts:" + secret.identifier {
                    HStack {
                        TextField("api.github.com, *.linear.app",text:$value)
                        Button("Save hosts") {
                            let next = value
                            target = ""; value = ""
                            operate("vault/secrets/" + secret.identifier,["allowedHosts":next],method:"PATCH")
                        }
                        Button("Cancel") { target = ""; value = "" }
                    }
                } else {
                    Button("Edit allowed API hosts") {
                        target = "hosts:" + secret.identifier
                        value = hosts.joined(separator:", ")
                    }
                }
            }
            ForEach(model.workspace?.agents ?? []) { agent in
                Toggle(agent.name,isOn:Binding(get:{grants.contains(agent.id)},set:{ allowed in var next = grants; if allowed {next.insert(agent.id)} else {next.remove(agent.id)}; operate("vault/secrets/" + secret.identifier,["agentIds":Array(next)],method:"PATCH") }))
            }
            Button("Delete secret") { removing = "vault/secrets/" + secret.identifier }
        } }
        VaultEntryForm(data:data,reload:load).padding(14).detailSurface()
    }
    @ViewBuilder func permissionsSection(_ data:Value) -> some View {
        AutonomySettingsView()
        DisclosureGroup("Advanced standing rules, approvals & limits") {
            VStack(alignment:.leading,spacing:12) {
                AgentLimits()
                if !data.elements.isEmpty {
                    Divider()
                    Text("Standing tool rules").font(.headline)
                    privilegeRows(data.elements)
                }
                VStack(alignment:.leading,spacing:8) {
                    Text("Add a standing rule").font(.headline)
                    TextField("Tool name (e.g. terminal, write_file, *)",text:$name)
                    SquareChoices(label:"Agent",selection:$agentScope,options:model.agentChoices("Every agent"))
                    SquareChoices(label:"Effect",selection:$effect,options:["ask","deny","allow"].map { ($0,$0.capitalized) })
                    TextField("Only when (key=value, optional)",text:$match)
                    TextField("Reason",text:$value)
                    Button("Add rule") {
                        var matches:[String:String] = [:]
                        for clause in match.split(separator:",") {
                            let parts = clause.split(separator:"=",maxSplits:1).map { $0.trimmingCharacters(in:.whitespaces) }
                            guard parts.count == 2 && !parts.contains("") else { model.error = "Each condition needs a key and a value."; return }
                            matches[parts[0]] = parts[1]
                        }
                        operate("rules",["tool":name,"effect":effect,"agentId":agentScope,"note":value,"match":matches])
                    }.disabled(name.isEmpty)
                }.roomCard()
            }.padding(.top,8)
        }
        .padding(14)
        .detailSurface()
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:12) {
                if section != "History" { HStack { Spacer(); Button("Refresh") { Task { await load() } } } }
                if section == "History" { HistoryDetails() } else if let data {
                    switch section {
                    case "Platform": platformSection(data)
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
