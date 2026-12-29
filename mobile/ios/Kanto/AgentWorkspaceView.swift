import SwiftUI

/// Slides the workspace window in from the right edge on compact screens and
/// supports an interactive left-edge swipe to slide back to the conversation.
struct RightWorkspaceContainer<Content: View, Panel: View>: View {
    @Binding var isOpen: Bool
    var covered = false
    @ViewBuilder let content: Content
    @ViewBuilder let panel: Panel
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @GestureState private var dragging = false
    @State private var mounted = false
    @State private var tracking: Bool?
    @State private var progress: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let width = max(1, proxy.size.width)
            let contentHidden = isOpen || covered
            let panelVisible = isOpen && !covered
            ZStack(alignment: .leading) {
                content
                    .accessibilityRegion(hidden: contentHidden, insideSafeArea: true)
                    .offset(x: reducedMotion ? 0 : -width * 0.22 * progress)
                    .allowsHitTesting(!isOpen && progress == 0)
                if mounted {
                    Color.black.opacity(0.14 * progress).ignoresSafeArea()
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                    panel
                        .accessibilityRegion(hidden: !panelVisible) { isOpen = false }
                        .frame(width: width)
                        .ignoresSafeArea(edges: .vertical)
                        .offset(x: reducedMotion ? 0 : (1 - progress) * width)
                        .opacity(reducedMotion ? progress : 1)
                        .allowsHitTesting(isOpen && tracking != true)
                }
            }
            .contentShape(Rectangle())
            .simultaneousGesture(backSwipe(width: width))
            .onAppear {
                if isOpen {
                    mounted = true
                    progress = 1
                }
            }
            .onChange(of: isOpen) { _, open in
                if open {
                    mounted = true
                    Task { @MainActor in
                        if isOpen { settle(true) }
                    }
                } else {
                    settle(false)
                }
            }
            .onChange(of: dragging) { _, active in
                if !active, tracking != nil {
                    let interrupted = tracking == true
                    tracking = nil
                    if interrupted { settle(isOpen) }
                }
            }
        }
    }

    private func backSwipe(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .updating($dragging) { _, active, _ in active = true }
            .onChanged { gesture in
                guard isOpen else { return }
                let dx = gesture.translation.width
                if tracking == nil {
                    let horizontal = abs(dx) > abs(gesture.translation.height) * 1.5
                    let fromLeftEdge = gesture.startLocation.x < 32 && dx > 0
                    tracking = horizontal && fromLeftEdge
                }
                guard tracking == true, !reducedMotion else { return }
                progress = min(1, max(0, 1 - dx / width))
            }
            .onEnded { gesture in
                let wasTracking = tracking == true
                tracking = nil
                guard wasTracking else { return }
                if gesture.predictedEndTranslation.width > width * 0.35 {
                    isOpen = false
                } else {
                    settle(true)
                }
            }
    }

    private func settle(_ open: Bool) {
        let animation: Animation = reducedMotion ? .easeOut(duration: 0.12) : .smooth(duration: 0.26)
        withAnimation(animation, completionCriteria: .logicallyComplete) {
            progress = open ? 1 : 0
        } completion: {
            if !open && !isOpen && tracking != true { mounted = false }
        }
    }
}

struct WorkspaceDetailPanel: View {
    let chat: Workspace.Chat
    let agent: Workspace.Agent
    var wide = false
    var onDocumentChange: (Bool) -> Void = { _ in }
    let close: () -> Void

    var body: some View {
        if chat.isGroup {
            GroupDetailsPanel(chat: chat, agent: agent, wide: wide, close: close)
        } else {
            AgentWorkspacePanel(chat: chat, agent: agent, wide: wide, onDocumentChange: onDocumentChange, close: close)
        }
    }
}

struct GroupDetailsPanel: View {
    @Environment(WorkspaceStore.self) private var store
    let chat: Workspace.Chat
    let agent: Workspace.Agent
    let wide: Bool
    let close: () -> Void
    @State private var showingDetails = false

