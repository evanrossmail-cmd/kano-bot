import SwiftUI
import UniformTypeIdentifiers

struct Agent: Decodable, Identifiable {
    static let actionColours = ["coral":0xA4553D,"amber":0x8C681F,"moss":0x56744B,"teal":0x3F756E,"sky":0x4A6F90,"indigo":0x5C5F97,"plum":0x775A85,"rose":0x9C5C67,"clay":0x84603F,"slate":0x57626F]
    static let portraitColours = ["coral":0xC8745A,"amber":0xC79A45,"moss":0x8AA37B,"teal":0x6FA39C,"sky":0x7D9DBB,"indigo":0x8B8DBE,"plum":0xA688B0,"rose":0xC9919A,"clay":0xB08A6C,"slate":0x8791A0]
    var hasCustomAccent: Bool { Self.actionColours[avatarColor] != nil }
    var adaptiveAccent: Color {
        Color.surface(Self.actionColours[avatarColor] ?? 0x33302B, Self.portraitColours[avatarColor] ?? 0xD9D4C8)
    }
    let id, name, avatarShape, avatarColor, role, execTarget, description, provider, model, effort, voice, voiceLanguage: String
    let profile:String; let voiceSpeed:Double
    let status:String
    var unread:Int
    let lastActivityAt:Double?
    let pinned, isMain: Bool
    let autonomyMode: String?
    let orchestratorEnabled: Bool?
}
struct Chat: Decodable, Identifiable {
    let id, agentId, kind, title: String
    var unread:Int
    let lastActivityAt:Double?
    let memberIds:[String]; let peerAgentId:String?
    let archived: Bool
    let hermesSessionId,lastPreview:String?
    let modelOverride:Value?
    let pinPosition: Int?
}
struct Workspace: Decodable {
    struct Pause:Decodable { let paused:Bool }; let pause:Pause; let live:[Activity]
    struct Config:Decodable { let testMode:Bool; let version:String; let timezone:String? }; let config:Config; let limits:Value
    let onboarding:String?; var notifications:[Notice]; let pendingApprovals:[PendingApproval]; let ui:Value
    struct Owner: Decodable { let name:String }; let owner:Owner
    var agents: [Agent]
    var chats: [String: [Chat]]
}
struct Session: Decodable { let authenticated, setupNeeded: Bool; struct Methods: Decodable { let google: Bool }; let methods: Methods }
struct Receipt: Decodable { init(from decoder: Decoder) throws {} }
struct AuthExpiredError: LocalizedError { var errorDescription: String? { "Session expired" } }
struct Line: Decodable, Identifiable {
    struct Body: Decodable { let text, title, label, role, detail, card, status, approvalId, toolkit, reason: String?
        let messages:[Value]?; let draft:EmailDraft?; let draftId,payloadHash,location,excerpt,answer,summary,preview:String?; let version:Int?
        let fromAgentId,toAgentId:String?
        let taskId,documentId,teamChatId,experimentId,need,toolkitName,resumeError,resumeRunId:String?
        let granted:Bool?; let from,call,origin:Value?
        let current:Value?; let days:[Value]?
        struct Reaction:Decodable { let emoji:String }
        let reactions:[Reaction]?
        let interim:Bool?; let streaming:Bool?; let payload: Value?; let choices: [String]?; let attachments: [FileAttachment]?
        let question:String?; let multiSelect,skippable,voice:Bool?; let recommended:Int?; let kind:String?; let items:[Value]?
        let artifactId,content,language:String?; let table,chart:Value?
        let actionId,followupId,conditionText,actionText,outcomeText,resultText,error:String?
        let checkAt,expiresAt:Double?; let details:[Value]?
        let elicitationId,serverId,server,tool,message,mode,url,appId,revises,statusMessage,resultPreview,agentId,baseHash:String?
        let fields:[Value]?; let startedAt,updatedAt:Double?
    }
    let createdAt:Double
    let updatedSeq: Int
    let seq: Int
    let kind: String
    let body: Body
    var id: Int { seq }
}
struct ChatSnapshot: Decodable {
    struct Live: Decodable { let state: String? }
    let rows: [Line]; let live: [Live]
    let queue: [QueuedPromptItem]?
}
struct Item: Decodable, Identifiable {
    let id: String
    let title, name, detail, prompt, summary, goal, status, scheduleDisplay, agentId, url, source, schedule: String?
    let limits:Value?; let checkCommand,baseBranch,baseCommit,mergeNote:String?
    let kind:String?
    let saved, enabled, continuity: Bool?
    let nextRunAt:Double?; let lastError:String?; let execution:Value?; let pollingHint:Value?
    struct Step: Decodable, Identifiable { let id, text: String; let done: Bool; let evidence, suggestedBy:String? }
    struct Variant: Decodable, Identifiable {
        let id, label, approach, status: String
        let branch,chatId:String?; let tokens:Int?
        let measurements:[Value]; let diffStat:Value?; let checkExitCode:Int?; let checkOutputTail,error:String?
    }
    let nextSteps: [Step]?
    let variants: [Variant]?
}
struct RoutinesSnapshot: Decodable { struct Issue:Decodable { let agentId,error:String }; let routines:[Item]; let errors:[Issue] }
struct Feed: Decodable { let items:[Item]; let topics:[Value] }
struct Failure: Decodable { let error: String }

@MainActor
final class Model: ObservableObject {
    @Published var expandedDesktop:DesktopPresentation?
    let base:URL
    init(base:URL? = nil) {
        if let base { self.base = base; return }
        if let address = UserDefaults.standard.string(forKey:WorkspaceHost.key), let remote = WorkspaceHost.api(address) { self.base = remote; return }
        let home = ProcessInfo.processInfo.environment["KANO_HOME"].map { URL(fileURLWithPath:$0) }
            ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".kanobot")
        let settings = try? String(contentsOf:home.appendingPathComponent("kano.env"),encoding:.utf8)
        let portLine = settings?.split(whereSeparator:\.isNewline).last { $0.hasPrefix("KANO_PORT=") }
        let configured = portLine.map { String($0.dropFirst(10)) } ?? ProcessInfo.processInfo.environment["KANO_PORT"] ?? ""
        let port = Int(configured).flatMap { (1...65535).contains($0) ? $0 : nil } ?? 8787
        self.base = URL(string:"http://localhost:\(port)/api/")!
    }
    func endpoint(_ path:String) -> URL {
        if let url = URL(string:path,relativeTo:base)?.absoluteURL { return url }
        let allowed = CharacterSet.urlPathAllowed.union(CharacterSet(charactersIn:"?&=%"))
        let encoded = path.addingPercentEncoding(withAllowedCharacters:allowed) ?? path
        return URL(string:encoded,relativeTo:base)?.absoluteURL ?? base
    }
    var timezoneIdentifier: String { workspace?.config.timezone ?? "Europe/London" }
    var timezone: TimeZone { TimeZone(identifier:timezoneIdentifier) ?? TimeZone(identifier:"Europe/London") ?? .current }
    @Published var activeWorkspaceChat:String?
    var drafts:[String:String] = [:]
    @Published var requestedWorkspace:String?
    @Published var requestedTab:String?
    @Published var searchChat:String?
    @Published var searchSequence:Int?
    @Published var requestedItem:String?
    @Published var destination:String?
    @Published var workspace: Workspace?
    @Published var login = false
    @Published var setup = false
    @Published var paused = false
    @Published var online = true
    @Published var live:[Activity] = []
    @Published var reaction:[String:String] = [:]
    var reactionTimers:[String:Task<Void,Never>] = [:]
    @Published var voiceActivity:[String:String] = [:]
    @Published var google = false
    let googleAuth = GoogleSignIn()
    @Published var error = ""
    @Published var brainTick = 0
    @Published var slashTick = 0
    @Published var deviceTick = 0
    @Published var mcpTick = 0
    @Published var appsTick = 0
    @Published var contextTick = 0
    @Published var playbookTick = 0
    @Published var queues: [String: [QueuedPromptItem]] = [:]
    @Published var handoffNotice: DeviceActionPayload?

    private var chatSubscribers:[String:[UUID:([Line]) -> Void]] = [:]
    private var reconnectSubscribers:[UUID:() -> Void] = [:]
    private var bootstrapTask:Task<Void,Never>?

    func subscribeChat(_ chatId:String, onRows:@escaping ([Line]) -> Void, onReconnect:@escaping () -> Void) -> UUID {
        let token = UUID()
        chatSubscribers[chatId, default: [:]][token] = onRows
        reconnectSubscribers[token] = onReconnect
        return token
    }
    func unsubscribeChat(_ chatId:String, token:UUID) {
        chatSubscribers[chatId]?[token] = nil
        if chatSubscribers[chatId]?.isEmpty == true { chatSubscribers[chatId] = nil }
        reconnectSubscribers[token] = nil
    }
    func dispatchChatRows(_ chatId:String, rows:[Line]) {
        guard let handlers = chatSubscribers[chatId] else { return }
        for handler in handlers.values { handler(rows) }
    }
    func notifyChatReconnect() {
        for handler in reconnectSubscribers.values { handler() }
    }
    static let jsonDecoder = JSONDecoder()

    func scheduleBootstrapRefresh() {
        bootstrapTask?.cancel()
        bootstrapTask = Task { [weak self] in
            try? await Task.sleep(for:.milliseconds(120))
            guard let self, !Task.isCancelled else { return }
            do {
                let snapshot:Workspace = try await self.request("bootstrap")
                guard !Task.isCancelled else { return }
                self.workspace = snapshot
                if self.paused != snapshot.pause.paused { self.paused = snapshot.pause.paused }
                if self.live != snapshot.live { self.live = snapshot.live }
                KanoNotificationCenter.shared.updateDockBadge(from: snapshot)
                KanoQuickBar.shared.refreshReadyStatus()
            } catch {}
        }
    }
    func friendlyError(_ err:Error) -> String {
        if let urlErr = err as? URLError {
            switch urlErr.code {
            case .cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .notConnectedToInternet:
                return "Couldn’t reach Kano Bot. Check that the server is running."
            case .timedOut:
                return "The request timed out. Please try again."
            case .badServerResponse:
                return "Kano Bot returned an unexpected response."
            default: break
            }
        }
        if let cocoa = err as? CocoaError, cocoa.code == .fileReadTooLarge {
            return "That file is too large to upload."
        }
        if err is DecodingError {
            return "Received an unexpected response from Kano Bot."
        }
        return err.localizedDescription
    }
    func report(_ err:Error) {
        if Task.isCancelled || err is CancellationError || err is AuthExpiredError { return }
        let ns = err as NSError
        if ns.domain == NSURLErrorDomain && ns.code == NSURLErrorCancelled { return }
        self.error = friendlyError(err)
    }
    func request<T: Decodable>(_ path: String, _ body: [String:Any]? = nil, method: String? = nil) async throws -> T {
        var req = URLRequest(url: endpoint(path))
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.httpMethod = method ?? (body == nil ? "GET" : "POST")
        req.setValue(ClientDeviceIdentity.name, forHTTPHeaderField: "X-Kano-Device-Name")
        req.setValue(ClientDeviceIdentity.id, forHTTPHeaderField: "X-Kano-Device-Id")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        return try await perform(req)
    }
    func perform<T: Decodable>(_ req: URLRequest) async throws -> T {
        let (data, response) = try await URLSession.shared.data(for: req)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            if status == 401 {
                workspace = nil; login = true; live = []; voiceActivity = [:]
                KanoNotificationCenter.shared.updateDockBadge(from: nil)
                KanoQuickBar.shared.resetReadyStatus()
                throw AuthExpiredError()
            }
            throw NSError(domain: "Kano", code: status, userInfo: [NSLocalizedDescriptionKey:
                (try? Self.jsonDecoder.decode(Failure.self, from: data))?.error ?? "Request failed (\(status))"])
        }
        return try Self.jsonDecoder.decode(T.self, from: data)
    }
    func connect() async {
        do {
            let state: Session = try await request("auth/state")
            setup = state.setupNeeded
            google = state.methods.google
            login = !state.authenticated
            if state.authenticated {
                let snapshot: Workspace = try await request("bootstrap")
                workspace = snapshot
                paused = snapshot.pause.paused
                live = snapshot.live
                error = ""
                KanoNotificationCenter.shared.updateDockBadge(from: snapshot)
                KanoNotificationCenter.shared.syncPreferences()
                KanoQuickBar.shared.refreshReadyStatus()
            } else {
                workspace = nil; drafts = [:]; live = []; voiceActivity = [:]; paused = false
                KanoNotificationCenter.shared.updateDockBadge(from: nil)
                KanoQuickBar.shared.resetReadyStatus()
            }
        } catch { report(error) }
    }
    func markChatRead(_ chatId: String) {
        if var ws = workspace {
            var changed = false
            for (aid, var list) in ws.chats {
                var listChanged = false
                for i in list.indices where list[i].id == chatId && list[i].unread != 0 {
                    list[i].unread = 0
                    listChanged = true
                }
                if listChanged { ws.chats[aid] = list; changed = true }
            }
            for i in ws.agents.indices {
                let aid = ws.agents[i].id
                let count = (ws.chats[aid] ?? [])
                    .filter { !$0.archived && $0.agentId == aid && ($0.kind == "main" || $0.kind == "chat") }
                    .reduce(0) { $0 + $1.unread }
                if ws.agents[i].unread != count { ws.agents[i].unread = count; changed = true }
            }
            for i in ws.notifications.indices where ws.notifications[i].chatId == chatId && !ws.notifications[i].read {
                ws.notifications[i].read = true
                changed = true
            }
            if changed {
                workspace = ws
                KanoNotificationCenter.shared.updateDockBadge(from: ws)
                KanoQuickBar.shared.refreshReadyStatus()
            }
        }
        Task { [weak self] in
            guard let self else { return }
            let _: Receipt? = try? await self.request("chats/" + chatId + "/read", [:])
        }
    }
}

