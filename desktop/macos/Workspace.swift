import SwiftUI

struct AgentWorkspace: View {
    let agent: Agent
    let open: (Chat) -> Void
    var onDocumentChange:(Bool)->Void = { _ in }
    var closePanel:() -> Void = {}
    @EnvironmentObject var model: Model
    @State private var opening = false
    @State private var tab = "Overview"
    @State private var tabs = ["Overview"]
    @State private var documentTitles:[String:String] = [:]
    @State private var composingChat = false
    @State private var newChat = ""
    private struct AgentSettingsTarget: Identifiable {
        let id = UUID()
        let tab: String
    }
    @State private var settingsTarget: AgentSettingsTarget?
    @State private var schedule:[Item] = []
    @State private var showAllRoutines = false
    @State private var scheduleLoaded = false
    @State private var scheduleError = ""
    @State private var apps:[Value] = []
    @State private var appTitles:[String:String] = [:]
    var key:String { "kano.tabs." + agent.id }
    var chats:[Chat] { (model.workspace?.chats[agent.id] ?? []).filter { !$0.archived } }
    func label(_ id:String) -> String { documentTitles[id] ?? appTitles[id] ?? chats.first(where:{$0.id == id})?.title ?? (id.hasPrefix("doc:") ? "Document" : id.hasPrefix("app:") ? "App" : id) }
    func loadApps() async {
        do {
            let list:[Value] = try await model.request("pinned-apps?agentId=" + agent.id)
            apps = list
            for app in list { appTitles["app:" + app.identifier] = app.string("title") }
        } catch { if !Task.isCancelled { apps = [] } } // optional: a server without pinned apps simply shows none
    }
    func select(_ id:String) { if !tabs.contains(id) { tabs.append(id) }; tab = id }
    func close(_ id:String) {
        guard id != "Overview" else { return }
        let i = tabs.firstIndex(of:id) ?? 0; tabs.removeAll { $0 == id }
        if tab == id { tab = tabs[min(i,tabs.count-1)] }
    }
    func restore() {
        let saved = model.workspace?.ui["workspaces"][agent.id]
        let names = ["main":"Overview","computer":"Computer","documents":"Documents","tasks":"Tasks","terminal":"Terminal","context":"Context"]
        var imported = ["Overview"], active = "Overview"
        for row in saved?["tabs"].elements ?? [] {
            let kind = row.string("kind")
            let importedID:String
            if kind == "chat" { importedID = row.string("chatId") }
            else if kind == "doc", !row.string("docId").isEmpty {
                importedID = "doc:" + row.string("docId")
                if !row.string("title").isEmpty { documentTitles[importedID] = row.string("title") }
            } else if kind == "app", !row.string("appId").isEmpty {
                importedID = "app:" + row.string("appId")
                if !row.string("title").isEmpty { appTitles[importedID] = row.string("title") }
            } else if let name = names[kind] { importedID = name }
            else { continue }
            if !imported.contains(importedID) { imported.append(importedID) }
            if saved?.string("active") == row.string("id") { active = importedID }
        }
        tabs = (UserDefaults.standard.stringArray(forKey:key) ?? imported).filter { id in
            names.values.contains(id) || id.hasPrefix("doc:") || id.hasPrefix("app:") || chats.contains { $0.id == id }
        }
        if tabs.first != "Overview" { tabs.removeAll { $0 == "Overview" }; tabs.insert("Overview",at:0) }
        if !tabs.contains("Documents") { tabs.insert("Documents",at:min(1,tabs.count)) }
        let prev = UserDefaults.standard.string(forKey:key + ".active") ?? active
        tab = tabs.contains(prev) ? prev : "Overview"
        if let requested = model.requestedTab, accepts(requested) { select(requested); model.requestedTab = nil }
    }
    func accepts(_ id:String) -> Bool { id == "Context" || id.hasPrefix("app:") || id.hasPrefix("doc:") || chats.contains(where:{$0.id == id}) }
    func reorderTab(_ tokens:[String], onto target:String) -> Bool {
        let prefix = "kano.tab." + agent.id + "."
        guard let token = tokens.first, token.hasPrefix(prefix), target != "Overview" else { return false }
        let source = String(token.dropFirst(prefix.count))
        guard source != "Overview", let from = tabs.firstIndex(of:source), let to = tabs.firstIndex(of:target) else { return false }
        tabs.remove(at:from)
        tabs.insert(source,at:to)
        return true
    }
    func tabButton(_ id:String) -> some View {
        let title = id == "Documents" ? "Library" : label(id)
        return HStack(spacing:3) {
            Button { select(id) } label: {
                HStack(spacing: 5) {
                    Image(systemName: ServiceMarks.workspaceTabSymbol(id)).font(.system(size: 11)).accessibilityHidden(true)
                    Text(title)
                }
            }.lineLimit(1).accessibilityLabel(title)
            if id != "Overview" && id != "Documents" {
                Button { close(id) } label:{ Image(systemName:"xmark").font(.caption2).frame(width:20,height:24).contentShape(Rectangle()) }.help("Close " + label(id)).accessibilityLabel("Close " + label(id))
            }
        }.buttonStyle(.plain).inspectorTab(tab == id, accent: agent.adaptiveAccent)
        .draggable("kano.tab." + agent.id + "." + id)
        .dropDestination(for:String.self,action:{ tokens,location in reorderTab(tokens,onto:id) })
        .secondaryActions(title) {
            if let index = tabs.firstIndex(of:id), index > 0 {
                PanelAction("Move left",symbol:"arrow.left") { tabs.swapAt(index,index-1) }.disabled(index <= 1)
                PanelAction("Move right",symbol:"arrow.right") { tabs.swapAt(index,index+1) }.disabled(index >= tabs.count-1)
                if id != "Documents" { PanelAction.divider; PanelAction("Close tab",symbol:"xmark") { close(id) } }
            }
        }
    }
    func loadSchedule() async {
        defer { if !Task.isCancelled { scheduleLoaded = true } }
        do { let r:RoutinesSnapshot = try await model.request("routines?agentId=" + agent.id); try Task.checkCancellation(); schedule = r.routines; scheduleError = r.errors.map(\.error).joined(separator:"\n") }
        catch { if !Task.isCancelled && !(error is CancellationError) && !(error is AuthExpiredError) { scheduleError = error.localizedDescription } }
    }
    @State private var addButtonFrame: CGRect = .zero
    @State private var creatingChat = false
    private func addTabActions() -> [PanelAction] {
        var list = ["Tasks", "Documents", "Computer", "Terminal", "Context"].map { id in
            PanelAction(id == "Documents" ? "Library" : id, symbol: ServiceMarks.workspaceTabSymbol(id)) { select(id) }
        }
        if !apps.isEmpty {
            list.append(.divider)
            list.append(contentsOf: apps.prefix(12).map { app in PanelAction(app.string("title"), symbol: "macwindow") { select("app:" + app.identifier) } })
        }
        let extraChats = chats.filter { !["main", "team", "group"].contains($0.kind) }
        if !extraChats.isEmpty {
            list.append(.divider)
            list.append(contentsOf: extraChats.map { chat in PanelAction(chat.title, symbol: "bubble.left") { select(chat.id) } })
        }
        return list
    }
    var body: some View {
        GeometryReader { geo in
        ZStack(alignment:.topLeading) {
        VStack(alignment:.leading,spacing:0) {
            HStack {
                Spacer()
                Button { settingsTarget = AgentSettingsTarget(tab: "Identity") } label:{ Image(systemName:"gearshape").frame(width:32,height:32).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }.accessibilityLabel("Agent settings").help("Agent settings")
                Button(action:closePanel) { Image(systemName:"xmark").frame(width:32,height:32).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }.accessibilityLabel("Close workspace").help("Close workspace")
            }.buttonStyle(.plain).padding(12)
            VStack(spacing:3) { CharacterPortrait(agent:agent,size:58,still:true,interactiveHover:true).padding(.bottom,8); Text(agent.name.uppercased()).font(.system(size:17,weight:.semibold)); Text(agent.role.isEmpty ? (agent.isMain ? "Main agent" : "Agent") : agent.role).font(.systemLabel).foregroundStyle(.secondary) }.frame(maxWidth:.infinity).padding(.bottom,16).help(agent.description)
            HStack {
                ScrollViewReader { reader in
                    ScrollView(.horizontal) {
                        HStack {
                            ForEach(tabs,id:\.self) { id in
                                Group {
                                    if id == "Overview" {
                                        Button { select(id) } label:{
                                            HStack(spacing: 5) {
                                                Image(systemName: ServiceMarks.workspaceTabSymbol(id)).font(.system(size: 11)).accessibilityHidden(true)
                                                Text("Activity")
                                            }
                                        }.buttonStyle(.plain).inspectorTab(tab == id, accent: agent.adaptiveAccent)
                                            .accessibilityLabel("Main workspace tab")
                                    } else { tabButton(id) }
                                }.id(id)
                            }
                        }
                    }
                    .onChange(of:tab,initial:true) { _, selected in reader.scrollTo(selected) }
                }
                Button { opening.toggle() } label:{ Image(systemName:"plus").frame(width:28,height:28).background(opening ? Color.primary : .clear).foregroundStyle(opening ? Color.canvas : Color.primary).contentShape(Rectangle()) }.buttonStyle(.plain).help("Open a tab").accessibilityLabel("Open a tab")
                    .background(GeometryReader { g in Color.clear.onAppear { addButtonFrame = g.frame(in: .named("agentWorkspace")) }.onChange(of: g.frame(in: .named("agentWorkspace"))) { _, f in addButtonFrame = f } })
                Spacer(minLength:0)
            }.padding(.horizontal,10).frame(height:38).background(Color.detailPanel)
            Rectangle().fill(agent.adaptiveAccent.opacity(0.28)).frame(height: 1)
            Group { switch tab {
            case "Computer": AgentScreen(agent:agent).padding(10)
            case "Terminal": AgentTerminal(agent:agent).padding(10)
            case "Documents","Tasks":
                WorkspaceRecords(agent:agent,documents:tab == "Documents") { id,title in
                    let key = "doc:" + id; documentTitles[key] = title; select(key)
                }.id(tab)
            case "Context": AgentContextView(agent:agent)
            case let id where id.hasPrefix("app:"):
                PinnedAppView(appId:String(id.dropFirst(4)),onUnpinned:{ close(id) }).id(id)
            case let id where id.hasPrefix("doc:"):
                NativeDocumentTab(id:String(id.dropFirst(4)),onTitle:{ documentTitles[id] = $0 },onClose:{ close(id); select("Documents") }).padding(12).id(id)
            case let id where chats.contains(where:{$0.id == id}):
                if let chat = chats.first(where:{$0.id == id}) { AnyView(ChatView(chat:chat,compact:true,open:open).id(chat.id)) }
            default:
                ScrollView {
                    VStack(alignment:.leading,spacing:20) {
                        InspectorSection(name:"Routines",actionTitle:"Manage",action:{model.destination = "Routines"}) {
                            if !scheduleError.isEmpty { Text(scheduleError).padding(8) }
                            else if !scheduleLoaded { ProgressView("Loading routines…").controlSize(.small).padding(8) }
                            else if schedule.isEmpty { Text("Nothing scheduled. Ask in chat to set up a recurring briefing.").foregroundStyle(.secondary).padding(8) }
                            ForEach(schedule.prefix(showAllRoutines ? schedule.count : 5)) { item in Toggle(isOn:Binding(get:{item.enabled == true},set:{ enabled in Task {
                                do { let _:Receipt = try await model.request("routines/" + item.id + "?agentId=" + agent.id,["enabled":enabled],method:"PATCH"); await loadSchedule() } catch { model.report(error) }
                            } })) { DetailRow(title:item.name ?? "Routine",subtitle:item.enabled == true ? item.scheduleDisplay ?? "" : "Paused",icon:"clock",link:false,compact:true) }.toggleStyle(TerminalToggle(trailing:true)).padding(.trailing,6) }
                            if schedule.count > 5 {
                                Button { showAllRoutines.toggle() } label:{
                                    Text(showAllRoutines ? "Show less" : "Show more")
                                        .foregroundStyle(.secondary).frame(maxWidth:.infinity,minHeight:32).contentShape(Rectangle())
                                }
                            }
                        }
                        .interfaceMotion(showAllRoutines)
                        InspectorSection(name:"Context") { Button { select("Context") } label:{ DetailRow(title:"Instructions & memory",subtitle:"What " + agent.name + " is given in every chat, and its skills",icon:"person.text.rectangle") } }
                        if !apps.isEmpty {
                            InspectorSection(name:"Apps") {
                                ForEach(apps,id:\.identifier) { app in
                                    Button { select("app:" + app.identifier) } label:{ DetailRow(title:app.string("title"),subtitle:"Version " + app["version"].display + (app["allowAsk"].display == "true" ? " · can message " + agent.name : ""),icon:"macwindow") }
                                }
                            }
                        }
                        InspectorSection(name:"Computer") { Button { select("Computer") } label:{ DetailRow(title:["remote","host"].contains(agent.execTarget) ? agent.name + "’s desktop" : agent.execTarget == "local" ? "Folder on this Mac" : "No workspace",subtitle:["remote","host"].contains(agent.execTarget) ? "Open the agent’s computer" : "No desktop to show",icon:"desktopcomputer") } }
                        InspectorSection(name:"Voice") { Button { settingsTarget = AgentSettingsTarget(tab: "Voice") } label:{ DetailRow(title:voiceDisplayName(agent.voice),subtitle:(agent.voiceLanguage == "auto" ? "Language detected automatically" : agent.voiceLanguage) + " · " + String(agent.voiceSpeed) + "×",icon:"waveform") } }
                        InspectorSection(name:"Main chat") {
                            DetailRow(title:model.live.first(where:{$0.agentId == agent.id && $0.state == "running"})?.activity?.text ?? (agent.status == "needs_model" ? "Needs a model before it can answer" : model.mood(agent) == "idle" ? "Ready" : model.mood(agent).capitalized),subtitle:"The conversation in the center. It is permanent and always open.",icon:nil,link:false)
                            Divider()
                            Button { settingsTarget = AgentSettingsTarget(tab: "Model") } label:{ DetailRow(title:agent.model.isEmpty ? "Choose a model" : agent.provider + " · " + agent.model,subtitle:"Model" + (agent.effort.isEmpty ? "" : " · " + (agent.effort == "xhigh" ? "extra high" : agent.effort) + " effort"),icon:nil,provider:agent.provider) }
                            if let session = chats.first(where:{$0.kind == "main"})?.hermesSessionId { Divider(); Text("Session  " + session).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle).help(session).textSelection(.enabled).padding(6) }
                        }
                        InspectorSection(name:"Other chats",actionTitle:composingChat ? "Cancel" : "+ New",action:{composingChat.toggle()}) {
                            let other = chats.filter { !["main","team","group"].contains($0.kind) }.sorted { ($0.lastActivityAt ?? 0) > ($1.lastActivityAt ?? 0) }
                            if other.isEmpty && !composingChat { Text("Start a separate conversation with " + agent.name + " for a new piece of work.").foregroundStyle(.secondary).padding(8) }
                            ForEach(other) { chat in
                                Button { select(chat.id) } label:{ DetailRow(title:chat.title,subtitle:chat.lastPreview ?? "",icon:"bubble.left") }.accessibilityLabel(chat.title)
                                .secondaryActions(chat.title) { PanelAction(chat.pinPosition == nil ? "Pin conversation" : "Unpin conversation", symbol: chat.pinPosition == nil ? "pin" : "pin.slash") { Task { do { let _:Receipt = try await model.request("chats/" + chat.id + "/pin",["action":chat.pinPosition == nil ? "pin" : "unpin"]); await model.connect() } catch { model.report(error) } } } }
                            }
                            if composingChat { HStack { TextField("New conversation",text:$newChat); Button("Create") {
                                let trimmed = newChat.trimmingCharacters(in:.whitespacesAndNewlines)
                                guard !trimmed.isEmpty, !creatingChat else { return }
                                creatingChat = true
                                Task { defer { creatingChat = false }
                                    do { let chat:Chat = try await model.request("agents/" + agent.id + "/chats",["title":trimmed]); newChat = ""; composingChat = false; await model.connect(); select(chat.id) }
                                    catch { model.report(error) }
                                }
                            }.buttonStyle(RoomControlStyle()).disabled(creatingChat || newChat.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }.padding(6) }
                        }
                    }.font(.system(size:13)).buttonStyle(.plain).textFieldStyle(DetailField()).padding(.horizontal,14).padding(.vertical,16)
                }
            }
            }.frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Color.detailBody)
        }
        if opening {
            Color.clear.contentShape(Rectangle()).onTapGesture { opening = false }
            let menuWidth: CGFloat = 220
            let rawX = addButtonFrame.width > 0 ? addButtonFrame.minX : max(10, geo.size.width - menuWidth - 10)
            let clampedX = max(10, min(rawX, geo.size.width - menuWidth - 10))
            let menuY = addButtonFrame.height > 0 ? addButtonFrame.maxY + 4 : 210
            AnchoredActionList(actions: addTabActions(), close: { opening = false }, width: menuWidth)
                .offset(x: clampedX, y: menuY)
                .zIndex(20)
        }
        }
        .coordinateSpace(name: "agentWorkspace")
        }
        .task(id:"\(agent.id):\(model.workTick)") { await loadSchedule() }
        .task(id:agent.id) { await loadApps() }
        .onChange(of:model.appsTick) { _,_ in Task { await loadApps() } }
        .onAppear { restore(); model.activeWorkspaceChat = chats.first(where:{$0.id == tab})?.id }.onDisappear { if chats.contains(where:{$0.id == model.activeWorkspaceChat}) { model.activeWorkspaceChat = nil } }.onChange(of:tab,initial:true) { _,id in onDocumentChange(id.hasPrefix("doc:") || id.hasPrefix("app:")) }.onChange(of:tabs) { _,value in UserDefaults.standard.set(value,forKey:key) }
        .onChange(of:tab) { _,value in model.activeWorkspaceChat = chats.first(where:{$0.id == value})?.id; UserDefaults.standard.set(value,forKey:key+".active") }
        .onChange(of:chats.map(\.id)) { old,new in
            for removed in old where !new.contains(removed) && tabs.contains(removed) { close(removed) }
        }
        .onChange(of:model.requestedTab) { _,id in if let id, accepts(id) { select(id); model.requestedTab = nil } }
        .sheet(item:$settingsTarget) { target in AgentEditor(agent:agent,initial:target.tab) }
        .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading).background(Color.detailPanel)
    }
}
struct WorkspaceRecords: View {
    let agent:Agent, documents:Bool
    let openDocument:(String,String) -> Void
    @EnvironmentObject var model:Model
    @State private var records:[Value] = []
    @State private var sessions:[Value] = []
    @State private var title = ""
    @State private var note = ""
    @State private var removing:String?
    @State private var busy = false
    @State private var loaded = false
    @State private var loadError = ""
    func load() async throws {
        if documents { records = try await model.request("documents?agentId=" + agent.id) }
        else {
            async let tasks:[Value] = model.request("tasks?agentId=" + agent.id)
            async let runs:[Value] = model.request("runs?agentId=" + agent.id + "&limit=20")
            (records,sessions) = try await (tasks,runs)
        }
        loaded = true
        loadError = ""
    }
    func perform(_ action:@escaping () async throws -> Void) {
        busy = true
        Task { defer { busy = false }; do { try await action(); try await load() } catch { model.report(error) } }
    }
    func tokenSummary(_ run:Value) -> String {
        [run.string("model"),run["inputTokens"].display + " in",run["outputTokens"].display + " out"].joined(separator:" · ")
    }
    func addTask(_ start:Bool) {
        perform {
            let _:Receipt = try await model.request("tasks",["agentId":agent.id,"title":title,"note":note,"start":start])
            title = ""; note = ""
        }
    }
    func change(_ item:Value,_ state:String) {
        perform { let _:Receipt = try await model.request("tasks/" + item.identifier,["state":state],method:"PATCH") }
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:12) {
                Text(documents ? "Pages and documents" : "Tasks").font(.title2.bold())
                if !loadError.isEmpty {
                    HStack {
                        Text(loadError).font(.caption).foregroundStyle(.red)
                        Spacer()
                        Button("Retry") { Task { do { try await load() } catch { if !(error is CancellationError) && !(error is AuthExpiredError) { loadError = error.localizedDescription } } } }
                    }
                }
                if documents {
                    Button("New note") { perform {
                        let row:Value = try await model.request("documents",["agentId":agent.id,"kind":"note","content":"","title":"Untitled note"])
                        openDocument(row.identifier,row.string("title"))
                    } }
                } else {
                    TextField("A task for " + agent.name,text:$title)
                    if !title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty {
                        TextField("Notes (optional)",text:$note,axis:.vertical)
                        HStack { Button("Add and start now") { addTask(true) }; Button("Add for later") { addTask(false) } }
                    }
                }
                if !loaded && loadError.isEmpty { ProgressView() }
                else if loaded && records.isEmpty {
                    EmptyStateCard(
                        symbol: documents ? "doc.text" : "checklist",
                        title: documents ? "Nothing written yet" : "No tasks yet",
                        detail: documents ? "Notes, pages and documents from \(agent.name) stay here with every version." : "Add a task above or ask \(agent.name) in chat.",
                        compact: true
                    )
                }
                ForEach(records,id:\.identifier) { row in
                    if documents {
                        Button { openDocument(row.identifier,row.string("title")) } label:{
                            DetailRow(title:row.string("title"),subtitle:row.string("kind").capitalized + " · Version " + row["version"].display,icon:ServiceMarks.fileSymbol(name:row.string("title"),mime:row.string("mime"),docKind:row.string("kind"))).detailSurface()
                        }.buttonStyle(.plain)
                    } else {
                        let closed = ["done","cancelled","failed"].contains(row.string("state"))
                        VStack(alignment:.leading,spacing:5) {
                            Text(row.string("title")).font(.headline)
                            Text(row.string("state").replacingOccurrences(of:"_",with:" ").capitalized).font(.caption)
                            if !row.string("note").isEmpty { Text(row.string("note")) }
                            if case .number(let progress) = row["progress"], !closed { ProgressView(value:progress) }
                            HStack {
                                Button(closed ? "Reopen" : "Mark done") { change(row,closed ? "todo" : "done") }
                                if !closed { Button("Cancel") { change(row,"cancelled") } }
                                Button("Delete",role:.destructive) { removing = row.identifier }
                            }
                        }
                    }
                    Divider()
                }
                if !documents {
                    Text("Work sessions").font(.headline)
                    if loaded && sessions.isEmpty {
                        EmptyStateCard(symbol: "clock", title: "Nothing has run yet", compact: true)
                    }
                    ForEach(sessions,id:\.identifier) { run in
                        DisclosureGroup(run.string("status").capitalized + " · " + run.string("origin").capitalized) {
                            VStack(alignment:.leading) {
                                Text(run.string("inputPreview")).textSelection(.enabled)
                                Text(tokenSummary(run)).font(.caption)
                                if !run.string("error").isEmpty { Text(run.string("error")) }
                                if ["queued","running","waiting"].contains(run.string("status")) {
                                    Button("Stop run") { perform { let _:Receipt = try await model.request("runs/" + run.identifier + "/stop",["tree":true]) } }
                                }
                            }
                        }
                    }
                }
            }.padding(14).settingsTypography().frame(maxWidth:.infinity,alignment:.leading).disabled(busy)
        }.task {
            var interval: Double = 5.0
            while !Task.isCancelled {
                do {
                    try await load()
                    interval = 5.0
                } catch {
                    if Task.isCancelled || error is CancellationError || error is AuthExpiredError { return }
                    loadError = error.localizedDescription
                    interval = min(30.0, interval * 2)
                }
                try? await Task.sleep(for:.seconds(interval))
            }
        }.confirmationDialog("Delete this task?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { id in
            Button("Delete",role:.destructive) { perform { let _:Receipt = try await model.request("tasks/" + id,method:"DELETE") } }
        }
    }
}
struct AgentTerminal: View {
    @EnvironmentObject var model:Model
    struct Event: Decodable { let type:String; let data,note,error,target,cwd:String?; let code:Int? }
    let agent:Agent
    @State private var socket:URLSessionWebSocketTask?
    @State private var output = ""
    @State private var command = ""
    @State private var ready = false
    @State private var busy = false
    @State private var local = false
    @State private var retry = 0
    @FocusState private var commandFocused:Bool
    func send(_ msg:[String:String]) async throws {
        guard let socket else { throw URLError(.notConnectedToInternet) }
        try await socket.send(.string(String(decoding:try JSONEncoder().encode(msg),as:UTF8.self)))
    }
    var body: some View {
        VStack(alignment:.leading) {
            ScrollView { Text(output).font(.system(.caption,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }.defaultScrollAnchor(.bottom)
            TextField("Command",text:$command).focused($commandFocused).onSubmit {
                guard ready, !busy, !command.isEmpty else { return }
                let text = command; command = ""; busy = true; output += "\n$ " + text + "\n"
                Task { do { try await send(["type":"run","command":text,"id":UUID().uuidString]) } catch { output += error.localizedDescription; busy = false; commandFocused = true } }
            }.disabled(!ready || busy)
            if busy && local { Button("Interrupt") { Task { try? await send(["type":"interrupt"]) } } }
            if socket == nil { Button("Reconnect") { retry += 1 } }
        }.onChange(of:busy) { _,now in if !now && ready { commandFocused = true } }
        .onChange(of:ready) { _,now in if now { commandFocused = true } }
        .task(id:retry) {
            let origin = model.endpoint("agents/" + agent.id + "/terminal")
            guard var address = URLComponents(url:origin,resolvingAgainstBaseURL:true) else { output += "\nInvalid terminal URL"; return }
            address.scheme = origin.scheme == "https" ? "wss" : "ws"
            guard let wsURL = address.url else { output += "\nInvalid terminal URL"; return }
            var req = URLRequest(url:wsURL)
            req.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with:HTTPCookieStorage.shared.cookies(for:origin) ?? [])
            let ws = URLSession.shared.webSocketTask(with:req); socket = ws; ws.resume()
            defer { ws.cancel(with:.goingAway,reason:nil); socket = nil; ready = false; busy = false }
            do {
                while !Task.isCancelled {
                    let message = try await ws.receive()
                    guard case .string(let json) = message else { continue }
                    let event = try JSONDecoder().decode(Event.self,from:Data(json.utf8))
                    switch event.type {
                    case "ready": ready = event.target != "none"; local = event.target == "local"; output = event.note ?? ""
                    case "output": output = String((output + (event.data ?? "")).suffix(200_000))
                    case "exit","error": busy = false; output += event.error ?? (event.code.map { "\nExit " + String($0) } ?? "")
                    default: break
                    }
                }
            } catch { if !Task.isCancelled { output += "\n" + error.localizedDescription } }
        }.onDisappear { socket?.cancel(with:.goingAway,reason:nil) }
    }
}

private struct InspectorDivider:NSViewRepresentable {
    var width:CGFloat
    var move:(CGFloat,Bool)->Void
    var adjust:(CGFloat)->Void
    var reset:()->Void
    final class Handle:NSView {
        var configuration:InspectorDivider?
        var origin:CGFloat?
        override var acceptsFirstResponder:Bool { true }
        override func resetCursorRects() { addCursorRect(bounds,cursor:.resizeLeftRight) }
        override func mouseDown(with event:NSEvent) {
            if event.clickCount == 2 { configuration?.reset(); return }
            origin = event.locationInWindow.x
            window?.makeFirstResponder(self)
        }
        override func mouseDragged(with event:NSEvent) {
            if let origin { configuration?.move(event.locationInWindow.x - origin,false) }
        }
        override func mouseUp(with event:NSEvent) {
            if let origin { configuration?.move(event.locationInWindow.x - origin,true) }
            origin = nil
        }
        override func keyDown(with event:NSEvent) {
            switch event.keyCode {
            case 123: configuration?.adjust(40)
            case 124: configuration?.adjust(-40)
            default: super.keyDown(with:event)
            }
        }
        override func accessibilityPerformIncrement()->Bool { configuration?.adjust(40); return true }
        override func accessibilityPerformDecrement()->Bool { configuration?.adjust(-40); return true }
    }
    func makeNSView(context:Context)->Handle {
        let view = Handle()
        view.setAccessibilityElement(true)
        view.setAccessibilityRole(.splitter)
        view.setAccessibilityLabel("Workspace width")
        view.toolTip = "Drag to resize the workspace. Double-click to switch widths."
        return view
    }
    func updateNSView(_ view:Handle,context:Context) {
        view.configuration = self
        view.setAccessibilityValue("\(Int(width)) points")
    }
}

struct WorkspaceInspector: ViewModifier {
    let compact:Bool
    @Binding var profile:Bool
    let agent:Agent?
    let open:(Chat)->Void
    let chat:Chat
    @EnvironmentObject var model:Model
    @Environment(\.workspaceWindowWidth) private var windowWidth
    @State private var chosenWidth:CGFloat?
    @State private var documentOpen = false
    @State private var documentWidth:CGFloat?
    @State private var dragStart:CGFloat?
    @State private var saveWidthTask:Task<Void,Never>?
    private var preferredWidth:CGFloat {
        if documentOpen { return documentWidth ?? max(chosenWidth ?? 0,700) }
        if let chosenWidth { return chosenWidth }
        if case .number(let saved) = model.workspace?.ui["panelWidth"] { return CGFloat(saved) }
        return 384
    }
    private func commitWidth(_ width:CGFloat) {
        if documentOpen { documentWidth = width; return }
        chosenWidth = width; saveWidthTask?.cancel()
        saveWidthTask = Task { do {
            try await Task.sleep(for:.milliseconds(150))
            let _:Receipt = try await model.request("ui",["panelWidth":Int(width)],method:"PUT")
        } catch { if !Task.isCancelled { model.error = error.localizedDescription } } }
    }
    private func handle(width:CGFloat,largest:CGFloat) -> some View {
        let clamp:(CGFloat)->CGFloat = { max(340,min(largest,$0)) }
        return InspectorDivider(width:width,move:{ delta,finished in
            let start = dragStart ?? width
            let result = clamp(start - delta)
            if finished { commitWidth(result); dragStart = nil }
            else {
                dragStart = start
                if documentOpen { documentWidth = result } else { chosenWidth = result }
            }
        },adjust:{ commitWidth(clamp(width + $0)) },reset:{ commitWidth(clamp(width > 444 ? 384 : 640)) })
        .frame(width:9)
        .overlay { Divider().allowsHitTesting(false) }
    }
    @ViewBuilder func panel(_ agent:Agent) -> some View {
        if ["group","team"].contains(chat.kind) {
            VStack(alignment:.leading,spacing:14) {
                HStack { Spacer(); ChatMenu(chat:chat); Button { profile = false } label:{ Image(systemName:"xmark").frame(width:32,height:32).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel("Close details").help("Close details") }
                VStack { ChatPortrait(chat:chat,agent:agent,size:72,still:true); Text(chat.title).font(.title2.bold())
                    Text(chat.kind == "team" ? "Agent-to-agent thread" : "Group chat").foregroundStyle(.secondary)
                }.frame(maxWidth:.infinity)
                RoomEyebrow(text:"In this conversation")
                let ids = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap{$0})
                ForEach((model.workspace?.agents ?? []).filter { ids.contains($0.id) }) { member in
                    Button {
                        if let main = model.workspace?.chats[member.id]?.first(where:{$0.kind == "main"}) { open(main) }
                    } label:{
                        HStack { CharacterPortrait(agent:member,size:32,still:true); VStack(alignment:.leading) { Text(member.name).bold(); Text(member.role).font(.caption) }; Spacer() }
                    }.buttonStyle(.plain).panelCard()
                }
                Text("Each agent takes part through its own session, with its own memory and permissions.").font(.caption).foregroundStyle(.secondary)
                Spacer()
            }.padding(14).frame(maxWidth:.infinity,maxHeight:.infinity).background(Color.sidebar)
        } else { AgentWorkspace(agent:agent,open:open,onDocumentChange:{ documentOpen = $0 },closePanel:{profile = false}) }
    }
    @ViewBuilder func body(content:Content) -> some View {
        if compact { content }
        else {
            GeometryReader { frame in
                let side = frame.size.width >= 900
                let largest = max(340,min(1400,frame.size.width - 400))
                let shared = ["group","team"].contains(chat.kind)
                let width = side ? min(largest,max(340,shared ? 384 : preferredWidth)) :
                    (windowWidth <= 860 ? frame.size.width : min(documentOpen ? 760 : 560,frame.size.width - 32))
                ZStack(alignment:.trailing) {
                    content.padding(.trailing,profile && side ? width : 0)
                    if profile, let agent {
                        if !side { Color.black.opacity(0.18).onTapGesture { profile = false }.transition(.opacity) }
                        ZStack(alignment:.leading) {
                            panel(agent)
                            if side && !shared { handle(width:width,largest:largest) } else { Divider().frame(width:1).allowsHitTesting(false) }
                        }
                        .frame(width:width)
                        .transition(.move(edge:.trailing).combined(with:.opacity))
                        .onExitCommand { profile = false }
                    }
                }.clipped().interfaceMotion(profile, duration: 0.18)
            }
        }
    }
}
extension View {
    func panelCard() -> some View { padding(12).frame(maxWidth:.infinity,alignment:.leading).background(Color.floating).border(Color.primary.opacity(0.22)) }
}

private struct WorkspaceWindowWidth:EnvironmentKey { static let defaultValue:CGFloat = 1120 }
extension EnvironmentValues { var workspaceWindowWidth:CGFloat { get { self[WorkspaceWindowWidth.self] } set { self[WorkspaceWindowWidth.self] = newValue } } }
