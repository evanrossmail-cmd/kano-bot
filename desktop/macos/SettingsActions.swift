import SwiftUI

struct AgentLimits:View {
    var showApprovals = true
    var showLimits = true
    @ChatModel var model: ChatStore
    @State private var changes:[String:Int] = [:]
    @State private var approvals:[Value] = []
    @State private var saving = false
    let fields:[(String,String,ClosedRange<Int>)] = [
        ("maxConcurrentRuns","Pieces of work at once",1...10),("maxDelegationDepth","Delegation depth",0...4),("maxRequestsPerRootRun","Requests per task",0...20),("maxRunMinutes","Minutes per run",1...240),("requestTimeoutSec","Seconds to wait for another agent",30...3600)]
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            if showApprovals {
                VStack(alignment:.leading,spacing:8) {
                    Text("# Recent approvals").font(.systemLabel).foregroundStyle(.secondary)
                    if approvals.isEmpty {
                        EmptyStateCard(symbol: "checkmark.shield", title: "Nothing has needed approval yet", compact: true, framed: false)
                    } else {
                        ForEach(approvals.prefix(20),id:\.identifier) { row in
                            HStack(alignment:.top) {
                                Text(row.string("title")).font(.system(size:13))
                                Spacer(minLength:8)
                                Text(row.string("status").capitalized).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                            Divider()
                        }
                    }
                }.padding(14).detailSurface()
            }
            if showLimits {
                VStack(alignment:.leading,spacing:10) {
                    Text("# Execution limits").font(.systemLabel).foregroundStyle(.secondary)
                    ForEach(fields,id:\.0) { key,label,range in
                        let n = changes[key] ?? Int(model.workspace?.limits[key].display ?? "") ?? range.lowerBound
                        Stepper(label + " ·\u{a0}" + String(n),value:Binding(get:{n},set:{changes[key] = $0}),in:range)
                    }
                    HStack {
                        Button("Save limits") { saving = true; Task {
                            defer { saving = false }
                            do { let _:Receipt = try await model.request("limits",changes,method:"PUT"); await model.syncWorkspace(); changes.removeAll() }
                            catch { model.report(error) }
                        } }.buttonStyle(RoomControlStyle(primary:true)).disabled(saving || changes.isEmpty)
                        if !changes.isEmpty {
                            Button("Reset") { changes.removeAll() }
                        }
                    }
                }.padding(14).detailSurface()
            }
        }.task {
            guard showApprovals else { return }
            do { approvals = try await model.request("approvals") } catch { if !Task.isCancelled { model.report(error) } }
        }
    }
}

struct VaultSecretComposer:View {
    let onSaved:() async -> Void
    let onClose:() -> Void
    @ChatModel var model: ChatStore
    @State private var name = ""
    @State private var service = ""
    @State private var kind = "password"
    @State private var username = ""
    @State private var loginHosts = ""
    @State private var allowedHosts = ""
    @State private var secret = ""
    @State private var grants = Set<String>()
    @State private var showHosts = false
    @State private var busy = false

    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("# New Keychain secret").font(.systemLabel).foregroundStyle(.secondary)
            FieldColumns {
                TextField("Name",text:$name)
                TextField("Site or service",text:$service)
            }
            SquareChoices(label:"Kind",selection:$kind,options:[("password","Password"),("api_key","API key"),("token","Token"),("note","Note")])
            FieldColumns(minimum:260) {
                TextField("Username or email (optional)",text:$username).verbatimInput()
                SecureField("Secret value",text:$secret)
            }
            Button(showHosts ? "Hide site & API host rules" : "+ Login sites & API hosts") {
                showHosts.toggle()
            }
            if showHosts {
                FieldColumns(minimum:300) {
                    LabelledField(label:"Login sites",text:$loginHosts,prompt:"github.com, *.linear.app")
                    LabelledField(label:"Allowed API hosts",text:$allowedHosts,prompt:"api.github.com")
                }.verbatimInput()
            }
            if let agents = model.workspace?.agents, !agents.isEmpty {
                VStack(alignment:.leading,spacing:4) {
                    Text("May be used by").font(.caption).foregroundStyle(.secondary)
                    FlowLayout(spacing:16,lineSpacing:4) {
                        ForEach(agents) { agent in
                            Toggle(agent.name,isOn:Binding(get:{grants.contains(agent.id)},set:{ if $0 { grants.insert(agent.id) } else { grants.remove(agent.id) } }))
                        }
                    }
                }
            }
            FlowLayout(spacing:8) {
                Button("Store in Keychain") {
                    busy = true
                    Task {
                        defer { busy = false }
                        do {
                            let _:Receipt = try await model.request("vault/secrets",["name":name,"service":service,"kind":kind,"username":username,"loginHosts":loginHosts,"allowedHosts":allowedHosts,"value":secret,"agentIds":Array(grants)])
                            name = ""; service = ""; username = ""; loginHosts = ""; allowedHosts = ""; secret = ""; grants = []
                            await onSaved()
                            onClose()
                        } catch { model.report(error) }
                    }
                }.buttonStyle(RoomControlStyle(primary:true)).disabled(busy || name.isEmpty || secret.isEmpty)
                Button("Cancel",action:onClose)
            }
        }
        .padding(14)
        .detailSurface()
        .disabled(busy)
    }
}