    private var members: [Workspace.Agent] {
        let ids = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap { $0 })
        return (store.workspace?.agents ?? []).filter { ids.contains($0.id) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if !wide {
                    Button(action: close) {
                        HStack(spacing: 5) {
                            Image(systemName: "chevron.left").font(.system(size: 13, weight: .semibold))
                            Text("Back").font(.system(size: 13, weight: .medium))
                        }
                        .padding(.horizontal, 10).frame(minHeight: 36)
                        .background(Color.floating).border(Color.primary.opacity(0.22))
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }.accessibilityLabel("Close workspace")
                }
                Spacer()
                Button { showingDetails = true } label: {
                    Image(systemName: "slider.horizontal.3")
                        .frame(width: 34, height: 34).background(Color.floating).border(Color.primary.opacity(0.22))
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Chat settings")
                if wide {
                    Button(action: close) {
                        Image(systemName: "xmark")
                            .frame(width: 34, height: 34).background(Color.floating).border(Color.primary.opacity(0.22))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }.accessibilityLabel("Close workspace")
                }
            }.buttonStyle(.plain).padding(.horizontal, 12).padding(.vertical, 6)

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    VStack(spacing: 6) {
                        ChatPortrait(chat: chat, agent: agent, size: 72)
                        Text(chat.title).font(.title2.bold()).multilineTextAlignment(.center)
                        Text(chat.kind == "team" ? "Agent-to-agent thread" : "Group chat").foregroundStyle(.secondary)
                    }.frame(maxWidth: .infinity).padding(.bottom, 8)

                    RoomEyebrow(text: "In this conversation")

                    ForEach(members) { member in
                        Button {
                            if let main = store.workspace?.chats[member.id]?.first(where: { $0.kind == "main" }) {
                                store.showChat(main.id)
                            }
                        } label: {
                            HStack(spacing: 10) {
                                Portrait(agent: member, size: 32)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(member.name).font(.system(size: 14, weight: .semibold))
                                    if !member.role.isEmpty {
                                        Text(member.role).font(.caption).foregroundStyle(.secondary)
                                    }
                                }
                                Spacer()
                                Image(systemName: "chevron.right").font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
                            }
                            .padding(12).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.floating).border(Color.primary.opacity(0.22))
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }

                    Text("Each agent takes part through its own session, with its own memory and permissions.")
                        .font(.caption).foregroundStyle(.secondary)
                }.padding(14)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.sidebar.ignoresSafeArea())
        .sheet(isPresented: $showingDetails) {
            ChatDetails(chat: chat).kanoStyle()
        }
    }
}

struct AgentWorkspacePanel: View {
    @Environment(WorkspaceStore.self) private var store
    let chat: Workspace.Chat
    let agent: Workspace.Agent
    let wide: Bool
    var onDocumentChange: (Bool) -> Void = { _ in }
    let close: () -> Void

    @State private var tab = "Overview"
    @State private var tabs = ["Overview", "Documents"]
    @State private var restored = false
    @State private var documentTitles: [String: String] = [:]
    @State private var composingChat = false
    @State private var newChat = ""
    @State private var creatingChat = false
    @State private var schedule: [Item] = []
    @State private var showAllRoutines = false
    @State private var scheduleLoaded = false
    @State private var scheduleError = ""
    @State private var apps: [Value] = []
    @State private var appTitles: [String: String] = [:]

    private var key: String { "kano.tabs." + agent.id }
    private var chats: [Workspace.Chat] {
        (store.workspace?.chats[agent.id] ?? []).filter { !$0.archived }
    }
    private var extraChats: [Workspace.Chat] {
        chats.filter { !["main", "team", "group"].contains($0.kind) }
            .sorted { $0.lastActivityAt > $1.lastActivityAt }
    }
    private var mainChat: Workspace.Chat? {
        chats.first(where: { $0.kind == "main" })
    }

    private func label(_ id: String) -> String {
        documentTitles[id]
            ?? appTitles[id]
            ?? chats.first(where: { $0.id == id })?.title
            ?? (id.hasPrefix("doc:") ? "Document" : id.hasPrefix("app:") ? "App" : id)
    }

    private func select(_ id: String) {
        if !tabs.contains(id) { tabs.append(id) }
        tab = id
    }

    private func selectRequestedTab() {
        guard let requested = store.requestedTab else { return }
        select(requested)
        store.requestedTab = nil
    }

