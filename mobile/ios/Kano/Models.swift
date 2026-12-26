import Foundation

struct Workspace: Decodable {
    struct Preferences: Decodable {
        let theme, selectedAgentId, convoId: String?
        let workspaces: Value?
    }
    struct Config: Decodable {
        let testMode: Bool
        let version: String
        let timezone: String?
        init(testMode: Bool = false, version: String = "", timezone: String? = nil) {
            self.testMode = testMode; self.version = version; self.timezone = timezone
        }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            testMode = try c.decodeIfPresent(Bool.self, forKey: .testMode) ?? false
            version = try c.decodeIfPresent(String.self, forKey: .version) ?? ""
            timezone = try c.decodeIfPresent(String.self, forKey: .timezone)
        }
        private enum CodingKeys: String, CodingKey { case testMode, version, timezone }
    }
    let config: Config
    let limits: Value
    let onboarding: String?
    let ui: Preferences?
    struct Owner: Decodable { let name: String }
    struct Pause: Decodable { let paused: Bool }
    struct Agent: Decodable, Identifiable {
        let id, name, role, avatarShape, avatarColor, status: String
        let profile, execTarget, description, provider, model, effort, voice, voiceLanguage: String
        let voiceSpeed: Double
        let isMain: Bool
        let pinned: Bool?
        var unread: Int?
        let lastActivityAt: Double?
        let autonomyMode: String?
        let orchestratorEnabled: Bool?
        let specialists: [String]?
        let starters: [String]?
        var isPinned: Bool { isMain || pinned == true }

        private enum CodingKeys: String, CodingKey {
            case id, name, role, avatarShape, avatarColor, status, profile, execTarget, description
            case provider, model, effort, voice, voiceLanguage, voiceSpeed, isMain, pinned, unread
            case lastActivityAt, autonomyMode, orchestratorEnabled, specialists, starters
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = try c.decode(String.self, forKey: .name)
            role = try c.decodeIfPresent(String.self, forKey: .role) ?? ""
            avatarShape = try c.decodeIfPresent(String.self, forKey: .avatarShape) ?? "tile"
            avatarColor = try c.decodeIfPresent(String.self, forKey: .avatarColor) ?? "slate"
            status = try c.decodeIfPresent(String.self, forKey: .status) ?? "ready"
            profile = try c.decodeIfPresent(String.self, forKey: .profile) ?? id
            execTarget = try c.decodeIfPresent(String.self, forKey: .execTarget) ?? "remote"
            description = try c.decodeIfPresent(String.self, forKey: .description) ?? ""
            provider = try c.decodeIfPresent(String.self, forKey: .provider) ?? ""
            model = try c.decodeIfPresent(String.self, forKey: .model) ?? ""
            effort = try c.decodeIfPresent(String.self, forKey: .effort) ?? ""
            voice = try c.decodeIfPresent(String.self, forKey: .voice) ?? ""
            voiceLanguage = try c.decodeIfPresent(String.self, forKey: .voiceLanguage) ?? "auto"
            voiceSpeed = try c.decodeIfPresent(Double.self, forKey: .voiceSpeed) ?? 1.0
            isMain = try c.decodeIfPresent(Bool.self, forKey: .isMain) ?? false
            pinned = try c.decodeIfPresent(Bool.self, forKey: .pinned)
            unread = try c.decodeIfPresent(Int.self, forKey: .unread)
            lastActivityAt = try c.decodeIfPresent(Double.self, forKey: .lastActivityAt)
            autonomyMode = try c.decodeIfPresent(String.self, forKey: .autonomyMode)
            orchestratorEnabled = try c.decodeIfPresent(Bool.self, forKey: .orchestratorEnabled)
            specialists = try c.decodeIfPresent([String].self, forKey: .specialists)
            starters = try c.decodeIfPresent([String].self, forKey: .starters)
        }
    }

    struct Chat: Decodable, Identifiable {
        let id, agentId, kind, title: String
        let archived: Bool
        let memberIds: [String]
        let peerAgentId, lastPreview, hermesSessionId: String?
        let lastActivityAt: Double
        var isPrivate: Bool? = nil
        var modelOverride: Value? = nil
        let pinPosition: Int?
        var unread: Int

        var isUserConversation: Bool { !archived && ["main", "chat", "group"].contains(kind) }
        var isGroup: Bool { kind == "group" || kind == "team" }

        func name(for agent: Agent?) -> String {
            kind == "main" ? agent?.name ?? title : title
        }
    }

    struct Approval: Decodable, Identifiable {
        let id, agentId, chatId, title, detail: String
        let payload: Value?
    }

    struct Notice: Decodable, Identifiable {
        let id, text: String
        let title, chatId, agentId, kind, priority: String?
        let metadata: Value?
        let createdAt: Double
        var read: Bool
    }

    let owner: Owner
    let agents: [Agent]
    var chats: [String: [Chat]]
    var pendingApprovals: [Approval]
    var notifications: [Notice]
    var live: [Activity]
    var pause: Pause

    private enum CodingKeys: String, CodingKey {
        case config, limits, onboarding, ui, owner, agents, chats, pendingApprovals, notifications, live, pause
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        config = try c.decodeIfPresent(Config.self, forKey: .config) ?? Config()
        limits = try c.decodeIfPresent(Value.self, forKey: .limits) ?? .null
        onboarding = try c.decodeIfPresent(String.self, forKey: .onboarding)
        ui = try c.decodeIfPresent(Preferences.self, forKey: .ui)
        owner = try c.decode(Owner.self, forKey: .owner)
        agents = try c.decode([Agent].self, forKey: .agents)
        chats = try c.decode([String: [Chat]].self, forKey: .chats)
        pendingApprovals = try c.decode([Approval].self, forKey: .pendingApprovals)
        notifications = try c.decode([Notice].self, forKey: .notifications)
        live = try c.decode([Activity].self, forKey: .live)
        pause = try c.decode(Pause.self, forKey: .pause)
    }

    func agent(_ id: String?) -> Agent? { agents.first { $0.id == id } }

    func conversations(agentID: String? = nil) -> [Chat] {
        let list = agentID.map { chats[$0] ?? [] } ?? agents.flatMap { chats[$0.id] ?? [] }
        var seen = Set<String>()
        return list.filter { $0.isUserConversation && seen.insert($0.id).inserted }.sorted {
            if $0.pinPosition != $1.pinPosition {
                return ($0.pinPosition ?? Int.max) < ($1.pinPosition ?? Int.max)
            }
            return $0.lastActivityAt > $1.lastActivityAt
        }
    }

    func initialChat(last: String) -> String? {
        if !last.isEmpty, let previous = chat(last), previous.isUserConversation { return previous.id }
        if let id = ui?.convoId, let group = chat(id), group.isUserConversation, group.isGroup { return id }
        let selected = agent(ui?.selectedAgentId) ?? agents.first(where: \.isMain)
        return selected.flatMap { chats[$0.id]?.first { $0.kind == "main" && !$0.archived }?.id }
            ?? conversations().first?.id
    }

    // Desktop lists agent tiles first in each section, then conversation tiles.
    /// Side chats (kind "chat") live in each agent's workspace panel; unpinned ones are listed here only with `sideChats` on or while searching.
    func sidebar(pinned: Bool, query: String = "", agentID: String? = nil, sideChats: Bool = true) -> [Chat] {
        let all = conversations(agentID: agentID)
        let main = Dictionary(all.filter { $0.kind == "main" }.map { ($0.agentId, $0) }, uniquingKeysWith: { first, _ in first })
        let roster = pinned ? agents : agents.sorted { ($0.lastActivityAt ?? 0) > ($1.lastActivityAt ?? 0) }
        let tiles = roster.filter { $0.isPinned == pinned }.compactMap { main[$0.id] }
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let others = all.filter { $0.kind != "main" && ($0.pinPosition != nil) == pinned && (pinned || $0.kind != "chat" || sideChats || !term.isEmpty) }
        return (tiles + others).filter { chat in
            term.isEmpty || [chat.title, agent(chat.agentId)?.name, chat.lastPreview].compactMap { $0 }
                .contains { $0.localizedCaseInsensitiveContains(term) }
        }
    }

    func chat(_ id: String) -> Chat? {
        chats.values.lazy.compactMap { $0.first { $0.id == id } }.first
    }

    mutating func update(_ chat: Chat) {
        let members = Set([chat.agentId] + chat.memberIds + [chat.peerAgentId].compactMap { $0 })
        for agent in agents {
            chats[agent.id]?.removeAll { $0.id == chat.id }
            if !chat.archived && members.contains(agent.id) {
                chats[agent.id, default: []].append(chat)
            }
        }
    }
}

