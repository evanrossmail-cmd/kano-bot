import SwiftUI
import AVFoundation
import PhotosUI
import UniformTypeIdentifiers

struct ConversationView: View {
    @Environment(WorkspaceStore.self) var store
    let id: String
    var covered = false
    /// Shows the sidebar button at the start of the header on compact layouts, where the sidebar is a drawer.
    var sidebarButton = false
    private enum Sheet: String, Identifiable {
        case create, details, trace, call
        var id: String { rawValue }
    }

    private enum Confirmation: Identifiable {
        case stop(String), archive, delete
        var id: String {
            switch self {
            case .stop(let target): "stop-" + target
            case .archive: "archive"
            case .delete: "delete"
            }
        }
        var title: String {
            switch self {
            case .stop: "Stop work in this chat?"
            case .archive: "Archive this conversation?"
            case .delete: "Permanently delete this conversation?"
            }
        }
    }

    @State private var sheet: Sheet?
    @State private var confirmation: Confirmation?
    @State private var newID: String?
    @State private var renaming = false
    @State private var renameTitle = ""
    @State private var focusedSequence: Int?
    @State private var sent = 0
    @FocusState private var composing: Bool

    private var inspecting: Bool { store.workspaceOpen || store.page != nil || sheet != nil }

    private func activeLive(in workspace: Workspace, chat: Workspace.Chat) -> Activity? {
        let here = workspace.live.filter { $0.chatId == id && $0.ongoing }
        if chat.isGroup {
            return here.first
        }
        return here.first ?? workspace.live.first { $0.agentId == chat.agentId && $0.ongoing }
    }

    private func updateChat(_ fields: [String: Any], method: String = "PATCH", chat: Workspace.Chat) {
        Task {
            do {
                let _: Receipt = try await store.request("chats/" + chat.id, fields.isEmpty ? nil : fields, method: method)
                await store.sync()
                if method == "DELETE" || fields["archived"] as? Bool == true {
                    if let main = store.workspace?.chats[chat.agentId]?.first(where: { $0.kind == "main" && !$0.archived }) {
                        store.showChat(main.id)
                    } else if let fallback = store.workspace?.conversations().first {
                        store.showChat(fallback.id)
                    }
                }
            } catch {
                store.report(error)
            }
        }
    }

