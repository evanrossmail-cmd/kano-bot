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
    @State private var confirmingStop = false
    private var inspecting: Bool { store.workspaceOpen || store.page != nil }
    @State private var creating = false
    @State private var newID: String?
    @FocusState private var composing: Bool

    var body: some View {
        if let workspace = store.workspace, let chat = workspace.chat(id), let agent = workspace.agent(chat.agentId) {
            let live = workspace.live.first { $0.chatId == id && $0.ongoing }
            VStack(spacing: 0) {
                VStack(spacing: 0) { header(chat, agent, live) }
                    .interfaceMotion(live != nil, duration: 0.18)
                ConnectionStatus()
                TranscriptView(id: id, agent: agent, chat: chat) { text in
                    store.drafts[id, default: Draft()].text = text
                    composing = true
                }
                if chat.kind != "team" {
                    Composer(id: id, agent: agent, group: chat.isGroup, active: live != nil, covered: covered, focus: $composing) {
                        confirmingStop = true
                    }
                }
            }
            .background(Color.canvas.ignoresSafeArea())
            .task(id: id) { await store.openChat(id) }
            .onChange(of: covered) { _, open in if open { composing = false } }
            .onDisappear { if store.chatID == id { store.closeChat() } }
            .sheet(isPresented: $creating, onDismiss: {
                if let newID { store.destination = newID; self.newID = nil }
            }) {
                NewChatView(agents: workspace.agents, initial: agent.id) { next in
                    newID = next
                    creating = false
                }.kanoStyle()
            }
            .alert("Stop work in this chat?", isPresented: $confirmingStop) {
                Button("Stop", role: .destructive) { Task { await store.stop(id) } }
                Button("Cancel", role: .cancel) {}
            } message: { Text("This stops runs and automations for everyone in this conversation.") }
        } else {
            Text("Conversation unavailable").frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }

    @ViewBuilder private func header(_ chat: Workspace.Chat, _ agent: Workspace.Agent, _ live: Activity?) -> some View {
        HStack(spacing: 4) {
            if sidebarButton {
                SidebarButton { store.sidebarRequests += 1 }
            }
            Button { store.workspaceOpen.toggle() } label: {
                ChatHeading(title: chat.isGroup ? chat.title : agent.name, accent: agent.adaptiveAccent) {
                    ChatPortrait(chat: chat, agent: agent, size: 24, working: live?.state == "running" && !covered && !inspecting && !creating)
                }.frame(minHeight: 44).contentShape(Rectangle())
            }.accessibilityLabel("Open " + agent.name + " workspace")
            Spacer(minLength: 0)
            Button { store.workspaceOpen.toggle() } label: {
                WorkspaceLabel(group: chat.isGroup, active: store.workspaceOpen, accent: agent.adaptiveAccent)
                    .frame(minHeight: 44).contentShape(Rectangle())
            }.fixedSize()
            Menu {
                Button("New chat", systemImage: "plus") { creating = true }.disabled(store.offline)
                Button("Chat settings", systemImage: "slider.horizontal.3") { store.page = PhonePage("chat-options", chat: id) }
                if !chat.isGroup {
                    Button("Agent settings", systemImage: "person.crop.circle") { store.page = PhonePage("agent-settings", chat: id) }
                }
                Button("Show runtime trace", systemImage: "waveform.path.ecg") { store.page = PhonePage("trace", chat: id) }
                Button("Chat tools and voice", systemImage: "waveform") { store.page = PhonePage("conversation", chat: id) }
                PinAction(chat: chat, agent: agent)
                if live != nil {
                    Button("Stop work", systemImage: "stop.fill") { confirmingStop = true }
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
        if let live {
            HStack(spacing: 6) {
                Rectangle().fill(live.state == "waiting" ? Color.orange : Color.green).frame(width: 6, height: 6)
                Text(live.label).font(.system(size: 11.5, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1)
                Button { confirmingStop = true } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .semibold)).frame(width: 28, height: 28)
                }.accessibilityLabel("Stop work")
            }.padding(.leading, 9).background(Color.floating).border(Color.primary.opacity(0.22))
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
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let id: String
    let agent: Workspace.Agent
    let chat: Workspace.Chat
    let start: (String) -> Void
    @State private var atEnd = true
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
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
                                VStack { ChatStarters(start: start) }
                            }
                        }.padding(.horizontal, 18).padding(.vertical, 12)
                            .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                    }.scrollDismissesKeyboard(.interactively)
                }
            } else {
                scroll
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(scheme.canvas)
    }

    private var scroll: some View {
        GeometryReader { viewport in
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
                            TranscriptBlock(item: item, focus: nil) {
                                TranscriptRow(row: item.first, agent: agent, chatID: id)
                            }
                        }
                    }.padding(.horizontal, 16).padding(.top, 12)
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
                    if atEnd { proxy.scrollTo("end", anchor: .bottom) }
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

