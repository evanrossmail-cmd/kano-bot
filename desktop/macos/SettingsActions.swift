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
    @State private var loginHosts = ""
    @State private var allowedHosts = ""
    @State private var secret = ""
    @State private var grants = Set<String>()
    @State private var keyName = ""
    @State private var keyValue = ""
    @State private var keyScope = "shared"
    @State private var removing:Value?
    @State private var busy = false

    // Owner contact profile autofill state
    @State private var profileLoaded = false
    @State private var fullName = ""
    @State private var preferredName = ""
    @State private var email = ""
    @State private var phone = ""
    @State private var company = ""
    @State private var jobTitle = ""
    @State private var website = ""
    @State private var addressLine1 = ""
    @State private var addressLine2 = ""
    @State private var city = ""
    @State private var region = ""
    @State private var postalCode = ""
    @State private var country = ""
    @State private var notes = ""
    @State private var shareWithAllAgents = true
    @State private var profileAgentIds = Set<String>()
    @State private var profileSavedNote = ""

    func run(_ action:@escaping () async throws -> Void) {
        busy = true; Task { defer { busy = false }; do { try await action(); await reload() } catch { model.report(error) } }
    }

    func syncProfileFromData() {
        let p = data["profile"]
        fullName = p.string("fullName")
        preferredName = p.string("preferredName")
        email = p.string("email")
        phone = p.string("phone")
        company = p.string("company")
        jobTitle = p.string("jobTitle")
        website = p.string("website")
        addressLine1 = p.string("addressLine1")
        addressLine2 = p.string("addressLine2")
        city = p.string("city")
        region = p.string("region")
        postalCode = p.string("postalCode")
        country = p.string("country")
        notes = p.string("notes")
        if case .bool(let shareBool) = p["shareWithAllAgents"] {
            shareWithAllAgents = shareBool
        } else {
            shareWithAllAgents = true
        }
        profileAgentIds = Set(p["agentIds"].elements.map(\.display))
        profileLoaded = true
    }

    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            DisclosureGroup("Store a password or token") {
                VStack(alignment:.leading) {
                    TextField("Name",text:$name); TextField("Site or service",text:$service)
                    SquareChoices(label:"Kind",selection:$kind,options:[("password","Password"),("api_key","API key"),("token","Token"),("note","Note")])
                    TextField("Username or email (optional)",text:$username)
                    TextField("Login sites (optional, e.g. github.com, *.linear.app)",text:$loginHosts)
                    TextField("Allowed API hosts (optional, e.g. api.github.com)",text:$allowedHosts)
                    SecureField("Secret value",text:$secret)
                    Text("May be used by").bold()
                    ForEach(model.workspace?.agents ?? []) { agent in Toggle(agent.name,isOn:Binding(get:{grants.contains(agent.id)},set:{if $0 { grants.insert(agent.id) } else { grants.remove(agent.id) }})) }
                    Button("Store in Keychain") { run {
                        let _:Receipt = try await model.request("vault/secrets",["name":name,"service":service,"kind":kind,"username":username,"loginHosts":loginHosts,"allowedHosts":allowedHosts,"value":secret,"agentIds":Array(grants)])
                        name = ""; service = ""; username = ""; loginHosts = ""; allowedHosts = ""; secret = ""; grants = []
                    } }.disabled(name.isEmpty || secret.isEmpty)
                }
            }
            DisclosureGroup("Owner contact profile (autofill)") {
                VStack(alignment:.leading,spacing:6) {
                    Text("Non-secret personal & business details agents can autofill into web forms and sign-ups. Never store passwords or card numbers here.")
                        .font(.caption).foregroundStyle(.secondary)
                    TextField("Full name",text:$fullName)
                    TextField("Preferred name",text:$preferredName)
                    TextField("Email",text:$email)
                    TextField("Phone",text:$phone)
                    TextField("Company",text:$company)
                    TextField("Job title",text:$jobTitle)
                    TextField("Website",text:$website)
                    TextField("Address line 1",text:$addressLine1)
                    TextField("Address line 2",text:$addressLine2)
                    HStack {
                        TextField("City",text:$city)
                        TextField("State / region",text:$region)
                    }
                    HStack {
                        TextField("Postal / ZIP code",text:$postalCode)
                        TextField("Country",text:$country)
                    }
                    TextField("Autofill notes (optional)",text:$notes,axis:.vertical)
                    Toggle("Share with all agents",isOn:$shareWithAllAgents)
                    if !shareWithAllAgents {
                        ForEach(model.workspace?.agents ?? []) { agent in
                            Toggle(agent.name,isOn:Binding(get:{profileAgentIds.contains(agent.id)},set:{if $0 { profileAgentIds.insert(agent.id) } else { profileAgentIds.remove(agent.id) }}))
                        }
                    }
                    HStack {
                        Button("Save contact profile") {
                            profileSavedNote = ""
                            run {
                                let payload:[String:Any] = [
                                    "fullName":fullName,
                                    "preferredName":preferredName,
                                    "email":email,
                                    "phone":phone,
                                    "company":company,
                                    "jobTitle":jobTitle,
                                    "website":website,
                                    "addressLine1":addressLine1,
                                    "addressLine2":addressLine2,
                                    "city":city,
                                    "region":region,
                                    "postalCode":postalCode,
                                    "country":country,
                                    "notes":notes,
                                    "shareWithAllAgents":shareWithAllAgents,
                                    "agentIds":Array(profileAgentIds),
                                ]
                                let _:Receipt = try await model.request("vault/profile",payload,method:"PUT")
                                profileSavedNote = "Saved."
                            }
                        }
                        if !profileSavedNote.isEmpty {
                            Text(profileSavedNote).font(.caption).foregroundStyle(.secondary)
                        }
                    }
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
        }
        .onAppear { if !profileLoaded { syncProfileFromData() } }
        .disabled(busy)
        .confirmationDialog("Delete this provider key?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { key in
            Button("Delete key",role:.destructive) { run {
                var query = URLComponents(); query.queryItems = [URLQueryItem(name:"name",value:key.string("name")),URLQueryItem(name:"scope",value:key.string("scope"))]
                let _:Receipt = try await model.request("vault/env?" + (query.percentEncodedQuery ?? ""),method:"DELETE")
            } }
        }
    }
}