struct Activity: Decodable {
    struct Detail: Decodable { let text: String; let kind: String? }
    let chatId, agentId: String
    let state: String?
    let activity: Detail?
    let queued: Int?

    var ongoing: Bool { ["running", "waiting", "paused", "queued"].contains(state ?? "") }
    var label: String {
        if let text = activity?.text, !text.isEmpty { return text }
        switch state {
        case "waiting": return "Waiting for you"
        case "paused": return "Paused"
        case "queued": return "Queued"
        default: return "Working"
        }
    }
}

typealias Chat = Workspace.Chat
typealias Agent = Workspace.Agent
typealias Row = Line
typealias Attachment = FileAttachment
typealias QueuedPrompt = QueuedPromptItem

struct Transcript {
    private(set) var rows: [Row] = []
    private(set) var entries: [TranscriptEntry] = []

    // The common paths are a new message and a streaming edit to the last row.
    // Regroup only once per batch when a snapshot changes older messages.
    mutating func merge(_ updates: [Row]) {
        var regroup = false
        for row in updates {
            if let last = rows.last, row.seq == last.seq {
                guard row.updatedSeq > last.updatedSeq else { continue }
                rows[rows.count - 1] = row
                if !regroup {
                    regroup = last.createdAt != row.createdAt || !TranscriptEntry.updateTail(row, in: &entries)
                }
            } else if let last = rows.last, row.seq < last.seq {
                var low = 0, high = rows.count
                while low < high {
                    let mid = (low + high) / 2
                    if rows[mid].seq < row.seq { low = mid + 1 } else { high = mid }
                }
                if rows[low].seq == row.seq {
                    guard row.updatedSeq > rows[low].updatedSeq else { continue }
                    rows[low] = row
                } else {
                    rows.insert(row, at: low)
                }
                regroup = true
            } else {
                if !regroup {
                    TranscriptEntry.append(row, previousCreatedAt: rows.last?.createdAt, into: &entries)
                }
                rows.append(row)
            }
        }
        if regroup { entries = TranscriptEntry.entries(rows) }
    }
}