struct TranscriptRow: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let row: Row
    let agent: Workspace.Agent?
    let chatID: String
    private var mine: Bool { row.body.role == "user" && row.body.from?.kind != "agent" }
    private var accent: Color? {
        let sender = row.body.from?.kind == "agent" ? store.workspace?.agent(row.body.from?.id) ?? agent : agent
        return sender?.hasCustomAccent == true ? sender?.adaptiveAccent : nil
    }

    @ViewBuilder var body: some View {
        if row.body.card == "approval", let approval = store.workspace?.pendingApprovals.first(where: {
            $0.id == row.body.approvalId && $0.chatId == chatID
        }) {
            ApprovalCard(item: approval, choices: row.body.choices ?? ["once", "deny"])
        } else if row.body.card == "question" {
            QuestionCard(row: row, chatID: chatID)
        } else if row.kind == "message" {
            message.contextMenu {
                Button("Open message tools") { store.page = PhonePage("conversation", chat: chatID, sequence: row.seq) }
            }
        } else if row.kind == "card" {
            VStack(alignment: .leading, spacing: 6) {
                SectionLabel((row.body.card ?? "Update").replacingOccurrences(of: "_", with: " "))
                if let title = row.body.title ?? row.body.location { Text(title).font(.headline) }
                if let summary = row.body.detail ?? row.body.summary ?? row.body.excerpt ?? row.body.message ?? row.body.reason {
                    Text(summary).font(.callout).textSelection(.enabled)
                }
                if let status = row.body.status { Text(status.capitalized).font(.caption).foregroundStyle(.secondary) }
                Button("Open details") { store.page = PhonePage("conversation", chat: chatID, sequence: row.seq) }
                    .buttonStyle(TerminalButton())
            }.frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 11).padding(.horizontal, 15)
                .background(TranscriptSurface(ownerMessage: false, message: false, accentColor: accent))
        } else if let text = row.body.text {
            Text(text).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
        }
    }

    private var message: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let sender = row.body.from {
                Text(sender.name).font(.system(size: 11, weight: .bold))
                    .foregroundStyle(sender.kind == "agent" ? accent ?? Color.primary : Color.primary)
            }
            let text = row.body.text ?? ""
            if !text.isEmpty || row.body.streaming == true {
                MessageText(text: text, streaming: row.body.streaming == true, mine: mine)
                    .equatable()
                    .font(.system(size: mine ? 15 : 14, weight: mine ? .light : .regular))
                    .lineSpacing(4).textSelection(.enabled)
            }
            ForEach(row.body.attachments ?? []) { file in DownloadButton(file: file) }
            if let reactions = row.body.reactions, !reactions.isEmpty {
                Text(reactions.map(\.emoji).joined(separator: " ")).font(.caption)
            }
        }
        .padding(.vertical, 11).padding(.horizontal, 15)
        .foregroundStyle(Color.primary)
        .background(TranscriptSurface(ownerMessage: mine, message: true, accentColor: accent))
        .tint(accent ?? Color.primary)
        .frame(maxWidth: 680, alignment: mine ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .environment(\.openURL, OpenURLAction { url in
            ["http", "https"].contains(url.scheme?.lowercased()) ? .systemAction : .discarded
        })
    }
}

// Parsing a completed reply should not repeat on each token of the next reply.
private struct MessageText: View, Equatable {
    let text: String
    let streaming, mine: Bool

    var body: some View {
        if streaming {
            Text(verbatim: text + " ▍")
        } else if !mine, let styled = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
            Text(styled)
        } else {
            Text(verbatim: text)
        }
    }
}

