import SwiftUI

struct WorkspaceView: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let workspace: Workspace
    @Binding var searching: Bool
    var visible = true
    let select: (String, Int?) -> Void
    let selectRoom: (WorkspaceRoom) -> Void
    @State private var panel: Panel?
    @State private var agentID: String?
    @State private var newChatAgentID: String?
    @State private var query = ""
    @AppStorage("kano.sidebar.sideChats") private var showSideChats = false
    @FocusState private var searchFocused: Bool
    @State private var hits: [MessageHit] = []
    @State private var searchError = false
    @State private var newID: String?
    @State private var changingPause = false
    @State private var confirmPause = false

    private enum Panel: Identifiable, Equatable {
        case inbox, chat, group, agent, details(String)
        var id: String {
            switch self {
            case .inbox: "Inbox"
            case .agent: "New agent"
            case .chat: "New chat"
            case .group: "New group chat"
            case .details(let id): "details-" + id
            }
        }
    }

    private var pending: Int { workspace.pendingApprovals.count }
    private var unread: Bool { pending > 0 || workspace.notifications.contains { !$0.read } }
    private var status: KanoMarkState {
        guard visible else { return .idle }
        if store.offline { return .error }
        if unread { return .needsYou }
        if workspace.live.contains(where: \.ongoing) { return .working }
        return .idle
    }

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 0) {
                Button { panel = .inbox } label: {
                    KanoPixelMark(state: status, size: 52).contentShape(Rectangle())
                }.accessibilityLabel(unread ? "Inbox, needs attention" : "Inbox")
                Spacer()
                SquareControl(searching ? "Close search" : "Search conversations", searching ? "xmark" : "magnifyingglass") {
                    searching.toggle()
                    if !searching { searchFocused = false; query = ""; agentID = nil }
                }
                SquareControl("New agent", "plus") { panel = .agent }.disabled(store.offline)
            }
            if searching {
                TextField("Search conversations", text: $query).textFieldStyle(DetailField())
                    .autocorrectionDisabled().focused($searchFocused)
                    .onAppear { searchFocused = true }
                if workspace.agents.count > 1 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            filter(nil)
                            ForEach(workspace.agents) { agent in filter(agent) }
                        }
                    }
                }
            }
            ScrollView {
                let pins = workspace.sidebar(pinned: true, query: query, agentID: agentID)
                let rest = workspace.sidebar(pinned: false, query: query, agentID: agentID, sideChats: showSideChats)
                VStack(alignment: .leading, spacing: 0) {
                    section(pins, pinned: true)
                    section(rest, pinned: false)
                    if !hits.isEmpty {
                        SectionLabel("Messages").padding(.vertical, 10)
                        ForEach(hits) { hit in
                            Button {
                                searchFocused = false
                                select(hit.chatId, hit.seq)
                            } label: {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(hit.chatTitle).font(.caption.bold())
                                    Text(hit.text).lineLimit(3).font(.caption).foregroundStyle(.secondary)
                                }.multilineTextAlignment(.leading).padding(.vertical, 7)
                            }
                            Divider()
                        }
                    } else if searchError {
                        Text("Message search unavailable.").font(.caption)
                    } else if pins.isEmpty && rest.isEmpty {
                        Text(searching ? "No conversations match your search." : "No conversations yet.")
                            .font(.system(size: 13)).foregroundStyle(.secondary)
                    }
                }
            }.refreshable { await store.sync() }.scrollDismissesKeyboard(.interactively)
            footer
        }
        .padding(12).frame(maxHeight: .infinity).background(Color.sidebar.ignoresSafeArea())
        .interfaceMotion(searching, duration: 0.18)
        .task(id: [agentID ?? "", query]) {
            hits = []
            searchError = false
            let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let api = store.api, term.count >= 2 else { return }
            do {
                try await Task.sleep(for: .milliseconds(240))
                var params = [URLQueryItem(name: "q", value: term)]
                if let agentID { params.append(URLQueryItem(name: "agentId", value: agentID)) }
                let result: [MessageHit] = try await api.get("search", query: params)
                try Task.checkCancellation()
                hits = result.filter { store.workspace?.chat($0.chatId)?.isUserConversation == true }
            } catch { if !Task.isCancelled { searchError = true } }
        }
        .onChange(of: visible) { _, shown in
            if !shown {
                searchFocused = false
                searching = false
                query = ""
                agentID = nil
            }
        }
        .sheet(item: $panel, onDismiss: {
            if let newID { select(newID, nil); self.newID = nil }
        }) { destination in
            contents(destination).kanoStyle()
        }
        .alert(workspace.pause.paused ? "Resume all agents?" : "Pause all agents?", isPresented: $confirmPause) {
            let next = !workspace.pause.paused
            Button(next ? "Pause" : "Resume") {
                changingPause = true
                Task { await store.setPaused(next); changingPause = false }
            }
            Button("Cancel", role: .cancel) {}
        }
        .onChange(of: workspace.agents.map(\.id)) { _, ids in
            if let agentID, !ids.contains(agentID) { self.agentID = nil }
        }
    }

    private func section(_ chats: [Workspace.Chat], pinned: Bool) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 0) {
                SectionLabel(pinned ? "Pinned" : "Agents and conversations")
                Spacer(minLength: 0)
                if !pinned && workspace.conversations(agentID: agentID).contains(where: { $0.kind == "chat" && $0.pinPosition == nil }) {
                    Button { showSideChats.toggle() } label: {
                        Image(systemName: showSideChats ? "bubble.left.and.bubble.right.fill" : "bubble.left.and.bubble.right").frame(width: 34, height: 30).contentShape(Rectangle())
                    }.accessibilityLabel(showSideChats ? "Hide side chats" : "Show side chats")
                }
                if !pinned {
                    Button { panel = .group } label: {
                        Image(systemName: "plus").frame(width: 34, height: 30).contentShape(Rectangle())
                    }.accessibilityLabel("New group chat").disabled(store.offline || workspace.agents.count < 2)
                }
            }
            LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: pinned ? 3 : 1)) {
                ForEach(chats) { chat in
                    if let agent = workspace.agent(chat.agentId) { tile(chat, agent, pinned) }
                }
            }
        }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 14).padding(.bottom, 5)
    }

    private func tile(_ chat: Workspace.Chat, _ agent: Workspace.Agent, _ pinned: Bool) -> some View {
        let main = chat.kind == "main"
        let selected = store.room == nil && store.destination == chat.id
        let attention = main && (workspace.notifications.contains { !$0.read && ($0.agentId == agent.id || ($0.agentId == nil && agent.isMain)) }
            || workspace.pendingApprovals.contains { $0.agentId == agent.id })
        let hasUnread = main ? workspace.conversations(agentID: agent.id).contains { $0.unread > 0 } : chat.unread > 0
        let unread = hasUnread && !selected && !attention
        return Button { select(chat.id, nil) } label: {
            SidebarTile(title: chat.name(for: agent), pinned: pinned, isAgent: main, selected: selected,
                        unread: unread, preview: chat.lastPreview, tileAccent: agent.adaptiveAccent,
                        hasCustomAccent: agent.hasCustomAccent) {
                ChatPortrait(chat: chat, agent: agent, size: pinned ? 54 : 34)
            }
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
        .contextMenu {
            PinAction(chat: chat, agent: agent)
            Button("New chat") { newChatAgentID = agent.id; panel = .chat }
            if main {
                Button("Agent settings") { store.page = PhonePage("agent-settings", chat: chat.id) }
                if !agent.isMain {
                    Button("Make main agent") { Task { await store.updateSidebar(["agents", agent.id, "main"]) } }
                }
            } else {
                Button("Conversation settings") { panel = .details(chat.id) }
            }
            Button("Open workspace") { store.showWorkspace(for: chat.id) }
            Button("Inbox") { panel = .inbox }
        }
        .overlay(alignment: pinned ? .topLeading : .topTrailing) {
            if attention {
                Button { panel = .inbox } label: {
                    Rectangle().fill(Color.red).frame(width: 9, height: 9)
                        .frame(width: 30, height: 30).contentShape(Rectangle())
                }.accessibilityLabel("Notices for " + agent.name)
            }
        }
    }

    @ViewBuilder private var footer: some View {
        HStack(spacing: 8) {
            roomButton(.feed, "newspaper")
            roomButton(.goals, "target")
            roomButton(.routines, "clock.arrow.circlepath")
            roomButton(.experiments, "flask")
            roomButton(.brain, "brain.head.profile")
        }
        Divider()
        HStack(spacing: 0) {
            Button { store.page = PhonePage("settings") } label: {
                HStack(spacing: 8) {
                    Text(workspace.owner.name.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined())
                        .frame(width: 32, height: 32).background(Color.floating).border(scheme.rule)
                    Text(workspace.owner.name).fontWeight(.medium).lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: "gearshape")
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityLabel("Settings for " + workspace.owner.name)
            SquareControl("Connected apps", "square.grid.2x2") { store.page = PhonePage("apps") }
            SquareControl(workspace.pause.paused ? "Resume agents" : "Pause agents", workspace.pause.paused ? "play" : "pause") {
                confirmPause = true
            }.disabled(store.offline || changingPause)
        }
    }

    private func roomButton(_ target: WorkspaceRoom, _ icon: String) -> some View {
        Button { selectRoom(target) } label: {
            SidebarRoomIcon(icon: icon, selected: store.room == target)
        }.accessibilityLabel(target.rawValue)
            .accessibilityAddTraits(store.room == target ? .isSelected : [])
    }

    @ViewBuilder private func contents(_ target: Panel) -> some View {
        switch target {
        case .agent:
            ScrollView {
                AgentForm(count: workspace.agents.count, compact: true) {
                    guard let api = store.api else { return [] }
                    return try await api.get("agent-presets")
                } submit: { fields, pinned in
                    do {
                        let agent = try await store.createAgent(fields: fields, pinned: pinned)
                        newID = store.workspace?.chats[agent.id]?.first(where: { $0.kind == "main" })?.id
                        panel = nil
                    } catch let error as ServerError where error.status == 401 {
                        store.report(error)
                    }
                }
            }.scrollDismissesKeyboard(.interactively).background(Color.surface(0xF8F8F6, 0x141414).ignoresSafeArea())
        case .chat, .group:
            NewChatView(agents: workspace.agents, initial: newChatAgentID, group: target == .group) { id in
                newID = id
                panel = nil
            }
        case .inbox:
            RoomPage(title: target.id, subtitle: "", eyebrow: "", heading: "", introduction: "") {
                GlyphButton("Close", "xmark") { panel = nil }.buttonStyle(.plain)
            } content: {
                inbox
            }
            .refreshable { await store.sync() }
        case .details(let id):
            if let chat = workspace.chat(id) {
                ChatDetails(chat: chat)
            }
        }
    }

    private func filter(_ agent: Workspace.Agent?) -> some View {
        Button { agentID = agent?.id } label: {
            HStack(spacing: 7) {
                if let agent { Portrait(agent: agent, size: 22) }
                Text(agent?.name ?? "All").font(.subheadline.weight(.medium))
            }.padding(.horizontal, 12).frame(minHeight: 44)
                .background(scheme.surface)
                .border(agentID == agent?.id ? scheme.ink : scheme.rule, width: agentID == agent?.id ? 2 : 1)
        }.accessibilityAddTraits(agentID == agent?.id ? .isSelected : [])
    }

    @ViewBuilder private var inbox: some View {
        if pending > 0 {
            SectionLabel("Approvals")
            ForEach(workspace.pendingApprovals) { item in
                ApprovalCard(item: item, showChat: workspace.chat(item.chatId) != nil) { newID = item.chatId; panel = nil }
            }
        }
        if workspace.notifications.isEmpty && pending == 0 {
            Text("You’re all caught up.").foregroundStyle(.secondary)
        }
        if !workspace.notifications.isEmpty {
            HStack {
                SectionLabel("Activity")
                Spacer()
                if workspace.notifications.contains(where: { !$0.read }) {
                    Button("Mark all read") { Task { await store.markRead(workspace.notifications) } }
                        .font(.caption.bold()).frame(minHeight: 44)
                }
            }
            ForEach(workspace.notifications) { note in
                let chat = note.chatId.flatMap(workspace.chat)
                Button {
                    if let chat { newID = chat.id; panel = nil }
                    else { Task { await store.markRead([note]) } }
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            if !note.read { Rectangle().fill(scheme.attention).frame(width: 7, height: 7) }
                            Text(note.title ?? workspace.agent(note.agentId)?.name ?? "Kano").font(.subheadline.bold())
                            Spacer()
                            TimeLabel(milliseconds: note.createdAt)
                            if chat != nil { Image(systemName: "chevron.right").font(.caption) }
                        }
                        Text(note.text).font(.callout).multilineTextAlignment(.leading)
                    }.padding(14).background(scheme.surface).border(scheme.rule)
                }.disabled(note.read && chat == nil)
            }
        }
    }

}