struct OwnerProfilePanel:View {
    let data:Value
    let reload:() async -> Void
    @ChatModel var model: ChatStore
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
    @State private var showOptional = false
    @State private var busy = false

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
        if !addressLine1.isEmpty || !city.isEmpty || !country.isEmpty || !notes.isEmpty {
            showOptional = true
        }
        profileLoaded = true
    }

    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Non-secret personal & business details agents can autofill into web forms. Never store passwords or card numbers here.")
                .font(.caption).foregroundStyle(.secondary)

            VStack(alignment:.leading,spacing:8) {
                Text("# Identity").font(.systemLabel).foregroundStyle(.secondary)
                FieldColumns {
                    TextField("Full name",text:$fullName)
                    TextField("Preferred name",text:$preferredName)
                }
                FieldColumns {
                    TextField("Email",text:$email).verbatimInput()
                    TextField("Phone",text:$phone)
                }
            }.padding(14).detailSurface()

            VStack(alignment:.leading,spacing:8) {
                Text("# Work").font(.systemLabel).foregroundStyle(.secondary)
                FieldColumns {
                    TextField("Company",text:$company)
                    TextField("Job title",text:$jobTitle)
                }
                TextField("Website",text:$website).verbatimInput()
            }.padding(14).detailSurface()

            VStack(alignment:.leading,spacing:8) {
                HStack {
                    Text("# Address & notes").font(.systemLabel).foregroundStyle(.secondary)
                    Spacer()
                    Button(showOptional ? "Hide" : "Show") { showOptional.toggle() }
                }
                if showOptional {
                    TextField("Address line 1",text:$addressLine1)
                    TextField("Address line 2",text:$addressLine2)
                    FieldColumns {
                        TextField("City",text:$city)
                        TextField("State / region",text:$region)
                    }
                    FieldColumns {
                        TextField("Postal / ZIP code",text:$postalCode)
                        TextField("Country",text:$country)
                    }
                    TextField("Autofill notes (optional)",text:$notes,axis:.vertical)
                } else {
                    Text("Optional mailing address and form-filling instructions.").font(.caption).foregroundStyle(.secondary)
                }
            }.padding(14).detailSurface()

            VStack(alignment:.leading,spacing:8) {
                Toggle("Share with all agents",isOn:$shareWithAllAgents)
                if !shareWithAllAgents {
                    FlowLayout(spacing:16,lineSpacing:4) {
                        ForEach(model.workspace?.agents ?? []) { agent in
                            Toggle(agent.name,isOn:Binding(get:{profileAgentIds.contains(agent.id)},set:{ if $0 { profileAgentIds.insert(agent.id) } else { profileAgentIds.remove(agent.id) } }))
                        }
                    }
                }
                HStack(spacing:10) {
                    Button("Save contact profile") {
                        profileSavedNote = ""
                        busy = true
                        Task {
                            defer { busy = false }
                            do {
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
                                await reload()
                            } catch { model.report(error) }
                        }
                    }.buttonStyle(RoomControlStyle(primary:true))
                    if !profileSavedNote.isEmpty {
                        Text(profileSavedNote).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }.padding(14).detailSurface()
        }
        .onAppear { if !profileLoaded { syncProfileFromData() } }
        .disabled(busy)
    }
}