struct Composer: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let id: String
    let agent: Workspace.Agent
    let group, active, covered: Bool
    @Environment(\.scenePhase) private var phase
    let focus: FocusState<Bool>.Binding
    let stop: () -> Void
    @State private var adding = false
    @State private var choosing = false
    @State private var pickingPhoto = false
    @State private var photo: PhotosPickerItem?
    @State private var recorder: AVAudioRecorder?
    @State private var recordingTask: Task<Void, Never>?
    private var busy: Bool { store.busyChats.contains(id) }
    private var draft: Draft { store.drafts[id] ?? Draft() }

    var body: some View {
        VStack(spacing: 4) {
            if let first = store.queue.first {
                Button {
                    store.page = PhonePage("conversation", chat: id)
                } label: {
                    HStack {
                        Label("\(store.queue.count) queued", systemImage: "text.badge.plus")
                        Text(first.text).foregroundStyle(.secondary).lineLimit(1)
                        Spacer()
                        Image(systemName: "chevron.right")
                    }.font(.caption).frame(minHeight: 36).contentShape(Rectangle())
                }.accessibilityLabel("Manage prompt queue")
                Divider()
            }
            if !draft.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(draft.attachments) { file in
                            HStack(spacing: 0) {
                                Text(file.name).font(.caption).lineLimit(1).truncationMode(.middle)
                                    .frame(maxWidth: 180)
                                GlyphButton("Remove \(file.name)", "xmark") {
                                    store.drafts[id]?.attachments.removeAll { $0.id == file.id }
                                }.disabled(busy)
                            }
                        }
                    }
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
                Button { toggleDictation() } label: {
                    Image(systemName: recorder == nil ? "mic" : "stop.circle.fill")
                        .frame(width: 32, height: 32).contentShape(Rectangle().inset(by: -5))
                }.accessibilityLabel(recorder == nil ? "Dictate a message" : "Finish dictation")
                    .disabled(busy || recordingTask != nil || (recorder == nil && store.offline))
                if busy || recordingTask != nil {
                    ProgressView().controlSize(.small).frame(width: 32, height: 32)
                } else if recorder != nil {
                    Button { cancelDictation() } label: {
                        Image(systemName: "xmark").frame(width: 32, height: 32)
                    }.accessibilityLabel("Cancel dictation")
                } else if active && draft.isEmpty {
                    Button(action: stop) {
                        Image(systemName: "stop.fill").frame(width: 32, height: 32).contentShape(Rectangle())
                    }.accessibilityLabel("Stop work in this chat")
                } else if draft.isEmpty && !group {
                    Button { store.page = PhonePage("call", chat: id) } label: {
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
                    Button { Task { await store.send(to: id) } } label: {
                        Image(systemName: "arrow.up").fontWeight(.bold)
                            .frame(width: 32, height: 32).foregroundStyle(.white)
                            .background(agent.actionColor).contentShape(Rectangle())
                    }.accessibilityLabel("Send message").disabled(draft.isEmpty || store.offline)
                }
            }
            if !group {
                IOSComposerQuickPills(agent: agent)
            }
        }
        .onDisappear { cancelDictation() }
        .onChange(of: covered) { _, hidden in if hidden { cancelDictation() } }
        .onChange(of: phase) { _, state in if state == .background { cancelDictation() } }
        .onChange(of: store.page?.id) { _, page in if page != nil { cancelDictation() } }
        .kanoComposer(accent: agent.adaptiveAccent, composing: focus.wrappedValue)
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

    private func cancelDictation() {
        recordingTask?.cancel()
        recordingTask = nil
        guard recorder != nil else { return }
        recorder?.stop()
        recorder?.deleteRecording()
        recorder = nil
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }

    private func toggleDictation() {
        guard let api = store.api else { return }
        recordingTask = Task { @MainActor in
            defer { recordingTask = nil }
            do {
                if let current = recorder {
                    current.stop()
                    recorder = nil
                    #if os(iOS)
                    try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                    #endif
                    defer { current.deleteRecording() }
                    let words = try await api.transcribe(current.url)
                    guard !Task.isCancelled, store.api === api, !words.isEmpty else { return }
                    let suffix = (draft.text.isEmpty ? "" : " ") + words
                    store.drafts[id, default: Draft()].text += suffix
                    focus.wrappedValue = true
                    return
                }
                guard await AVCaptureDevice.requestAccess(for: .audio) else {
                    throw ServerError(status: 0, message: "Allow microphone access for Kano in Settings.")
                }
                try Task.checkCancellation()
                #if os(iOS)
                try AVAudioSession.sharedInstance().setCategory(.record, mode: .default)
                try AVAudioSession.sharedInstance().setActive(true)
                #endif
                let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
                let recording = try AVAudioRecorder(url: file, settings: [
                    AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1
                ])
                guard recording.record() else { recording.deleteRecording(); throw CocoaError(.fileWriteUnknown) }
                recorder = recording
            } catch {
                #if os(iOS)
                try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
                #endif
                store.report(error)
            }
        }
    }
}

private struct IOSComposerQuickPills: View {
    @Environment(WorkspaceStore.self) private var store
    let agent: Workspace.Agent
    @State private var autonomyMode = "ask"
    @State private var busy = false

    private struct AutonomySnapshot: Decodable {
        struct Profile: Decodable { let mode: String? }
        let effective: [String: Profile]?
    }

    private var modelLabel: String {
        let m = (agent.model ?? "").isEmpty ? "Model" : (agent.model ?? "Model")
        let e = (agent.effort ?? "").isEmpty ? "" : " · \(agent.effort!)"
        return m + e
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
            try await api.post(["autonomy", "agents", agent.id], ["mode": .string(next)], method: "PUT")
        } catch {
            autonomyMode = prev
            store.report(error)
        }
    }

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 6) {
                Button {
                    store.workspaceOpen = true
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "cpu").font(.system(size: 10))
                        Text(modelLabel).lineLimit(1)
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 7).padding(.vertical, 3)
                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.18), lineWidth: 1))
                }
                .buttonStyle(.plain)

                Button { Task { await cycleAutonomy() } } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "shield").font(.system(size: 10))
                        Text(autonomyLabel)
                    }
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(.secondary)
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
                    .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.16), lineWidth: 1))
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
