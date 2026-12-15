import SwiftUI
import Observation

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
    private(set) var busyChats = Set<String>()
    private(set) var resolving = Set<String>()
    var drafts: [String: Draft] = [:]
    var message = ""
    var destination: String?
    var banner: Workspace.Notice?
    var room: WorkspaceRoom?
    var page: PhonePage?
    var workspaceOpen = false
    /// Bumped by the chat header's sidebar button; the compact layout opens its drawer in response.
    var sidebarRequests = 0
    var appsTick = 0
    var contextTick = 0

    func showChat(_ id: String) {
        page = nil
        room = nil
        workspaceOpen = false
        destination = id
    }

    func showRoom(_ next: WorkspaceRoom) {
        page = nil
        workspaceOpen = false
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
            message = "This server returned an unexpected response. Check the Kano address and server version."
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
            KanoNotificationManager.shared.attach(store: self)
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
        banner = nil
        room = nil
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
        KanoNotificationManager.shared.attach(store: self)
        KanoNotificationManager.shared.updateBadge(from: next)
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
            if let chatID { try await reloadChat(chatID, client: api) }
        } catch { if api === self.api { report(error) } }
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
        do { try await client.post(["chats", id, "read"]) }
        catch let error as ServerError where error.status == 401 { throw error }
        catch {
            // A missed read receipt is retried when this chat reconnects.
        }
    }

    func loadEarlier() async {
        guard let api, let id = chatID, let first = rows.first, moreHistory, !loadingHistory else { return }
        let version = chatVersion
        loadingHistory = true
        defer { if version == chatVersion { loadingHistory = false } }
        do {
            let older: [Row] = try await api.get("chats", id, "rows", query: [.init(name: "before", value: String(first.seq))])
            guard version == chatVersion else { return }
            moreHistory = (older.first?.seq ?? 1) > 1
            transcript.merge(older)
        } catch { if version == chatVersion { report(error) } }
    }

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
                        if !notice.read && (notice.chatId == nil || notice.chatId != self.chatID) {
                            self.banner = notice
                        }
                        KanoNotificationManager.shared.deliver(notice)
                        self.scheduleRefresh()
                    case .queue(let id, let items):
                        if id == self.chatID { self.queue = items }
                    case .rows(let id, let updates):
                        if id == self.chatID { self.transcript.merge(updates) }
                        if updates.contains(where: { $0.body.card == "approval" }) { self.scheduleRefresh() }
                    case .chat(let chat):
                        self.workspace?.update(chat)
                        if chat.id == self.chatID && chat.unread > 0 {
                            try await client.post(["chats", chat.id, "read"])
                        }
                    case .activity(let activity):
                        self.workspace?.live.removeAll { $0.chatId == activity.chatId && $0.agentId == activity.agentId }
                        if activity.ongoing { self.workspace?.live.append(activity) }
                        else { self.scheduleRefresh() }
                    case .pause(let paused): self.workspace?.pause = .init(paused: paused)
                    case .changed(let what):
                        switch what {
                        case "apps": self.appsTick += 1
                        case "context", "skills", "memory", "mcp_hub": self.contextTick += 1
                        case "notifications", "rules", "autonomy", "orchestrator": self.scheduleRefresh()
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

    func createAgent(fields: [String: String], pinned: Bool) async throws -> Workspace.Agent {
        guard let api else { throw URLError(.notConnectedToInternet) }
        var body = fields.mapValues(Value.string)
        body["pinned"] = .bool(pinned)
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

    func decide(_ id: String, choice: String) async {
        guard let api, resolving.insert(id).inserted else { return }
        defer { if api === self.api { resolving.remove(id) } }
        do {
            try await api.post(["approvals", id], ["choice": .string(choice)])
            guard api === self.api else { return }
            workspace?.pendingApprovals.removeAll { $0.id == id }
        } catch {
            guard api === self.api else { return }
            report(error)
            await sync()
        }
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