struct Snapshot: Decodable {
    let chat: Chat?
    let rows: [Row]
    let queue: [QueuedPrompt]?
}
struct SessionState: Decodable {
    struct Methods: Decodable { let google: Bool? }
    let authenticated, setupNeeded: Bool
    let methods: Methods?
}

struct ComputerSnapshot: Decodable {
    struct State: Decodable {
        struct Setup: Decodable {
            let title, detail: String
            let command: String?
        }
        let setup: Setup?
        let provider, providerLabel, status, sleepVerb, sleepNote: String
        let billed: Bool
        let progress, error: String?
        let screens, control: [Value]
    }
    let settings: Value
    let state: State
}

enum Event: Decodable {
    case hello, refresh, ignored
    case changed(String)
    case rows(String, [Row])
    case queue(String, [QueuedPrompt])
    case chat(Workspace.Chat)
    case notice(Workspace.Notice)
    case activity(Activity)
    case pause(Bool)

    private enum Keys: String, CodingKey { case type, chatId, rows, items, chat, state, what, paused, notification }
    init(from decoder: Decoder) throws {
        let data = try decoder.container(keyedBy: Keys.self)
        switch try data.decode(String.self, forKey: .type) {
        case "hello": self = .hello
        case "rows": self = .rows(try data.decode(String.self, forKey: .chatId), try data.decode([Row].self, forKey: .rows))
        case "queue": self = .queue(try data.decode(String.self, forKey: .chatId), try data.decode([QueuedPrompt].self, forKey: .items))
        case "chat": self = .chat(try data.decode(Workspace.Chat.self, forKey: .chat))
        case "live": self = .activity(try data.decode(Activity.self, forKey: .state))
        case "pause": self = .pause(try data.decode(Bool.self, forKey: .paused))
        case "changed": self = .changed(try data.decode(String.self, forKey: .what))
        case "notification": self = .notice(try data.decode(Workspace.Notice.self, forKey: .notification))
        case "roster", "agent", "chats": self = .refresh
        default: self = .ignored
        }
    }
}

struct Draft {
    var text = ""
    var attachments: [Attachment] = []
    var isEmpty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && attachments.isEmpty }
}

struct MessageHit: Decodable, Identifiable {
    let chatId, chatTitle, text: String
    let seq: Int
    var id: String { "\(chatId)-\(seq)" }
}