    var body: some View {
        if let workspace = store.workspace, let chat = workspace.chat(id), let agent = workspace.agent(chat.agentId) {
            let live = activeLive(in: workspace, chat: chat)
            let chatRunning = workspace.live.contains { $0.chatId == id && ["running", "queued", "waiting"].contains($0.state ?? "") }
            VStack(spacing: 0) {
                VStack(spacing: 0) { header(workspace, chat, agent, live) }
                    .interfaceMotion(live != nil, duration: 0.18)
                ConnectionStatus()
                TranscriptView(
                    id: id,
                    agent: agent,
                    chat: chat,
                    running: chatRunning,
                    sent: sent,
                    focusedSequence: $focusedSequence
                ) { text in
                    store.drafts[id, default: Draft()].text = text
                    composing = true
                }
                if chat.kind != "team" {
                    Composer(
                        id: id,
                        chat: chat,
                        agent: agent,
                        active: chatRunning,
                        covered: covered,
                        focus: $composing,
                        onSent: { focusedSequence = nil; sent += 1 },
                        onCall: { sheet = .call },
                        stop: { confirmation = .stop(id) }
                    )
                }
            }
            .background(Color.canvas.ignoresSafeArea())
            .task(id: id) {
                focusedSequence = nil
                await store.openChat(id)
            }
            .onChange(of: covered) { _, open in if open { composing = false } }
            .onDisappear { if store.chatID == id { store.closeChat() } }
            .sheet(item: $sheet, onDismiss: {
                if let newID { store.destination = newID; self.newID = nil }
            }) { active in
                Group {
                    switch active {
                    case .create:
                        NewChatView(agents: workspace.agents, initial: agent.id) { next in
                            newID = next
                            sheet = nil
                        }
                    case .details:
                        ChatDetails(chat: chat)
                    case .trace:
                        ChatDetails(chat: chat, initialShowTrace: true)
                    case .call:
                        VoiceCallPanel(chat: chat, agentName: agent.name) {
                            Portrait(agent: agent, size: 100)
                        }
                    }
                }.kanoStyle()
            }
            .alert("Rename conversation", isPresented: $renaming) {
                TextField("Title", text: $renameTitle)
                Button("Cancel", role: .cancel) {}
                Button("Save") {
                    let trimmed = renameTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !trimmed.isEmpty else { return }
                    updateChat(["title": trimmed], method: "PATCH", chat: chat)
                }
            }
            .confirmationDialog(
                confirmation?.title ?? "",
                isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
                titleVisibility: .visible,
                presenting: confirmation
            ) { item in
                switch item {
                case .stop(let target):
                    Button("Stop", role: .destructive) {
                        confirmation = nil
                        Task { await store.stop(target) }
                    }
                case .archive:
                    Button("Archive") {
                        confirmation = nil
                        updateChat(["archived": true], method: "PATCH", chat: chat)
                    }
                case .delete:
                    Button("Delete for good", role: .destructive) {
                        confirmation = nil
                        updateChat([:], method: "DELETE", chat: chat)
                    }
                }
                Button("Cancel", role: .cancel) { confirmation = nil }
            } message: { item in
                switch item {
                case .stop:
                    Text("This stops runs and automations for everyone in this conversation.")
                case .archive:
                    EmptyView()
                case .delete:
                    Text("This also deletes its Hermes session.")
                }
            }
        } else {
            Text("Conversation unavailable").frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder private func header(_ workspace: Workspace, _ chat: Workspace.Chat, _ agent: Workspace.Agent, _ live: Activity?) -> some View {
        let liveText: String? = {
            if let l = live {
                if l.state == "running" { return l.activity?.text ?? "Thinking" }
                if l.state == "waiting" { return l.activity?.text ?? "Waiting for your answer" }
                if l.state == "queued" { return workspace.pause.paused ? "Paused before starting" : "Queued" }
                if l.state == "paused" { return "Paused" }
            }
            if !chat.isGroup {
                if agent.status == "needs_model" { return "Choose a model to get started" }
                if agent.status == "error" { return "Needs attention" }
                if agent.status == "provisioning" { return "Getting ready" }
            }
            return nil
        }()
        let isWaiting = live?.state == "waiting" || (!chat.isGroup && (agent.status == "needs_model" || agent.status == "error"))
        let isActive = live?.state == "running" || live?.state == "queued" || live?.state == "waiting"

        HStack(spacing: 4) {
            if sidebarButton {
                SidebarButton { store.sidebarRequests += 1 }
            }
            Button { store.workspaceOpen.toggle() } label: {
                ChatHeading(title: chat.isGroup ? chat.title : agent.name, accent: agent.adaptiveAccent) {
                    ChatPortrait(chat: chat, agent: agent, size: 24, working: live?.state == "running" && !covered && !inspecting)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityLabel("Open " + agent.name + " workspace")
            Spacer(minLength: 0)
            Button { store.workspaceOpen.toggle() } label: {
                WorkspaceLabel(group: chat.isGroup, active: store.workspaceOpen, accent: agent.adaptiveAccent)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }.fixedSize()
            Menu {
                Button("New chat", systemImage: "plus") { sheet = .create }.disabled(store.offline)
                Button("Conversation settings", systemImage: "slider.horizontal.3") { sheet = .details }
                Button("Show runtime trace", systemImage: "waveform.path.ecg") { sheet = .trace }
                if !chat.isGroup {
                    Button("Agent settings", systemImage: "person.crop.circle") { store.page = PhonePage("agent-settings", chat: id) }
                    Button("Voice call", systemImage: "waveform") { sheet = .call }.disabled(store.offline)
                }
                PinAction(chat: chat, agent: agent)
                if chat.kind != "main" {
                    Divider()
                    Button("Rename conversation", systemImage: "pencil") {
                        renameTitle = chat.title
                        renaming = true
                    }.disabled(store.offline)
                    Button("Archive conversation", systemImage: "archivebox") {
                        confirmation = .archive
                    }.disabled(store.offline)
                    Button("Delete conversation…", systemImage: "trash", role: .destructive) {
                        confirmation = .delete
                    }.disabled(store.offline)
                }
                if isActive, let targetChatId = live?.chatId {
                    Divider()
                    Button("Stop work", systemImage: "stop.fill") {
                        confirmation = .stop(targetChatId)
                    }
                }
            } label: {
                Image(systemName: "ellipsis").frame(width: 26, height: 22).contentShape(Rectangle())
            }
            #if os(macOS)
            .menuStyle(.borderlessButton).menuIndicator(.hidden)
            #endif
            .frame(width: 40, height: 32)
            .background(Color.floating).border(Color.primary.opacity(0.22))
            .frame(width: 44, height: 44).contentShape(Rectangle())
            .accessibilityLabel("Chat options")
        }
        .padding(.leading, sidebarButton ? 2 : 14).padding(.trailing, 7).padding(.vertical, 1)
        if let liveText {
            HStack(spacing: 6) {
                Rectangle()
                    .fill(isWaiting ? Color.orange : (live?.state == "running" ? Color.green : Color.secondary))
                    .frame(width: 6, height: 6)
                Text(liveText)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(isWaiting ? Color.orange : .secondary)
                    .lineLimit(1)
                if isActive, let targetChatId = live?.chatId {
                    Button {
                        confirmation = .stop(targetChatId)
                    } label: {
                        Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).frame(width: 28, height: 28)
                    }.accessibilityLabel("Stop work")
                }
            }
            .padding(.leading, 9)
            .padding(.trailing, isActive ? 2 : 9)
            .padding(.vertical, isActive ? 0 : 4)
            .background(Color.floating)
            .border(isWaiting ? Color.orange.opacity(0.6) : Color.primary.opacity(0.22))
            .padding(.horizontal, 16).padding(.bottom, 7).frame(maxWidth: .infinity, alignment: .leading)
        }
        Rectangle().fill(agent.hasCustomAccent ? agent.adaptiveAccent.opacity(0.28) : Color.primary.opacity(0.14)).frame(height: 1)
    }
}

struct SidebarButton: View {
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Label("Agents and conversations", systemImage: "sidebar.left")
                .labelStyle(.iconOnly)
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }
    }
}

private struct EndPosition: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

struct TranscriptView: View {
    private static let columnMaxWidth: CGFloat = 820
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let id: String
    let agent: Workspace.Agent
    let chat: Workspace.Chat
    let running: Bool
    let sent: Int
    @Binding var focusedSequence: Int?
    let start: (String) -> Void
    @State private var atEnd = true
    @State private var memory = ChatMemory()
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var streamingSequence: Int? {
        guard running else { return nil }
        return store.rows.last(where: { $0.body.role == "assistant" && $0.body.streaming == true })?.seq
    }