struct ChatView: View {
    private static let columnMaxWidth: CGFloat = 820
    @EnvironmentObject var model: Model
    let chat: Chat
    var compact = false
    let open: (Chat) -> Void
    @Environment(\.controlActiveState) private var activeState
    @State private var lines: [Line] = []
    @State private var entries: [TranscriptEntry] = []
    @FocusState private var composing:Bool
    @State private var draft = ""
    private var canSend:Bool { !draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || !attachments.isEmpty }
    @State private var busy = false
    @State private var viewport = CGRect.zero
    @State private var calling = false
    @State private var profile = false
    @State private var attachments: [FileAttachment] = []
    @State private var droppingFiles = false
    @StateObject private var dictation = Dictation()
    @State private var importing = false
    @State private var recordingAction = false
    @State private var loaded = false
    @State private var missing = false
    @State private var earlier = true
    @State private var loading = false
    @State private var snapshotRunning = false
    @StateObject private var scrollController = TranscriptScrollController()
    @State private var scrollToBottomNonce = 0
    @State private var focusedSequence:Int?
    private var away: Bool { scrollController.away }
    private struct TranscriptTail: Equatable {
        let loaded: Bool
        let seq: Int?
        let updatedSeq: Int?
    }
    private var transcriptTail: TranscriptTail {
        TranscriptTail(loaded: loaded, seq: lines.last?.seq, updatedSeq: lines.last?.updatedSeq)
    }
    @State private var slashCommands: [SlashCommandDTO] = SlashCatalog.fallback
    @State private var serverSupportsOrchestratorSlash = true
    @State private var slashSelectedIndex = 0
    @State private var slashDismissed = false
    @State private var btwOpen = false
    @State private var btwInitialQuestion = ""
    @State private var btwRequestId = 0

    private var filteredSlashCommands: [SlashCommandDTO] {
        guard !slashDismissed else { return [] }
        return SlashCatalog.filter(slashCommands, draft: draft)
    }
    private var orchestratorActive: Bool {
        if let mode = chat.modelOverride?["mode"].display, !mode.isEmpty, mode != "null" {
            return mode == "orchestrator"
        }
        return agent?.orchestratorEnabled == true
    }
    private func selectSlashCommand(_ cmd: SlashCommandDTO) {
        if cmd.name == "btw" {
            draft = ""
            btwInitialQuestion = ""
            btwOpen = true
            slashDismissed = false
            return
        }
        if cmd.name == "clear" || cmd.name == "summarize" || cmd.name == "orchestrator" {
            draft = "/" + cmd.name
            slashDismissed = true
            Task { await send() }
            return
        }
        draft = "/" + cmd.name + " "
        slashDismissed = false
        composing = true
    }
    private func applyLegacyOrchestrator(_ arg: String) async {
        let lower = arg.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let nextMode: String?
        if lower == "reset" || lower == "inherit" || lower == "default" {
            nextMode = nil
        } else if lower == "on" || lower == "enable" || lower == "true" {
            nextMode = "orchestrator"
        } else if lower == "off" || lower == "disable" || lower == "false" {
            nextMode = "default"
        } else {
            nextMode = orchestratorActive ? "default" : "orchestrator"
        }
        do {
            var override: [String: String] = [:]
            if let existing = chat.modelOverride {
                for key in ["provider", "model", "effort"] {
                    let val = existing.string(key)
                    if !val.isEmpty { override[key] = val }
                }
            }
            if let nextMode { override["mode"] = nextMode }
            let payload: Any = override.isEmpty ? NSNull() : override
            let _: Receipt = try await model.request("chats/\(chat.id)", ["modelOverride": payload], method: "PATCH")
            draft = ""; attachments = []; slashDismissed = false
            focusedSequence = nil
            scrollController.pinToBottom()
            scrollToBottomNonce += 1
            model.scheduleBootstrapRefresh()
            await fetchSnapshot()
            if scrollController.pinned { scrollToBottomNonce += 1 }
        } catch {
            model.report(error)
        }
    }

