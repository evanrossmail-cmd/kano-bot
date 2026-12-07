import SwiftUI

struct ChatMenu:View {
    let chat:Chat
    @EnvironmentObject var model:Model
    @State private var rename = false
    @State private var title = ""
    @State private var archive = false
    @State private var deleting = false
    @State private var details = false
    func update(_ path:String,_ fields:[String:Any], method:String = "POST") {
        Task {
            do { let _: Receipt = try await model.request("chats/" + chat.id + path,fields,method:method); await model.connect()
                if method == "DELETE" || fields["archived"] as? Bool == true, let main = model.workspace?.chats[chat.agentId]?.first(where:{$0.kind == "main"}) { model.destination = main.id }
            } catch { model.report(error) }
        }
    }
    @State private var open = false
    var body:some View {
        Button { open = true } label:{ Image(systemName:"ellipsis").frame(width:26,height:22).contentShape(Rectangle()) }.buttonStyle(.plain).help("Conversation options").accessibilityLabel("Conversation options")
        .actionPanel(chat.title,isPresented:$open,alignTrailing:true) {
            PanelAction(chat.pinPosition == nil ? "Pin conversation" : "Unpin conversation") { update("/pin",["action":chat.pinPosition == nil ? "pin" : "unpin"]) }
            PanelAction("Conversation settings & trace") { details = true }
            if chat.kind != "main" {
                PanelAction("Rename conversation") { title = chat.title; rename = true }
                PanelAction.divider
                PanelAction("Archive conversation") { archive = true }
                PanelAction("Delete conversation…",role:.destructive) { deleting = true }
            }
        }
        .sheet(isPresented:$details) { ChatDetails(chat:chat) }
        .alert("Permanently delete this conversation?",isPresented:$deleting) { Button("Cancel",role:.cancel) {}; Button("Delete for good",role:.destructive) { update("",[:],method:"DELETE") } } message:{ Text("This also deletes its Hermes session.") }
        .alert("Rename conversation",isPresented:$rename) { TextField("Title",text:$title); Button("Cancel",role:.cancel) {}; Button("Save") { update("",["title":title.trimmingCharacters(in:.whitespacesAndNewlines)],method:"PATCH") }.disabled(title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }
        .confirmationDialog("Archive this conversation?",isPresented:$archive) { Button("Archive") { update("",["archived":true],method:"PATCH") } }
    }
}
struct NewGroup:View {
    let owner:Agent
    @EnvironmentObject var model:Model
    @Environment(\.dismiss) var dismiss
    @State private var title = ""
    @State private var members = Set<String>()
    @State private var busy = false
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            Text("New group chat").font(.title2.bold())
            TextField("Conversation name",text:$title)
            Text(owner.name + " answers unless you mention another agent.")
            ForEach(model.workspace?.agents.filter { $0.id != owner.id } ?? []) { agent in
                Toggle(agent.name,isOn:Binding(get:{members.contains(agent.id)},set:{if $0 { members.insert(agent.id) } else { members.remove(agent.id) }}))
            }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Button("Create group chat") {
                busy = true; Task {
                    defer { busy = false }
                    do { let chat:Chat = try await model.request("agents/" + owner.id + "/chats",["kind":"group","title":title.trimmingCharacters(in:.whitespacesAndNewlines),"memberIds":Array(members)])
                        await model.connect(); model.destination = chat.id; dismiss()
                    } catch { model.report(error) }
                }
            }.keyboardShortcut(.defaultAction).disabled(busy || members.isEmpty) }
        }.padding(24).frame(width:520)
    }
}
struct SearchMatches: View {
    struct Hit:Decodable { let chatId,chatTitle,text:String; let seq:Int }
    let query:String
    @EnvironmentObject var model:Model
    @State private var results:[Hit] = []
    @State private var loading = false
    @State private var searched = false
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            if loading && results.isEmpty {
                ProgressView("Searching…").controlSize(.small).padding(.vertical,4)
            } else if searched && results.isEmpty {
                Text("No messages found.").font(.caption).foregroundStyle(.secondary).padding(.vertical,4)
            }
            ForEach(Array(results.enumerated()),id:\.offset) { _,hit in
                Button {
                    model.destination = hit.chatId
                    model.searchChat = hit.chatId; model.searchSequence = hit.seq
                } label: {
                    VStack(alignment:.leading,spacing:2) { Text(hit.chatTitle).bold(); Text(hit.text).lineLimit(2).font(.caption).foregroundStyle(.secondary) }
                        .frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,4).padding(.horizontal,6).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
        }.task(id:query) {
            loading = true; searched = false
            defer { loading = false }
            do {
                try await Task.sleep(for:.milliseconds(180)); var c = URLComponents(); c.queryItems = [URLQueryItem(name:"q",value:query)]
                let hits:[Hit] = try await model.request("search?" + (c.percentEncodedQuery ?? ""))
                if !Task.isCancelled { results = hits; searched = true }
            } catch { if !Task.isCancelled { model.report(error) } }
        }
    }
}

