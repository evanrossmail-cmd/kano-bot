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
            PanelAction(chat.pinPosition == nil ? "Pin conversation" : "Unpin conversation",symbol:chat.pinPosition == nil ? "pin" : "pin.slash") { update("/pin",["action":chat.pinPosition == nil ? "pin" : "unpin"]) }
            PanelAction("Conversation settings & trace",symbol:"slider.horizontal.3") { details = true }
            if chat.kind != "main" {
                PanelAction("Rename conversation",symbol:"pencil") { title = chat.title; rename = true }
                PanelAction.divider
                PanelAction("Archive conversation",symbol:"archivebox") { archive = true }
                PanelAction("Delete conversation…",symbol:"trash",role:.destructive) { deleting = true }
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
                let allowed = Set((model.workspace?.chats.values.joined().filter { !$0.archived && ["main","chat","group"].contains($0.kind) }.map(\.id)) ?? [])
                if !Task.isCancelled { results = hits.filter { allowed.contains($0.chatId) }; searched = true }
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

struct TileOptions:ViewModifier {
    let title:String, selected:Bool
    @PanelActions let actions:() -> [PanelAction]
    @State private var hovering = false
    @State private var open = false
    @FocusState private var focused:Bool
    func body(content:Content) -> some View {
        content.background(hovering && !selected ? Color.floating.opacity(0.62) : .clear,in:RoundedRectangle(cornerRadius:0))
            .onSecondaryClickPoint { pt, win in
                KantoDropdownController.shared.show(title: title, anchor: .windowPoint(pt, win), actions: actions())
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
