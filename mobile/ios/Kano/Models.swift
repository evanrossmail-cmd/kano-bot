import Foundation

struct Workspace: Decodable {
    struct Preferences: Decodable {
        let theme, selectedAgentId, convoId: String?
        let workspaces: Value?
    }
    let ui: Preferences?
    struct Owner: Decodable { let name: String }
    struct Pause: Decodable { let paused: Bool }
    struct Agent: Decodable, Identifiable {
        let id, name, role, avatarShape, avatarColor, status: String
        let execTarget, description, provider, model, effort, voice, voiceLanguage: String?
        let voiceSpeed: Double?
        let isMain: Bool
        let pinned: Bool?
        var unread: Int?
        let lastActivityAt: Double?
        var isPinned: Bool { isMain || pinned == true }
    }

    struct Chat: Decodable, Identifiable {
        let id, agentId, kind, title: String
        let archived: Bool
        let memberIds: [String]
        let peerAgentId, lastPreview, hermesSessionId: String?
        let lastActivityAt: Double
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

struct Attachment: Decodable, Identifiable {
    let id, name, mime: String
    let size: Int
}

struct Row: Decodable, Identifiable {
    struct Body: Decodable {
        struct Sender: Decodable { let name, kind: String; let id: String? }
        struct Reaction: Decodable { let emoji: String }
        let role, text, title, label, detail, card, status, approvalId: String?
        let summary, excerpt, message, reason, location, preview, error: String?
        let from: Sender?
        let reactions: [Reaction]?
        let attachments: [Attachment]?
        let streaming, interim: Bool?
        let question, answer: String?
        let choices: [String]?
        let multiSelect, skippable: Bool?
        let recommended: Int?
    }
    let seq, updatedSeq: Int
    let createdAt: Double
    let kind: String
    let body: Body
    var id: Int { seq }
}

typealias Line = Row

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

struct QueuedPrompt: Decodable, Identifiable {
    let id, text: String
    let autoSend: Bool
}
struct Snapshot: Decodable {
    let rows: [Row]
    let queue: [QueuedPrompt]?
}
struct SessionState: Decodable {
    struct Methods: Decodable { let google: Bool? }
    let authenticated, setupNeeded: Bool
    let methods: Methods?
}

struct RoutineItem: Decodable, Identifiable {
    let id: String
    let name, scheduleDisplay, agentId: String?
    let enabled: Bool?
}

struct RoutinesSnapshot: Decodable {
    struct Issue: Decodable { let agentId, error: String }
    let routines: [RoutineItem]
    let errors: [Issue]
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