    private func closeTab(_ id: String) {
        guard id != "Overview" && id != "Documents" else { return }
        let i = tabs.firstIndex(of: id) ?? 0
        tabs.removeAll { $0 == id }
        if tab == id { tab = tabs[min(i, max(0, tabs.count - 1))] }
    }

    private func restore() {
        let saved = store.workspace?.ui?.workspaces?[agent.id]
        let names = [
            "main": "Overview",
            "computer": "Computer",
            "documents": "Documents",
            "tasks": "Tasks",
            "terminal": "Terminal",
            "context": "Context"
        ]
        var imported = ["Overview"]
        var active = "Overview"
        for row in saved?["tabs"].elements ?? [] {
            let kind = row.string("kind")
            let importedID: String
            if kind == "chat" {
                importedID = row.string("chatId")
            } else if kind == "doc", !row.string("docId").isEmpty {
                importedID = "doc:" + row.string("docId")
                if !row.string("title").isEmpty { documentTitles[importedID] = row.string("title") }
            } else if kind == "app", !row.string("appId").isEmpty {
                importedID = "app:" + row.string("appId")
                if !row.string("title").isEmpty { appTitles[importedID] = row.string("title") }
            } else if let name = names[kind] {
                importedID = name
            } else {
                continue
            }
            if !imported.contains(importedID) { imported.append(importedID) }
            if saved?.string("active") == row.string("id") { active = importedID }
        }
        var next = (UserDefaults.standard.stringArray(forKey: key) ?? imported).filter { id in
            names.values.contains(id) || id.hasPrefix("doc:") || id.hasPrefix("app:") || chats.contains { $0.id == id }
        }
        if next.first != "Overview" {
            next.removeAll { $0 == "Overview" }
            next.insert("Overview", at: 0)
        }
        if !next.contains("Documents") {
            next.insert("Documents", at: min(1, next.count))
        }
        tabs = next
        let prev = UserDefaults.standard.string(forKey: key + ".active") ?? active
        tab = tabs.contains(prev) ? prev : "Overview"
    }

    private func loadSchedule() async {
        guard let api = store.api else { return }
        defer { if !Task.isCancelled { scheduleLoaded = true } }
        do {
            let result: RoutinesSnapshot = try await api.get("routines", query: [.init(name: "agentId", value: agent.id)])
            try Task.checkCancellation()
            schedule = result.routines
            scheduleError = result.errors.map(\.error).joined(separator: "\n")
        } catch {
            if !Task.isCancelled && !(error is CancellationError) && (error as? ServerError)?.status != 401 {
                scheduleError = error.localizedDescription
            }
        }
    }

    private func loadApps() async {
        guard let api = store.api else { return }
        do {
            let list: [Value] = try await api.get("pinned-apps", query: [.init(name: "agentId", value: agent.id)])
            try Task.checkCancellation()
            apps = list
            for app in list { appTitles["app:" + app.identifier] = app.string("title") }
        } catch {
            if !Task.isCancelled { apps = [] }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            topBar
            agentHeader
            tabBar
            Rectangle().fill(agent.adaptiveAccent.opacity(0.28)).frame(height: 1)
            tabContent
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(Color.detailBody.ignoresSafeArea(edges: .bottom))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.detailPanel.ignoresSafeArea())
        .task(id: agent.id) {
            restore()
            restored = true
            selectRequestedTab()
        }
        .task(id: "\(agent.id):\(store.workTick)") { await loadSchedule() }
        .task(id: "\(agent.id)-apps-\(store.appsTick)") {
            await loadApps()
        }
        .onChange(of: store.requestedTab) { _, _ in selectRequestedTab() }
        .onChange(of: tab, initial: true) { _, id in
            onDocumentChange(id.hasPrefix("doc:") || id.hasPrefix("app:"))
            // Before the saved tabs are back, this is only the starting tab: storing it would forget the one that was open.
            if restored { UserDefaults.standard.set(id, forKey: key + ".active") }
        }
        .onChange(of: tabs) { _, value in
            if restored { UserDefaults.standard.set(value, forKey: key) }
        }
        .onChange(of: chats.map(\.id)) { old, new in
            for removed in old where !new.contains(removed) && tabs.contains(removed) {
                closeTab(removed)
            }
        }
    }

