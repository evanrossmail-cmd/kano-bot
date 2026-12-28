import SwiftUI

@main
struct KantoApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(KantoAppDelegate.self) private var appDelegate
    #endif

    var body: some Scene {
        WindowGroup {
            RootView()
                #if os(macOS)
                .frame(minWidth: 320, minHeight: 520)
                #endif
        }
        #if os(macOS)
        .defaultSize(width: 390, height: 774)
        .windowResizability(.contentMinSize)
        #endif
    }
}

struct RootView: View {
    @State private var store = WorkspaceStore()
    @Environment(\.scenePhase) private var phase
    @Environment(\.dynamicTypeSize) private var textSize
    @AppStorage("workspaceAddress") private var address = ""
    @AppStorage("rememberSession") private var remember = true
    @State private var restoring = true
    /// Counts the times the app starts listening for live events; 0 until it is first opened.
    @State private var listening = 0
    #if os(iOS)
    @State private var grace = BackgroundGrace()
    #endif

    var body: some View {
        Group {
            if let workspace = store.workspace {
                PhoneWorkspace(workspace: workspace)
            } else if restoring {
                ProgressView("Opening Kanto…")
            } else {
                ConnectView(address: $address, remember: $remember)
            }
        }
        .kanoStyle()
        // Fonts with a set size are worked out when a view is drawn, so a new text size draws everything again.
        .id(textSize)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .preferredColorScheme(store.workspace?.ui?.theme == "dark" ? .dark : store.workspace?.ui?.theme == "light" ? .light : nil)
        .environment(store)
        .task { await Avatar3DView.preparePortraits() }
        .task {
            defer { restoring = false }
            if restoring && remember && !address.isEmpty {
                do { try await store.connect(WorkspaceAPI(address: address), remember: true) }
                catch { store.report(error) }
            }
        }
        .task(id: store.workspace == nil ? 0 : listening) {
            if listening > 0 && store.workspace != nil { await store.watch() }
        }
        .onChange(of: phase, initial: true) { _, next in
            #if os(iOS)
            if next == .background {
                guard listening > 0, store.workspace != nil else { return }
                KantoNotificationManager.shared.scheduleBackgroundRefresh()
                store.leave()
                grace.begin { store.stopWatching() }
            } else if next == .active {
                let stillListening = grace.cancel()
                store.comeBack()
                if !stillListening { listening += 1 }
            }
            #else
            if next == .active && listening == 0 { listening = 1 }
            #endif
        }
        .alert("Kanto", isPresented: Binding(get: { !store.message.isEmpty }, set: { if !$0 { store.message = "" } })) {
            Button("OK") { store.message = "" }
        } message: { Text(store.message) }
    }
}

#if os(iOS)
/// iOS allows about 30 seconds after leaving an app. Keep listening for them, so an answer
/// that arrives just after the phone is put down is still announced.
@MainActor
private final class BackgroundGrace {
    private var task = UIBackgroundTaskIdentifier.invalid
    private var timer: Task<Void, Never>?
    private var onEnd: (() -> Void)?

    func begin(onEnd: @escaping () -> Void) {
        guard task == .invalid else { return }
        self.onEnd = onEnd
        task = UIApplication.shared.beginBackgroundTask(withName: "Finish listening") { [weak self] in
            MainActor.assumeIsolated { self?.end() }
        }
        guard task != .invalid else { return end() }
        timer = Task { [weak self] in
            try? await Task.sleep(for: .seconds(25))
            if !Task.isCancelled { self?.end() }
        }
    }

    /// True when the app came back before listening stopped.
    func cancel() -> Bool {
        guard onEnd != nil else { return false }
        onEnd = nil
        end()
        return true
    }

    private func end() {
        timer?.cancel()
        timer = nil
        onEnd?()
        onEnd = nil
        if task != .invalid { UIApplication.shared.endBackgroundTask(task) }
        task = .invalid
    }
}
#endif

struct PhoneWorkspace: View {
    @Environment(WorkspaceStore.self) var store
    @AppStorage("lastChat") private var lastChat = ""
    let workspace: Workspace
    @State private var sidebarOpen = false
    @State private var sidebarReady = false
    @State private var searching = false
    @State private var workspaceDocumentOpen = false