    private var running: Bool {
        let activeStates = ["running", "queued", "waiting"]
        // A group chat has one live entry per agent; any of them working counts.
        let entries = model.live.filter { $0.chatId == chat.id }
        if !entries.isEmpty {
            return entries.contains { activeStates.contains($0.state ?? "") }
        }
        return snapshotRunning
    }
    private var streamingSequence: Int? {
        guard !compact && running else { return nil }
        return lines.last(where: { $0.body.role == "assistant" && $0.body.streaming == true })?.seq
    }
    var agent: Agent? { model.workspace?.agents.first { $0.id == chat.agentId } }
    var userBubble:Color {
        Agent.actionColours[agent?.avatarColor ?? ""].map(Color.init(hex24:)) ?? .surface(0x33302B,0x4A463F)
    }
    private func setLines(_ next: [Line]) {
        lines = next
        entries = TranscriptEntry.entries(next)
    }
    private func applySnapshot(_ current: ChatSnapshot) {
        let first = current.rows.first?.seq ?? 0
        var merged = Dictionary(lines.filter { $0.seq < first }.map { ($0.seq, $0) }, uniquingKeysWith: { _, new in new })
        for row in current.rows {
            if let existing = merged[row.seq], existing.updatedSeq > row.updatedSeq { continue }
            merged[row.seq] = row
        }
        setLines(merged.values.sorted { $0.seq < $1.seq })
        if let q = current.queue {
            model.queues[chat.id] = q
        }
        loaded = true
        missing = false
        snapshotRunning = current.live.contains { ["running","queued","waiting"].contains($0.state ?? "") }
    }
    private func applyRowUpdates(_ updates: [Line]) {
        guard !updates.isEmpty else { return }
        if updates.count == 1 {
            let row = updates[0]
            if let last = lines.last {
                if row.seq == last.seq {
                    guard row.updatedSeq >= last.updatedSeq else { return }
                    lines[lines.count - 1] = row
                    if !TranscriptEntry.updateTail(row, in: &entries) {
                        entries = TranscriptEntry.entries(lines)
                    }
                    return
                }
                if row.seq > last.seq {
                    let prevCreated = last.createdAt
                    lines.append(row)
                    TranscriptEntry.append(row, previousCreatedAt: prevCreated, into: &entries)
                    return
                }
            } else {
                lines = [row]
                entries = TranscriptEntry.entries(lines)
                return
            }
        }
        var merged = Dictionary(lines.map { ($0.seq, $0) }, uniquingKeysWith: { _, new in new })
        for row in updates where row.updatedSeq >= (merged[row.seq]?.updatedSeq ?? 0) {
            merged[row.seq] = row
        }
        setLines(merged.values.sorted { $0.seq < $1.seq })
    }
    private func fetchSnapshot() async {
        do {
            let current: ChatSnapshot = try await model.request("chats/" + chat.id)
            applySnapshot(current)
        } catch {
            if Task.isCancelled || error is CancellationError || error is AuthExpiredError { return }
            if (error as NSError).code == 404 {
                loaded = true
                missing = true
                return
            }
            if !loaded { loaded = true }
            model.report(error)
        }
    }
    func send() async {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, (!trimmed.isEmpty || !attachments.isEmpty) else { return }
        if attachments.isEmpty && (trimmed == "/btw" || trimmed.lowercased().hasPrefix("/btw ")) {
            let q = trimmed.count > 4 ? String(trimmed.dropFirst(4)).trimmingCharacters(in: .whitespacesAndNewlines) : ""
            draft = ""
            slashDismissed = false
            btwInitialQuestion = q
            if !q.isEmpty { btwRequestId += 1 }
            btwOpen = true
            return
        }
        if attachments.isEmpty && (trimmed.lowercased() == "/orchestrator" || trimmed.lowercased().hasPrefix("/orchestrator ")) && !serverSupportsOrchestratorSlash {
            let arg = trimmed.count > 13 ? String(trimmed.dropFirst(13)) : ""
            busy = true
            defer { busy = false; composing = true }
            await applyLegacyOrchestrator(arg)
            return
        }
        focusedSequence = nil
        scrollController.pinToBottom()
        scrollToBottomNonce += 1
        busy = true
        defer { busy = false; composing = true }
        do {
            let _: Receipt = try await model.request("chats/\(chat.id)/messages", ["text":draft,"attachmentIds":attachments.map(\.id)])
            draft = ""; attachments = []; slashDismissed = false
            await fetchSnapshot()
            if scrollController.pinned { scrollToBottomNonce += 1 }
        } catch { model.report(error) }
    }
    func queuePrompt() async {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, (!trimmed.isEmpty || !attachments.isEmpty) else { return }
        let savedDraft = draft
        let savedAttachments = attachments
        busy = true
        draft = ""; attachments = []; slashDismissed = false
        defer { busy = false; composing = true }
        do {
            let res: QueueListResponse = try await model.request("chats/\(chat.id)/queue", ["text": savedDraft, "attachmentIds": savedAttachments.map(\.id)])
            model.queues[chat.id] = res.items
        } catch {
            if draft.isEmpty { draft = savedDraft }
            if attachments.isEmpty { attachments = savedAttachments }
            model.report(error)
        }
    }
    func runQueuedPrompt(_ item: QueuedPromptItem) {
        Task {
            do {
                let res: QueueListResponse = try await model.request("chats/\(chat.id)/queue/\(item.id)/run", [:])
                model.queues[chat.id] = res.items
            } catch { model.report(error) }
        }
    }
    func removeQueuedPrompt(_ item: QueuedPromptItem) {
        Task {
            do {
                let res: QueueListResponse = try await model.request("chats/\(chat.id)/queue/\(item.id)", nil, method: "DELETE")
                model.queues[chat.id] = res.items
            } catch { model.report(error) }
        }
    }
    func editQueuedPrompt(_ item: QueuedPromptItem) {
        Task {
            do {
                let res: QueueListResponse = try await model.request("chats/\(chat.id)/queue/\(item.id)", nil, method: "DELETE")
                model.queues[chat.id] = res.items
                if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    draft = item.text
                } else {
                    draft = item.text + "\n" + draft
                }
                for file in item.attachments where !attachments.contains(where: { $0.id == file.id }) {
                    if attachments.count < 8 { attachments.append(file) }
                }
                composing = true
            } catch { model.report(error) }
        }
    }
    func runAllQueuedPrompts() {
        Task {
            do {
                let res: QueueListResponse = try await model.request("chats/\(chat.id)/queue/run", [:])
                model.queues[chat.id] = res.items
            } catch { model.report(error) }
        }
    }
    func clearQueuedPrompts() {
        Task {
            do {
                let _: Receipt = try await model.request("chats/\(chat.id)/queue", nil, method: "DELETE")
                model.queues[chat.id] = []
            } catch { model.report(error) }
        }
    }
    func emptyDescription(_ agent:Agent) -> String {
        switch chat.kind {
        case "main": return "It is always here. Start other chats from \(agent.name)’s workspace for separate pieces of work; they share \(agent.name)’s memory but keep their own conversation."
        case "group": return "Mention an agent with @ to choose who answers."
        case "team": return "When these two agents ask each other for help, the whole exchange appears here."
        default: return "A separate conversation with the same \(agent.name)."
        }
    }
    @ViewBuilder var starters:some View {
        ForEach(["What can you help me with?","What do you remember about me?","Start my LifeOS review.", "Check the weather for today."],id:\.self) { text in
            Button { draft = text; composing = true } label: {
                Text(text).padding(7).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }
    }
    private var activeLiveEntry: Activity? {
        let here = model.live.filter { $0.chatId == chat.id }
        if ["group", "team"].contains(chat.kind) {
            return here.first { ["running", "waiting", "queued", "paused"].contains($0.state ?? "") }
        }
        return here.first { ["running", "waiting", "queued", "paused"].contains($0.state ?? "") }
            ?? model.live.first { $0.agentId == chat.agentId && ["running", "waiting", "queued", "paused"].contains($0.state ?? "") }
    }
    private var agentAccent: Color {
        agent?.adaptiveAccent ?? Color.surface(0x33302B, 0xD9D4C8)
    }
    @ViewBuilder var header: some View {
        if !compact, let agent {
            let accent = agent.adaptiveAccent
            let live = activeLiveEntry
            let liveText: String? = {
                if let l = live {
                    if l.state == "running" { return l.activity?.text ?? "Thinking" }
                    if l.state == "waiting" { return l.activity?.text ?? "Waiting for your answer" }
                    if l.state == "queued" { return model.paused ? "Paused before starting" : "Queued" }
                    if l.state == "paused" { return "Paused" }
                }
                if agent.status == "needs_model" { return "Choose a model to get started" }
                if agent.status == "error" { return "Needs attention" }
                if agent.status == "provisioning" { return "Getting ready" }
                return nil
            }()
            let isWaiting = live?.state == "waiting" || agent.status == "needs_model" || agent.status == "error"
            let isActive = live?.state == "running" || live?.state == "queued" || live?.state == "waiting"

            VStack(spacing: 0) {
                HStack(spacing: 10) {
                    Button { profile.toggle() } label: {
                        HStack(spacing: 8) {
                            ChatPortrait(chat: chat, agent: agent, size: 24, still: true, interactiveHover: true)
                            HStack(spacing: 0) {
                                Text("~/").foregroundStyle(accent.opacity(0.88)).accessibilityHidden(true)
                                Text((["group", "team"].contains(chat.kind) ? chat.title : agent.name).uppercased())
                                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                        }
                        .padding(.horizontal, 6).padding(.vertical, 4)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open " + agent.name + " workspace")
                    .help(profile ? "Close workspace" : "Open " + agent.name + " workspace")

                    if let liveText {
                        HStack(spacing: 6) {
                            Rectangle()
                                .fill(isWaiting ? Color.orange : (live?.state == "running" ? Color.green : Color.secondary))
                                .frame(width: 6, height: 6)
                            Text(liveText)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(isWaiting ? Color.orange : .secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            if isActive, let targetChatId = live?.chatId {
                                Button {
                                    Task {
                                        do {
                                            let _: Receipt = try await model.request("chats/\(targetChatId)/stop", [:])
                                            await fetchSnapshot()
                                        } catch { model.report(error) }
                                    }
                                } label: {
                                    Image(systemName: "xmark")
                                        .font(.system(size: 9.5, weight: .semibold))
                                        .frame(width: 18, height: 18)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Stop")
                                .help("Stop")
                            }
                        }
                        .padding(.leading, 8).padding(.trailing, isActive ? 3 : 8).padding(.vertical, 3)
                        .background(Color.floating)
                        .border(isWaiting ? Color.orange.opacity(0.6) : Color.primary.opacity(0.18))
                    }

                    Spacer(minLength: 8)

                    Button { profile.toggle() } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "sidebar.right")
                                .font(.system(size: 11.5))
                                .foregroundStyle(profile ? accent : Color.primary)
                            Text(["group", "team"].contains(chat.kind) ? "Details" : "Workspace")
                                .font(.system(size: 12, design: .monospaced))
                        }
                        .padding(.horizontal, 9).padding(.vertical, 5)
                        .background {
                            ZStack {
                                Color.floating
                                if profile { accent.opacity(0.12) }
                            }
                        }
                        .foregroundStyle(Color.primary)
                        .border(profile ? accent.opacity(0.58) : Color.primary.opacity(0.25))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(profile ? "Close workspace" : "Open workspace")

                    ChatMenu(chat: chat)
                        .fixedSize()
                        .padding(.horizontal, 7).padding(.vertical, 5)
                        .background(Color.floating)
                        .border(Color.primary.opacity(0.22))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(Color.canvas)
                Rectangle()
                    .fill(agent.hasCustomAccent ? accent.opacity(0.28) : Color.primary.opacity(0.14))
                    .frame(height: 1)
            }
        }
    }
    @ViewBuilder var transcript:some View {
            let watched = streamingSequence
            ScrollViewReader { reader in
                let scrollToLatest: () -> Void = {
                    if !scrollController.hasLiveBottomSentinel {
                        reader.scrollTo("transcript-bottom", anchor: .bottom)
                    }
                    scrollController.scrollToBottomNow()
                    scrollController.scheduleScrollToBottom()
                    DispatchQueue.main.async {
                        guard scrollController.pinned, !loading, model.searchChat != chat.id else { return }
                        if !scrollController.hasLiveBottomSentinel {
                            reader.scrollTo("transcript-bottom", anchor: .bottom)
                        }
                        scrollController.scrollToBottomNow()
                    }
                }
                ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if !loaded { ProgressView("Loading the conversation…").foregroundStyle(.secondary).frame(maxWidth:.infinity,alignment:.center).padding(.vertical,28) }
                    if loaded && missing {
                        VStack(spacing:10) {
                            Text("This conversation is no longer available.").font(.headline)
                            Text("It may have been archived or removed.").foregroundStyle(.secondary)
                        }.frame(maxWidth:.infinity,minHeight:max(200,viewport.height - 36)).padding(.horizontal,10)
                    } else if loaded && lines.isEmpty, let agent {
                        VStack(spacing:12) {
                            CharacterPortrait(agent:agent,size:compact ? 52 : 80,still:true,interactiveHover:true)
                            Text(chat.kind == "main" ? "This is your Main chat with " + agent.name : chat.title).font(.headline)
                            Text(emptyDescription(agent)).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth:400)
                            if ["main","chat"].contains(chat.kind), agent.status == "ready" {
                                ViewThatFits(in:.horizontal) { HStack { starters }; VStack { starters } }
                            }
                        }.frame(maxWidth:.infinity,minHeight:max(200,viewport.height - 36)).padding(.horizontal,10)
                    }
                    if let first = lines.first, first.seq > 1, earlier {
                        Button { loading = true; scrollController.unpin(); Task {
                            defer { loading = false }
                            do {
                                let old:[Line] = try await model.request("chats/\(chat.id)/rows?before=\(first.seq)")
                                earlier = old.count >= 120
                                var updated = lines
                                updated.insert(contentsOf:old,at:0)
                                setLines(updated)
                                reader.scrollTo(first.id,anchor:.top)
                            } catch { model.report(error) }
                        } } label: {
                            Text("Show earlier messages")
                                .font(.system(size:12,design:.monospaced))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal,8).padding(.vertical,4)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain).disabled(loading).frame(maxWidth:.infinity,alignment:.center)
                    }
                    ForEach(entries) { item in
                        VStack(alignment:.leading,spacing:8) {
                            if item.divider { Text(Date(timeIntervalSince1970:item.first.createdAt/1000).formatted(date:.abbreviated,time:.shortened)).font(.system(size:11,design:.monospaced)).foregroundStyle(.secondary).frame(maxWidth:.infinity) }
                            if item.steps.isEmpty { TranscriptBubble(watchesStream:item.first.seq == watched,line:item.first,chat:chat) }
                            else { TranscriptSteps(rows:item.steps,focused:focusedSequence) }
                        }.frame(maxWidth:.infinity,alignment:.leading).id(item.id)
                    }
                    Color.clear.frame(height:12)
                        .background(TranscriptBottomAnchor(controller: scrollController))
                        .id("transcript-bottom")
                }.frame(maxWidth: Self.columnMaxWidth, alignment: .leading).padding(.horizontal, 16).padding(.top, 12).frame(maxWidth: .infinity, alignment: .center).background(TranscriptScrollAnchor(controller: scrollController))
            }.defaultScrollAnchor(.bottom)
                .onChange(of: transcriptTail) { _, tail in
                    if tail.loaded, scrollController.pinned, !loading, model.searchChat != chat.id {
                        scrollToLatest()
                    }
                }
                .onChange(of: scrollToBottomNonce) { _, _ in
                    guard !loading, model.searchChat != chat.id else { return }
                    scrollController.pinToBottom()
                    scrollToLatest()
                }
                .overlay(alignment:.bottom) { if away { Button { scrollController.pinToBottom(); scrollToLatest() } label:{ Image(systemName:"arrow.down").padding(7).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel("Jump to latest").help("Jump to latest").padding(7) } }
                .task(id:loaded && model.searchChat == chat.id ? model.searchSequence : nil) {
                    guard loaded, model.searchChat == chat.id, let seq = model.searchSequence else { return }
                    do {
                        while let begin = lines.first?.seq, begin > seq {
                            let page:[Line] = try await model.request("chats/\(chat.id)/rows?before=\(begin)&limit=500")
                            try Task.checkCancellation()
                            guard !page.isEmpty else { break }
                            let start = lines.first?.seq ?? .max
                            let older = page.filter { $0.seq < start }; guard !older.isEmpty else { break }
                            var updated = lines
                            updated.insert(contentsOf:older,at:0)
                            setLines(updated)
                        }
                        if let found = entries.first(where:{$0.id == seq || $0.steps.contains(where:{$0.seq == seq})}) {
                            scrollController.unpin()
                            focusedSequence = seq; reader.scrollTo(found.id,anchor:.center)
                        }
                        model.searchChat = nil; model.searchSequence = nil
                    } catch { model.report(error) }
                }
            }
            .background { GeometryReader { geo in Color.clear.onAppear { viewport = geo.frame(in:.global) }.onChange(of:geo.frame(in:.global)) { _,rect in viewport = rect } } }
    }
    @ViewBuilder var mentions:some View {
            if ["group","team"].contains(chat.kind) {
                let ids = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap{$0})
                let names = (model.workspace?.agents.filter { ids.contains($0.id) }.map(\.name) ?? []) + (chat.kind == "group" ? ["all"] : [])
                ScrollView(.horizontal) { HStack { ForEach(names,id:\.self) { name in Button("@" + name) { draft += (draft.isEmpty || draft.hasSuffix(" ") ? "" : " ") + "@" + name + " "; composing = true } } } }.frame(maxWidth: Self.columnMaxWidth, alignment: .leading).padding(.horizontal, 16).frame(maxWidth: .infinity, alignment: .center)
            }
    }
    private var draftField:some View {
        let prompt = model.paused ? "Agents are paused. Messages wait until you resume." : !attachments.isEmpty ? "Add a message, or hit send (⌘↩ to queue)" : chat.kind == "group" ? "Message the group, @mention who should answer" : "Message " + (agent?.name ?? "") + " (↩ send · ⌘↩ queue · / commands)"
        // Measure the bound draft at the editor's wrapping width. A focused field
        // can scroll its caret without reporting a new intrinsic height.
        return Text(verbatim:draft + "\u{200B}")
            .lineLimit(6).padding(.horizontal,5).padding(.vertical,3)
            .frame(maxWidth:.infinity,alignment:.leading)
            .fixedSize(horizontal:false,vertical:true)
            .hidden().accessibilityHidden(true)
            .overlay {
                TextEditor(text:$draft)
                    .scrollContentBackground(.hidden)
                    .background(ComposerDropGuard())
                    .focused($composing).disabled(busy)
                    .accessibilityLabel(prompt)
                    .onKeyPress(keys:[.upArrow, .downArrow, .tab, .escape, .return],phases:.down) { key in
                        if key.key == .return && key.modifiers.contains(.command) && !key.modifiers.contains(.shift) {
                            guard !dictation.recording, !recordingAction else { return .ignored }
                            if let tv = NSApp.keyWindow?.firstResponder as? NSTextView, tv.hasMarkedText() { return .ignored }
                            slashDismissed = true
                            Task { await queuePrompt() }
                            return .handled
                        }
                        let matches = filteredSlashCommands
                        if !matches.isEmpty {
                            let current = min(slashSelectedIndex, matches.count - 1)
                            if key.key == .upArrow {
                                slashSelectedIndex = (current - 1 + matches.count) % matches.count
                                return .handled
                            }
                            if key.key == .downArrow {
                                slashSelectedIndex = (current + 1) % matches.count
                                return .handled
                            }
                            if key.key == .escape {
                                slashDismissed = true
                                return .handled
                            }
                            if key.key == .tab {
                                let idx = min(slashSelectedIndex, matches.count - 1)
                                selectSlashCommand(matches[idx])
                                return .handled
                            }
                            if key.key == .return && key.modifiers.isEmpty {
                                let idx = min(slashSelectedIndex, matches.count - 1)
                                selectSlashCommand(matches[idx])
                                return .handled
                            }
                        }
                        if key.key == .return {
                            guard key.modifiers.isEmpty, !dictation.recording, !recordingAction else { return .ignored }
                            if let tv = NSApp.keyWindow?.firstResponder as? NSTextView, tv.hasMarkedText() { return .ignored }
                            Task { await send() }; return .handled
                        }
                        return .ignored
                    }
            }
            .overlay(alignment:.topLeading) {
                if draft.isEmpty {
                    Text(prompt).foregroundStyle(.secondary).lineLimit(1)
                        .padding(.horizontal,5)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .font(.system(size:14,design:.monospaced))
    }
    private func handleDroppedProviders(_ providers: [NSItemProvider]) -> Bool {
        guard chat.kind != "team", !missing else { return false }
        let relevant = providers.filter {
            $0.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
                || $0.hasItemConformingToTypeIdentifier(UTType.image.identifier)
        }
        guard !relevant.isEmpty else { return false }
        let remaining = max(0, 8 - attachments.count)
        guard remaining > 0 else { return true }
        busy = true
        Task {
            defer { busy = false; composing = true }
            let loaded = await DroppedAttachmentLoader.loadFiles(from: relevant, limit: remaining)
            for item in loaded {
                defer { if item.isTemporary { try? FileManager.default.removeItem(at: item.url) } }
                let scoped = item.isTemporary ? false : item.url.startAccessingSecurityScopedResource()
                defer { if scoped { item.url.stopAccessingSecurityScopedResource() } }
                do {
                    let uploaded: [FileAttachment] = try await model.upload("chats/\(chat.id)/attachments", file: item.url, limit: 20 * 1024 * 1024)
                    attachments += uploaded
                } catch {
                    model.report(error)
                }
            }
        }
        return true
    }
    private var attachButton:some View {
                Button { importing = true } label: { Image(systemName:"plus").frame(width:32,height:32).background(Color.canvas.opacity(0.7),in:RoundedRectangle(cornerRadius:0)).contentShape(Rectangle()) }.help("Attach files").disabled(busy || attachments.count >= 8)
    }
    @ViewBuilder var composer:some View {
        VStack(alignment:.leading,spacing:6) {
            if !attachments.isEmpty {
                ScrollView(.horizontal) {
                    HStack(spacing:8) { ForEach(attachments) { file in
                        DraftAttachment(file:file) { attachments.removeAll { $0.id == file.id } }
                    } }.padding(.vertical,2)
                }.scrollIndicators(.hidden).disabled(busy)
            }
            HStack(alignment:.bottom,spacing:8) {
                attachButton
                Text(">").font(.system(size:14,weight:.bold,design:.monospaced)).foregroundStyle(agentAccent).frame(maxHeight:.infinity,alignment:.top).padding(.top,5).accessibilityHidden(true)
                draftField.padding(.vertical,4)
                Button {
                    recordingAction = true
                    Task {
                        defer { recordingAction = false }
                        do {
                            if dictation.recording { let words = try await dictation.finish(model); draft += (draft.isEmpty ? "" : " ") + words }
                            else { try await dictation.start() }
                        } catch { model.report(error) }
                    }
                } label: { Image(systemName: dictation.recording ? "stop.circle.fill" : "mic").frame(width:32,height:32).contentShape(Rectangle()) }.help("Dictate a message").disabled(recordingAction || busy)
                if canSend {
                    Button { Task { await queuePrompt() } } label: {
                        Image(systemName: "text.badge.plus")
                            .frame(width: 32, height: 32)
                            .overlay {
                                Rectangle()
                                    .strokeBorder(Color.primary.opacity(0.55), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                                    .allowsHitTesting(false)
                            }
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Add to prompt queue")
                    .help("Add to prompt queue (⌘↩)")
                    .disabled(busy || dictation.recording || recordingAction)
                }
                if running && !canSend { Button { Task { do { let _:Receipt = try await model.request("chats/" + chat.id + "/stop",[:]); await fetchSnapshot() } catch { model.report(error) } } } label:{ Image(systemName:"stop.fill").frame(width:32,height:32).contentShape(Rectangle()) }.help("Stop").disabled(busy) }
                else if let agent, ["main","chat"].contains(chat.kind), !canSend {
                    Button { calling = true } label: { Image(systemName:"waveform").frame(width:32,height:32).foregroundStyle(.white).background(userBubble,in:RoundedRectangle(cornerRadius:0)).contentShape(Rectangle()) }.help("Call " + agent.name).disabled(dictation.recording || recordingAction)
                } else { Button { Task { await send() } } label: { Image(systemName:"arrow.up").fontWeight(.bold).frame(width:32,height:32).foregroundStyle(.white).background(userBubble,in:RoundedRectangle(cornerRadius:0)).contentShape(Rectangle()) }.buttonStyle(.plain).accessibilityLabel("Send").help("Send (↩)").disabled(busy || dictation.recording || recordingAction || !canSend) }
            }
        }.fixedSize(horizontal:false,vertical:true).layoutPriority(1).buttonStyle(.plain).textFieldStyle(.plain).padding(.horizontal,8).padding(.vertical,7).background(Color.floating)
             .overlay {
                 let borderColor = droppingFiles
                     ? agentAccent.opacity(0.95)
                     : (composing ? agentAccent.opacity(0.65) : Color.primary.opacity(0.3))
                 Rectangle().strokeBorder(borderColor, lineWidth: droppingFiles ? 1.5 : 1).allowsHitTesting(false)
             }
             .overlay(alignment: .leading) {
                 if composing && !droppingFiles {
                     Rectangle().fill(agentAccent).frame(width: 2).allowsHitTesting(false)
                 }
             }
             .frame(maxWidth: Self.columnMaxWidth).padding(.horizontal, 16).padding(.bottom, 12).padding(.top, 6)
             .frame(maxWidth: .infinity, alignment: .center)
    }
    var body:some View {
        VStack(spacing:0) {
            header
            transcript
            if chat.kind != "team" && !missing {
                mentions
                VStack(spacing: 4) {
                    if btwOpen {
                        BtwPopoutView(chat: chat, agentName: agent?.name ?? "Agent", initialQuestion: btwInitialQuestion, requestId: btwRequestId) {
                            btwOpen = false
                            btwInitialQuestion = ""
                            composing = true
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
                    AutomationBarView(chatId: chat.id)
                    PromptQueueTray(
                        chatId: chat.id,
                        items: model.queues[chat.id] ?? [],
                        busy: running,
                        onRunOne: { runQueuedPrompt($0) },
                        onEdit: { editQueuedPrompt($0) },
                        onRemove: { removeQueuedPrompt($0) },
                        onRunAll: { runAllQueuedPrompts() },
                        onClearAll: { clearQueuedPrompts() }
                    )
                }
                .frame(maxWidth: Self.columnMaxWidth + 32)
                .frame(maxWidth: .infinity, alignment: .center)
                composer
            }
        }
        .onDrop(of: [.fileURL, .image], isTargeted: $droppingFiles) { providers in
            handleDroppedProviders(providers)
        }
        .overlay {
            if droppingFiles && chat.kind != "team" && !missing {
                ZStack {
                    Color.canvas.opacity(0.82)
                    Text("Drop images or files to attach")
                        .font(.system(size: 13, weight: .medium, design: .monospaced))
                        .padding(.horizontal, 14).padding(.vertical, 8)
                        .background(Color.floating)
                        .border(Color.primary.opacity(0.45))
                }
                .overlay {
                    Rectangle().strokeBorder(Color.primary.opacity(0.8), style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                }
                .padding(10)
                .allowsHitTesting(false)
            }
        }
        .onAppear {
            draft = model.drafts[chat.id] ?? ""
            if !compact {
                composing = true
                if chat.kind == "main" {
                    let saved = UserDefaults.standard.object(forKey:"kano.workspace.open." + chat.agentId) as? Bool
                    profile = saved ?? (model.workspace?.ui["workspaces"][chat.agentId]["open"].display == "true")
                }
            }
        }.onChange(of:profile) { _,opened in
            if !compact, chat.kind == "main" { UserDefaults.standard.set(opened,forKey:"kano.workspace.open." + chat.agentId) }
        }
        .onChange(of:draft) { _,text in
            model.drafts[chat.id] = text.isEmpty ? nil : text
            if slashDismissed && !text.trimmingCharacters(in: .whitespaces).hasPrefix("/") { slashDismissed = false }
            slashSelectedIndex = 0
        }
        .task {
            struct SlashResp: Decodable { let commands: [SlashCommandDTO] }
            if let resp: SlashResp = try? await model.request("slash/commands"), !resp.commands.isEmpty {
                let hasOrchestrator = resp.commands.contains { $0.name == "orchestrator" }
                serverSupportsOrchestratorSlash = hasOrchestrator
                if hasOrchestrator {
                    slashCommands = resp.commands
                } else {
                    var merged = resp.commands
                    if let orchCmd = SlashCatalog.fallback.first(where: { $0.name == "orchestrator" }) {
                        let insertIdx = merged.firstIndex(where: { $0.name == "btw" }).map { $0 + 1 } ?? 0
                        merged.insert(orchCmd, at: insertIdx)
                    }
                    slashCommands = merged
                }
            }
        }
        .background(Color.canvas).navigationTitle(chat.title)
        .sheet(isPresented:$calling) { if let agent { CallView(chat:chat,agent:agent) } }
        .modifier(WorkspaceInspector(compact:compact,profile:$profile,agent:agent,open:open,chat:chat))
        .onChange(of:model.requestedWorkspace,initial:true) { _,id in
            if !compact, id == chat.id { profile = true; model.requestedWorkspace = nil }
        }
        .onChange(of:model.requestedTab,initial:true) { _,key in
            if !compact, let key, key == "Context" || key.hasPrefix("app:") || model.workspace?.chats[chat.agentId]?.contains(where:{$0.id == key}) == true { profile = true }
        }
        .fileImporter(isPresented:$importing,allowedContentTypes:[.data],allowsMultipleSelection:true) { result in
            guard case .success(let urls) = result else { return }
            busy = true
            Task {
                defer { busy = false }
                do {
                    for url in urls.prefix(8 - attachments.count) {
                        let scoped = url.startAccessingSecurityScopedResource()
                        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                        let uploaded: [FileAttachment] = try await model.upload("chats/\(chat.id)/attachments",file:url,limit:20*1024*1024)
                        attachments += uploaded
                    }
                } catch { model.report(error) }
            }
        }.onDisappear { dictation.cancel() }
        .task(id: "\(chat.id):\(chat.unread):\(model.workspace?.notifications.contains { $0.chatId == chat.id && !$0.read } == true):\(activeState == .key || activeState == .active):\(away)") {
            let hasUnreadNotice = model.workspace?.notifications.contains { $0.chatId == chat.id && !$0.read } == true
            guard activeState == .key || activeState == .active, !away, chat.unread > 0 || hasUnreadNotice else { return }
            do {
                try await Task.sleep(for: .milliseconds(150))
                model.markChatRead(chat.id)
            } catch {}
        }
        .task(id: chat.id) {
            setLines([])
            loaded = false
            missing = false
            earlier = true
            focusedSequence = nil
            scrollController.resetForChat(pinned: model.searchChat != chat.id)
            let token = model.subscribeChat(chat.id, onRows: { updates in
                applyRowUpdates(updates)
            }, onReconnect: {
                Task { await fetchSnapshot() }
            })
            defer { model.unsubscribeChat(chat.id, token: token) }
            await fetchSnapshot()
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3600))
            }
        }
    }
}
struct WorkList: View {
    let section: String
    @EnvironmentObject var model: Model
    @State private var items: [Item]?
    @State private var operating = false
    @State private var focusedItem:Item?
    @State private var scheduleIssues = ""
    @State private var loadError = ""
    private struct WorkEditTarget: Identifiable {
        let id = UUID()
        let item: Item?
    }
    private struct AdoptTarget: Identifiable {
        let id = UUID()
        let experiment: String
        let variant: Item.Variant
    }
    private struct MilestoneReviewTarget: Identifiable {
        let id = UUID()
        let item: Item
        let step: Item.Step
    }
    @State private var editorTarget: WorkEditTarget?
    @State private var adoptTarget: AdoptTarget?
    @State private var reviewTarget: MilestoneReviewTarget?
    @State private var evidence = ""
    @State private var addingStep:Item?
    @State private var stepText = ""
    @State private var routineMode = "scheduled"
    @State private var addingEventTrigger = false
    @State private var addingWatcher = false
    @State private var addingPlaybook = false
    @State private var convertingRoutine: Item?
    @State private var routineMenuId: String?

    private func isPollingRoutine(_ item: Item) -> Bool {
        if let hint = item.pollingHint {
            if case .object = hint { return true }
        }
        let sched = ((item.schedule ?? "") + " " + (item.scheduleDisplay ?? "")).lowercased()
        let text = ((item.name ?? "") + " " + (item.prompt ?? "")).lowercased()
        let frequent = sched.contains("*/") || sched.contains("every minute") || sched.contains("every 2") || sched.contains("every 5") || sched.contains("every 10") || sched.contains("every 15") || sched.contains("every 30")
        let looksLikeWatch = text.contains("check ") || text.contains("watch ") || text.contains("poll") || text.contains("inbox") || text.contains("gmail") || text.contains("github") || text.contains("slack") || text.contains("linear") || text.contains("stripe") || text.contains("sentry")
        return frequent && looksLikeWatch
    }

    func saveSteps(_ item:Item, toggle:String? = nil, append:String? = nil) {
        var steps:[[String:Any]] = (item.nextSteps ?? []).map { ["id":$0.id,"text":$0.text,"done":$0.id == toggle ? !$0.done : $0.done,"evidence":$0.id == toggle ? evidence : ($0.evidence ?? ""),"suggestedBy":$0.suggestedBy ?? "owner"] }
        if let append { steps.append(["text":append,"done":false]) }
        operating = true
        Task { defer { operating = false }; do { let _:Receipt = try await model.request("goals/" + item.id,["nextSteps":steps],method:"PATCH"); _ = await load() } catch { model.report(error) } }
    }
    func runRequest(_ path: String, _ body: [String:Any] = [:], method: String = "POST") {
        operating = true
        Task {
            defer { operating = false }
            do { let _: Receipt = try await model.request(path, body, method: method); _ = await load() }
            catch { model.report(error) }
        }
    }
    func action(_ label: String, _ path: String, _ body: [String:Any] = [:], method: String = "POST") -> some View {
        Button(label) { runRequest(path, body, method: method) }.disabled(operating)
    }
    @ViewBuilder func controls(_ item: Item) -> some View {
        if section == "Goals" {
            ForEach(item.nextSteps ?? []) { step in VStack(alignment:.leading) {
                Button { evidence = step.evidence ?? ""; reviewTarget = MilestoneReviewTarget(item: item, step: step) } label: { Label(step.text,systemImage:step.done ? "checkmark.circle.fill" : "circle") }.disabled(operating)
                if let evidence = step.evidence, !evidence.isEmpty { DisclosureGroup("Evidence") { Text(evidence).textSelection(.enabled) } }
            } }
            HStack { Button("Add milestone") { addingStep = item; stepText = "" }.disabled(operating); Button("Edit goal") { editorTarget = WorkEditTarget(item: item) }.disabled(operating) }
            HStack {
                action(item.status == "done" ? "Reopen goal" : "Complete goal","goals/\(item.id)",["status":item.status == "done" ? "active" : "done"],method:"PATCH")
                action("Suggest next step","goals/\(item.id)/suggest")
                action(item.status == "paused" ? "Resume" : "Pause","goals/\(item.id)",["status":item.status == "paused" ? "active" : "paused"],method:"PATCH")
            }
        } else if section == "Routines", let agent = item.agentId {
            HStack(spacing: 12) {
                if let at = item.nextRunAt {
                    let tz = model.timezone
                    let tzLabel = model.timezoneIdentifier.split(separator: "/").last.map { String($0).replacingOccurrences(of: "_", with: " ") } ?? model.timezoneIdentifier
                    Text("Next · " + Date(timeIntervalSince1970:at/1000).formatted(Date.FormatStyle(date:.abbreviated,time:.shortened,locale:Locale(identifier:"en_GB"),timeZone:tz)) + " " + tzLabel)
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                if item.continuity == true {
                    Text("Continuity on").font(.caption.monospaced()).foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.sidebar, in: RoundedRectangle(cornerRadius: 0))
                }
                if let execution = item.execution {
                    Label(execution.string("status"),systemImage:"clock").font(.caption)
                }
            }
            if let error = item.lastError { Text(error).font(.caption).foregroundStyle(.red) }

            if isPollingRoutine(item) {
                HStack(spacing: 10) {
                    Text("Looks like a frequent polling loop — an event trigger runs instantly without idle checks.")
                        .font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Convert →") { convertingRoutine = item }.disabled(operating)
                }
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.18))
            }

            HStack(spacing: 8) {
                action("Run now","routines/\(item.id)/run?agentId=\(agent)")
                action(item.enabled == true ? "Pause" : "Resume","routines/\(item.id)?agentId=\(agent)",["enabled": item.enabled != true],method:"PATCH")
                Spacer()
                Button("⋯") {
                    routineMenuId = (routineMenuId == item.id) ? nil : item.id
                }
                .accessibilityLabel("More actions for \(item.name ?? "routine")")
                .actionPanel("Routine actions", isPresented: Binding(
                    get: { routineMenuId == item.id },
                    set: { if !$0 && routineMenuId == item.id { routineMenuId = nil } }
                ), alignTrailing: true) {
                    PanelAction("Edit schedule") { editorTarget = WorkEditTarget(item: item) }
                    PanelAction(item.continuity == true ? "Turn continuity off" : "Turn continuity on") {
                        runRequest("routines/\(item.id)?agentId=\(agent)", ["continuity": item.continuity != true], method: "PATCH")
                    }
                    PanelAction("Switch to event trigger") { convertingRoutine = item }
                }
                .disabled(operating)
            }
        } else if section == "Feed" {
            HStack {
                if let text = item.url, let url = URL(string:text), ["https","http"].contains(url.scheme) { Link(item.source ?? "Original source", destination:url) }
                action(item.saved == true ? "Unsave" : "Save","feed/items/\(item.id)",["saved":item.saved != true],method:"PATCH")
            }
        } else if section == "Experiments" {
            ExperimentComparison(item:item,onApply:{ variant in adoptTarget = AdoptTarget(experiment: item.id, variant: variant) },reload:{ _ = await load() })
            if item.status == "draft" { action("Start experiment","experiments/\(item.id)/start") }
            if item.status == "running" { action("Cancel experiment","experiments/\(item.id)/cancel") }
        }
    }
    @discardableResult
    func load() async -> Bool {
        do {
            if section == "Feed" {
                let feed: Feed = try await model.request("feed")
                items = feed.items
            } else if section == "Routines" {
                let snapshot:RoutinesSnapshot = try await model.request("routines")
                scheduleIssues = snapshot.errors.map(\.error).joined(separator:"\n")
                items = snapshot.routines.sorted { ($0.nextRunAt ?? .infinity) < ($1.nextRunAt ?? .infinity) }
            } else { items = try await model.request(section.lowercased()) }
            loadError = ""
            if let id = model.requestedItem {
                model.requestedItem = nil
                focusedItem = items?.first { $0.id == id }
                if focusedItem == nil { loadError = "This item is no longer available." }
            }
            return true
        } catch {
            if !Task.isCancelled && !(error is CancellationError) && !(error is AuthExpiredError) {
                loadError = error.localizedDescription
            }
            return false
        }
    }
    var singular:String { section == "Goals" ? "goal" : section == "Routines" ? "routine" : "experiment" }
    func create() { editorTarget = WorkEditTarget(item: nil) }
    @ViewBuilder func entry(_ item:Item) -> some View {
        let companionName = section == "Goals" ? model.workspace?.agents.first(where:{$0.id == item.agentId})?.name : nil
        VStack(alignment:.leading,spacing:10) {
            HStack(spacing:8) {
                RoomEyebrow(text:section == "Goals" ? (item.kind ?? "personal") + " goal" : (item.scheduleDisplay ?? singular))
                Spacer()
                Text(item.status == "active" ? "In progress" : (item.status ?? (item.enabled == false ? "Paused" : "Scheduled")).capitalized)
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            Text(item.title ?? item.name ?? section).font(.system(size:19,weight:.semibold))
            if let detail = item.detail ?? item.goal ?? item.prompt, !detail.isEmpty {
                Text(detail).font(.system(size:13.5)).foregroundStyle(.secondary).lineLimit(3)
            }
            if section == "Goals" {
                HStack(spacing:14) {
                    if let agent = model.workspace?.agents.first(where:{$0.id == item.agentId}) { CharacterPortrait(agent:agent,size:52,still:true) }
                    VStack(alignment:.leading,spacing:4) {
                        RoomEyebrow(text:item.status == "paused" ? "Ready when you are" : "Next step")
                        Text(item.nextSteps?.first(where:{!$0.done})?.text ?? "Choose a first milestone, or ask your companion for a suggestion.")
                            .font(.system(size:13.5))
                        if let name = companionName { DiscussItem(section:"goals",id:item.id,agent:item.agentId,title:"Plan with " + name) }
                    }
                }
                .padding(12)
                .frame(maxWidth:.infinity,alignment:.leading)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.1))

                if let steps = item.nextSteps, !steps.isEmpty {
                    Text("\(steps.filter(\.done).count) of \(steps.count) milestones complete").font(.caption).foregroundStyle(.secondary)
                }
                DisclosureGroup("Plan & evidence") { controls(item) }
            } else { controls(item) }
            if section == "Routines" { RoutineHistory(item:item) }
            if companionName == nil {
                DiscussItem(section:section.lowercased(),id:item.id,agent:item.agentId)
            }
        }.roomCard(compact:true)
    }
    var body: some View {
        let goals = section == "Goals", routines = section == "Routines"
        let tzDisplay = model.timezoneIdentifier.replacingOccurrences(of: "/", with: " / ").replacingOccurrences(of: "_", with: " ")
        RoomPage(title:section,
            subtitle:goals ? "Small steps towards something that matters" : routines ? "Scheduled work, event triggers, watchers, and multi-step playbooks" : "Compare approaches on real evidence before choosing one",
            eyebrow:goals ? "" : routines ? (routineMode == "events" ? "EVENT-DRIVEN AUTOMATION" : routineMode == "watchers" ? "STATEFUL WATCHERS" : routineMode == "playbooks" ? "MULTI-STEP WORKFLOWS" : tzDisplay) : "",
            heading:goals ? "" : routines ? "" : "",
            introduction:"") {
                HStack(spacing: 8) {
                    if routines {
                        SquareSegments(label: "Routine mode", selection: $routineMode, options: [("scheduled", "Scheduled"), ("events", "Events"), ("watchers", "Watchers"), ("playbooks", "Playbooks")])
                    }
                    Button {
                        if routines && routineMode == "events" { addingEventTrigger.toggle() }
                        else if routines && routineMode == "watchers" { addingWatcher.toggle() }
                        else if routines && routineMode == "playbooks" { addingPlaybook.toggle() }
                        else { create() }
                    } label: {
                        Label(
                            routines && routineMode == "events" ? (addingEventTrigger ? "Close" : "New trigger") :
                            routines && routineMode == "watchers" ? (addingWatcher ? "Close" : "New watcher") :
                            routines && routineMode == "playbooks" ? (addingPlaybook ? "Close" : "New playbook") :
                            "New " + singular,
                            systemImage: "plus"
                        )
                    }.buttonStyle(RoomControlStyle(primary:true))
                }
            } content: {
                if routines && routineMode == "events" {
                    EventRoutinesPanel(showCreateForm: $addingEventTrigger)
                } else if routines && routineMode == "watchers" {
                    WatchersPanelView(showCreateForm: $addingWatcher)
                } else if routines && routineMode == "playbooks" {
                    PlaybooksView(showCreateForm: $addingPlaybook)
                } else {
                    if !loadError.isEmpty {
                        HStack {
                            Text(loadError).foregroundStyle(.red)
                            Spacer()
                            Button("Retry") { Task { _ = await load() } }
                        }.roomCard(compact:true)
                    }
                    if !scheduleIssues.isEmpty { Text(scheduleIssues); Button("Retry") { Task { _ = await load() } } }
                    if let items {
                        if let focusedItem, let latest = items.first(where:{$0.id == focusedItem.id}) {
                            Button("Back to all " + section.lowercased()) { self.focusedItem = nil }
                            entry(latest)
                        } else if items.isEmpty {
                            VStack(spacing:10) {
                                Image(systemName:goals ? "target" : routines ? "clock" : "flask").font(.system(size:26))
                                Text(goals ? "Start with something you care about" : "No " + section.lowercased() + " yet").font(.headline)
                                Text(goals ? "Choose an outcome. Your agent can help you find a manageable first step." : routines ? "Turn a regular request into a schedule. Your agent keeps the same permissions and asks when approval is needed." : "Describe a change to a project and two or more ways of doing it. An agent builds each in its own branch, your check command is run against each, and you pick the winner.").font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth:460)
                                if goals || routines { Button(goals ? "Create your first goal" : "Plan a routine",action:create).buttonStyle(RoomControlStyle(primary:true)) }
                            }.frame(maxWidth:.infinity).padding(24).detailSurface()
                        } else if routines {
                            let upcomingLabel = "Coming up · " + model.timezoneIdentifier
                            ForEach(["Right now", upcomingLabel, "On hold"],id:\.self) { group in
                                let entries = items.filter { group == "Right now" ? $0.execution != nil : $0.execution == nil && ($0.enabled == true) == (group != "On hold") }
                                if !entries.isEmpty {
                                    RoomEyebrow(text:group)
                                    ForEach(entries) { entry($0) }
                                }
                            }
                        } else { ForEach(items) { entry($0) } }
                    } else if loadError.isEmpty { ProgressView() }
                }
            }.task(id: "\(section):\(routineMode)") {
                if routines && routineMode != "scheduled" { return }
                var interval: Double = 5.0
                repeat {
                    let ok = await load()
                    if !routines && section != "Experiments" { break }
                    let hasActive = routines
                        ? (items?.contains { $0.execution != nil } == true)
                        : (items?.contains { $0.status == "running" } == true)
                    let baseInterval = hasActive ? 5.0 : 30.0
                    interval = ok ? baseInterval : min(30.0, max(5.0, interval * 2))
                    try? await Task.sleep(for:.seconds(interval))
                } while !Task.isCancelled
            }
        .sheet(item:$editorTarget) { target in WorkEditor(section:section,existing:target.item,owner:model.workspace?.agents.first?.id ?? "",saved:{ _ = await load() }) }
        .sheet(item:$reviewTarget) { target in
            VStack(alignment:.leading,spacing:14) {
                Text(target.step.done ? "Milestone evidence" : "Complete a milestone").font(.title2.bold()); Text(target.step.text)
                TextField("Evidence or a note",text:$evidence,axis:.vertical)
                HStack {
                    Button("Cancel") { reviewTarget = nil }.keyboardShortcut(.cancelAction)
                    Button(target.step.done ? "Reopen milestone" : "Confirm completion") { saveSteps(target.item,toggle:target.step.id); reviewTarget = nil }.keyboardShortcut(.defaultAction)
                }
            }.padding(24).frame(width:540)
        }
        .sheet(item:$addingStep) { item in
            VStack(alignment:.leading,spacing:12) {
                Text("Add milestone").font(.headline)
                TextField("Milestone",text:$stepText)
                HStack {
                    Button("Cancel") { addingStep = nil }.keyboardShortcut(.cancelAction)
                    Button("Add") { saveSteps(item,append:stepText); addingStep = nil }.keyboardShortcut(.defaultAction).disabled(stepText.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                }
            }.padding(20).frame(width:460)
        }
        .sheet(item:$adoptTarget) { target in AdoptReview(experiment:target.experiment,variant:target.variant,saved:{ _ = await load() }) }
        .sheet(item:$convertingRoutine) { item in
            if let agentId = item.agentId {
                ConvertRoutineSheet(item: item, agentId: agentId) {
                    _ = await load()
                    routineMode = "events"
                }
            }
        }
    }
}
struct Root: View {
    private struct SettingsSheetTarget: Identifiable {
        let id = UUID()
        let section: String
    }
    private struct AgentEditTarget: Identifiable {
        let id = UUID()
        let agent: Agent
        let tab: String
    }
    @StateObject private var model: Model
    init(model:Model? = nil, selection:String? = nil) {
        _model = StateObject(wrappedValue:model ?? Model())
        _selection = State(initialValue:selection)
    }
    @AppStorage("nativeDestination") private var lastSelection = ""
    @AppStorage("nativeAppearance") private var appearance = "System"
    @Environment(\.colorScheme) private var systemColorScheme
    @State private var selection: String?
    @State private var pass = ""
    @State private var name = ""
    @State private var signing = false
    @State private var agentName = "Kano"
    @State private var confirmation = ""
    let sections = ["Feed","Goals","Routines","Experiments","Brain"]
    @State private var search = ""
    @State private var settingsSheet: SettingsSheetTarget?
    @AppStorage("kano.sidebar.width") private var sidebarWidth = 296.0
    @State private var draggingWidth:Double?
    @State private var hoveringDivider = false
    @State private var searchExpanded = false
    @State private var creating = false
    @State private var group = false
    @State private var attentionAgent:Agent?
    @State private var guide = false
    @State private var sidebarOpen = false
    @State private var editingAgent: AgentEditTarget?
    @State private var pendingAgentEdit: AgentEditTarget?
    @Environment(\.controlActiveState) private var activeState
    @FocusState private var searching:Bool
    func show(_ chat:Chat, asAgent:Bool = false) {
        sidebarOpen = false
        if chat.kind == "main" {
            selection = "agent:" + chat.id
            model.activeWorkspaceChat = nil
        } else if ["group","team"].contains(chat.kind) {
            selection = chat.id
            model.activeWorkspaceChat = nil
        } else if let primary = model.workspace?.chats[chat.agentId]?.first(where:{$0.kind == "main"}) {
            selection = "agent:" + primary.id
            model.requestedTab = chat.id
        }
    }
    func tile(_ chat: Chat, _ agent: Agent, _ isAgent: Bool) -> some View {
        let title = isAgent ? agent.name : chat.title
        let key = isAgent ? "agent:" + chat.id : chat.id
        let selected = model.activeWorkspaceChat.map { !isAgent && chat.id == $0 } ?? (selection == key)
        let needsAttention = isAgent && (model.workspace?.notifications.contains { !$0.read && ($0.agentId == agent.id || ($0.agentId == nil && agent.isMain)) } == true || model.workspace?.pendingApprovals.contains { $0.agentId == agent.id } == true)
        let pinned = isAgent ? agent.pinned || agent.isMain : chat.pinPosition != nil
        let tileAccent = agent.adaptiveAccent
        return Button { show(chat,asAgent:isAgent) } label: {
            HoverTrackBox { hoverLook in
                let layout = pinned ? AnyLayout(VStackLayout(spacing:10)) : AnyLayout(HStackLayout(spacing:10))
                layout {
                    ChatPortrait(chat:chat,agent:agent,size:pinned ? 54 : 34,showMain:isAgent,externalHoverLook:hoverLook).overlay(alignment: .bottomTrailing) {
                        if !isAgent { Image(systemName: chat.pinPosition == nil ? "bubble.left.fill" : "pin.fill").font(.system(size:pinned ? 9 : 7)).frame(width:pinned ? 16 : 12,height:pinned ? 16 : 12).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x:5,y:5) }
                    }.overlay(alignment:.topTrailing) {
                        let unread = isAgent ? agent.unread : chat.unread
                        if unread > 0 && (!selected || activeState == .inactive) && !needsAttention { Rectangle().fill(Color.red).frame(width:9,height:9).accessibilityLabel("Unread messages") }
                    }
                    VStack(alignment:pinned ? .center : .leading,spacing:3) {
                        Text(isAgent ? title.uppercased() : title).font(.system(size:13,weight:.regular)).lineLimit(1).minimumScaleFactor(pinned ? 0.75 : 1).padding(.horizontal,pinned ? 4 : 0)
                        if !pinned, let preview = chat.lastPreview, !preview.isEmpty { Text(preview).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    }
                    if !pinned { Spacer(minLength:0) }
                }.padding(.horizontal,pinned ? 0 : 8).frame(maxWidth: .infinity, minHeight:pinned ? 106 : 56)
                  .background {
                      if selected {
                          ZStack {
                              Color.floating
                              if agent.hasCustomAccent { tileAccent.opacity(0.08) }
                          }
                      }
                  }
                  .overlay {
                      if selected {
                          Rectangle()
                              .strokeBorder(agent.hasCustomAccent ? tileAccent.opacity(0.58) : Color.primary.opacity(0.85))
                              .allowsHitTesting(false)
                      }
                  }
                  .overlay(alignment: .top) {
                      if selected && pinned {
                          Rectangle().fill(tileAccent).frame(height: 2).allowsHitTesting(false)
                      }
                  }
                  .overlay(alignment:.leading) {
                      if selected && !pinned {
                          Rectangle().fill(tileAccent).frame(width: 3).allowsHitTesting(false)
                      }
                  }
                  .contentShape(Rectangle())
                  .interfaceMotion(selected)
            }
        }.buttonStyle(.plain).help(title)
         .overlay(alignment:pinned ? .topLeading : .topTrailing) {
             if needsAttention {
                 Button { attentionAgent = agent } label:{
                     Rectangle().fill(Color.red).frame(width:9,height:9).frame(width:30,height:30).contentShape(Rectangle())
                 }.buttonStyle(.plain).accessibilityLabel("Notices for " + agent.name).help("Notices for " + agent.name).transition(.opacity)
             }
         }
         .interfaceMotion(needsAttention)
         .modifier(TileOptions(title:title,selected:selected) { tileActions(chat,agent,isAgent) })
         .modifier(PinReorder(pin:isAgent ? (agent.pinned || agent.isMain ? .agent(agent.id) : nil) : (chat.pinPosition != nil ? .chat(chat.id) : nil),movable:!isAgent || !agent.isMain))
    }
    @PanelActions func tileActions(_ chat:Chat,_ agent:Agent,_ isAgent:Bool) -> [PanelAction] {
            if isAgent && !agent.isMain { PanelAction(agent.pinned ? "Unpin agent" : "Pin agent") { Task {
                do { let _: Receipt = try await model.request("agents/" + agent.id,["pinned":!agent.pinned],method:"PATCH"); await model.connect() }
                catch { model.report(error) }
            } } }
            if isAgent {
                PanelAction("Open workspace") { model.requestedWorkspace = chat.id; show(chat,asAgent:true) }
                PanelAction("Agent settings") { editingAgent = AgentEditTarget(agent: agent, tab: "Identity") }
                if !agent.isMain {
                    PanelAction("Make main agent") { Task { do { let _:Receipt = try await model.request("agents/" + agent.id + "/main",[:]); await model.connect() } catch { model.report(error) } } }
                    if agent.pinned, let peers = model.workspace?.agents.filter({$0.pinned || $0.isMain}), let index = peers.firstIndex(where:{$0.id == agent.id}) {
                        for step in [-1,1] { PanelAction(step < 0 ? "Move agent earlier" : "Move agent later") {
                            let dest = peers[index + step]
                            Task { do { try await model.reorderPin(SidebarPin.agent(agent.id).token,onto:.agent(dest.id)) } catch { model.report(error) } }
                        }.disabled(index + step < 1 || index + step >= peers.count) }
                    }
                }
            }
            pinMenu(chat)

    }
    @PanelActions func pinMenu(_ chat: Chat) -> [PanelAction] {
        PanelAction(chat.pinPosition == nil ? "Pin conversation" : "Unpin conversation") {
            Task {
                do {
                    let _: Receipt = try await model.request("chats/\(chat.id)/pin", ["action":chat.pinPosition == nil ? "pin" : "unpin"])
                    await model.connect()
                } catch { model.report(error) }
            }
        }
        if chat.pinPosition != nil {
            for direction in ["up","down"] { PanelAction("Move " + direction) { Task {
                do { let _:Receipt = try await model.request("chats/\(chat.id)/pin",["action":direction]); await model.connect() }
                catch { model.report(error) }
            } } }
        }
    }
    func signIn() async {
        signing = true
        defer { signing = false }
        do {
            let _: Receipt = try await model.request(model.setup ? "auth/setup" : "auth/login", ["passphrase":pass, "name":name, "agentName":agentName])
            pass = ""
            await model.connect()
        } catch { model.report(error) }
    }
    func sidebar(_ space:Workspace,_ chats:[Chat],_ pins:[Chat],width:CGFloat = 296) -> some View {
                    VStack(spacing: 10) {
                        HStack {
                            if searchExpanded {
                                TextField("Search conversations",text:$search).textFieldStyle(.plain).focused($searching)
                                    .padding(8).background(Color.floating).border(Color.primary.opacity(0.22)).onAppear { searching = true }
                            } else {
                                let status = model.globalKanoStatus()
                                Button {
                                    if status.needsApproval, let aid = status.agentId,
                                       let targetAgent = space.agents.first(where: { $0.id == aid }) {
                                        attentionAgent = targetAgent
                                    } else if let cid = status.chatId,
                                              let targetChat = chats.first(where: { $0.id == cid }) {
                                        show(targetChat, asAgent: targetChat.kind == "main")
                                    } else if let aid = status.agentId,
                                              let mainChat = chats.first(where: { $0.agentId == aid && $0.kind == "main" }) {
                                        show(mainChat, asAgent: true)
                                    } else if selection == "Feed",
                                              let mainAgent = space.agents.first(where: { $0.isMain }) ?? space.agents.first,
                                              let mainChat = chats.first(where: { $0.agentId == mainAgent.id && $0.kind == "main" }) {
                                        show(mainChat, asAgent: true)
                                    } else {
                                        selection = "Feed"
                                        sidebarOpen = false
                                    }
                                } label: {
                                    KanoPixelMark(state: status.state, size: 52)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .contentShape(Rectangle())
                                .help(status.label)
                                .accessibilityLabel(status.label)
                                Spacer()
                            }
                            Button { searchExpanded.toggle(); if !searchExpanded { search = "" } } label: {
                                Image(systemName:searchExpanded ? "xmark" : "magnifyingglass").frame(width:34,height:34).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
                            }.buttonStyle(.plain).contentShape(Rectangle()).accessibilityLabel("Search conversations")
                            Button { creating = true } label: {
                                Image(systemName: "plus").frame(width:34,height:34).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
                            }.buttonStyle(.plain).contentShape(Rectangle()).help("New agent")
                        }
                        ScrollView {
                            if search.count >= 2 { SearchMatches(query:search) }
                            ForEach([true,false], id: \.self) { pinned in
                                VStack(alignment: .leading) {
                                    HStack { Text(pinned ? "# Pinned" : "# Agents and conversations").accessibilityLabel(pinned ? "Pinned" : "Agents and conversations").font(.system(size:12,weight:.medium)).foregroundStyle(.secondary); Spacer()
                                        if !pinned { Button { group = true } label: { Image(systemName:"plus").frame(width:24,height:24).contentShape(Rectangle()) }.help("New group chat").buttonStyle(.plain).contentShape(Rectangle()) }
                                    }
                                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: pinned ? (width < 230 ? 2 : 3) : 1)) {
                                        ForEach((pinned ? space.agents : space.agents.sorted { ($0.lastActivityAt ?? 0) > ($1.lastActivityAt ?? 0) }).filter { ($0.pinned || $0.isMain) == pinned && (search.isEmpty || $0.name.localizedCaseInsensitiveContains(search)) }) { agent in
                                            if let chat = chats.first(where: { $0.agentId == agent.id && $0.kind == "main" }) { tile(chat,agent,true) }
                                        }
                                        ForEach((pinned ? pins : chats.filter { ["group","chat"].contains($0.kind) && $0.pinPosition == nil }.sorted { ($0.lastActivityAt ?? 0) > ($1.lastActivityAt ?? 0) }).filter { search.isEmpty || $0.title.localizedCaseInsensitiveContains(search) }) { chat in
                                            if let agent = space.agents.first(where: { $0.id == chat.agentId }) { tile(chat,agent,false) }
                                        }
                                    }
                                }.frame(maxWidth:.infinity, alignment:.leading).padding(.top,14).padding(.bottom,5)
                            }
                        }
                        HStack {
                            ForEach(Array(zip(sections, ["newspaper","target","clock.arrow.circlepath","flask","brain.head.profile"])), id: \.0) { section, icon in
                                Button { selection = section; sidebarOpen = false } label: {
                                    Image(systemName: icon)
                                        .font(.system(size:18))
                                        .frame(maxWidth:.infinity,minHeight:44)
                                        .foregroundStyle(selection == section ? Color.sidebar : Color.primary)
                                        .background(selection == section ? Color.primary : Color.floating)
                                        .border(Color.primary.opacity(0.22))
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .contentShape(Rectangle())
                                .help(section)
                                .accessibilityLabel(section)
                            }
                        }
                        Divider()
                        HStack(spacing:8) {
                            Button { settingsSheet = SettingsSheetTarget(section: "Permissions"); sidebarOpen = false } label: {
                                HStack {
                                    Text(space.owner.name.split(separator:" ").prefix(2).compactMap(\.first).map(String.init).joined()).frame(width:32,height:32).background(Color.floating).border(Color.primary.opacity(0.22))
                                    Text(space.owner.name).fontWeight(.medium).lineLimit(1).truncationMode(.tail); Spacer(); Image(systemName:"gearshape")
                                }.frame(maxWidth:.infinity,minHeight:34).contentShape(Rectangle())
                            }.contentShape(Rectangle()).help("Settings")
                            Button { settingsSheet = SettingsSheetTarget(section: "Connected apps"); sidebarOpen = false } label: {
                                Image(systemName:"square.grid.2x2").frame(width:34,height:34).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
                            }.contentShape(Rectangle()).help("Connected apps")
                            Button { Task { do { let _:Receipt = try await model.request("pause",["paused":!model.paused]); await model.connect() } catch { model.report(error) } } } label:{
                                Image(systemName:model.paused ? "play" : "pause").frame(width:34,height:34).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
                            }.contentShape(Rectangle()).help(model.paused ? "Resume agents" : "Pause agents")
                        }.buttonStyle(.plain)
                    }
                    .padding(12).frame(width:width).frame(maxHeight:.infinity).background(Color.sidebar)
    }
    func detail(_ space:Workspace,_ chats:[Chat]) -> some View {
                    VStack(spacing:0) {
                    if space.config.testMode { Text("Test mode: scripted model, isolated data, no real accounts connected.").font(.system(size:12)).foregroundStyle(Color.surface(0x4A4B4D,0xC0C2C5)).frame(maxWidth:.infinity,minHeight:30).background(Color.surface(0xDEDFE0,0x292A2C)) }
                    if selection == "Connected apps" || selection == "Settings" { NativeSettings(initial:selection == "Connected apps" ? "Connected apps" : "Permissions").id(selection) }
                    else if selection == "Feed" { Briefing() }
                    else if selection == "Brain" { BrainView() }
                    else if let selection, sections.contains(selection) { WorkList(section: selection).id(selection) }
                    else if let chat = chats.first(where: { $0.id == selection || "agent:" + $0.id == selection }) {
                        ChatView(chat: chat) { show($0) }.id(chat.id)
                    } else { ContentUnavailableView("Choose a conversation", systemImage: "bubble.left.and.bubble.right") }
                    }.frame(maxWidth:.infinity,maxHeight:.infinity)
    }
    var body: some View {
        Group {
            if let space = model.workspace {
                let chats = space.agents.flatMap { agent in (space.chats[agent.id] ?? []).filter { $0.agentId == agent.id } }.filter { !$0.archived }
                let pins = chats.filter { $0.pinPosition != nil }.sorted { $0.pinPosition! < $1.pinPosition! }
                GeometryReader { geometry in
                    let narrow = geometry.size.width <= 860
                    ZStack(alignment:.leading) {
                        HStack(spacing:0) {
                            if !narrow {
                                let width = min(400,max(190,draggingWidth ?? sidebarWidth))
                                sidebar(space,chats,pins,width:width)
                                    .overlay(alignment:.trailing) {
                                        Rectangle().fill(.clear).frame(width:8).contentShape(Rectangle())
                                            .overlay(alignment:.trailing) { Divider().allowsHitTesting(false) }
                                            .onHover { hovering in
                                                if hovering && !hoveringDivider { hoveringDivider = true; NSCursor.resizeLeftRight.push() }
                                                else if !hovering && hoveringDivider { hoveringDivider = false; NSCursor.pop() }
                                            }
                                            .onDisappear { if hoveringDivider { hoveringDivider = false; NSCursor.pop() } }
                                            .gesture(DragGesture(minimumDistance:2,coordinateSpace:.global).onChanged { value in
                                                draggingWidth = min(400,max(190,sidebarWidth + value.translation.width))
                                            }.onEnded { _ in sidebarWidth = draggingWidth ?? sidebarWidth; draggingWidth = nil })
                                            .onTapGesture(count:2) { sidebarWidth = 296 }
                                            .accessibilityLabel("Sidebar width").accessibilityAdjustableAction { d in sidebarWidth = min(400,max(190,width + (d == .increment ? 24 : -24))) }
                                            .help("Drag to resize the sidebar. Double-click to reset.")
                                    }
                            }
                            VStack(alignment:.leading,spacing:0) {
                                if narrow {
                                    Button { sidebarOpen.toggle() } label:{ Label("Agents and conversations",systemImage:"sidebar.left").padding(9).contentShape(Rectangle()) }.buttonStyle(.plain).contentShape(Rectangle())
                                }
                                detail(space,chats).environment(\.workspaceWindowWidth,geometry.size.width)
                            }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Color.canvas)
                        }
                        if narrow && sidebarOpen {
                            Color.black.opacity(0.18).onTapGesture { sidebarOpen = false }
                            sidebar(space,chats,pins)
                        }
                    }
                    .background {
                        Button("") {
                            if narrow && !sidebarOpen { sidebarOpen = true; searchExpanded = true }
                            else { searchExpanded.toggle(); if !searchExpanded { search = "" } }
                            if searchExpanded { searching = true }
                        }.keyboardShortcut("k", modifiers:.command).hidden().accessibilityHidden(true)
                    }
                }
                .allowsHitTesting(model.expandedDesktop == nil)
                .accessibilityHidden(model.expandedDesktop != nil)
                .overlay {
                    if let expanded = model.expandedDesktop {
                        FullDesktop(screen:expanded.screen,changeControl:expanded.changeControl,report:{ model.error = $0 },close:{ model.expandedDesktop = nil })
                    }
                }
                .sheet(item:$settingsSheet) { target in
                    ZStack(alignment:.topTrailing) {
                        NativeSettings(initial:target.section)
                        Button { settingsSheet = nil } label:{ Image(systemName:"xmark").frame(width:28,height:28).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }
                            .buttonStyle(.plain).contentShape(Rectangle()).accessibilityLabel("Close settings").help("Close settings").keyboardShortcut(.cancelAction).padding(12)
                    }.frame(minWidth:780,idealWidth:1020,minHeight:500,idealHeight:720)
                }
                .sheet(isPresented:$group) { if let owner = space.agents.first(where:{$0.isMain}) { NewGroup(owner:owner) } }
                .sheet(item:$attentionAgent) { AttentionView(agent:$0) }
                .sheet(item:$editingAgent) { AgentEditor(agent:$0.agent,initial:$0.tab) }
                .sheet(isPresented: $creating, onDismiss: {
                    if let next = pendingAgentEdit {
                        pendingAgentEdit = nil
                        editingAgent = next
                    }
                }) {
                    NewNativeAgent(count:space.agents.count) { agent in
                        if let main = model.workspace?.chats[agent.id]?.first(where:{$0.kind == "main"}) { show(main,asAgent:true) }
                        if agent.status == "needs_model" { pendingAgentEdit = AgentEditTarget(agent: agent, tab: "Model") }
                        creating = false
                    }
                }.onAppear {
                    if selection == nil {
                        if (sections + ["Settings","Connected apps"]).contains(lastSelection) || chats.contains(where:{$0.id == lastSelection || "agent:" + $0.id == lastSelection}) {
                            selection = lastSelection; return
                        }
                        let selected = space.agents.first(where:{$0.id == space.ui.string("selectedAgentId")}) ?? space.agents.first(where:{$0.isMain})
                        if let chat = chats.first(where:{$0.id == space.ui.string("convoId") && ["team","group"].contains($0.kind)}) { show(chat) }
                        else if let main = chats.first(where:{$0.agentId == selected?.id && $0.kind == "main"}) { selection = "agent:" + main.id }
                    }
                }
            } else if model.login {
                let submitDisabled = signing || pass.isEmpty || (model.setup && (pass.count < 10 || confirmation != pass || name.isEmpty || agentName.isEmpty))
                ZStack {
                    Color.canvas
                    VStack(alignment: .leading, spacing: 16) {
                        HStack { Image(nsImage: NSApplication.shared.applicationIconImage).resizable().frame(width:40,height:40); Text("Kano Bot").font(.headline) }
                        Text(model.setup ? "Set up Kano Bot" : "Welcome back").font(.largeTitle.bold())
                        if model.setup {
                            TextField("Your name", text: $name)
                            TextField("Name for your main agent", text: $agentName)
                        }
                        if model.google && !model.setup {
                            Button {
                                signing = true
                                Task {
                                    defer { signing = false }
                                    do { try await model.googleAuth.run(model:model) }
                                    catch { model.report(error) }
                                }
                            } label: { HStack { Text("G").font(.headline.bold()); Text("Continue with Google").bold() }.frame(maxWidth:.infinity,minHeight:42).background(Color.sidebar,in:RoundedRectangle(cornerRadius:0)).border(Color.primary.opacity(0.22)).contentShape(Rectangle()) }.buttonStyle(.plain).disabled(signing).opacity(signing ? 0.45 : 1)
                            HStack { Rectangle().frame(height:0.5); Text("or").font(.caption); Rectangle().frame(height:0.5) }.foregroundStyle(.secondary)
                        }
                        Text("Passphrase").font(.subheadline.bold())
                        SecureField("Passphrase", text: $pass)
                        if model.setup { SecureField("Passphrase again", text: $confirmation) }
                        Button { Task { await signIn() } } label: {
                            Text(model.setup ? "Create and continue" : "Sign in with passphrase").fontWeight(.semibold)
                                .frame(maxWidth:.infinity).padding(9).foregroundStyle(Color.canvas).background(Color.primary, in: RoundedRectangle(cornerRadius:0)).contentShape(Rectangle())
                        }.buttonStyle(.plain).keyboardShortcut(.defaultAction).disabled(submitDisabled).opacity(submitDisabled ? 0.45 : 1)
                    }.textFieldStyle(DetailField()).padding(32).frame(width:410).background(Color.floating).border(Color.primary.opacity(0.22))
                }
            } else { ProgressView("Opening Kano Bot…") }
        }.font(.system(size:15,weight:.light)).onChange(of:model.workspace?.ui.string("theme"),initial:true) { _,value in if let value, ["system","light","dark"].contains(value) { appearance = value.capitalized } }.onChange(of:model.destination) { _,dest in if let dest { settingsSheet = nil; if let chat = model.workspace?.chats.values.joined().first(where:{$0.id == dest}) { show(chat) } else { selection = dest }; model.destination = nil } }.onChange(of:model.workspace == nil) { _,isNil in if isNil { settingsSheet = nil; group = false; creating = false; attentionAgent = nil; editingAgent = nil; pendingAgentEdit = nil } }.frame(minWidth:410,minHeight:480).environmentObject(model).task { await model.connect() }.task(id:model.workspace != nil) { if model.workspace != nil { await model.followRoster() } }
        .onChange(of:selection) { _,value in if let value { lastSelection = value } }
        .onChange(of: appearance == "Dark" ? true : appearance == "Light" ? false : (systemColorScheme == .dark), initial: true) { _, dark in
            KanoDockIcon.apply(dark: dark)
        }
        .onChange(of:model.workspace?.onboarding,initial:true) { _,pending in if pending != nil { settingsSheet = nil }; guide = pending != nil }.sheet(isPresented:$guide) { WelcomeGuide { guide = false }.environmentObject(model) }
        .safeAreaInset(edge: .top, spacing: 0) {
            VStack(spacing: 0) {
                if !model.error.isEmpty {
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.triangle").foregroundStyle(.red)
                        Text(model.error).font(.system(size: 13)).lineLimit(2).frame(maxWidth: .infinity, alignment: .leading)
                        if model.workspace == nil && !model.login {
                            Button("Retry") { model.error = ""; Task { await model.connect() } }
                        }
                        Button { model.error = "" } label: { Image(systemName: "xmark").frame(width: 24, height: 24).contentShape(Rectangle()) }
                            .buttonStyle(.plain).contentShape(Rectangle()).accessibilityLabel("Dismiss error").help("Dismiss error")
                    }
                    .padding(.horizontal, 14).padding(.vertical, 8)
                    .background(Color.floating)
                    .overlay(alignment: .bottom) { Rectangle().fill(Color.red.opacity(0.55)).frame(height: 1) }
                }
                if let handoff = model.handoffNotice {
                    DeviceHandoffBanner(action: handoff) { model.handoffNotice = nil }
                }
            }
        }
        .overlay { KanoDropdownHost() }
        .preferredColorScheme(appearance == "Dark" ? .dark : appearance == "Light" ? .light : nil)
        .tint(Color.controlFocus)
        .fontDesign(.monospaced).buttonStyle(RoomControlStyle()).textFieldStyle(DetailField()).toggleStyle(TerminalToggle())
        .onAppear {
            BlockCaret.shared.start()
            #if !NATIVE_TEST
            KanoNotificationCenter.shared.configure(model: model)
            KanoQuickBar.shared.configure(model: model)
            #endif
        }
        .onOpenURL { url in
            guard url.scheme?.lowercased() == "kano" else { return }
            let host = (url.host ?? "").lowercased()
            let comps = URLComponents(url: url, resolvingAgainstBaseURL: false)
            let textParam = comps?.queryItems?.first(where: { $0.name == "text" || $0.name == "prompt" || $0.name == "q" })?.value
            switch host {
            case "quickbar":
                #if !NATIVE_TEST
                KanoQuickBar.shared.show(prefill: textParam)
                #endif
            case "ask":
                if let text = textParam, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                   let mainAgent = model.workspace?.agents.first(where: { $0.isMain }) ?? model.workspace?.agents.first,
                   let mainChat = model.workspace?.chats[mainAgent.id]?.first(where: { $0.kind == "main" }) {
                    model.destination = mainChat.id
                    Task {
                        let _: Receipt? = try? await model.request("chats/\(mainChat.id)/messages", ["text": text])
                    }
                } else {
                    #if !NATIVE_TEST
                    KanoQuickBar.shared.show(prefill: textParam)
                    #endif
                }
            case "chat":
                let chatId = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
                if !chatId.isEmpty { model.destination = chatId }
            case "routines", "watchers":
                selection = "Routines"
            default:
                break
            }
        }
    }
}
#if !NATIVE_TEST
@main struct KanoDesktop: App {
    init() {
        guard UserDefaults.standard.string(forKey:WorkspaceHost.key) == nil else { return }; let service = Process()
        service.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        service.arguments = ["kickstart", "gui/\(getuid())/com.kanobot.server"]
        try? service.run()
    }
    var body: some Scene { Window("Kano Bot", id: "main") { Root() }.defaultSize(width: 1120, height: 760); Settings { WorkspaceHostSettings().tint(Color.controlFocus).fontDesign(.monospaced).buttonStyle(RoomControlStyle()).textFieldStyle(DetailField()).toggleStyle(TerminalToggle()) } }
}

#endif