    private var memoryReloadKey: String {
        let lastAssistant = store.rows.last(where: { $0.body.role == "assistant" && $0.body.streaming != true })?.seq ?? 0
        return "\(id):\(store.brainTick):\(lastAssistant)"
    }

    private var searchTaskKey: String? {
        guard store.chatID == id, !store.loading, store.searchChat == id, let seq = store.searchSequence else { return nil }
        return "\(id):\(seq)"
    }

    var body: some View {
        VStack(spacing: 0) {
            if memory.isPrivate || chat.isPrivate == true {
                PrivateChatNotice()
            }
            Group {
                if store.chatID != id || (store.loading && store.rows.isEmpty) {
                    ProgressView("Loading chat…")
                } else if let error = store.chatError {
                    VStack(spacing: 12) {
                        Text(error).multilineTextAlignment(.center)
                        Button("Retry") { Task { await store.openChat(id) } }.buttonStyle(TerminalButton())
                    }.padding()
                } else if store.rows.isEmpty {
                    GeometryReader { proxy in
                        ScrollView {
                            VStack(spacing: 12) {
                                Portrait(agent: agent, size: proxy.size.height < 360 ? 52 : 80)
                                Text(chat.kind == "main" ? "This is your Main chat with " + agent.name : chat.title)
                                    .font(.headline).multilineTextAlignment(.center)
                                Text(ConversationIntro.description(kind: chat.kind, name: agent.name))
                                    .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 400)
                                if !chat.isGroup && agent.status == "ready" {
                                    VStack { ChatStarters(questions: agent.starters, start: start) }
                                }
                            }.padding(.horizontal, 18).padding(.vertical, 12)
                                .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                        }.scrollDismissesKeyboard(.interactively)
                    }
                } else {
                    scroll
                }
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .background(scheme.canvas)
        .task(id: id) {
            memory = ChatMemory()
        }
        .task(id: memoryReloadKey) {
            if let loaded = await ChatMemory.load(id, model: store) {
                memory = loaded
            }
        }
    }

    private var scroll: some View {
        let watched = streamingSequence
        return GeometryReader { viewport in
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        if store.moreHistory {
                            Button(store.loadingHistory ? "Loading…" : "Show earlier messages") {
                                let anchor = store.rows.first?.id
                                Task {
                                    await store.loadEarlier()
                                    if let anchor, store.chatID == id,
                                       let entry = store.transcript.entries.first(where: {
                                           $0.id == anchor || $0.steps.contains { $0.id == anchor }
                                       }) {
                                        proxy.scrollTo(entry.id, anchor: .top)
                                    }
                                }
                            }.font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, minHeight: 44).disabled(store.loadingHistory)
                        }
                        ForEach(store.transcript.entries) { item in
                            TranscriptBlock(item: item, focus: focusedSequence) {
                                TranscriptBubble(
                                    watchesStream: item.first.seq == watched,
                                    line: item.first,
                                    chat: chat,
                                    showModel: item.showModel,
                                    sources: memory.sources[item.id] ?? []
                                )
                            }
                        }
                    }
                    .frame(maxWidth: Self.columnMaxWidth, alignment: .leading)
                    .padding(.horizontal, 16).padding(.top, 12)
                    .frame(maxWidth: .infinity, alignment: .center)
                    Color.clear.frame(height: 12).id("end")
                        .background(GeometryReader { end in
                            Color.clear.preference(key: EndPosition.self, value: end.frame(in: .named("transcript")).maxY)
                        })
                }
                .coordinateSpace(name: "transcript")
                .defaultScrollAnchor(.bottom)
                .scrollDismissesKeyboard(.interactively)
                .onPreferenceChange(EndPosition.self) { end in atEnd = end <= viewport.size.height + 72 }
                // The bottom anchor follows size changes (keyboard, wrapping and
                // streaming). Only request a new position for an actual new row.
                .onChange(of: store.rows.last?.seq) { _, _ in
                    if atEnd && store.searchChat != id { proxy.scrollTo("end", anchor: .bottom) }
                }
                // Sending from further up returns to the end, so the new message is in view.
                .onChange(of: sent) { _, _ in proxy.scrollTo("end", anchor: .bottom) }
                .task(id: searchTaskKey) {
                    guard store.chatID == id, !store.loading, store.searchChat == id, let seq = store.searchSequence else { return }
                    await store.ensureSequenceLoaded(seq, in: id)
                    guard !Task.isCancelled, store.chatID == id else { return }
                    if let found = store.transcript.entries.first(where: { $0.id == seq || $0.steps.contains(where: { $0.seq == seq }) }) {
                        focusedSequence = seq
                        proxy.scrollTo(found.id, anchor: .center)
                    }
                    store.searchChat = nil
                    store.searchSequence = nil
                }
                .overlay(alignment: .bottomTrailing) {
                    if !atEnd {
                        GlyphButton("Latest message", "arrow.down") {
                            withAnimation(reduceMotion ? nil : .smooth(duration: 0.24)) {
                                proxy.scrollTo("end", anchor: .bottom)
                            }
                        }
                        .background(scheme.surface).border(scheme.rule).padding(10)
                        .transition(.opacity)
                    }
                }
            }
        }
    }
}