enum SidebarPin:Equatable {
    case agent(String)
    case chat(String)
    var token:String {
        switch self { case .agent(let id):return "kano.agent." + id; case .chat(let id):return "kano.chat." + id }
    }
}
extension Model {
    func reorderPin(_ token:String,onto destination:SidebarPin) async throws {
        guard let space = workspace else { return }
        switch destination {
        case .chat(let target):
            let pins = space.chats.values.joined().filter { $0.pinPosition != nil && !$0.archived }
            guard let source = pins.first(where:{SidebarPin.chat($0.id).token == token}), source.id != target, pins.contains(where:{$0.id == target}) else { return }
            let _:Receipt = try await request("chats/" + source.id + "/pin",["action":"move","target":target])
        case .agent(let target):
            var pinned = space.agents.filter { $0.pinned || $0.isMain }
            guard let from = pinned.firstIndex(where:{SidebarPin.agent($0.id).token == token && !$0.isMain}),
                  let to = pinned.firstIndex(where:{$0.id == target}), from != to else { return }
            let moved = pinned.remove(at:from); pinned.insert(moved,at:max(1,to))
            let rest = space.agents.filter { !$0.pinned && !$0.isMain }
            let _:Receipt = try await request("agents/order",["ids":(pinned + rest).map(\.id)],method:"PUT")
        }
        await connect()
    }
}
struct PinReorder:ViewModifier {
    let pin:SidebarPin?
    let movable:Bool
    @EnvironmentObject private var model:Model
    @State private var targeted = false
    @ViewBuilder func body(content:Content) -> some View {
        if let pin {
            Group { if movable { content.draggable(pin.token) } else { content } }
                .dropDestination(for:String.self) { values,_ in
                    guard let token = values.first, token != pin.token else { return false }
                    switch pin {
                    case .agent: guard token.hasPrefix("kano.agent.") else { return false }
                    case .chat: guard token.hasPrefix("kano.chat.") else { return false }
                    }
                    Task { do { try await model.reorderPin(token,onto:pin) } catch { model.report(error) } }
                    return true
                } isTargeted:{ targeted = $0 }
                .overlay { if targeted { RoundedRectangle(cornerRadius:0).strokeBorder(Color.controlFocus,lineWidth:1.5).allowsHitTesting(false) } }
        } else { content }
    }
}

