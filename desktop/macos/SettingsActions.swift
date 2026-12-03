import SwiftUI

struct AgentLimits:View {
    @EnvironmentObject var model:Model
    @State private var changes:[String:Int] = [:]
    @State private var approvals:[Value] = []
    @State private var saving = false
    let fields:[(String,String,ClosedRange<Int>)] = [
        ("maxConcurrentRuns","Pieces of work at once",1...10),("maxDelegationDepth","Delegation depth",0...4),("maxRequestsPerRootRun","Requests per task",0...20),("maxRunMinutes","Minutes per run",1...240),("requestTimeoutSec","Seconds to wait for another agent",30...3600)]
    var body:some View {
        VStack(alignment:.leading) {
            DisclosureGroup("Recent approvals") {
                if approvals.isEmpty { Text("Nothing has needed approval yet.") }
                ForEach(approvals.prefix(20),id:\.identifier) { row in LabeledContent(row.string("title"),value:row.string("status").capitalized) }
            }
            DisclosureGroup("Limits") {
                ForEach(fields,id:\.0) { key,label,range in
                    let n = changes[key] ?? Int(model.workspace?.limits[key].display ?? "") ?? range.lowerBound
                    Stepper(label + " · " + String(n),value:Binding(get:{n},set:{changes[key] = $0}),in:range)
                }
                Button("Save limits") { saving = true; Task {
                    defer { saving = false }
                    do { let _:Receipt = try await model.request("limits",changes,method:"PUT"); await model.connect(); changes.removeAll() }
                    catch { model.report(error) }
                } }.disabled(saving || changes.isEmpty)
            }
        }.task { do { approvals = try await model.request("approvals") } catch { if !Task.isCancelled { model.report(error) } } }
    }
}

struct VaultEntryForm:View {
    let data:Value
    let reload:() async -> Void
    @EnvironmentObject var model:Model
    @State private var name = ""
    @State private var service = ""
    @State private var kind = "password"
    @State private var username = ""
    @State private var allowedHosts = ""
    @State private var secret = ""
    @State private var grants = Set<String>()
    @State private var keyName = ""
    @State private var keyValue = ""
    @State private var keyScope = "shared"
    @State private var removing:Value?
    @State private var busy = false
    func run(_ action:@escaping () async throws -> Void) {
        busy = true; Task { defer { busy = false }; do { try await action(); await reload() } catch { model.report(error) } }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            DisclosureGroup("Store a password or token") {
                VStack(alignment:.leading) {
                    TextField("Name",text:$name); TextField("Site or service",text:$service)
                    SquareChoices(label:"Kind",selection:$kind,options:[("password","Password"),("api_key","API key"),("token","Token"),("note","Note")])
                    TextField("Username (optional)",text:$username)
                    TextField("Allowed API hosts (optional, e.g. api.github.com)",text:$allowedHosts)
                    SecureField("Secret value",text:$secret)
                    Text("May be used by").bold()
                    ForEach(model.workspace?.agents ?? []) { agent in Toggle(agent.name,isOn:Binding(get:{grants.contains(agent.id)},set:{if $0 { grants.insert(agent.id) } else { grants.remove(agent.id) }})) }
                    Button("Store in Keychain") { run {
                        let _:Receipt = try await model.request("vault/secrets",["name":name,"service":service,"kind":kind,"username":username,"allowedHosts":allowedHosts,"value":secret,"agentIds":Array(grants)])
                        name = ""; service = ""; username = ""; allowedHosts = ""; secret = ""; grants = []
                    } }.disabled(name.isEmpty || secret.isEmpty)
                }
            }
            DisclosureGroup("Model provider keys") {
                VStack(alignment:.leading) {
                    ForEach(Array(data["envKeys"].elements.enumerated()),id:\.offset) { _, key in
                        HStack { Text(key.string("name")).font(.body.monospaced()); Text(key.string("scope")); Spacer(); Button("Delete key") { removing = key } }
                    }
                    TextField("Environment variable name",text:$keyName); SecureField("Key value",text:$keyValue)
                    SquareChoices(label:"Available to",selection:$keyScope,options:model.agentChoices("All agents",firstValue:"shared",value:{ $0.profile }))
                    Button("Store provider key") { run {
                        let _:Receipt = try await model.request("vault/env",["name":keyName.trimmingCharacters(in:.whitespaces).uppercased(),"scope":keyScope,"value":keyValue],method:"PUT")
                        keyName = ""; keyValue = ""
                    } }.disabled(keyName.isEmpty || keyValue.isEmpty)
                }
            }
        }.disabled(busy).confirmationDialog("Delete this provider key?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { key in
            Button("Delete key",role:.destructive) { run {
                var query = URLComponents(); query.queryItems = [URLQueryItem(name:"name",value:key.string("name")),URLQueryItem(name:"scope",value:key.string("scope"))]
                let _:Receipt = try await model.request("vault/env?" + (query.percentEncodedQuery ?? ""),method:"DELETE")
            } }
        }
    }
}