struct Composer: View {
    private static let columnMaxWidth: CGFloat = 820
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let id: String
    let chat: Workspace.Chat
    let agent: Workspace.Agent
    let active, covered: Bool
    @Environment(\.scenePhase) private var phase
    let focus: FocusState<Bool>.Binding
    let onSent: () -> Void
    let onCall: () -> Void
    let stop: () -> Void
    @State private var adding = false
    @State private var choosing = false
    @State private var pickingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var recorder: AVAudioRecorder?
    @State private var recordingTask: Task<Void, Never>?
    @State private var transcribing = false
    @State private var opening: MicrophoneOpening?
    @State private var loudest: Float = -160
    @State private var choiceFrames: [DictationChoice: CGRect] = [:]
    @State private var hotChoice: DictationChoice?
    @GestureState private var holdingMic = false
    @State private var slashCommands: [SlashCommandDTO] = SlashCatalog.fallback
    @State private var slashSelectedIndex = 0
    @State private var slashDismissed = false
    @State private var btwOpen = false
    @State private var btwInitialQuestion = ""
    @State private var btwRequestId = 0

    private var group: Bool { chat.isGroup }
    private var busy: Bool { store.busyChats.contains(id) }
    private var draft: Draft { store.drafts[id] ?? Draft() }

    private var filteredSlashCommands: [SlashCommandDTO] {
        guard !slashDismissed else { return [] }
        return SlashCatalog.filter(slashCommands, draft: draft.text)
    }