struct ChatDetails:View {
    let chat:Chat
    @EnvironmentObject private var model:Model
    @Environment(\.dismiss) private var dismiss
    @State private var title:String
    @State private var provider:String
    @State private var chosenModel:String
    @State private var effort:String
    @State private var providers:[Value] = []
    @State private var busy = false
    @State private var trace:Value?
    @State private var showTrace = false
    init(chat:Chat) {
        self.chat = chat; _title = State(initialValue:chat.title)
        _provider = State(initialValue:chat.modelOverride?.string("provider") ?? "")
        _chosenModel = State(initialValue:chat.modelOverride?.string("model") ?? "")
        _effort = State(initialValue:chat.modelOverride?.string("effort") ?? "")
    }
    var single:Bool { ["main","chat"].contains(chat.kind) }
    func save() async {
        busy = true; defer { busy = false }
        var fields:[String:Any] = [:]
        if chat.kind != "main" { fields["title"] = title.trimmingCharacters(in:.whitespacesAndNewlines) }
        if single {
            var override:[String:String] = [:]
            if !provider.isEmpty { override["provider"] = provider; if !chosenModel.isEmpty { override["model"] = chosenModel } }
            if !effort.isEmpty { override["effort"] = effort }
            if let existingMode = chat.modelOverride?["mode"].display, !existingMode.isEmpty, existingMode != "null" {
                override["mode"] = existingMode
            }
            fields["modelOverride"] = override.isEmpty ? NSNull() as Any : override
        }
        do { let _:Receipt = try await model.request("chats/" + chat.id,fields,method:"PATCH"); await model.connect(); dismiss() }
        catch { model.report(error) }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            Text("Conversation options").font(.title2.bold())
            if chat.kind != "main" { TextField("Name",text:$title) } else { Text(chat.title) }
            if single {
                Text("Model for this chat only").font(.headline)
                SquareChoices(label:"Provider",selection:$provider,options:[(value:"",title:"Use agent’s provider")] + providers.map { (value:$0.string("slug"),title:$0.string("name")) },unavailable:Set(providers.filter { $0.string("access") == "unsupported" }.map { $0.string("slug") }))
                if !provider.isEmpty {
                    TextField("Model",text:$chosenModel)
                    SquareChoices(label:"Available models",selection:$chosenModel,options:(providers.first(where:{$0.string("slug") == provider})?["models"].elements ?? []).map { ($0.display,$0.display) })
                }
                SquareChoices(label:"Reasoning effort",selection:$effort,options:[(value:"",title:"Use agent’s effort"),(value:"none",title:"None"),(value:"minimal",title:"Minimal"),(value:"low",title:"Low"),(value:"medium",title:"Medium"),(value:"high",title:"High"),(value:"xhigh",title:"Extra high")])
            } else {
                let members = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap{$0})
                Text((model.workspace?.agents.filter { members.contains($0.id) }.map(\.name) ?? []).joined(separator:", "))
            }
            DisclosureGroup("Runtime trace",isExpanded:$showTrace) {
                if let trace {
                    ScrollView { VStack(alignment:.leading,spacing:8) {
                        Text(trace.string("sessionId")).font(.caption.monospaced()); if !trace.string("error").isEmpty { Text(trace.string("error")) }
                        ForEach(Array(trace["runs"].elements.enumerated()),id:\.offset) { _,run in Text(run.string("status") + " · " + run.identifier) }
                        ForEach(Array(trace["messages"].elements.enumerated()),id:\.offset) { _,msg in Text(msg.string("role")).bold(); Text(msg["content"].display) }
                    }.textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }.frame(maxHeight:180)
                } else { ProgressView() }
            }.task(id:showTrace) { if showTrace { do { trace = try await model.request("chats/" + chat.id + "/trace?agentId=" + chat.agentId) } catch { if !Task.isCancelled { model.report(error) } } } }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Save") { Task { await save() } }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(busy || title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }
        }.settingsTypography().padding(24).background(Color.detailBody).frame(width:580).task {
            guard single else { return }
            do { let p:Value = try await model.request("agents/" + chat.agentId + "/models"); providers = p["providers"].elements }
            catch { if !Task.isCancelled { model.report(error) } }
        }
    }
}

struct TileOptions:ViewModifier {
    let title:String, selected:Bool
    @PanelActions let actions:() -> [PanelAction]
    @State private var hovering = false
    @State private var open = false
    @FocusState private var focused:Bool
    func body(content:Content) -> some View {
        content.background(hovering && !selected ? Color.floating.opacity(0.62) : .clear,in:RoundedRectangle(cornerRadius:0))
            .onSecondaryClickPoint { pt, win in
                KanoDropdownController.shared.show(title: title, anchor: .windowPoint(pt, win), actions: actions())
            }
            .overlay(alignment:.topTrailing) {
                Button { open = true } label:{ Image(systemName:"ellipsis").font(.system(size:12,weight:.semibold)).frame(width:22,height:20).contentShape(Rectangle()) }
                    .buttonStyle(.plain).background(Color.floating).border(Color.primary.opacity(0.22)).padding(3)
                    .focused($focused).accessibilityLabel("Options for " + title).help("Options for " + title)
                    .opacity(hovering || focused || open || NSWorkspace.shared.isVoiceOverEnabled ? 1 : 0.01)
                    .actionPanel(title,isPresented:$open) { actions() }
            }.onHover { hovering = $0 }
    }
}
