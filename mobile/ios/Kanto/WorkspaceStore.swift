import SwiftUI
import Observation
import UserNotifications

typealias ChatStore = WorkspaceStore

/// Shared chat views read the phone's observed store here. The Mac target uses its EnvironmentObject.
@propertyWrapper struct ChatModel: DynamicProperty {
    @Environment(WorkspaceStore.self) private var store
    var wrappedValue: WorkspaceStore { store }
}

// Property-level observation keeps draft edits and streaming tokens out of
// the sidebar and other parts of the workspace that don't display them.
@MainActor @Observable
final class WorkspaceStore {
    private(set) var api: WorkspaceAPI?
    private(set) var googleAvailable = false
    private(set) var workspace: Workspace?
    private(set) var transcript = Transcript()
    private(set) var queue: [QueuedPrompt] = []
    private(set) var loading = false
    private(set) var loadingHistory = false
    private(set) var moreHistory = false
    private(set) var chatError: String?
    private(set) var offline = false
    var online: Bool { !offline }
    private(set) var busyChats = Set<String>()
    private(set) var resolving = Set<String>()
    var drafts: [String: Draft] = [:]
    var message = ""
    var destination: String?
    var searchChat: String?
    var searchSequence: Int?
    var banner: Workspace.Notice?
    var room: WorkspaceRoom?
    var page: PhonePage?
    var workspaceOpen = false
    /// Bumped by the chat header's sidebar button; the compact layout opens its drawer in response.
    var sidebarRequests = 0
    var appsTick = 0
    var contextTick = 0
    var requestedTab: String?
    var roomItem: String?
    var slashTick = 0
    var brainTick = 0
    var deviceTick = 0
    var mcpTick = 0
    var playbookTick = 0
    /// Goals, routines, watchers, experiments, tasks or the feed changed, perhaps by an agent.
    var workTick = 0
    var voiceActivity: [String: String] = [:]