    private func selectSlashCommand(_ cmd: SlashCommandDTO) {
        if cmd.name == "btw" {
            store.drafts[id, default: Draft()].text = ""
            btwInitialQuestion = ""
            btwOpen = true
            slashDismissed = false
            return
        }
        if cmd.name == "clear" || cmd.name == "summarize" || cmd.name == "auto" {
            store.drafts[id, default: Draft()].text = "/" + cmd.name
            slashDismissed = true
            Task { await sendDraft() }
            return
        }
        store.drafts[id, default: Draft()].text = "/" + cmd.name + " "
        slashDismissed = false
        focus.wrappedValue = true
    }

    private func sendDraft() async {
        let current = draft
        let trimmed = current.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !current.isEmpty else { return }
        if current.attachments.isEmpty && (trimmed == "/btw" || trimmed.lowercased().hasPrefix("/btw ")) {
            let q = trimmed.count > 4 ? String(trimmed.dropFirst(4)).trimmingCharacters(in: .whitespacesAndNewlines) : ""
            store.drafts[id, default: Draft()].text = ""
            slashDismissed = false
            btwInitialQuestion = q
            if !q.isEmpty { btwRequestId += 1 }
            btwOpen = true
            return
        }
        slashDismissed = false
        onSent()
        await store.send(to: id)
    }

