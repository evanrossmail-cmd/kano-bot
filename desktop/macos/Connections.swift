import SwiftUI

struct AppDirectory: Decodable {
    struct Toolkit: Decodable, Identifiable {
        let slug, name: String
        let logo: String?
        let connected, needsOwnApp: Bool
        var id: String { slug }
    }
    struct Account: Decodable, Identifiable {
        let id, toolkit, toolkitName, status: String
        let logo: String?
        let agentIds: [String]
    }
    let configured: Bool
    let error: String?
    let catalog: [Toolkit]
    let connections: [Account]
}
struct ConnectedAppsView: View {
    @ChatModel var model: ChatStore
    @State private var directory: AppDirectory?
    @State private var search = ""
    @State private var key = ""
    @State private var busy = false
    @State private var disconnecting:AppDirectory.Account?
    @State private var activeTask: Task<Void, Never>?
    @State private var connecting = ""
    func load() async {
        do {
            var query = URLComponents()
            query.queryItems = [URLQueryItem(name:"q",value:search)]
            let value: AppDirectory = try await model.request("apps?" + (query.percentEncodedQuery ?? ""))
            if !Task.isCancelled { directory = value }
        } catch { if !Task.isCancelled { model.report(error) } }
    }
    func run(_ operation: @escaping () async throws -> Void) {
        guard !busy else { return }
        busy = true
        activeTask?.cancel()
        activeTask = Task {
            defer { busy = false; activeTask = nil }
            do { try await operation(); if !Task.isCancelled { await load() } } catch { if !Task.isCancelled { model.report(error) } }
        }
    }
    var body: some View {
        ScrollView { LazyVStack(alignment:.leading,spacing:14) {
            if let directory {
                if !directory.configured {
                    VStack(alignment:.leading,spacing:10) {
                        HStack(spacing: 8) {
                            ServiceMark(id: "composio")
                            Text("# Set up app connections").font(.systemLabel).foregroundStyle(.secondary)
                        }
                        Text("Use a project API key from Composio Platform → Settings → API Keys.").font(.caption).foregroundStyle(.secondary)
                        SecureField("Composio project API key",text:$key)
                        Button("Save in the vault") { run {
                            let _: Receipt = try await model.request("integrations/composio",["key":key],method:"PUT"); key = ""
                        } }.buttonStyle(RoomControlStyle(primary:true)).disabled(key.isEmpty || busy)
                    }.padding(14).detailSurface()
                } else {
                    if let error = directory.error {
                        ActionRow {
                            Text(error).font(.caption).foregroundStyle(.red)
                        } actions: {
                            Button("Try again") { Task { await load() } }.buttonStyle(RoomControlStyle())
                        }.padding(12).detailSurface()
                    }

                    VStack(alignment:.leading,spacing:0) {
                        HStack {
                            Text("# Connected apps (\(directory.connections.count))").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                            Spacer()
                        }.padding(.horizontal,14).padding(.top,12).padding(.bottom,8)
                        if directory.connections.isEmpty {
                            EmptyStateCard(
                                symbol: "square.grid.2x2",
                                title: "No accounts connected yet",
                                detail: "Choose an app below to get started.",
                                compact: true,
                                framed: false
                            )
                        } else {
                            ForEach(Array(directory.connections.enumerated()), id:\.element.id) { index, account in
                                if index > 0 { Divider() }
                                DisclosureGroup {
                                    VStack(alignment:.leading,spacing:8) {
                                        let agents = model.workspace?.agents ?? []
                                        if !agents.isEmpty {
                                            Text("Used by").font(.caption).foregroundStyle(.secondary)
                                            FlowLayout(spacing:16,lineSpacing:4) {
                                                ForEach(agents) { agent in
                                                    Toggle(agent.name,isOn:Binding(get:{account.agentIds.contains(agent.id)},set:{ grant in
                                                        run {
                                                            var ids = Set(account.agentIds)
                                                            if grant { ids.insert(agent.id) } else { ids.remove(agent.id) }
                                                            let _: Receipt = try await model.request("apps/grants/\(account.toolkit)",["agentIds":Array(ids)],method:"PUT")
                                                        }
                                                    })).disabled(busy)
                                                }
                                            }
                                        }
                                        FlowLayout(spacing:8) {
                                            Button("Check connection") { run { let _:Receipt = try await model.request("apps/recheck/" + account.toolkit,[:]) } }
                                                .buttonStyle(RoomControlStyle())
                                            Button("Disconnect…",role:.destructive) { disconnecting = account }
                                                .buttonStyle(RoomControlStyle())
                                        }.padding(.top,2)
                                    }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,6)
                                } label: {
                                    HStack(spacing:8) {
                                        ServiceMark(id: account.toolkit, size: 22, logo: account.logo)
                                        VStack(alignment:.leading,spacing:2) {
                                            Text(account.toolkitName).font(.system(size:13,weight:.medium))
                                            Text(account.status).font(.caption.monospaced()).foregroundStyle(.secondary)
                                        }.multilineTextAlignment(.leading)
                                        Spacer(minLength:8)
                                        Text("\(account.agentIds.count) \(account.agentIds.count == 1 ? "agent" : "agents")")
                                            .font(.caption).foregroundStyle(.secondary).lineLimit(1).fixedSize()
                                    }
                                }.padding(.horizontal,14).padding(.vertical,10)
                            }
                        }
                    }.detailSurface()

                    VStack(alignment:.leading,spacing:0) {
                        HStack(spacing:8) {
                            Text("# Add an app").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                            Spacer()
                            if !search.isEmpty {
                                Button("Clear") { search = "" }.buttonStyle(RoomControlStyle())
                            }
                        }.padding(.horizontal,14).padding(.top,12).padding(.bottom,8)
                        TextField("Search apps",text:$search).verbatimInput().padding(.horizontal,14).padding(.bottom,10)
                        Divider()
                        if directory.catalog.isEmpty && directory.error == nil {
                            EmptyStateCard(symbol: "magnifyingglass", title: "No matching apps", compact: true, framed: false)
                        } else {
                            ForEach(Array(directory.catalog.enumerated()), id:\.element.id) { index, app in
                                if index > 0 { Divider() }
                                HStack(spacing:10) {
                                    ServiceMark(id: app.slug, size: 22, logo: app.logo)
                                    Text(app.name).font(.system(size:13))
                                    Spacer()
                                    if app.connected {
                                        Text("Connected").font(.caption.monospaced()).foregroundStyle(.secondary)
                                    } else if connecting == app.slug {
                                        Text("Waiting…").font(.caption).foregroundStyle(.secondary)
                                        Button("Cancel") { activeTask?.cancel() }.buttonStyle(RoomControlStyle())
                                    } else {
                                        Button(app.needsOwnApp ? "Dev setup required" : "Connect") {
                                            run {
                                                connecting = app.slug
                                                defer { connecting = "" }
                                                try await model.connectApp(app.slug)
                                            }
                                        }.buttonStyle(RoomControlStyle()).disabled(busy || app.needsOwnApp)
                                    }
                                }.padding(.horizontal,14).padding(.vertical,9)
                            }
                        }
                    }.detailSurface()
                }
            } else { ProgressView() }
        }.padding(2).padding(.bottom,24) }.task(id:search) {
            if !search.isEmpty { try? await Task.sleep(for:.milliseconds(180)) }
            guard !Task.isCancelled else { return }
            await load()
        }
        .onDisappear { activeTask?.cancel(); activeTask = nil }
        .confirmationDialog("Disconnect this account?",isPresented:Binding(get:{disconnecting != nil},set:{if !$0 { disconnecting = nil }}),presenting:disconnecting) { account in
            Button("Disconnect " + account.toolkitName,role:.destructive) { run {
                var q = URLComponents(); q.queryItems = [URLQueryItem(name:"toolkit",value:account.toolkit)]
                let _:Receipt = try await model.request("apps/connections/" + account.id + "?" + (q.percentEncodedQuery ?? ""),[:],method:"DELETE")
            } }
        }
    }
}
