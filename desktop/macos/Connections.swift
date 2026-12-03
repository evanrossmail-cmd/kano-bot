import SwiftUI

struct AppDirectory: Decodable {
    struct Toolkit: Decodable, Identifiable {
        let slug, name: String
        let logo: URL?
        let connected, needsOwnApp: Bool
        var id: String { slug }
    }
    struct Account: Decodable, Identifiable {
        let id, toolkit, toolkitName, status: String
        let agentIds: [String]
    }
    let configured: Bool
    let error: String?
    let catalog: [Toolkit]
    let connections: [Account]
}
struct ConnectLink: Decodable { let redirectUrl: URL; let attemptId: String }
struct ConnectResult: Decodable { let status: String; let detail: String? }

extension Model {
    func connectApp(_ toolkit: String, chat: String? = nil, seq: Int? = nil) async throws {
        var input: [String:Any] = ["toolkit":toolkit]
        if let chat, let seq { input["chatId"] = chat; input["seq"] = seq }
        let link: ConnectLink = try await request("apps/connect",input)
        guard link.redirectUrl.scheme == "https", NSWorkspace.shared.open(link.redirectUrl) else { throw URLError(.cannotOpenFile) }
        for _ in 0..<180 {
            try await Task.sleep(for:.seconds(2))
            let result: ConnectResult = try await request("apps/attempts/\(link.attemptId)/settle",[:])
            if result.status == "connected" { return }
            if result.status == "failed" { throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:result.detail ?? "Connection failed."]) }
        }
        throw URLError(.timedOut)
    }
}

struct ConnectedAppsView: View {
    @EnvironmentObject var model: Model
    @State private var directory: AppDirectory?
    @State private var search = ""
    @State private var key = ""
    @State private var busy = false
    @State private var disconnecting:AppDirectory.Account?
    @State private var activeTask: Task<Void, Never>?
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
        ScrollView { LazyVStack(alignment:.leading,spacing:12) {
            Text("Choose which accounts your agents may use. Each app has its own sign-in and permissions.").foregroundStyle(.secondary)
            if let directory {
                if !directory.configured {
                    VStack(alignment:.leading,spacing:10) { Text("Set up app connections").font(.headline); Text("Use a project API key from Composio Platform → Settings → API Keys.").foregroundStyle(.secondary)
                    SecureField("Composio project API key",text:$key)
                    Button("Save in the vault") { run {
                        let _: Receipt = try await model.request("integrations/composio",["key":key],method:"PUT"); key = ""
                    } }.disabled(key.isEmpty || busy) }.padding(14).detailSurface()
                } else {
                    Divider()
                    if let error = directory.error { Text(error); Button("Try again") { Task { await load() } } }
                    Text("Your connected apps").font(.headline)
                    if directory.connections.isEmpty { Text("No accounts connected yet. Choose an app below to get started.").foregroundStyle(.secondary) }
                    Group {
                        ForEach(directory.connections) { account in
                            DisclosureGroup(account.toolkitName + " · " + account.status) {
                                Button("Check connection") { run { let _:Receipt = try await model.request("apps/recheck/" + account.toolkit,[:]) } }
                                Button("Disconnect…",role:.destructive) { disconnecting = account }
                                ForEach(model.workspace?.agents ?? []) { agent in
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
                        Divider(); Text("Add an app").font(.headline); TextField("Search apps",text:$search)
                        if directory.catalog.isEmpty && directory.error == nil { Text("No matching apps.").foregroundStyle(.secondary) }
                        ForEach(directory.catalog) { app in
                            HStack {
                                if let logo = app.logo, logo.scheme == "https" {
                                    AsyncImage(url:logo) { image in image.resizable().scaledToFit() } placeholder:{ Image(systemName:"square.grid.2x2").foregroundStyle(.secondary) }.frame(width:24,height:24)
                                } else { Image(systemName:"square.grid.2x2").foregroundStyle(.secondary).frame(width:24,height:24) }
                                Text(app.name); Spacer()
                                Button(app.connected ? "Connected" : app.needsOwnApp ? "Developer setup required" : "Connect") {
                                    run { try await model.connectApp(app.slug) }
                                }.disabled(busy || app.connected || app.needsOwnApp)
                            }.padding(10).detailSurface()
                        }
                    }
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