struct NewChatView: View {
    @Environment(WorkspaceStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    let agents: [Workspace.Agent]
    let group: Bool
    @State private var members = Set<String>()
    let created: (String) -> Void
    @State private var agentID: String?
    @State private var title = ""
    @State private var busy = false
    @State private var failure = ""

    init(agents: [Workspace.Agent], initial: String?, group: Bool = false, created: @escaping (String) -> Void) {
        self.group = group
        self.agents = agents
        self.created = created
        _agentID = State(initialValue: (group ? nil : initial) ?? agents.first(where: \.isMain)?.id ?? agents.first?.id)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    Text(group ? "New group chat" : "New chat").font(.system(size: 18, weight: .semibold))
                    Spacer()
                    GlyphButton("Cancel", "xmark") { dismiss() }
                }
                SectionLabel(group ? "Members" : "Agent")
                if group, let owner = agents.first(where: { $0.id == agentID }) {
                    Text(owner.name + " answers unless you mention another agent.").foregroundStyle(.secondary)
                }
                ForEach(agents.filter { !group || $0.id != agentID }) { agent in
                    let selected = group ? members.contains(agent.id) : agent.id == agentID
                    Button {
                        if !group { agentID = agent.id }
                        else if members.contains(agent.id) { members.remove(agent.id) }
                        else { members.insert(agent.id) }
                    } label: {
                        HStack {
                            Portrait(agent: agent, size: 30)
                            Text(agent.name)
                            Spacer()
                            if selected { Image(systemName: "checkmark") }
                        }.padding(12).background(scheme.surface).border(selected ? scheme.ink : scheme.rule)
                    }.accessibilityAddTraits(selected ? .isSelected : [])
                }
                SectionLabel("Title")
                TextField("Conversation name", text: $title).textFieldStyle(DetailField())
                if title.utf16.count > 80 { Text("Use 80 characters or fewer.").foregroundStyle(scheme.attention) }
                if !failure.isEmpty { Text(failure).foregroundStyle(scheme.attention) }
                Button {
                    guard let agentID, !busy else { return }
                    busy = true
                    Task {
                        defer { busy = false }
                        do { created(try await store.createChat(agentID: agentID, title: title, members: Array(members))) }
                        catch let error as ServerError where error.status == 401 { dismiss(); store.report(error) }
                        catch { failure = error.localizedDescription }
                    }
                } label: { Text(busy ? "Creating…" : group ? "Create group chat" : "Create chat").frame(maxWidth: .infinity) }
                    .buttonStyle(TerminalButton(filled: true)).disabled(agentID == nil || (group && members.isEmpty) || title.utf16.count > 80)
            }.padding(20).disabled(busy)
        }.background(scheme.canvas.ignoresSafeArea()).interactiveDismissDisabled(busy)
    }
}