    private var selection: String? {
        if let id = store.destination, let chat = workspace.chat(id), !chat.archived { return id }
        return workspace.initialChat(last: lastChat)
    }

    private var selectedChat: Workspace.Chat? {
        selection.flatMap(workspace.chat)
    }

    private var selectedAgent: Workspace.Agent? {
        selectedChat.flatMap { workspace.agent($0.agentId) }
    }

    var body: some View {
        @Bindable var store = store
        let workspaceShowing = Binding(
            get: { store.room == nil && store.workspaceOpen && selectedChat != nil && selectedAgent != nil },
            set: { store.workspaceOpen = $0 }
        )
        GeometryReader { geometry in
            if geometry.size.width > 860 {
                HStack(spacing: 0) {
                    sidebar(fixed: true).frame(width: 296)
                    Divider()
                    detail(fixed: true)
                    if workspaceShowing.wrappedValue, let chat = selectedChat, let agent = selectedAgent {
                        Divider()
                        let wideWidth: CGFloat = (!chat.isGroup && workspaceDocumentOpen)
                            ? min(560, max(384, geometry.size.width * 0.44))
                            : 384
                        WorkspaceDetailPanel(chat: chat, agent: agent, wide: true, onDocumentChange: { workspaceDocumentOpen = $0 }) {
                            store.workspaceOpen = false
                        }
                        .id(chat.isGroup ? chat.id : agent.id)
                        .frame(width: wideWidth)
                        .transition(.move(edge: .trailing))
                    }
                }
                .interfaceMotion(store.workspaceOpen, duration: 0.18)
                .accessibilityElement(children: store.page != nil ? .ignore : .contain)
                .accessibilityHidden(store.page != nil)
                .onAppear { sidebarOpen = false }
            } else {
                ConversationDrawer(isOpen: $sidebarOpen, ready: $sidebarReady, searching: searching, enabled: !workspaceShowing.wrappedValue, covered: store.page != nil) {
                    sidebar(fixed: false)
                } content: {
                    RightWorkspaceContainer(isOpen: workspaceShowing, covered: sidebarOpen || store.page != nil) {
                        detail(fixed: false)
                    } panel: {
                        if let chat = selectedChat, let agent = selectedAgent {
                            WorkspaceDetailPanel(chat: chat, agent: agent, wide: false) {
                                store.workspaceOpen = false
                            }
                            .id(chat.isGroup ? chat.id : agent.id)
                        }
                    }
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .onChange(of: selection, initial: true) { _, id in
            guard let id else { return }
            if workspace.chat(id)?.isUserConversation == true { lastChat = id }
            if store.destination != id { store.destination = id }
        }
        .overlay(alignment: .top) { if store.page == nil { notice } }
        .onChange(of: store.page?.id) { _, page in if page != nil { sidebarOpen = false } }
        .onChange(of: store.workspaceOpen) { _, open in if open { sidebarOpen = false } }
        .onChange(of: store.sidebarRequests) { _, _ in sidebarOpen = true }
        .sheet(item: $store.page, onDismiss: { Task { await store.sync() } }) { page in
            NativeSheetPage(page: page)
                .id(page.id)
                .kanoStyle()
                .overlay(alignment: .top) { notice }
        }
    }

    @ViewBuilder private var notice: some View {
        if let item = store.banner {
            HStack {
                Button {
                    store.banner = nil
                    if let id = item.chatId, workspace.chat(id) != nil {
                        sidebarOpen = false
                        store.showChat(id)
                    }
                    Task { await store.markRead([item]) }
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        Text(item.title ?? workspace.agent(item.agentId)?.name ?? "Kanto").font(.caption.bold())
                        Text(item.text).font(.callout).lineLimit(3)
                    }.frame(maxWidth: .infinity, alignment: .leading).multilineTextAlignment(.leading)
                }
                GlyphButton("Dismiss notification", "xmark") { store.banner = nil }
            }
            .padding(14).background(Color.floating).border(Color.primary.opacity(0.22)).padding(8)
            .task(id: item.id) {
                try? await Task.sleep(for: .seconds(6))
                if !Task.isCancelled, store.banner?.id == item.id { store.banner = nil }
            }
        }
    }

    private func sidebar(fixed: Bool) -> some View {
        WorkspaceView(workspace: workspace, searching: $searching, visible: fixed || sidebarOpen) { id, sequence in
            guard fixed || (sidebarOpen && sidebarReady) else { return }
            store.showChat(id, sequence: sequence)
            sidebarOpen = false
        } selectRoom: { room in
            guard fixed || (sidebarOpen && sidebarReady) else { return }
            store.showRoom(room)
            sidebarOpen = false
        }
    }

    private func detail(fixed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let room = store.room {
                if !fixed { SidebarButton { sidebarOpen = true } }
                NativeRoomPage(room: room).id(room.id)
            } else if let selection {
                ConversationView(
                    id: selection,
                    covered: !fixed && (sidebarReady || store.workspaceOpen),
                    sidebarButton: !fixed
                ).id(selection)
            } else {
                if !fixed { SidebarButton { sidebarOpen = true } }
                Text("Select an agent or conversation.").frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// Keep high-frequency gesture changes local to the overlay. The chat's identity,
// keyboard and scroll position are independent of the drawer transition.
private struct ConversationDrawer<Panel: View, Content: View>: View {
    @Binding var isOpen: Bool
    @Binding var ready: Bool
    let searching: Bool
    var enabled = true
    var covered = false
    @ViewBuilder let panel: Panel
    @ViewBuilder let content: Content
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @GestureState private var dragging = false
    @State private var tracking: Bool?
    @State private var progress: CGFloat = 0

    var body: some View {
        GeometryReader { proxy in
            let width = max(1, min(296, proxy.size.width - 24))
            ZStack(alignment: .leading) {
                let drawerVisible = isOpen && ready && !covered
                content
                    .allowsHitTesting(!isOpen && tracking != true)
                Color.black.opacity(0.18 * progress).ignoresSafeArea()
                    .allowsHitTesting(isOpen)
                    .onTapGesture { isOpen = false }
                    .accessibilityHidden(true)
                // Lay out the drawer before the first edge swipe. Mounting the
                // grid mid-drag can drop the opening frames and misplace tiles.
                panel
                    .accessibilityRegion(hidden: !drawerVisible, identifier: "conversation-drawer") { isOpen = false }
                    .frame(width: width)
                    .ignoresSafeArea(edges: .vertical)
                    .offset(x: reducedMotion ? 0 : (progress - 1) * width)
                    .opacity(reducedMotion ? progress : 1)
                    .allowsHitTesting(drawerVisible)
            }
            .contentShape(Rectangle())
            .simultaneousGesture(pan(width: width))
            .onChange(of: isOpen, initial: true) { _, open in settle(open) }
            .onChange(of: dragging) { _, active in
                // An interrupted gesture (e.g. a system alert) may never call onEnded.
                if !active, tracking != nil {
                    let interrupted = tracking == true
                    tracking = nil
                    if interrupted { settle(isOpen) }
                }
            }
        }
    }

    private func pan(width: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .updating($dragging) { _, active, _ in active = true }
            .onChanged { gesture in
                guard enabled || isOpen else { return }
                let dx = gesture.translation.width
                if tracking == nil {
                    let horizontal = abs(dx) > abs(gesture.translation.height) * 1.5
                    let canStart = isOpen ? (!searching && dx < 0) : (gesture.startLocation.x < 24 && dx > 0)
                    tracking = horizontal && canStart
                    if tracking == true { ready = false }
                }
                guard tracking == true, !reducedMotion else { return }
                progress = min(1, max(0, (isOpen ? 1 : 0) + dx / width))
            }
            .onEnded { gesture in
                let wasTracking = tracking == true
                tracking = nil
                guard wasTracking else { return }
                let distance = gesture.predictedEndTranslation.width * (isOpen ? -1 : 1)
                if distance > width * 0.42 { isOpen.toggle() }
                else { settle(isOpen) }
            }
    }

    private func settle(_ open: Bool) {
        let animation: Animation = reducedMotion ? .easeOut(duration: 0.12) : .smooth(duration: 0.26)
        if !open { ready = false }
        // Resigning focus also resizes the transcript. Wait for the slide to
        // finish so keyboard layout can't interrupt the last few frames.
        withAnimation(animation, completionCriteria: .logicallyComplete) {
            progress = open ? 1 : 0
        } completion: {
            if open && isOpen && tracking != true { ready = true }
        }
    }
}

struct ConnectView: View {
    @Environment(WorkspaceStore.self) var store
    @Binding var address: String
    @Binding var remember: Bool
    @State private var input = ""
    @State private var password = ""
    @State private var busy = false
    @State private var recovering = false
    @FocusState private var passwordFocused: Bool

    var body: some View {
        GeometryReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack {
                        KantoPixelMark(state: busy ? .thinking : .idle, size: 40)
                        Text("Kanto Bot").font(.system(size: 13, weight: .bold))
                    }
                    Text(store.api == nil ? "Connect to Kanto" : "Welcome back")
                        .font(.system(size: 26, weight: .bold)).fixedSize(horizontal: false, vertical: true)
                    if store.api == nil {
                        Text("Use the private HTTPS address of the Mac running Kanto.")
                            .foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        Text("Mac address").font(.system(size: 13, weight: .bold))
                        TextField("https://mac.example.ts.net", text: $input)
                            .accessibilityIdentifier("workspace-address")
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .keyboardType(.URL).textContentType(.URL).textInputAutocapitalization(.never)
                            #endif
                            .onSubmit(submit)
                    } else {
                        Text(store.api?.base.host ?? "").font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                        Text("Passphrase").font(.system(size: 13, weight: .bold))
                        SecureField("Passphrase", text: $password).textContentType(.password)
                            .focused($passwordFocused).onSubmit(submit)
                        Toggle("Stay signed in", isOn: $remember)
                            .toggleStyle(TerminalToggle()).font(.system(size: 13)).frame(minHeight: 36)
                    }
                    Button(action: submit) {
                        Text(store.api == nil ? "Connect" : "Sign in with passphrase").frame(maxWidth: .infinity)
                    }.buttonStyle(TerminalButton(filled: true)).disabled(!canSubmit)
                    if store.api == nil && !address.isEmpty {
                        Button("Forget this Mac") {
                            do {
                                try store.forgetSavedLogin()
                                input = ""
                                address = ""
                            } catch { store.report(error) }
                        }.font(.subheadline).frame(minHeight: 44)
                    } else if store.api != nil {
                        #if os(iOS)
                        if store.googleAvailable {
                            Button {
                                passwordFocused = false
                                password = ""
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do { try await store.signInWithGoogle(remember: remember) }
                                    catch { store.report(error) }
                                }
                            } label: {
                                HStack(spacing: 8) {
                                    ServiceMark(id: "google")
                                    Text("Sign in with Google")
                                }
                            }.buttonStyle(TerminalButton())
                        }
                        #endif
                        Button("Forgot passphrase?") {
                            passwordFocused = false
                            password = ""
                            recovering = true
                        }.font(.subheadline).frame(minHeight: 44)
                        Button("Change server") { password = ""; store.disconnect() }
                            .font(.subheadline).frame(minHeight: 44)
                    }
                }
                .disabled(busy).textFieldStyle(DetailField())
                .padding(proxy.size.width < 360 ? 20 : 32).frame(maxWidth: 410)
                .background(Color.floating).border(Color.primary.opacity(0.22))
                .padding(16).frame(maxWidth: .infinity, minHeight: proxy.size.height)
            }.scrollDismissesKeyboard(.interactively)
        }.background(Color.canvas.ignoresSafeArea())
        .onAppear { input = address; passwordFocused = store.api != nil }
        .sheet(isPresented: $recovering, onDismiss: { passwordFocused = true }) {
            if let api = store.api {
                PassphraseRecovery { action, fields in
                    do { try await api.post(["auth", "recovery", action], fields.mapValues(Value.string)) }
                    catch let error as ServerError where [401, 404].contains(error.status) {
                        throw ServerError(status: error.status, message: "Update Kanto on your workspace Mac to use email recovery.")
                    }
                }.kanoStyle()
            }
        }
    }

    private var canSubmit: Bool {
        !busy && (store.api == nil ? !input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : !password.isEmpty)
    }

    private func submit() {
        guard canSubmit else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                if store.api == nil {
                    try await store.connect(WorkspaceAPI(address: input), remember: remember)
                    address = input.trimmingCharacters(in: .whitespacesAndNewlines)
                    passwordFocused = true
                } else {
                    try await store.login(password, remember: remember)
                    password = ""
                }
            } catch { store.report(error) }
        }
    }
}