struct ProviderKeysPanel:View {
    let data:Value
    let reload:() async -> Void
    @ChatModel var model: ChatStore
    @State private var addOpen = false
    @State private var keyName = ""
    @State private var keyValue = ""
    @State private var keyScope = "shared"
    @State private var removing:Value?
    @State private var busy = false

    func run(_ action:@escaping () async throws -> Void) {
        busy = true; Task { defer { busy = false }; do { try await action(); await reload() } catch { model.report(error) } }
    }

    var body:some View {
        let keys = data["envKeys"].elements
        VStack(alignment:.leading,spacing:12) {
            HStack {
                Text("\(keys.count) provider key\(keys.count == 1 ? "" : "s") stored").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Button(addOpen ? "Close" : "+ Add key") { addOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!addOpen))
            }.padding(12).detailSurface()

            if addOpen {
                VStack(alignment:.leading,spacing:10) {
                    Text("# Store model provider key").font(.systemLabel).foregroundStyle(.secondary)
                    FieldColumns(minimum:300) {
                        TextField("Variable, e.g. OPENAI_API_KEY",text:$keyName).verbatimInput().accessibilityLabel("Environment variable")
                        SecureField("Key value",text:$keyValue)
                    }
                    SquareChoices(label:"Available to",selection:$keyScope,options:model.agentChoices("All agents",firstValue:"shared",value:{ $0.profile }))
                    Button("Store provider key") { run {
                        let _:Receipt = try await model.request("vault/env",["name":keyName.trimmingCharacters(in:.whitespaces).uppercased(),"scope":keyScope,"value":keyValue],method:"PUT")
                        keyName = ""; keyValue = ""; addOpen = false
                    } }.buttonStyle(RoomControlStyle(primary:true)).disabled(keyName.isEmpty || keyValue.isEmpty)
                }.padding(14).detailSurface()
            }

            if keys.isEmpty {
                EmptyStateCard(
                    symbol: "key",
                    title: "No provider keys stored yet",
                    detail: "Add a provider API key above or sign in under Model Providers.",
                    compact: true
                )
            } else {
                VStack(alignment:.leading,spacing:0) {
                    ForEach(Array(keys.enumerated()),id:\.offset) { idx, key in
                        if idx > 0 { Divider() }
                        ActionRow {
                            HStack(spacing:6) {
                                ServiceMark(id:key.string("name"), kind:.key, size:16)
                                Text(key.string("name")).font(.system(size:13,weight:.medium,design:.monospaced))
                            }
                            Text(key.string("scope")).font(.caption.monospaced()).foregroundStyle(.secondary)
                                .padding(.horizontal,6).padding(.vertical,2)
                                .background(Color.sidebar,in:RoundedRectangle(cornerRadius:0))
                        } actions: {
                            Button("Delete") { removing = key }
                        }.padding(.horizontal,14).padding(.vertical,10)
                    }
                }.detailSurface()
            }
        }
        .disabled(busy)
        .confirmationDialog("Delete this provider key?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { key in
            Button("Delete key",role:.destructive) { run {
                var query = URLComponents(); query.queryItems = [URLQueryItem(name:"name",value:key.string("name")),URLQueryItem(name:"scope",value:key.string("scope"))]
                let _:Receipt = try await model.request("vault/env?" + (query.percentEncodedQuery ?? ""),method:"DELETE")
            } }
        }
    }
}