    private var topBar: some View {
        HStack(spacing: 8) {
            if !wide {
                Button(action: close) {
                    HStack(spacing: 5) {
                        Image(systemName: "chevron.left").font(.system(size: 13, weight: .semibold))
                        Text("Back").font(.system(size: 13, weight: .medium))
                    }
                    .padding(.horizontal, 10).frame(minHeight: 34)
                    .background(Color.floating).border(Color.primary.opacity(0.22))
                    .frame(minHeight: 44).contentShape(Rectangle())
                }.accessibilityLabel("Close workspace")
            }
            Spacer()
            Button {
                store.page = PhonePage("agent-settings", chat: chat.id, tab: "profile")
            } label: {
                Image(systemName: "gearshape")
                    .frame(width: 34, height: 34).background(Color.floating).border(Color.primary.opacity(0.22))
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }.accessibilityLabel("Agent settings")
            if wide {
                Button(action: close) {
                    Image(systemName: "xmark")
                        .frame(width: 34, height: 34).background(Color.floating).border(Color.primary.opacity(0.22))
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }.accessibilityLabel("Close workspace")
            }
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 12).padding(.top, 6).padding(.bottom, 2)
    }

    private var agentHeader: some View {
        VStack(spacing: 3) {
            Portrait(agent: agent, size: 58).padding(.bottom, 6)
            Text(agent.name.uppercased()).font(.system(size: 17, weight: .semibold))
            Text(agent.role.isEmpty ? (agent.isMain ? "Main agent" : "Agent") : agent.role)
                .font(.systemLabel).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
        .padding(.bottom, 12)
    }

    private var tabBar: some View {
        HStack(spacing: 6) {
            ScrollViewReader { reader in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(tabs, id: \.self) { id in
                            tabItem(id).id(id)
                        }
                    }
                }
                .onChange(of: tab, initial: true) { _, selected in
                    withAnimation(.easeOut(duration: 0.16)) { reader.scrollTo(selected) }
                }
            }
            Menu {
                ForEach(["Tasks", "Documents", "Computer", "Terminal", "Context"], id: \.self) { id in
                    Button { select(id) } label: {
                        Label(id == "Documents" ? "Library" : id, systemImage: ServiceMarks.workspaceTabSymbol(id))
                    }
                }
                if !apps.isEmpty {
                    Divider()
                    ForEach(apps.prefix(12), id: \.identifier) { app in
                        Button { select("app:" + app.identifier) } label: {
                            Label(app.string("title"), systemImage: "macwindow")
                        }
                    }
                }
                if !extraChats.isEmpty {
                    Divider()
                    ForEach(extraChats) { item in
                        Button { store.showChat(item.id) } label: {
                            Label(item.title, systemImage: "bubble.left")
                        }
                    }
                }
            } label: {
                Image(systemName: "plus")
                    .frame(width: 30, height: 30)
                    .background(Color.floating).border(Color.primary.opacity(0.22))
                    .frame(width: 36, height: 36).contentShape(Rectangle())
            }
            #if os(macOS)
            .menuStyle(.borderlessButton).menuIndicator(.hidden)
            #endif
            .accessibilityLabel("Open a tab")
        }
        .padding(.horizontal, 10)
        .frame(height: 40)
        .background(Color.detailPanel)
    }

    private func tabItem(_ id: String) -> some View {
        let title = id == "Overview" ? "Activity" : id == "Documents" ? "Library" : label(id)
        return HStack(spacing: 3) {
            Button { select(id) } label: {
                HStack(spacing: 5) {
                    Image(systemName: ServiceMarks.workspaceTabSymbol(id)).font(.system(size: 11)).accessibilityHidden(true)
                    Text(title)
                }
            }.lineLimit(1).accessibilityLabel(title)
            if id != "Overview" && id != "Documents" {
                Button { closeTab(id) } label: {
                    Image(systemName: "xmark").font(.caption2).frame(width: 22, height: 26).contentShape(Rectangle())
                }.accessibilityLabel("Close " + title)
            }
        }
        .buttonStyle(.plain)
        .inspectorTab(tab == id, accent: agent.adaptiveAccent)
        .accessibilityLabel(id == "Overview" ? "Main workspace tab" : title)
        .contextMenu {
            if let index = tabs.firstIndex(of: id), index > 0 {
                Button("Move left") { tabs.swapAt(index, index - 1) }.disabled(index <= 1)
                Button("Move right") { tabs.swapAt(index, index + 1) }.disabled(index >= tabs.count - 1)
                if id != "Documents" {
                    Button("Close tab", role: .destructive) { closeTab(id) }
                }
            }
        }
    }

    @ViewBuilder private var tabContent: some View {
        switch tab {
        case "Computer":
            WorkspaceComputerTab(agent: agent)
        case "Terminal":
            WorkspaceTerminalTab(agent: agent)
        case "Documents", "Tasks":
            WorkspaceRecordsTab(agent: agent, documents: tab == "Documents") { id, title in
                let docKey = "doc:" + id
                documentTitles[docKey] = title
                select(docKey)
            }.id(tab)
        case "Context":
            WorkspaceContextTab(agent: agent) { chatID in
                select(chatID)
            }
        case let id where id.hasPrefix("app:"):
            WorkspacePinnedAppTab(appId: String(id.dropFirst(4)), onUnpinned: { closeTab(id) }).id(id)
        case let id where id.hasPrefix("doc:"):
            WorkspaceDocumentTab(id: String(id.dropFirst(4)), onTitle: { documentTitles[id] = $0 }, onClose: {
                closeTab(id)
                select("Documents")
            }).id(id)
        case let id where id != "Overview":
            WorkspaceChatTab(chatID: id, agent: agent) {
                store.showChat(id)
            }.id(id)
        default:
            overviewTab
        }
    }

    private var overviewTab: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                routinesSection
                InspectorSection(name: "Context") {
                    Button { select("Context") } label: {
                        DetailRow(title: "Instructions & memory",
                                  subtitle: "What \(agent.name) is given in every chat, and its skills",
                                  icon: "person.text.rectangle")
                    }
                }
                if !apps.isEmpty {
                    InspectorSection(name: "Apps") {
                        ForEach(apps, id: \.identifier) { app in
                            Button { select("app:" + app.identifier) } label: {
                                DetailRow(title: app.string("title"),
                                          subtitle: "Version " + app["version"].display + (app["allowAsk"].display == "true" ? " · can message " + agent.name : ""),
                                          icon: "macwindow")
                            }
                        }
                    }
                }
                computerSection
                voiceSection
                mainChatSection
                otherChatsSection
            }
            .font(.system(size: 13))
            .buttonStyle(.plain)
            .textFieldStyle(DetailField())
            .padding(.horizontal, 14).padding(.vertical, 16)
        }
        .refreshable {
            await store.sync()
            await loadSchedule()
            await loadApps()
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private var routinesSection: some View {
        InspectorSection(name: "Routines", actionTitle: "Manage", action: { store.showRoom(.routines) }) {
            if !scheduleError.isEmpty {
                Text(scheduleError).padding(8)
            } else if !scheduleLoaded {
                ProgressView("Loading routines…").controlSize(.small).padding(8)
            } else if schedule.isEmpty {
                Text("Nothing scheduled. Ask in chat to set up a recurring briefing.")
                    .foregroundStyle(.secondary).padding(8)
            }
            ForEach(schedule.prefix(showAllRoutines ? schedule.count : 5)) { item in
                Toggle(isOn: Binding(get: { item.enabled == true }, set: { enabled in
                    Task {
                        guard let api = store.api else { return }
                        do {
                            try await api.post(["routines", item.id], ["enabled": .bool(enabled)], method: "PATCH",
                                               query: [.init(name: "agentId", value: agent.id)])
                            await loadSchedule()
                        } catch { store.report(error) }
                    }
                })) {
                    DetailRow(title: item.name ?? "Routine",
                              subtitle: item.enabled == true ? (item.scheduleDisplay ?? "") : "Paused",
                              icon: "clock", link: false, compact: true)
                }
                .toggleStyle(TerminalToggle(trailing: true))
                .padding(.trailing, 6)
            }
            if schedule.count > 5 {
                Button { showAllRoutines.toggle() } label: {
                    Text(showAllRoutines ? "Show less" : "Show more")
                        .foregroundStyle(.secondary).frame(maxWidth: .infinity, minHeight: 36).contentShape(Rectangle())
                }
            }
        }
        .interfaceMotion(showAllRoutines)
    }

    private var computerSection: some View {
        let target = agent.execTarget
        let hasDesktop = ["remote", "host"].contains(target)
        let title = hasDesktop ? "\(agent.name)’s desktop" : target == "local" ? "Folder on this Mac" : "No workspace"
        let subtitle = hasDesktop ? "Open the agent’s computer" : "No desktop to show"
        return InspectorSection(name: "Computer") {
            Button { select("Computer") } label: {
                DetailRow(title: title, subtitle: subtitle, icon: "desktopcomputer")
            }
        }
    }

    private var voiceSection: some View {
        let voice = agent.voice
        let lang = agent.voiceLanguage.isEmpty ? "auto" : agent.voiceLanguage
        let speed = agent.voiceSpeed
        let speedText = speed == floor(speed) ? String(format: "%.1f", speed) : String(speed)
        return InspectorSection(name: "Voice") {
            Button { store.page = PhonePage("agent-settings", chat: chat.id, tab: "voice") } label: {
                DetailRow(title: voice.isEmpty ? "Default voice" : voice.lowercased().hasPrefix("openai:") ? String(voice.dropFirst(7)).capitalized + " · OpenAI" : voice.capitalized,
                          subtitle: (lang == "auto" ? "Language detected automatically" : lang) + " · " + speedText + "×",
                          icon: "waveform")
            }
        }
    }

    private var mainChatSection: some View {
        let runningText = store.workspace?.live.first(where: { $0.agentId == agent.id && $0.state == "running" })?.activity?.text
        let mood = store.mood(agent)
        let statusTitle = runningText ?? (agent.status == "needs_model" ? "Needs a model before it can answer" : mood == "idle" ? "Ready" : mood.capitalized)
        let modelName = agent.model
        let providerName = agent.provider
        let effort = agent.effort
        let modelTitle = modelName.isEmpty ? "Choose a model" : (providerName.isEmpty ? modelName : "\(providerName) · \(modelName)")
        let effortSuffix = effort.isEmpty ? "" : " · " + (effort == "xhigh" ? "extra high" : effort) + " effort"
        return InspectorSection(name: "Main chat") {
            DetailRow(title: statusTitle,
                      subtitle: "The conversation in the center. It is permanent and always open.",
                      icon: nil, link: false)
            Divider()
            Button { store.page = PhonePage("agent-settings", chat: chat.id, tab: "model") } label: {
                DetailRow(title: modelTitle, subtitle: "Model" + effortSuffix, icon: nil, provider: providerName)
            }
            if let session = mainChat?.hermesSessionId, !session.isEmpty {
                Divider()
                Text("Session  " + session)
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.middle)
                    .textSelection(.enabled).padding(8)
            }
        }
    }

    private var otherChatsSection: some View {
        InspectorSection(name: "Other chats", actionTitle: composingChat ? "Cancel" : "+ New", action: { composingChat.toggle() }) {
            if extraChats.isEmpty && !composingChat {
                Text("Start a separate conversation with \(agent.name) for a new piece of work.")
                    .foregroundStyle(.secondary).padding(8)
            }
            ForEach(extraChats) { item in
                Button { store.showChat(item.id) } label: {
                    DetailRow(title: item.title, subtitle: item.lastPreview ?? "", icon: "bubble.left")
                }
                .accessibilityLabel(item.title)
                .contextMenu {
                    Button(item.pinPosition == nil ? "Pin conversation" : "Unpin conversation") {
                        Task { await store.changePin(item) }
                    }
                }
            }
            if composingChat {
                HStack(spacing: 8) {
                    TextField("New conversation", text: $newChat)
                    Button("Create") {
                        let trimmed = newChat.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !trimmed.isEmpty, !creatingChat else { return }
                        creatingChat = true
                        Task {
                            defer { creatingChat = false }
                            do {
                                let createdID = try await store.createChat(agentID: agent.id, title: trimmed)
                                newChat = ""
                                composingChat = false
                                store.showChat(createdID)
                            } catch { store.report(error) }
                        }
                    }
                    .buttonStyle(RoomControlStyle())
                    .disabled(creatingChat || newChat.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.padding(6)
            }
        }
    }
}