    @ViewBuilder private var mentions: some View {
        if group, let workspace = store.workspace {
            let ids = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap { $0 })
            let names = workspace.agents.filter { ids.contains($0.id) }.map(\.name) + (chat.kind == "group" ? ["all"] : [])
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(names, id: \.self) { name in
                        Button("@" + name) {
                            let cur = draft.text
                            let sep = cur.isEmpty || cur.hasSuffix(" ") ? "" : " "
                            store.drafts[id, default: Draft()].text = cur + sep + "@" + name + " "
                            focus.wrappedValue = true
                        }
                        .font(.system(size: 12, design: .monospaced))
                        .padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Color.floating)
                        .border(Color.primary.opacity(0.22))
                    }
                }
            }
            .frame(maxWidth: Self.columnMaxWidth, alignment: .leading)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, alignment: .center)
        }
    }

    var body: some View {
        VStack(spacing: 4) {
            mentions
            VStack(spacing: 4) {
                if btwOpen {
                    BtwPopoutView(
                        chat: chat,
                        agentName: agent.name,
                        initialQuestion: btwInitialQuestion,
                        requestId: btwRequestId
                    ) {
                        btwOpen = false
                        btwInitialQuestion = ""
                        focus.wrappedValue = true
                    }
                }
                if !filteredSlashCommands.isEmpty {
                    SlashPaletteView(
                        commands: filteredSlashCommands,
                        selectedIndex: min(slashSelectedIndex, max(0, filteredSlashCommands.count - 1)),
                        onSelect: selectSlashCommand,
                        onClose: { slashDismissed = true }
                    )
                }
                AutomationBarView(chatId: id)
                PromptQueueTray(
                    chatId: id,
                    items: store.queue,
                    busy: active,
                    onRunOne: { item in Task { await store.runQueuedPrompt(item, in: id) } },
                    onEdit: { item in
                        Task {
                            await store.editQueuedPrompt(item, in: id)
                            focus.wrappedValue = true
                        }
                    },
                    onRemove: { item in Task { await store.removeQueuedPrompt(item, in: id) } },
                    onRunAll: { Task { await store.runAllQueuedPrompts(in: id) } },
                    onClearAll: { Task { await store.clearQueuedPrompts(in: id) } }
                )
            }
            .frame(maxWidth: Self.columnMaxWidth + 32)
            .frame(maxWidth: .infinity, alignment: .center)

            VStack(spacing: 4) {
                if !draft.attachments.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(draft.attachments) { file in
                                DraftAttachmentChip(file: file, disabled: busy) {
                                    store.drafts[id]?.attachments.removeAll { $0.id == file.id }
                                }
                            }
                        }.padding(.vertical, 2)
                    }
                }
                HStack(alignment: .bottom, spacing: 8) {
                    Button { adding = true } label: {
                        Image(systemName: "plus").frame(width: 32, height: 32)
                            .background(Color.canvas.opacity(0.7)).contentShape(Rectangle().inset(by: -6))
                    }
                    .accessibilityLabel("Add attachment")
                    .confirmationDialog("Add attachment", isPresented: $adding) {
                        Button("Attach a file") { choosing = true }
                        Button("Attach a photo") { pickingPhoto = true }
                        Button("Cancel", role: .cancel) {}
                    }
                    .disabled(busy || draft.attachments.count >= 8 || store.offline)
                    HStack(alignment: .top, spacing: 8) {
                        Text(">").fontWeight(.bold).foregroundStyle(agent.adaptiveAccent).accessibilityHidden(true)
                        TextField(group ? "Message the group" : "Message " + agent.name, text: Binding(
                            get: { draft.text }, set: { store.drafts[id, default: Draft()].text = $0 }
                        ), axis: .vertical)
                            .focused(focus).lineLimit(1...6).accessibilityLabel("Message").accessibilityIdentifier("composer")
                    }.font(.system(size: 14, design: .monospaced))
                        .padding(.vertical, 4).frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                    Image(systemName: "mic")
                        .frame(width: 32, height: 32)
                        .background(Color.primary.opacity(holdingMic ? 0.15 : 0))
                        .contentShape(Rectangle().inset(by: -5))
                        .opacity(canDictate || dictating ? 1 : 0.4)
                        .gesture(micGesture)
                        .accessibilityElement().accessibilityAddTraits(.isButton)
                        .accessibilityLabel("Dictate a message")
                        .accessibilityAction { startDictation() }
                    if busy || (recordingTask != nil && !dictating) {
                        ProgressView().controlSize(.small).frame(width: 32, height: 32)
                    } else if active && draft.isEmpty {
                        Button(action: stop) {
                            Image(systemName: "stop.fill").frame(width: 32, height: 32).contentShape(Rectangle())
                        }.accessibilityLabel("Stop work in this chat")
                    } else if draft.isEmpty && !group {
                        Button(action: onCall) {
                            Image(systemName: "waveform").frame(width: 32, height: 32)
                                .foregroundStyle(.white).background(agent.actionColor)
                        }.accessibilityLabel("Call " + agent.name).disabled(store.offline)
                    } else {
                        if !draft.isEmpty {
                            Button { Task { await store.send(to: id, enqueue: true) } } label: {
                                Image(systemName: "text.badge.plus").frame(width: 32, height: 32)
                                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.55), style: StrokeStyle(dash: [2, 2])))
                            }.accessibilityLabel("Add to prompt queue").disabled(store.offline)
                        }
                        Button { Task { await sendDraft() } } label: {
                            Image(systemName: "arrow.up").fontWeight(.bold)
                                .frame(width: 32, height: 32).foregroundStyle(.white)
                                .background(agent.actionColor).contentShape(Rectangle())
                        }.accessibilityLabel("Send message").disabled(draft.isEmpty || store.offline)
                    }
                }
                .dictationWave(active: dictating, transcribing: transcribing, sample: sampleRecording)
                if !group {
                    IOSComposerQuickPills(agent: agent, chat: chat)
                }
            }
            .kanoComposer(accent: agent.adaptiveAccent, composing: focus.wrappedValue, maxWidth: Self.columnMaxWidth)
            .dictationActions(recording: opening != nil || recorder != nil, ready: recorder != nil, hot: hotChoice, maxWidth: Self.columnMaxWidth, choose: finishDictation)
        }
        .onPreferenceChange(DictationFrames.self) { frames in Task { @MainActor in choiceFrames = frames } }
        .onChange(of: holdingMic) { _, down in if down { startDictation() } else { hotChoice = nil } }
        .sensoryFeedback(.impact, trigger: recorder != nil)
        .sensoryFeedback(trigger: hotChoice) { _, now in now == nil ? nil : .selection }
        .onChange(of: draft.text) { _, text in
            if slashDismissed && !text.trimmingCharacters(in: .whitespaces).hasPrefix("/") { slashDismissed = false }
            slashSelectedIndex = 0
        }
        .task(id: id) {
            struct SlashResp: Decodable { let commands: [SlashCommandDTO] }
            if let resp: SlashResp = try? await store.request("slash/commands"), !resp.commands.isEmpty {
                slashCommands = resp.commands
            }
        }
        .onDisappear { cancelDictation() }
        .onChange(of: covered) { _, hidden in if hidden { cancelDictation() } }
        .onChange(of: phase) { _, state in if state == .background { cancelDictation() } }
        .onChange(of: store.page?.id) { _, page in if page != nil { cancelDictation() } }
        .photosPicker(isPresented: $pickingPhoto, selection: $photo, matching: .images)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task { await store.attachPhoto(to: id) { try await item.loadTransferable(type: Data.self) } }
        }
        .fileImporter(isPresented: $choosing, allowedContentTypes: [.data]) { result in
            switch result {
            case .success(let file): Task { await store.attach(file, to: id) }
            case .failure(let error): store.report(error)
            }
        }
    }

    private var dictating: Bool { opening != nil || recorder != nil || transcribing }
    private var canDictate: Bool { !busy && recordingTask == nil && recorder == nil && !store.offline }

    /// Tap the microphone to record hands-free, or hold it and slide onto a choice. Letting go anywhere
    /// else keeps recording, so nothing is sent or lost by accident.
    private var micGesture: some Gesture {
        DragGesture(minimumDistance: 0, coordinateSpace: .global)
            .updating($holdingMic) { _, down, _ in down = true }
            .onChanged { hotChoice = choice(at: $0.location) }
            .onEnded { if let picked = choice(at: $0.location) { finishDictation(picked) } }
    }

    private func choice(at point: CGPoint) -> DictationChoice? {
        guard opening != nil || recorder != nil else { return nil }
        return choiceFrames.first { $0.value.insetBy(dx: -4, dy: -4).contains(point) }?.key
    }

    private func sampleRecording() -> (level: Float, seconds: Double) {
        guard let recorder else { return (0, 0) }
        recorder.updateMeters()
        loudest = max(loudest, recorder.peakPower(forChannel: 0))
        return (DictationText.level(decibels: recorder.averagePower(forChannel: 0)), recorder.currentTime)
    }

    /// Stops a recording. Words already being worked out still reach this chat, even if you leave it.
    private func cancelDictation() {
        hotChoice = nil
        guard !transcribing else { return }
        recordingTask?.cancel()
        recordingTask = nil
        opening?.cancel()
        opening = nil
        guard let current = recorder else { return }
        recorder = nil
        current.stop()
        current.deleteRecording()
        MicrophoneOpening.release()
    }

    private func startDictation() {
        guard canDictate else { return }
        recordingTask = Task { @MainActor in
            defer { if !Task.isCancelled { recordingTask = nil } }
            do {
                guard await AVCaptureDevice.requestAccess(for: .audio) else {
                    throw ServerError(status: 0, message: "Allow microphone access for Kanto in Settings.")
                }
                try Task.checkCancellation()
                let mic = MicrophoneOpening()
                opening = mic
                let recording = try await mic.open()
                guard !Task.isCancelled else { recording.stop(); recording.deleteRecording(); MicrophoneOpening.release(); return }
                loudest = -160
                recorder = recording
                opening = nil
            } catch {
                guard !Task.isCancelled else { return }
                opening = nil
                store.report(error)
            }
        }
    }

    private func finishDictation(_ choice: DictationChoice) {
        guard choice != .cancel, let api = store.api else { cancelDictation(); return }
        guard let current = recorder, !transcribing else { return }
        let seconds = sampleRecording().seconds
        transcribing = true
        recorder = nil
        current.stop()
        MicrophoneOpening.release()
        recordingTask = Task { @MainActor in
            defer { transcribing = false; recordingTask = nil; current.deleteRecording() }
            do {
                // Speech models invent words for silence, and Send would post them, so quiet clips stop here.
                let heard = seconds >= 0.3 && loudest > -45
                let words = heard ? try await api.transcribe(current.url).trimmingCharacters(in: .whitespacesAndNewlines) : ""
                guard store.api === api else { return }
                guard !words.isEmpty else { store.message = DictationText.unheard; return }
                store.drafts[id, default: Draft()].text = DictationText.joined(draft.text, words)
                if choice == .send { Task { await sendDraft() } }
                else if store.chatID == id, store.page == nil { focus.wrappedValue = true }
            } catch { store.report(error) }
        }
    }
}