struct PinAction: View {
    @Environment(WorkspaceStore.self) var store
    let chat: Workspace.Chat
    let agent: Workspace.Agent

    var body: some View {
        let main = chat.kind == "main"
        if !main || !agent.isMain {
            let pinned = main ? agent.isPinned : chat.pinPosition != nil
            Button {
                Task { await store.changePin(chat) }
            } label: {
                Label((pinned ? "Unpin " : "Pin ") + (main ? "agent" : "conversation"), systemImage: pinned ? "pin.slash" : "pin")
            }.disabled(store.offline)
            if pinned, let workspace = store.workspace {
                let pins = workspace.sidebar(pinned: true).filter { ($0.kind == "main") == main }
                if let index = pins.firstIndex(where: { $0.id == chat.id }) {
                    if index > (main ? 1 : 0) { move(-1, pins, index) }
                    if index + 1 < pins.count { move(1, pins, index) }
                }
            }
        }
    }

    private func move(_ direction: Int, _ pins: [Workspace.Chat], _ index: Int) -> some View {
        Button(direction < 0 ? "Move earlier" : "Move later") {
            Task {
                if chat.kind == "main", let workspace = store.workspace {
                    var order = pins.map(\.agentId)
                    order.swapAt(index, index + direction)
                    order += workspace.agents.filter { !$0.isPinned }.map(\.id)
                    await store.updateSidebar(["agents", "order"], ["ids": .array(order.map(Value.string))], method: "PUT")
                } else {
                    await store.updateSidebar(["chats", chat.id, "pin"], ["action": .string(direction < 0 ? "up" : "down")])
                }
            }
        }.disabled(store.offline)
    }
}