    var base: URL { api?.base ?? URL(string: "https://localhost/api/")! }
    /// Signed in to the server, for files a shared view loads itself.
    var fileSession: URLSession { api?.session ?? .shared }
    var error: String {
        get { message }
        set { message = newValue }
    }
    var requestedItem: String? {
        get { roomItem }
        set { roomItem = newValue }
    }
    func scheduleBootstrapRefresh() { scheduleRefresh() }
    var uiTheme: String { workspace?.ui?.theme ?? "" }
    nonisolated static let supportsLocalMacSettings = false
    var localMacSettingsView: AnyView? { nil }
    func openQuickBar() {}
    func notificationAuthorizationLabel() async -> String {
        #if os(iOS)
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "Allowed"
        case .denied: return "Blocked in Settings"
        case .notDetermined: return "Not requested"
        @unknown default: return "Unknown"
        }
        #else
        return "Not requested"
        #endif
    }
    func requestNotificationPermission() async -> String {
        #if os(iOS)
        do {
            let granted = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])
            if granted {
                await KantoNotificationManager.shared.requestPermissionAndRegister()
                return "Notifications enabled."
            }
            return "Notifications are turned off in iOS Settings."
        } catch {
            return error.localizedDescription
        }
        #else
        return "Notifications are configured on iPhone."
        #endif
    }
    func setNotificationSoundEnabled(_ enabled: Bool) { KantoNotificationManager.shared.setSoundEnabled(enabled) }
    func openConversation(_ chatId: String, sequence: Int? = nil) { showChat(chatId, sequence: sequence) }
    func signOutAccount() async { await signOut() }
    func linkGoogleAccount(passphrase: String) async throws {
        #if os(iOS)
        guard let api else { throw URLError(.notConnectedToInternet) }
        struct Start: Decodable { let url: URL }
        let start: Start = try await request("signin/google/link", ["passphrase": passphrase, "desktop": true])
        try await PhoneSignIn().link(start.url, api: api)
        #else
        throw URLError(.unsupportedURL)
        #endif
    }
    func requestData(_ path: String, _ body: [String: Any]) async throws -> Data {
        guard let api else { throw CancellationError() }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map {
            String($0).removingPercentEncoding ?? String($0)
        }
        let data = try await api.post(parts, body.mapValues { Value(foundation: $0) }, method: "POST")
        guard api === self.api else { throw CancellationError() }
        return data
    }

    /// Adapt the shared native views' requests to the phone's private session and URL validation.
    func request<T: Decodable>(_ path: String, _ body: [String: Any]? = nil, method: String? = nil) async throws -> T {
        guard let api else { throw CancellationError() }
        let rawPath: String
        let query: [URLQueryItem]
        if let qIndex = path.firstIndex(of: "?") {
            rawPath = String(path[..<qIndex])
            // Parsing (unlike assigning percentEncodedQuery) tolerates characters a caller left unescaped.
            query = URLComponents(string: String(path[qIndex...]))?.queryItems ?? []
        } else {
            rawPath = path
            query = []
        }
        let parts = rawPath.split(separator: "/", omittingEmptySubsequences: true).map {
            String($0).removingPercentEncoding ?? String($0)
        }
        let response: T
        if let body {
            response = try await api.send(parts, body.mapValues { Value(foundation: $0) }, method: method ?? "POST", query: query)
        } else if let method, method.uppercased() != "GET" {
            response = try await api.send(parts, [:], method: method, query: query)
        } else {
            response = try await api.get(parts, query: query)
        }
        guard api === self.api else { throw CancellationError() }
        return response
    }


    func openChatTab(_ tab: String, from id: String) {
        guard chatID == id || workspaceOpen else { return }
        requestedTab = tab
        workspaceOpen = true
    }

    func openChatRoom(_ section: String, item: String? = nil) {
        guard let next = WorkspaceRoom.allCases.first(where: { $0.id == section.lowercased() }) else { return }
        showRoom(next)
        roomItem = item
    }

    func openChatSettings(_ tab: String) { page = PhonePage("settings", tab: tab) }
    var useVoiceProcessing: Bool { true }
    func refreshChatActions() { scheduleRefresh() }
    func downloadChatFile(_ file: FileAttachment) async throws -> Data {
        guard let api else { throw CancellationError() }
        let data = try await api.download(file)
        guard api === self.api else { throw CancellationError() }
        return data
    }

    func showChat(_ id: String, sequence: Int? = nil) {
        page = nil
        room = nil
        requestedTab = nil
        workspaceOpen = false
        if let sequence {
            searchChat = id
            searchSequence = sequence
        } else if searchChat != id {
            searchChat = nil
            searchSequence = nil
        }
        destination = id
    }

    func showRoom(_ next: WorkspaceRoom) {
        page = nil
        workspaceOpen = false
        requestedTab = nil
        roomItem = nil
        room = next
    }

    func showWorkspace(for chatID: String? = nil) {
        page = nil
        room = nil
        if let chatID { destination = chatID }
        workspaceOpen = true
    }

    func mood(_ agent: Workspace.Agent) -> String {
        if offline || ["needs_model", "provisioning"].contains(agent.status) { return "offline" }
        if agent.status == "error" { return "error" }
        if let voice = voiceActivity[agent.id] { return voice }
        let active = (workspace?.live ?? []).filter { $0.agentId == agent.id }
        if active.contains(where: { $0.state == "waiting" }) { return "waiting" }
        if let run = active.first(where: { $0.state == "running" }) {
            if run.activity?.text == "Reconnecting to Hermes" { return "offline" }
            return run.activity?.kind == "speaking" ? "working" : run.activity?.kind ?? "thinking"
        }
        if workspace?.pause.paused == true || active.contains(where: { $0.state == "paused" }) { return "paused" }
        if active.contains(where: { $0.state == "queued" }) { return "queued" }
        return "idle"
    }

    func updateSidebar(_ path: [String], _ body: [String: Value] = [:], method: String = "POST") async {
        guard let api else { return }
        do {
            try await api.post(path, body, method: method)
            if api === self.api { try await refresh(api) }
        } catch { if api === self.api { report(error) } }
    }
    private(set) var chatID: String?
    private var refreshTask: Task<Void, Never>?
    private var refreshVersion = 0
    private var chatVersion = 0
    private var watchVersion = 0
    /// The owner has left the app while it still listens: nothing on screen is being read.
    private(set) var away = false
    private var rememberedUntil: Date?
    private var remember = false
    private let vault = SessionVault()

    var rows: [Row] { transcript.rows }

    func report(_ error: Error) {
        guard !Task.isCancelled, !(error is CancellationError), (error as? URLError)?.code != .cancelled else { return }
        if (error as? ServerError)?.status == 401, workspace != nil {
            disconnect()
            message = "Your session expired. Sign in again."
        } else if error is DecodingError {
            message = "This server returned an unexpected response. Check the Kanto address and server version."
        } else {
            message = error.localizedDescription
        }
    }

    func connect(_ client: WorkspaceAPI, remember: Bool) async throws {
        self.remember = remember
        rememberedUntil = nil
        if remember, let saved = try vault.load(for: client.base) {
            client.restore(saved)
            rememberedUntil = saved.expires
            try? vault.save(saved) // A login kept by an earlier version could only be read with the phone unlocked.
        }
        let state: SessionState = try await client.get("auth", "state")
        try Task.checkCancellation()
        guard !state.setupNeeded else {
            throw ServerError(status: 0, message: "Create your owner account on the Mac first.")
        }
        api = client
        googleAvailable = state.methods?.google == true
        if state.authenticated {
            try await refresh(client)
            KantoNotificationManager.shared.attach(store: self)
        } else if rememberedUntil != nil {
            try vault.clear()
            rememberedUntil = nil
        }
    }

    func login(_ password: String, remember: Bool) async throws {
        guard let api else { return }
        self.remember = remember
        if !remember && rememberedUntil != nil { try vault.clear() }
        try await api.post(["auth", "login"], ["passphrase": .string(password)])
        try await refresh(api)
    }

    #if os(iOS)
    func signInWithGoogle(remember: Bool) async throws {
        guard let api, googleAvailable else { return }
        try await PhoneSignIn().login(api)
        guard api === self.api else { return }
        self.remember = remember
        if !remember { try forgetSavedLogin() }
        try await refresh(api)
    }
    #endif

    func signOut() async {
        let client = api
        disconnect()
        if let client { await KantoNotificationManager.shared.detach(from: client) }
        do { try await client?.post(["auth", "logout"]) }
        catch { message = "Signed out on this phone. The Mac couldn’t confirm session revocation." }
        client?.session.invalidateAndCancel()
    }

    func forgetSavedLogin() throws {
        try vault.clear()
        rememberedUntil = nil
        remember = false
    }

    func disconnect() {
        watchVersion += 1
        refreshVersion += 1
        refreshTask?.cancel()
        refreshTask = nil
        if remember {
            do { try vault.clear() } catch { message = error.localizedDescription }
        }
        rememberedUntil = nil
        remember = false
        api = nil
        googleAvailable = false
        workspace = nil
        destination = nil
        searchChat = nil
        searchSequence = nil
        banner = nil
        room = nil
        requestedTab = nil
        roomItem = nil
        voiceActivity.removeAll()
        page = nil
        workspaceOpen = false
        offline = false
        drafts.removeAll()
        busyChats.removeAll()
        resolving.removeAll()
        closeChat()
    }

    private func refresh(_ client: WorkspaceAPI) async throws {
        refreshVersion += 1
        let version = refreshVersion
        let next: Workspace = try await client.get("bootstrap")
        try Task.checkCancellation()
        guard api === client, version == refreshVersion else { return }
        workspace = next
        KantoNotificationManager.shared.attach(store: self)
        KantoNotificationManager.shared.updateBadge(from: next)
        if remember, let entry = client.savedSession, rememberedUntil != entry.expires {
            do {
                try vault.save(entry)
                rememberedUntil = entry.expires
            } catch {
                remember = false
                message = "Signed in for this launch. The session couldn’t be saved to Keychain."
            }
        }
    }

    func sync() async {
        guard let api else { return }
        do {
            try await refresh(api)
            if let id = chatID {
                do { try await reloadChat(id, client: api) }
                catch let error as ServerError where error.status == 404 {
                    if destination == id { destination = nil }
                }
            }
        } catch { if api === self.api { report(error) } }
    }

    func syncWorkspace() async {
        await sync()
    }

    func scheduleRefresh() {
        guard refreshTask == nil, let api else { return }
        refreshTask = Task {
            do {
                try await Task.sleep(for: .milliseconds(250))
                refreshTask = nil
                try await refresh(api)
            } catch { if api === self.api { report(error) } }
        }
    }

    func openChat(_ id: String) async {
        guard !Task.isCancelled, let api else { return }
        closeChat()
        chatID = id
        loading = true
        let version = chatVersion
        defer { if version == chatVersion { loading = false } }
        do { try await reloadChat(id, client: api) }
        catch {
            guard version == chatVersion, !Task.isCancelled else { return }
            if (error as? ServerError)?.status == 401 { report(error) }
            else { chatError = error.localizedDescription }
        }
    }

    func closeChat() {
        chatVersion += 1
        chatID = nil
        queue = []
        transcript = Transcript()
        chatError = nil
        loading = false
        moreHistory = false
        loadingHistory = false
    }

    private func reloadChat(_ id: String, client: WorkspaceAPI) async throws {
        let version = chatVersion
        let snapshot: Snapshot = try await client.get("chats", id)
        try Task.checkCancellation()
        guard api === client, chatID == id, version == chatVersion else { return }
        chatError = nil
        // After a long absence, discard an old page separated by a gap from the newest page.
        if let first = snapshot.rows.first, let last = rows.last, first.seq > last.seq + 1 {
            transcript = Transcript()
        }
        if let first = snapshot.rows.first, (rows.first?.seq ?? Int.max) >= first.seq {
            moreHistory = first.seq > 1
        }
        transcript.merge(snapshot.rows)
        queue = snapshot.queue ?? []
        if away { return }
        do { try await client.post(["chats", id, "read"]) }
        catch let error as ServerError where error.status == 401 { throw error }
        catch {
            // A missed read receipt is retried when this chat reconnects.
        }
    }

    func loadEarlier(limit: Int? = nil) async {
        guard let api, let id = chatID, let first = rows.first, moreHistory, !loadingHistory else { return }
        let version = chatVersion
        loadingHistory = true
        defer { if version == chatVersion { loadingHistory = false } }
        do {
            var params = [URLQueryItem(name: "before", value: String(first.seq))]
            if let limit { params.append(URLQueryItem(name: "limit", value: String(limit))) }
            let older: [Row] = try await api.get("chats", id, "rows", query: params)
            guard version == chatVersion else { return }
            moreHistory = (older.first?.seq ?? 1) > 1
            transcript.merge(older)
        } catch { if version == chatVersion { report(error) } }
    }

    func ensureSequenceLoaded(_ seq: Int, in id: String) async {
        guard let api, chatID == id else { return }
        let version = chatVersion
        while !Task.isCancelled, version == chatVersion, chatID == id,
              let begin = rows.first?.seq, begin > seq {
            do {
                let page: [Row] = try await api.get("chats", id, "rows", query: [
                    .init(name: "before", value: String(begin)),
                    .init(name: "limit", value: "500")
                ])
                try Task.checkCancellation()
                guard version == chatVersion, chatID == id, !page.isEmpty else { break }
                let older = page.filter { $0.seq < begin }
                guard !older.isEmpty else { break }
                moreHistory = (older.first?.seq ?? 1) > 1
                transcript.merge(older)
            } catch {
                if version == chatVersion { report(error) }
                break
            }
        }
    }

    func leave() { away = true }

    func comeBack() {
        guard away else { return }
        away = false
        if let client = api, let id = chatID, let chat = workspace?.chat(id), chat.unread > 0 {
            Task { try? await client.post(["chats", id, "read"]) }
        }
    }

    /// iOS is about to suspend the app. Close the stream now rather than leave it to go stale.
    func stopWatching() { watchVersion += 1 }

    func watch() async {
        guard let client = api, workspace != nil else { return }
        watchVersion += 1
        let version = watchVersion
        var backoff = 1
        while !Task.isCancelled, version == watchVersion {
            do {
                try await client.events { event in
                    guard version == self.watchVersion, !Task.isCancelled else { throw CancellationError() }
                    switch event {
                    case .hello:
                        try await self.refresh(client)
                        if let id = self.chatID {
                            do { try await self.reloadChat(id, client: client) }
                            catch let error as ServerError where error.status == 404 { self.destination = nil }
                        }
                        guard version == self.watchVersion else { throw CancellationError() }
                        self.offline = false
                        backoff = 1
                    case .notice(let notice):
                        // Nothing to announce about the chat already on screen.
                        if !notice.read && (self.away || notice.chatId == nil || notice.chatId != self.chatID) {
                            if !self.away { self.banner = notice }
                            KantoNotificationManager.shared.deliver(notice)
                        }
                        self.scheduleRefresh()
                    case .queue(let id, let items):
                        if id == self.chatID { self.queue = items }
                    case .rows(let id, let updates):
                        if id == self.chatID { self.transcript.merge(updates) }
                        if updates.contains(where: { $0.body.card == "approval" }) { self.scheduleRefresh() }
                    case .chat(let chat):
                        self.workspace?.update(chat)
                        if chat.id == self.chatID && chat.unread > 0 && !self.away {
                            // Not awaited: a slow or failed receipt must not hold up or end the stream.
                            Task { try? await client.post(["chats", chat.id, "read"]) }
                        }
                    case .activity(let activity):
                        self.workspace?.live.removeAll { $0.chatId == activity.chatId && $0.agentId == activity.agentId }
                        if activity.ongoing { self.workspace?.live.append(activity) }
                        else { self.scheduleRefresh() }
                    case .pause(let paused): self.workspace?.pause = .init(paused: paused)
                    case .changed(let what):
                        switch what {
                        case "apps": self.appsTick += 1
                        case "context", "skills": self.contextTick += 1
                        case "mcp_hub":
                            self.contextTick += 1
                            self.mcpTick += 1
                        case "devices": self.deviceTick += 1
                        case "playbooks": self.playbookTick += 1
                        case "memory", "brain", "vault":
                            self.brainTick += 1
                            if what == "memory" { self.contextTick += 1 }
                        case "slash": self.slashTick += 1
                        case "goals", "tasks", "routines", "watchers", "experiments", "feed": self.workTick += 1
                        case "notifications", "rules", "autonomy", "auto-models": self.scheduleRefresh()
                        default: break
                        }
                    case .refresh: self.scheduleRefresh()
                    case .ignored: break
                    }
                }
            } catch {
                guard version == watchVersion, !Task.isCancelled else { return }
                if (error as? ServerError)?.status == 401 { report(error); return }
            }
            guard version == watchVersion, !Task.isCancelled else { return }
            offline = true
            do { try await Task.sleep(for: .seconds(backoff)) } catch { return }
            backoff = min(30, backoff * 2)
        }
    }

    func changePin(_ chat: Workspace.Chat) async {
        guard let api, let agent = workspace?.agent(chat.agentId) else { return }
        do {
            if chat.kind == "main" {
                guard !agent.isMain else { return }
                try await api.post(["agents", agent.id], ["pinned": .bool(!agent.isPinned)], method: "PATCH")
            } else {
                try await api.post(["chats", chat.id, "pin"], ["action": .string(chat.pinPosition == nil ? "pin" : "unpin")])
            }
            if api === self.api { try await refresh(api) }
        } catch { if api === self.api { report(error) } }
    }

    func setPaused(_ paused: Bool) async {
        guard let api else { return }
        do {
            try await api.post(["pause"], ["paused": .bool(paused)])
            if api === self.api { try await refresh(api) }
        } catch { if api === self.api { report(error) } }
    }

    func createAgent(fields: [String: String], specialists: [String] = [], pinned: Bool) async throws -> Workspace.Agent {
        guard let api else { throw URLError(.notConnectedToInternet) }
        var body = fields.mapValues(Value.string)
        body["pinned"] = .bool(pinned)
        if !specialists.isEmpty { body["specialists"] = .array(specialists.map(Value.string)) }
        let data = try await api.post(["agents"], body)
        let agent = try JSONDecoder().decode(Workspace.Agent.self, from: data)
        guard api === self.api else { throw CancellationError() }
        // A failed refresh should not invite another tap that would create a duplicate.
        await sync()
        return agent
    }

    func createChat(agentID: String, title: String, members: [String] = []) async throws -> String {
        guard let api else { throw URLError(.notConnectedToInternet) }
        var body: [String: Value] = ["title": .string(title)]
        if !members.isEmpty {
            body["kind"] = .string("group")
            body["memberIds"] = .array(members.map(Value.string))
        }
        let data = try await api.post(["agents", agentID, "chats"], body)
        let chat = try JSONDecoder().decode(Workspace.Chat.self, from: data)
        guard api === self.api else { throw CancellationError() }
        workspace?.update(chat)
        return chat.id
    }

    func attach(_ url: URL, to id: String) async {
        await addAttachment(to: id) { client in try await client.upload(url, to: id) }
    }

    func attachPhoto(to id: String, load: () async throws -> Data?) async {
        await addAttachment(to: id) { client in
            guard let data = try await load() else {
                throw ServerError(status: 0, message: "Couldn’t load this photo.")
            }
            return try await client.uploadPhoto(data, to: id)
        }
    }

    private func addAttachment(to id: String, upload: (WorkspaceAPI) async throws -> Attachment) async {
        guard let api, busyChats.insert(id).inserted else { return }
        defer { if api === self.api { busyChats.remove(id) } }
        do {
            guard (drafts[id]?.attachments.count ?? 0) < 8 else {
                throw ServerError(status: 0, message: "You can send up to eight attachments at once.")
            }
            let file = try await upload(api)
            if api === self.api { drafts[id, default: Draft()].attachments.append(file) }
        } catch { if api === self.api { report(error) } }
    }

    func send(to id: String, enqueue: Bool = false) async {
        guard let api, let draft = drafts[id], !draft.isEmpty, busyChats.insert(id).inserted else { return }
        defer { if api === self.api { busyChats.remove(id) } }
        guard draft.text.utf16.count <= 60_000 else {
            message = "Shorten the message to 60,000 characters or fewer."
            return
        }

        // Keep the editor focused and leave anything typed during the request intact.
        drafts[id] = nil
        do {
            try await api.post(["chats", id, enqueue ? "queue" : "messages"], [
                "text": .string(draft.text), "attachmentIds": .array(draft.attachments.map { .string($0.id) })
            ])
        } catch {
            guard api === self.api else { return }
            var restored = draft
            if let next = drafts[id]?.text, !next.isEmpty {
                restored.text += (restored.text.isEmpty ? "" : "\n") + next
            }
            drafts[id] = restored
            report(error)
            return
        }
        guard api === self.api, chatID == id else { return }
        do { try await reloadChat(id, client: api) }
        catch {
            guard api === self.api, chatID == id else { return }
            if (error as? ServerError)?.status == 401 { report(error) }
            else { message = (enqueue ? "Message queued." : "Message sent.") + " Couldn’t refresh the conversation yet." }
        }
    }

    func sendDirect(_ text: String, to id: String) async {
        guard let api, busyChats.insert(id).inserted else { return }
        defer { if api === self.api { busyChats.remove(id) } }
        do {
            try await api.post(["chats", id, "messages"], ["text": .string(text), "attachmentIds": .array([])])
        } catch {
            if api === self.api { report(error) }
            return
        }
        guard api === self.api, chatID == id else { return }
        do { try await reloadChat(id, client: api) }
        catch {
            guard api === self.api, chatID == id else { return }
            if (error as? ServerError)?.status == 401 { report(error) }
            else { message = "Message sent. Couldn’t refresh the conversation yet." }
        }
    }

    func runQueuedPrompt(_ item: QueuedPrompt, in id: String) async {
        do {
            let res: QueueListResponse = try await request("chats/\(id)/queue/\(item.id)/run", [:])
            if chatID == id { queue = res.items }
        } catch { report(error) }
    }

    func removeQueuedPrompt(_ item: QueuedPrompt, in id: String) async {
        do {
            let res: QueueListResponse = try await request("chats/\(id)/queue/\(item.id)", nil, method: "DELETE")
            if chatID == id { queue = res.items }
        } catch { report(error) }
    }

    func editQueuedPrompt(_ item: QueuedPrompt, in id: String) async {
        do {
            let res: QueueListResponse = try await request("chats/\(id)/queue/\(item.id)", nil, method: "DELETE")
            if chatID == id { queue = res.items }
            var next = drafts[id] ?? Draft()
            if next.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                next.text = item.text
            } else {
                next.text = item.text + "\n" + next.text
            }
            for file in item.attachments where !next.attachments.contains(where: { $0.id == file.id }) {
                if next.attachments.count < 8 { next.attachments.append(file) }
            }
            drafts[id] = next
        } catch { report(error) }
    }

    func runAllQueuedPrompts(in id: String) async {
        do {
            let res: QueueListResponse = try await request("chats/\(id)/queue/run", [:])
            if chatID == id { queue = res.items }
        } catch { report(error) }
    }

    func clearQueuedPrompts(in id: String) async {
        do {
            let _: Receipt = try await request("chats/\(id)/queue", nil, method: "DELETE")
            if chatID == id { queue = [] }
        } catch { report(error) }
    }

    func stop(_ id: String) async {
        guard let api else { return }
        do {
            try await api.post(["chats", id, "stop"])
            await sync()
        } catch { if api === self.api { report(error) } }
    }

    func decide(_ id: String, allow: Bool) async {
        await decide(id, choice: allow ? "once" : "deny")
    }

    func submitApproval(_ id: String, choice: String) async throws {
        guard let api, resolving.insert(id).inserted else { return }
        defer { if api === self.api { resolving.remove(id) } }
        do {
            try await api.post(["approvals", id], ["choice": .string(choice)])
            guard api === self.api else { throw CancellationError() }
            workspace?.pendingApprovals.removeAll { $0.id == id }
        } catch {
            if api === self.api { await sync() }
            throw error
        }
    }

    func decide(_ id: String, choice: String) async {
        do { try await submitApproval(id, choice: choice) }
        catch { report(error) }
    }

    func answer(_ seq: Int, in id: String, with answer: Value) async {
        guard let api else { return }
        do { try await api.post(["chats", id, "rows", String(seq), "answer"], ["answer": answer]) }
        catch { if api === self.api { report(error) } }
        if api === self.api, chatID == id { await sync() }
    }

    func markRead(_ notices: [Workspace.Notice]) async {
        guard let api else { return }
        let ids = Set(notices.filter { !$0.read }.map(\.id).prefix(300))
        guard !ids.isEmpty else { return }
        do {
            try await api.post(["notifications", "read"], ["ids": .array(ids.map(Value.string))])
            guard api === self.api, var updated = workspace?.notifications else { return }
            for i in updated.indices where ids.contains(updated[i].id) { updated[i].read = true }
            workspace?.notifications = updated
        } catch { if api === self.api { report(error) } }
    }
}