/// Opens the microphone away from the main thread: a Bluetooth headset can take a second or more to answer.
/// Opening and releasing share one queue, so a cancelled recording cannot switch off the one after it.
private final class MicrophoneOpening: @unchecked Sendable {
    private static let queue = DispatchQueue(label: "kano.microphone", qos: .userInitiated)
    private let lock = NSLock()
    private var stopped = false
    private var cancelled: Bool { lock.lock(); defer { lock.unlock() }; return stopped }
    func cancel() { lock.lock(); stopped = true; lock.unlock() }

    private static func deactivate() {
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }
    static func release() { queue.async { deactivate() } }

    func open() async throws -> AVAudioRecorder {
        try await withCheckedThrowingContinuation { done in
            Self.queue.async {
                do { done.resume(returning: try self.record()) }
                catch { Self.deactivate(); done.resume(throwing: error) }
            }
        }
    }
    private func record() throws -> AVAudioRecorder {
        guard !cancelled else { throw CancellationError() }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .default)
        try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true)
        #endif
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        let recorder = try AVAudioRecorder(url: file, settings: [
            AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1
        ])
        recorder.isMeteringEnabled = true
        guard recorder.record() else { recorder.deleteRecording(); throw CocoaError(.fileWriteUnknown) }
        guard !cancelled else { recorder.stop(); recorder.deleteRecording(); throw CancellationError() }
        return recorder
    }
}

private struct IOSComposerQuickPills: View {
    @Environment(WorkspaceStore.self) private var store
    let agent: Workspace.Agent
    let chat: Workspace.Chat
    @State private var autonomyMode = "ask"
    @State private var busy = false

    private struct AutonomySnapshot: Decodable {
        struct Profile: Decodable { let mode: String? }
        let effective: [String: Profile]?
    }

    private var auto: Bool { chatUsesAuto(agentAuto: agent.autoModel, override: chat.modelOverride) }
    private var activeProvider: String {
        let override = chat.modelOverride?.string("provider") ?? ""
        return auto ? "auto" : override.isEmpty ? agent.provider : override
    }
    private var activeModel: String {
        if auto { return "Auto" }
        let ov = chat.modelOverride?.string("model") ?? ""
        if !ov.isEmpty { return ov }
        return agent.model.isEmpty ? "Select model" : agent.model
    }
    private var activeEffort: String {
        let ov = chat.modelOverride?.string("effort") ?? ""
        return ov.isEmpty ? (auto ? "" : agent.effort) : ov
    }

    private var autonomyLabel: String {
        switch autonomyMode {
        case "full_auto": return "Full Auto"
        case "workspace_auto": return "Auto"
        default: return "Ask"
        }
    }

    private func cycleAutonomy() async {
        guard !busy, let api = store.api else { return }
        let order = ["ask", "workspace_auto", "full_auto"]
        let idx = order.firstIndex(of: autonomyMode) ?? 0
        let next = order[(idx + 1) % order.count]
        let prev = autonomyMode
        autonomyMode = next
        busy = true
        defer { busy = false }
        do {
            try await api.post(["autonomy", agent.id], ["mode": .string(next)], method: "PUT")
        } catch {
            autonomyMode = prev
            store.report(error)
        }
    }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                Button {
                    store.page = PhonePage("agent-settings", chat: chat.id, tab: "model")
                } label: {
                    HStack(spacing: 4) {
                        ServiceMark(id: activeProvider, kind: .provider, size: 14)
                        Text(activeModel).lineLimit(1)
                        if !activeEffort.isEmpty {
                            Text("· \(activeEffort)").foregroundStyle(.secondary)
                        }
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .disabled(store.offline)

                Button { Task { await cycleAutonomy() } } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "shield").font(.system(size: 10))
                        Text(autonomyLabel)
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .disabled(busy || store.offline)

                Button {
                    store.page = PhonePage("settings", tab: "browser")
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "globe").font(.system(size: 10))
                        Text("Browser Sign-In")
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.14), lineWidth: 1))
                }
                .buttonStyle(.plain)
                .disabled(store.offline)
            }
            .padding(.top, 2)
        }
        .scrollIndicators(.hidden)
        .task(id: agent.id) {
            guard let api = store.api else { return }
            if let snap: AutonomySnapshot = try? await api.get("autonomy") {
                autonomyMode = snap.effective?[agent.id]?.mode ?? "ask"
            }
        }
    }
}
