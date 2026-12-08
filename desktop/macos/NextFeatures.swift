import AppKit
import SwiftUI

// MARK: - Models for Tracks 2, 3, 4, 5

struct AutonomyProfileDTO: Decodable {
    let mode: String
    let categories: [String: String]
}

struct AutonomyStateDTO: Decodable {
    let global: AutonomyProfileDTO
    let agents: [String: AutonomyProfileDTO?]
    let effective: [String: AutonomyProfileDTO]
}

struct OrchestratorConfigDTO: Decodable {
    let enabled: Bool
    let plannerProvider: String
    let plannerModel: String
    let plannerEffort: String
    let executorProvider: String
    let executorModel: String
    let executorEffort: String
    let escalateOnError: Bool
}

struct OrchestratorStateDTO: Decodable {
    let `default`: OrchestratorConfigDTO
    let agents: [String: OrchestratorConfigDTO?]
    let effective: [String: OrchestratorConfigDTO]
}

struct SlashCommandDTO: Decodable, Identifiable, Equatable {
    let name: String
    let usage: String
    let description: String
    let category: String
    let insertsOnly: Bool?
    var id: String { name }
}

struct GoalRunDTO: Decodable, Identifiable {
    let id: String
    let chatId: String
    let agentId: String
    let objective: String
    let status: String
    let iteration: Int
    let maxIterations: Int
    let summary: String
}

struct LoopRunDTO: Decodable, Identifiable {
    let id: String
    let chatId: String
    let agentId: String
    let prompt: String
    let intervalSec: Int
    let maxIterations: Int
    let iteration: Int
    let status: String
}

struct SwarmWorkerDTO: Decodable, Identifiable {
    let id: String
    let agentId: String
    let agentName: String
    let role: String
    let subtask: String
    let status: String
    let summary: String
}

struct SwarmRunDTO: Decodable, Identifiable {
    let id: String
    let chatId: String
    let coordinatorAgentId: String
    let objective: String
    let status: String
    let workers: [SwarmWorkerDTO]
    let synthesis: String
}

struct ChatAutomationsDTO: Decodable {
    let goals: [GoalRunDTO]
    let loops: [LoopRunDTO]
    let swarms: [SwarmRunDTO]
}

struct BtwChatMessage: Identifiable {
    let id = UUID()
    let role: String
    let text: String
    let createdAt: Date = Date()
}

struct BtwAnswerDTO: Decodable {
    let answer: String
    let provider: String?
    let model: String?
}

struct WebhookProviderInfoDTO: Decodable, Identifiable {
    let id: String
    let label: String
    let signatureHeader: String
    let filterKey: String
    let filterPlaceholder: String
    let setupHint: String
}

struct EventRoutineDTO: Decodable, Identifiable {
    let id: String
    let agentId: String
    let name: String
    let prompt: String
    let triggerType: String
    let filter: [String: String]
    let webhookToken: String?
    let webhookPath: String?
    let webhookProvider: String?
    let hasWebhookSecret: Bool?
    let cooldownSec: Int
    let enabled: Bool
    let lastFiredAt: Double?
    let fireCount: Int
}

struct EventRoutineRunDTO: Decodable, Identifiable {
    let id: String
    let routineId: String
    let agentId: String
    let runId: String?
    let triggerType: String
    let eventSummary: String
    let status: String
    let createdAt: Double
}

struct EventRoutineListDTO: Decodable {
    let routines: [EventRoutineDTO]
    let triggers: [String]
    let webhookProviders: [WebhookProviderInfoDTO]?
}

// MARK: - Fallback Slash Commands

enum SlashCatalog {
    static let fallback: [SlashCommandDTO] = [
        SlashCommandDTO(name: "goal", usage: "/goal <desired outcome>", description: "Work non-stop in execute-verify iterations until verified complete", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "btw", usage: "/btw <question>", description: "Temporary floating side chat using current context (not saved to chat)", category: "chat", insertsOnly: true),
        SlashCommandDTO(name: "orchestrator", usage: "/orchestrator [on|off|status|reset]", description: "Toggle Two-Model Orchestrator mode (Planner + Executor) for this chat", category: "chat", insertsOnly: nil),
        SlashCommandDTO(name: "curator", usage: "/curator [status|dry-run|run|consolidate|pause|resume|backup]", description: "Inspect or run Hermes Skill Curator maintenance for this agent", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "grill-me", usage: "/grill-me [topic]", description: "Interview you one sharp question at a time before acting", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "loop", usage: "/loop [5m|30s|3x] <task>", description: "Repeat a prompt on an interval or fixed count until stopped", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "swarm", usage: "/swarm <task>", description: "Split task across parallel workers + verifier and synthesize results", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "plan", usage: "/plan <task>", description: "Create a step-by-step plan and wait for approval before acting", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "remember", usage: "/remember <fact>", description: "Save directly to Second Brain memory", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "recall", usage: "/recall <query>", description: "Search Second Brain memories and Knowledge Vault inline", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "vault", usage: "/vault [new Title | body] or <query>", description: "Search or create a Knowledge Vault note", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "private", usage: "/private [on|off]", description: "Toggle Private Chat mode (pauses auto memory retention)", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "model", usage: "/model [provider/model|reset]", description: "Switch chat model override (use /orchestrator for Two-Model mode)", category: "chat", insertsOnly: nil),
        SlashCommandDTO(name: "summarize", usage: "/summarize", description: "Summarize this conversation concisely", category: "chat", insertsOnly: nil),
        SlashCommandDTO(name: "clear", usage: "/clear", description: "Start a fresh context window in this chat", category: "chat", insertsOnly: nil),
    ]

    static func filter(_ commands: [SlashCommandDTO], draft: String) -> [SlashCommandDTO] {
        let trimmed = draft.drop { $0 == " " || $0 == "\t" }
        guard trimmed.hasPrefix("/"), !trimmed.contains("\n") else { return [] }
        if trimmed.contains(" ") { return [] }
        let q = trimmed.dropFirst().lowercased()
        if q.isEmpty { return commands }

        // 1. Direct command name prefix matches (and hyphen-segment prefix for 2+ chars, e.g. /me -> /grill-me)
        let prefixMatches = commands.filter { cmd in
            let name = cmd.name.lowercased()
            if name.hasPrefix(q) { return true }
            if q.count >= 2 {
                return name.split(separator: "-").dropFirst().contains { $0.hasPrefix(q) }
            }
            return false
        }
        if !prefixMatches.isEmpty { return prefixMatches }

        // 2. For 2+ character queries with no direct prefix match, fall back to name substring and whole-word prefix in category/description
        guard q.count >= 2 else { return [] }
        let nameContains = commands.filter { $0.name.lowercased().contains(q) }
        let seen = Set(nameContains.map(\.name))
        let wordMatches = commands.filter { cmd in
            if seen.contains(cmd.name) { return false }
            let haystack = (cmd.category + " " + cmd.description).lowercased()
            return haystack.split { !$0.isLetter && !$0.isNumber }.contains { $0.hasPrefix(q) }
        }
        return nameContains + wordMatches
    }
}

// MARK: - Track 5: Permissions & Autonomy Settings

struct AutonomySettingsView: View {
    @EnvironmentObject var model: Model
    @State private var state: AutonomyStateDTO?
    @State private var busy = false
    @State private var loadError = ""
    @State private var statusMessage = ""

    private let modes: [(id: String, label: String, desc: String)] = [
        ("ask", "Ask Every Time", "Prompt before dangerous terminal commands, destructive writes, and external app actions."),
        ("workspace_auto", "Workspace Auto", "Auto-allow terminal, files, computer, web, and vault tools. Still ask before external sends or secrets."),
        ("full_auto", "Full Auto (Always Allow)", "Auto-allow all tools & terminal commands without prompting. Global Pause and Never Allow rules still apply."),
    ]

    private let categories: [(id: String, label: String, desc: String)] = [
        ("terminal", "Terminal & Shell", "Shell commands, scripts, and code execution"),
        ("files", "Files & Patches", "Reading, writing, and patching files"),
        ("computer", "Computer & Browser", "Desktop clicks, typing, and browser automation"),
        ("web", "Web Search & Fetch", "Searching the web and reading pages"),
        ("vault", "Second Brain & Vault", "Memories and Obsidian Knowledge Vault notes"),
        ("apps", "Connected Apps & Email", "External apps, messages, and third-party actions"),
    ]

    func load() async {
        do {
            state = try await model.request("autonomy")
            loadError = ""
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    func update(_ path: String, _ payload: [String: Any], note: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request(path, payload, method: "PUT")
                statusMessage = note
                await load()
                model.scheduleBootstrapRefresh()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text("Agent Autonomy & Always-Allow").font(.headline)
                Text("Choose how freely agents can run terminal commands, edit files, and use tools without stopping to ask you every time.")
                    .font(.caption).foregroundStyle(.secondary)
            }

            if !loadError.isEmpty {
                HStack {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                    Spacer()
                    Button("Retry") { Task { await load() } }
                }
            }
            if !statusMessage.isEmpty {
                Text(statusMessage).font(.caption).foregroundStyle(.secondary)
            }

            if let st = state {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(modes, id: \.id) { mode in
                        let active = st.global.mode == mode.id
                        Button {
                            update("autonomy", ["mode": mode.id], note: "Global autonomy set to \(mode.label).")
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                HStack {
                                    Text(mode.label).font(.system(size: 13, weight: .semibold))
                                    Spacer()
                                    if active {
                                        Text("ACTIVE")
                                            .font(.system(size: 10, weight: .bold, design: .monospaced))
                                            .padding(.horizontal, 6).padding(.vertical, 2)
                                            .background(Color.canvas.opacity(0.2))
                                    }
                                }
                                Text(mode.desc)
                                    .font(.system(size: 12))
                                    .foregroundStyle(active ? Color.canvas.opacity(0.85) : Color.secondary)
                                    .multilineTextAlignment(.leading)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10)
                            .foregroundStyle(active ? Color.canvas : Color.primary)
                            .background(active ? Color.primary : Color.floating)
                            .border(active ? Color.primary : Color.primary.opacity(0.22))
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    Text("# Tool Category Overrides").font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(.secondary)
                    ForEach(categories, id: \.id) { cat in
                        let current = st.global.categories[cat.id] ?? "inherit"
                        HStack(alignment: .center, spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(cat.label).font(.system(size: 13, weight: .medium))
                                Text(cat.desc).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 8)
                            SquareSegments(
                                label: cat.label,
                                selection: Binding(
                                    get: { current },
                                    set: { nextPerm in
                                        var updated = st.global.categories
                                        if nextPerm == "inherit" { updated.removeValue(forKey: cat.id) }
                                        else { updated[cat.id] = nextPerm }
                                        update("autonomy", ["categories": updated], note: "Updated \(cat.label) override.")
                                    }
                                ),
                                options: [("inherit", "Preset"), ("allow", "Allow"), ("ask", "Ask"), ("deny", "Deny")]
                            )
                        }
                        .padding(.vertical, 3)
                    }
                }

                if let agents = model.workspace?.agents, !agents.isEmpty {
                    Divider()
                    VStack(alignment: .leading, spacing: 8) {
                        Text("# Per-Agent Autonomy").font(.system(size: 11, weight: .medium, design: .monospaced)).foregroundStyle(.secondary)
                        ForEach(agents) { agent in
                            let ov = st.agents[agent.id] ?? nil
                            let current = ov?.mode ?? "inherit"
                            let eff = st.effective[agent.id]?.mode ?? st.global.mode
                            let modeLabel: (String) -> String = { raw in
                                switch raw {
                                case "ask": return "Ask"
                                case "workspace_auto": return "Workspace"
                                case "full_auto": return "Full Auto"
                                default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
                                }
                            }
                            HStack(spacing: 10) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(agent.name).font(.system(size: 13, weight: .medium))
                                    Text("Effective: \(modeLabel(eff))").font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer(minLength: 8)
                                SquareSegments(
                                    label: agent.name + " autonomy",
                                    selection: Binding(
                                        get: { current },
                                        set: { choice in
                                            if choice == "inherit" {
                                                update("autonomy/" + agent.id, ["inherit": true], note: "\(agent.name) now inherits global autonomy.")
                                            } else {
                                                update("autonomy/" + agent.id, ["mode": choice], note: "\(agent.name) set to \(modeLabel(choice)).")
                                            }
                                        }
                                    ),
                                    options: [("inherit", "Default"), ("ask", "Ask"), ("workspace_auto", "Workspace"), ("full_auto", "Full Auto")]
                                )
                            }
                            .padding(.vertical, 3)
                        }
                    }
                }
            } else if loadError.isEmpty {
                ProgressView("Loading autonomy settings…")
            }
        }
        .padding(14)
        .detailSurface()
        .task { await load() }
    }
}

// MARK: - Track 3: Two-Model Orchestrator Settings

struct OrchestratorSettingsView: View {
    @EnvironmentObject var model: Model
    @State private var state: OrchestratorStateDTO?
    @State private var enabled = false
    @State private var plannerProvider = ""
    @State private var plannerModel = ""
    @State private var plannerEffort = "high"
    @State private var executorProvider = ""
    @State private var executorModel = ""
    @State private var executorEffort = "low"
    @State private var escalateOnError = true
    @State private var busy = false
    @State private var loadError = ""
    @State private var statusMessage = ""

    private let efforts: [(String, String)] = [
        ("none", "None"),
        ("minimal", "Minimal"),
        ("low", "Low"),
        ("medium", "Medium"),
        ("high", "High"),
        ("xhigh", "Extra high"),
    ]

    func syncFields(_ cfg: OrchestratorConfigDTO) {
        enabled = cfg.enabled
        plannerProvider = cfg.plannerProvider
        plannerModel = cfg.plannerModel
        plannerEffort = cfg.plannerEffort
        executorProvider = cfg.executorProvider
        executorModel = cfg.executorModel
        executorEffort = cfg.executorEffort
        escalateOnError = cfg.escalateOnError
    }

    func load() async {
        do {
            let s: OrchestratorStateDTO = try await model.request("orchestrator")
            state = s
            syncFields(s.default)
            loadError = ""
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    func saveDefault() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let payload: [String: Any] = [
                    "enabled": enabled,
                    "plannerProvider": plannerProvider.trimmingCharacters(in: .whitespaces),
                    "plannerModel": plannerModel.trimmingCharacters(in: .whitespaces),
                    "plannerEffort": plannerEffort,
                    "executorProvider": executorProvider.trimmingCharacters(in: .whitespaces),
                    "executorModel": executorModel.trimmingCharacters(in: .whitespaces),
                    "executorEffort": executorEffort,
                    "escalateOnError": escalateOnError,
                ]
                let _: Receipt = try await model.request("orchestrator", payload, method: "PUT")
                statusMessage = "Orchestrator defaults saved."
                await load()
                model.scheduleBootstrapRefresh()
            } catch {
                model.report(error)
            }
        }
    }

    func setAgentOverride(_ agentId: String, mode: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let payload: [String: Any] = mode == "inherit" ? ["inherit": true] : ["enabled": mode == "on"]
                let _: Receipt = try await model.request("orchestrator/" + agentId, payload, method: "PUT")
                statusMessage = "Updated agent Orchestrator override."
                await load()
                model.scheduleBootstrapRefresh()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Two-Model Orchestrator").font(.headline)
                        Text("Two-model Planner + Executor pairing: a strong frontier model plans and diagnoses errors while a fast model executes routine tool calls. Also toggleable per chat via /orchestrator.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button("Refresh") { Task { await load() } }
                }

                if !loadError.isEmpty {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                }
                if !statusMessage.isEmpty {
                    Text(statusMessage).font(.caption).foregroundStyle(.secondary)
                }

                if let st = state {
                    VStack(alignment: .leading, spacing: 12) {
                        Toggle("Enable Orchestrator by default", isOn: $enabled)

                        HStack(alignment: .top, spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Planner provider").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. anthropic, openai-codex", text: $plannerProvider)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Planner model").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. claude-opus-4-6, gemini-2.5-pro", text: $plannerModel)
                            }
                        }

                        HStack(alignment: .top, spacing: 12) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Executor provider").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. anthropic, google", text: $executorProvider)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Executor model").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. claude-sonnet-4-6, gemini-2.5-flash", text: $executorModel)
                            }
                        }

                        ScrollView(.horizontal, showsIndicators: false) {
                            SquareSegments(label: "Planner reasoning effort", selection: $plannerEffort, options: efforts)
                        }
                        ScrollView(.horizontal, showsIndicators: false) {
                            SquareSegments(label: "Executor reasoning effort", selection: $executorEffort, options: efforts)
                        }

                        Toggle("Escalate Executor failures to Planner for recovery diagnosis", isOn: $escalateOnError)

                        Button("Save Orchestrator defaults") { saveDefault() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy)
                    }
                    .padding(14)
                    .detailSurface()

                    if let agents = model.workspace?.agents, !agents.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            Text("# Per-Agent Orchestrator Mode")
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(.secondary)
                            ForEach(agents) { agent in
                                let ov = st.agents[agent.id] ?? nil
                                let mode = ov == nil ? "inherit" : (ov?.enabled == true ? "on" : "off")
                                let eff = st.effective[agent.id] ?? st.default
                                HStack(spacing: 10) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(agent.name).font(.system(size: 13, weight: .medium))
                                        Text(eff.enabled
                                             ? "Planner: \(eff.plannerModel.isEmpty ? agent.model : eff.plannerModel) → Executor: \(eff.executorModel.isEmpty ? agent.model : eff.executorModel)"
                                             : "Single model (\(agent.model))")
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer(minLength: 8)
                                    SquareSegments(
                                        label: agent.name + " orchestrator",
                                        selection: Binding(
                                            get: { mode },
                                            set: { setAgentOverride(agent.id, mode: $0) }
                                        ),
                                        options: [("inherit", "Default"), ("on", "On"), ("off", "Off")]
                                    )
                                }
                                .padding(.vertical, 3)
                            }
                        }
                        .padding(14)
                        .detailSurface()
                    }
                } else if loadError.isEmpty {
                    ProgressView("Loading orchestrator settings…")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(2)
            .padding(.bottom, 24)
            .disabled(busy)
        }
        .task { await load() }
    }
}

// MARK: - Track 2: Slash Palette, Floating /btw Side Chat & Live Automation Bar

struct SlashPaletteView: View {
    let commands: [SlashCommandDTO]
    let selectedIndex: Int
    let onSelect: (SlashCommandDTO) -> Void
    let onClose: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("SLASH COMMANDS")
                    .font(.system(size: 10.5, weight: .bold, design: .monospaced))
                    .foregroundStyle(.secondary)
                Spacer()
                Text("↑↓ navigate · Tab complete · Enter run · Esc close")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: 11)).frame(width: 20, height: 20).contentShape(Rectangle())
                }.buttonStyle(.plain).contentShape(Rectangle()).accessibilityLabel("Close commands").help("Close")
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .background(Color.canvas)
            .overlay(alignment: .bottom) { Rectangle().fill(Color.primary.opacity(0.22)).frame(height: 1) }

            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(commands.enumerated()), id: \.element.id) { idx, cmd in
                            let selected = idx == selectedIndex
                            Button { onSelect(cmd) } label: {
                                HStack(spacing: 10) {
                                    Text("/" + cmd.name)
                                        .font(.system(size: 12.5, weight: .bold, design: .monospaced))
                                        .frame(minWidth: 92, alignment: .leading)
                                    Text(cmd.description)
                                        .font(.system(size: 12, design: .monospaced))
                                        .lineLimit(1)
                                        .truncationMode(.tail)
                                        .foregroundStyle(selected ? Color.canvas.opacity(0.9) : Color.secondary)
                                    Spacer(minLength: 6)
                                    Text(cmd.category.uppercased())
                                        .font(.system(size: 9.5, design: .monospaced))
                                        .padding(.horizontal, 5).padding(.vertical, 2)
                                        .border(selected ? Color.canvas.opacity(0.6) : Color.primary.opacity(0.25))
                                }
                                .padding(.horizontal, 10).padding(.vertical, 7)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .foregroundStyle(selected ? Color.canvas : Color.primary)
                                .background(selected ? Color.primary : Color.clear)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .overlay(alignment: .bottom) { Rectangle().fill(Color.primary.opacity(0.1)).frame(height: 1) }
                            .id(cmd.id)
                        }
                    }
                }
                .frame(maxHeight: min(CGFloat(commands.count) * 34, 240))
                .onChange(of: selectedIndex) { _, idx in
                    guard commands.indices.contains(idx) else { return }
                    proxy.scrollTo(commands[idx].id)
                }
                .onChange(of: commands.map(\.id)) { _, ids in
                    guard let target = ids.indices.contains(selectedIndex) ? ids[selectedIndex] : ids.first else { return }
                    proxy.scrollTo(target)
                }
            }
        }
        .background(Color.floating)
        .border(Color.primary.opacity(0.85))
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
    }
}

struct BtwPopoutView: View {
    @EnvironmentObject var model: Model
    let chat: Chat
    let agentName: String
    let initialQuestion: String
    let requestId: Int
    let onClose: () -> Void

    @State private var messages: [BtwChatMessage] = []
    @State private var input = ""
    @State private var busy = false
    @State private var error = ""
    @State private var promotedIds: Set<UUID> = []
    @State private var promotingIds: Set<UUID> = []
    @State private var lastRequestId = -1
    @FocusState private var focused: Bool

    func ask(_ raw: String) {
        let q = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !busy else { return }
        error = ""
        let historyPayload = messages.map { ["role": $0.role, "text": $0.text] }
        messages.append(BtwChatMessage(role: "user", text: q))
        input = ""
        busy = true
        Task {
            defer { busy = false; focused = true }
            do {
                let res: BtwAnswerDTO = try await model.request("chats/\(chat.id)/btw", ["question": q, "history": historyPayload])
                messages.append(BtwChatMessage(role: "assistant", text: res.answer))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    func promote(_ idx: Int) {
        guard idx < messages.count else { return }
        let msg = messages[idx]
        guard !promotedIds.contains(msg.id), !promotingIds.contains(msg.id) else { return }
        let question = idx > 0 && messages[idx - 1].role == "user" ? messages[idx - 1].text : "Side question"
        promotingIds.insert(msg.id)
        Task {
            defer { promotingIds.remove(msg.id) }
            do {
                let _: Receipt = try await model.request("chats/\(chat.id)/btw/promote", ["question": question, "answer": msg.text])
                promotedIds.insert(msg.id)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles").font(.system(size: 12))
                Text("/btw side chat").font(.system(size: 12.5, weight: .bold, design: .monospaced))
                Text("Reads \(agentName)’s current context · Not saved to transcript")
                    .font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1)
                Spacer()
                if !messages.isEmpty {
                    Button("Clear") { messages = []; promotedIds = []; promotingIds = []; error = "" }
                        .font(.system(size: 11, design: .monospaced))
                }
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: 11)).frame(width: 22, height: 22).contentShape(Rectangle())
                }.buttonStyle(.plain).contentShape(Rectangle()).accessibilityLabel("Close side chat").help("Close").keyboardShortcut(.cancelAction)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(Color.canvas)
            .overlay(alignment: .bottom) { Rectangle().fill(Color.primary.opacity(0.25)).frame(height: 1) }

            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        if messages.isEmpty && !busy {
                            Text("Ask a quick tangential question without interrupting or cluttering this conversation. Press Esc to dismiss.")
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(.secondary)
                        }
                        ForEach(Array(messages.enumerated()), id: \.element.id) { idx, msg in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(msg.role == "user" ? "YOU" : agentName.uppercased())
                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                Text(msg.text)
                                    .font(.system(size: 13, design: .monospaced))
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                if msg.role == "assistant" {
                                    HStack {
                                        Spacer()
                                        if promotedIds.contains(msg.id) {
                                            Text("Promoted to chat").font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                                        } else {
                                            Button(promotingIds.contains(msg.id) ? "Promoting…" : "Promote to chat ↵") { promote(idx) }
                                                .font(.system(size: 11, design: .monospaced))
                                                .disabled(promotingIds.contains(msg.id))
                                        }
                                    }
                                }
                            }
                            .padding(8)
                            .background(Color.canvas)
                            .border(Color.primary.opacity(msg.role == "user" ? 0.45 : 0.2))
                            .id(msg.id)
                        }
                        if busy {
                            HStack(spacing: 6) {
                                ProgressView().controlSize(.small)
                                Text("Thinking in side context…").font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
                            }
                        }
                        if !error.isEmpty {
                            Text(error).font(.system(size: 12, design: .monospaced)).foregroundStyle(.red)
                        }
                    }
                    .padding(10)
                }
                .frame(maxHeight: 220)
                .onChange(of: messages.count) { _, _ in
                    if let last = messages.last { reader.scrollTo(last.id, anchor: .bottom) }
                }
            }

            HStack(spacing: 8) {
                Text("/btw>").font(.system(size: 12, weight: .bold, design: .monospaced)).foregroundStyle(.secondary)
                TextField("Ask a quick side question…", text: $input)
                    .textFieldStyle(.plain)
                    .font(.system(size: 13, design: .monospaced))
                    .focused($focused)
                    .disabled(busy)
                    .onSubmit { ask(input) }
                Button { ask(input) } label: {
                    Image(systemName: "arrow.up").font(.system(size: 11, weight: .bold)).frame(width: 24, height: 24)
                        .background(Color.primary).foregroundStyle(Color.canvas)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .contentShape(Rectangle())
                .accessibilityLabel("Send side question")
                .help("Send")
                .disabled(busy || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(Color.canvas)
            .overlay(alignment: .top) { Rectangle().fill(Color.primary.opacity(0.25)).frame(height: 1) }
        }
        .background(Color.floating)
        .border(Color.primary.opacity(0.85))
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 16)
        .onAppear {
            focused = true
            let q = initialQuestion.trimmingCharacters(in: .whitespacesAndNewlines)
            if !q.isEmpty && requestId != lastRequestId {
                lastRequestId = requestId
                ask(q)
            }
        }
        .onChange(of: requestId) { _, newId in
            focused = true
            let q = initialQuestion.trimmingCharacters(in: .whitespacesAndNewlines)
            if !q.isEmpty && newId != lastRequestId {
                lastRequestId = newId
                ask(q)
            }
        }
    }
}

struct AutomationBarView: View {
    @EnvironmentObject var model: Model
    let chatId: String
    @State private var data: ChatAutomationsDTO?
    @State private var stoppingId: String?

    func load() async {
        do {
            data = try await model.request("chats/\(chatId)/automations")
        } catch {
            // Silently ignore if server hasn't restarted with new endpoints yet
        }
    }

    func stop(kind: String, id: String) {
        stoppingId = id
        Task {
            defer { stoppingId = nil }
            do {
                let _: Receipt = try await model.request("slash/\(kind)/\(id)/stop", [:])
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        let activeGoals = (data?.goals ?? []).filter { $0.status == "running" }
        let activeLoops = (data?.loops ?? []).filter { $0.status == "running" }
        let activeSwarms = (data?.swarms ?? []).filter { ["planning", "running", "verifying"].contains($0.status) }
        Group {
            if !activeGoals.isEmpty || !activeLoops.isEmpty || !activeSwarms.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(activeGoals) { g in
                        HStack(spacing: 8) {
                            Text("/GOAL").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                            Text("\(g.objective) · iter \(g.iteration)/\(g.maxIterations)\(g.summary.isEmpty ? "" : " · " + g.summary)")
                                .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                            Spacer()
                            Button("Stop") { stop(kind: "goals", id: g.id) }.disabled(stoppingId == g.id)
                        }
                    }
                    ForEach(activeLoops) { l in
                        HStack(spacing: 8) {
                            Text("/LOOP").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                            Text("\(l.prompt) · iter \(l.iteration)\(l.maxIterations > 0 ? "/\(l.maxIterations)" : "") · every \(l.intervalSec)s")
                                .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                            Spacer()
                            Button("Stop") { stop(kind: "loops", id: l.id) }.disabled(stoppingId == l.id)
                        }
                    }
                    ForEach(activeSwarms) { s in
                        let done = s.workers.filter { $0.status == "done" }.count
                        HStack(spacing: 8) {
                            Text("/SWARM").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                            Text("\(s.objective) · \(s.status) (\(done)/\(s.workers.count) done)")
                                .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                            Spacer()
                            Button("Stop") { stop(kind: "swarms", id: s.id) }.disabled(stoppingId == s.id)
                        }
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Color.floating)
                .border(Color.primary.opacity(0.35))
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
            }
        }
        .task(id: "\(chatId):\(model.slashTick)") { await load() }
    }
}

// MARK: - Track 4: Event-Driven Routines View

enum WebhookProviderCatalog {
    static let fallback: [WebhookProviderInfoDTO] = [
        WebhookProviderInfoDTO(id: "generic", label: "Generic webhook", signatureHeader: "X-Webhook-Signature / X-Webhook-Secret", filterKey: "source", filterPlaceholder: "Source or event filter (optional, comma-separated)", setupHint: "POST JSON or text to this URL. Optional secret verifies X-Webhook-Signature or X-Webhook-Secret."),
        WebhookProviderInfoDTO(id: "github", label: "GitHub", signatureHeader: "X-Hub-Signature-256", filterKey: "event", filterPlaceholder: "e.g. pull_request.opened, issues.opened, push", setupHint: "Add as a GitHub repo/org Webhook (application/json). Paste the same secret here to verify X-Hub-Signature-256."),
        WebhookProviderInfoDTO(id: "slack", label: "Slack Events API", signatureHeader: "X-Slack-Signature", filterKey: "event", filterPlaceholder: "e.g. app_mention, message", setupHint: "Paste into Slack App → Event Subscriptions Request URL (url_verification handled automatically). Use Slack Signing Secret."),
        WebhookProviderInfoDTO(id: "linear", label: "Linear", signatureHeader: "Linear-Signature", filterKey: "event", filterPlaceholder: "e.g. Issue.create, Issue.update, Comment.create", setupHint: "Add in Linear Settings → API → Webhooks. Paste the Linear signing secret to verify Linear-Signature."),
        WebhookProviderInfoDTO(id: "stripe", label: "Stripe", signatureHeader: "Stripe-Signature", filterKey: "event", filterPlaceholder: "e.g. invoice.paid, checkout.session.completed", setupHint: "Add in Stripe Developers → Webhooks. Paste the whsec_ signing secret to verify Stripe-Signature."),
        WebhookProviderInfoDTO(id: "sentry", label: "Sentry", signatureHeader: "Sentry-Hook-Signature", filterKey: "event", filterPlaceholder: "e.g. issue.created, event_alert.triggered", setupHint: "Add as a Sentry Internal Integration webhook. Paste the client secret to verify Sentry-Hook-Signature."),
    ]

    static func info(for id: String?, from list: [WebhookProviderInfoDTO]) -> WebhookProviderInfoDTO {
        let active = list.isEmpty ? fallback : list
        return active.first { $0.id == (id ?? "generic") } ?? active[0]
    }
}

struct EventRoutinesPanel: View {
    @EnvironmentObject var model: Model
    @Binding var showCreateForm: Bool

    @State private var routines: [EventRoutineDTO] = []
    @State private var webhookProviders: [WebhookProviderInfoDTO] = WebhookProviderCatalog.fallback
    @State private var loaded = false
    @State private var loadError = ""
    @State private var busy = false
    @State private var statusBanner = ""
    @State private var expandedId: String?
    @State private var runsByRoutine: [String: [EventRoutineRunDTO]] = [:]
    @State private var deletingRoutine: EventRoutineDTO?
    @State private var editingSecretRoutineId: String?
    @State private var secretDraft = ""

    // Creation form fields
    @State private var newName = ""
    @State private var newAgentId = ""
    @State private var newTrigger = "webhook"
    @State private var newWebhookProvider = "generic"
    @State private var newWebhookSecret = ""
    @State private var newFilter = ""
    @State private var newCooldown = "60"
    @State private var newPrompt = ""

    private let triggerMeta: [(id: String, label: String, filterKey: String, filterPlaceholder: String)] = [
        ("webhook", "Webhook", "source", "Source filter (optional, e.g. github)"),
        ("vault_change", "Vault Note Change", "pathPrefix", "Path prefix (optional, e.g. Projects/)"),
        ("feed_match", "Feed Match", "keyword", "Keyword filter (optional)"),
        ("run_completed", "Agent Run Completed", "agentId", "Source agent ID (optional)"),
        ("task_completed", "Task Completed", "keyword", "Title keyword (optional)"),
        ("librarian_proposal", "Librarian Proposal", "keyword", "Keyword filter (optional)"),
        ("composio_event", "Connected App (Composio)", "toolkit", "App/toolkit (e.g. gmail, googlecalendar — polls every 2m)"),
    ]

    private func meta(for trigger: String) -> (id: String, label: String, filterKey: String, filterPlaceholder: String) {
        triggerMeta.first { $0.id == trigger } ?? triggerMeta[0]
    }

    private func fullWebhookUrl(_ path: String?) -> String? {
        guard let path, !path.isEmpty else { return nil }
        let baseStr = model.base.absoluteString
        let root = baseStr.hasSuffix("/api/") ? String(baseStr.dropLast(5)) : baseStr
        return root + path
    }

    func load() async {
        do {
            let res: EventRoutineListDTO = try await model.request("event-routines")
            routines = res.routines
            if let providers = res.webhookProviders, !providers.isEmpty {
                webhookProviders = providers
            }
            loaded = true
            loadError = ""
        } catch {
            if !Task.isCancelled {
                loaded = true
                loadError = error.localizedDescription
            }
        }
    }

    func pollComposioNow() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let res: Value = try await model.request("event-routines/poll-composio", [:])
                let skipped = res.string("skipped")
                if !skipped.isEmpty {
                    statusBanner = skipped == "not_configured"
                        ? "Composio is not configured yet (add key in Settings → Platform)."
                        : "Poll skipped: \(skipped)."
                } else {
                    let toolkits = res["checkedToolkits"].elements.map { $0.display }.joined(separator: ", ")
                    let emitted = res["emitted"].display
                    let seeded = res["seeded"].display
                    let tkText = toolkits.isEmpty ? "no connected Gmail/Calendar apps" : toolkits
                    statusBanner = "Checked \(tkText) · \(emitted) triggered" + (seeded != "0" ? " · \(seeded) existing seeded" : "")
                }
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    func loadRuns(_ id: String) async {
        do {
            let rows: [EventRoutineRunDTO] = try await model.request("event-routines/\(id)/runs")
            runsByRoutine[id] = rows
        } catch {}
    }

    func createTrigger() {
        let trimmedName = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPrompt = newPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty, !trimmedPrompt.isEmpty else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let m = meta(for: newTrigger)
                let pInfo = WebhookProviderCatalog.info(for: newWebhookProvider, from: webhookProviders)
                let filterKey = newTrigger == "webhook" ? pInfo.filterKey : m.filterKey
                let fVal = newFilter.trimmingCharacters(in: .whitespacesAndNewlines)
                let filter: [String: String] = fVal.isEmpty ? [:] : [filterKey: fVal]
                let cd = max(0, min(86400, Int(newCooldown) ?? 60))
                let targetAgent = newAgentId.isEmpty ? (model.workspace?.agents.first(where: { $0.isMain })?.id ?? "") : newAgentId
                var payload: [String: Any] = [
                    "agentId": targetAgent,
                    "name": trimmedName,
                    "triggerType": newTrigger,
                    "filter": filter,
                    "cooldownSec": cd,
                    "prompt": trimmedPrompt,
                ]
                if newTrigger == "webhook" {
                    payload["webhookProvider"] = newWebhookProvider
                    let trimmedSecret = newWebhookSecret.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmedSecret.isEmpty {
                        payload["webhookSecret"] = trimmedSecret
                    }
                }
                let _: Receipt = try await model.request("event-routines", payload)
                newName = ""; newFilter = ""; newPrompt = ""; newCooldown = "60"; newWebhookSecret = ""; newWebhookProvider = "generic"
                showCreateForm = false
                statusBanner = "Event trigger created."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !loadError.isEmpty {
                HStack {
                    Text(loadError).foregroundStyle(.red)
                    Spacer()
                    Button("Retry") { Task { await load() } }
                }.roomCard()
            }

            if routines.contains(where: { $0.triggerType == "composio_event" }) {
                HStack(spacing: 10) {
                    Text("Connected apps (Gmail & Google Calendar) are polled every 2 minutes, and inbound webhooks are active.")
                        .font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Poll connected apps") { pollComposioNow() }.disabled(busy)
                }.roomCard()
            }

            if !statusBanner.isEmpty {
                Text(statusBanner).font(.caption).foregroundStyle(.secondary)
            }

            if showCreateForm {
                let m = meta(for: newTrigger)
                let pInfo = WebhookProviderCatalog.info(for: newWebhookProvider, from: webhookProviders)
                VStack(alignment: .leading, spacing: 10) {
                    Text("New Event-Driven Trigger").font(.headline)
                    TextField("Trigger name", text: $newName)
                    SquareChoices(label: "Agent", selection: $newAgentId, options: model.agentChoices("Main agent"))
                    SquareChoices(label: "Trigger source", selection: $newTrigger, options: triggerMeta.map { ($0.id, $0.label) })
                    if newTrigger == "webhook" {
                        SquareChoices(label: "Webhook provider", selection: $newWebhookProvider, options: webhookProviders.map { ($0.id, $0.label) })
                        Text(pInfo.setupHint).font(.caption).foregroundStyle(.secondary)
                        SecureField("Signing secret (optional — verifies \(pInfo.signatureHeader))", text: $newWebhookSecret)
                    }
                    HStack(spacing: 10) {
                        TextField(newTrigger == "webhook" ? pInfo.filterPlaceholder : m.filterPlaceholder, text: $newFilter)
                        TextField("Cooldown (sec)", text: $newCooldown).frame(width: 140)
                    }
                    TextField("Prompt for agent when triggered", text: $newPrompt, axis: .vertical)
                    HStack {
                        Button("Create trigger") { createTrigger() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || newName.trimmingCharacters(in: .whitespaces).isEmpty || newPrompt.trimmingCharacters(in: .whitespaces).isEmpty)
                        Button("Cancel") { showCreateForm = false }
                    }
                }
                .roomCard()
            }

            if !loaded {
                ProgressView("Loading event triggers…")
            } else if routines.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "bolt").font(.system(size: 28))
                    Text("No event triggers yet").font(.headline)
                    Text("Fire agents automatically on verified GitHub, Slack, Linear, Stripe, Sentry, or generic webhooks, Knowledge Vault note edits, Feed matches, completed runs, or Composio events.")
                        .foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 460)
                    Button("Create event trigger") { showCreateForm = true }
                }.frame(maxWidth: .infinity).padding(24)
            } else {
                ForEach(routines) { r in
                    let agentName = model.workspace?.agents.first(where: { $0.id == r.agentId })?.name ?? "Agent"
                    let m = meta(for: r.triggerType)
                    let pInfo = r.triggerType == "webhook" ? WebhookProviderCatalog.info(for: r.webhookProvider, from: webhookProviders) : nil
                    let eyebrowText = (pInfo != nil && pInfo!.id != "generic") ? "\(pInfo!.label) webhook" : m.label
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            RoomEyebrow(text: eyebrowText)
                            if r.triggerType == "webhook", r.hasWebhookSecret == true {
                                Text("SIGNED")
                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Color.primary.opacity(0.1))
                            }
                            Spacer()
                            Text(r.enabled ? "Armed (\(r.fireCount))" : "Paused")
                                .font(.caption.monospaced())
                                .foregroundStyle(.secondary)
                        }
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(r.name).font(.system(size: 20, weight: .semibold))
                                Text("\(agentName) · \(r.cooldownSec)s cooldown" + (r.filter.isEmpty ? "" : " · " + r.filter.map { "\($0.key)=\($0.value)" }.joined(separator: ", ")))
                                    .font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            Toggle("", isOn: Binding(
                                get: { r.enabled },
                                set: { nextVal in
                                    busy = true
                                    Task {
                                        defer { busy = false }
                                        do {
                                            let _: Receipt = try await model.request("event-routines/\(r.id)", ["enabled": nextVal], method: "PATCH")
                                            await load()
                                        } catch { model.report(error) }
                                    }
                                }
                            )).labelsHidden().disabled(busy)
                        }

                        Text(r.prompt).font(.system(size: 13)).foregroundStyle(.secondary)

                        if let url = fullWebhookUrl(r.webhookPath) {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    Text(url).font(.system(size: 11.5, design: .monospaced)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                                    Spacer()
                                    Button("Copy URL") {
                                        NSPasteboard.general.clearContents()
                                        NSPasteboard.general.setString(url, forType: .string)
                                        statusBanner = "Copied webhook URL to clipboard."
                                    }
                                    Button("Rotate token") {
                                        busy = true
                                        Task {
                                            defer { busy = false }
                                            do {
                                                let _: Receipt = try await model.request("event-routines/\(r.id)", ["rotateToken": true], method: "PATCH")
                                                statusBanner = "Webhook token rotated."
                                                await load()
                                            } catch { model.report(error) }
                                        }
                                    }.disabled(busy)
                                }
                                if let pInfo {
                                    Text(pInfo.setupHint).font(.caption2).foregroundStyle(.secondary)
                                }
                            }
                            .padding(8)
                            .background(Color.canvas)
                            .border(Color.primary.opacity(0.2))
                        }

                        if editingSecretRoutineId == r.id {
                            HStack(spacing: 8) {
                                SecureField("New signing secret (stored in Keychain)", text: $secretDraft)
                                Button("Save secret") {
                                    let nextSecret = secretDraft.trimmingCharacters(in: .whitespacesAndNewlines)
                                    guard !nextSecret.isEmpty else { return }
                                    busy = true
                                    Task {
                                        defer { busy = false }
                                        do {
                                            let _: Receipt = try await model.request("event-routines/\(r.id)", ["webhookSecret": nextSecret], method: "PATCH")
                                            editingSecretRoutineId = nil
                                            secretDraft = ""
                                            statusBanner = "Signing secret saved to Keychain."
                                            await load()
                                        } catch { model.report(error) }
                                    }
                                }.disabled(busy || secretDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                if r.hasWebhookSecret == true {
                                    Button("Clear secret") {
                                        busy = true
                                        Task {
                                            defer { busy = false }
                                            do {
                                                let _: Receipt = try await model.request("event-routines/\(r.id)", ["clearWebhookSecret": true], method: "PATCH")
                                                editingSecretRoutineId = nil
                                                secretDraft = ""
                                                statusBanner = "Signing secret cleared."
                                                await load()
                                            } catch { model.report(error) }
                                        }
                                    }.disabled(busy)
                                }
                                Button("Cancel") { editingSecretRoutineId = nil; secretDraft = "" }
                            }
                        }

                        HStack(spacing: 8) {
                            Button("Test trigger") {
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do {
                                        let _: Receipt = try await model.request("event-routines/\(r.id)/test", [:])
                                        statusBanner = "Test trigger fired for \"\(r.name)\"."
                                        await load()
                                        if expandedId == r.id { await loadRuns(r.id) }
                                    } catch { model.report(error) }
                                }
                            }.disabled(busy)

                            if r.triggerType == "webhook" {
                                Button(r.hasWebhookSecret == true ? "Signing secret" : "Add signing secret") {
                                    editingSecretRoutineId = (editingSecretRoutineId == r.id) ? nil : r.id
                                    secretDraft = ""
                                }.disabled(busy)
                            }

                            Button(expandedId == r.id ? "Hide history" : "Trigger history") {
                                if expandedId == r.id { expandedId = nil }
                                else {
                                    expandedId = r.id
                                    Task { await loadRuns(r.id) }
                                }
                            }

                            Spacer()

                            Button("Delete", role: .destructive) {
                                deletingRoutine = r
                            }.disabled(busy)
                        }

                        if expandedId == r.id {
                            let history = runsByRoutine[r.id] ?? []
                            VStack(alignment: .leading, spacing: 6) {
                                Divider()
                                if history.isEmpty {
                                    Text("No trigger fires recorded yet.").font(.caption).foregroundStyle(.secondary)
                                } else {
                                    ForEach(history) { run in
                                        HStack {
                                            Text(run.status.uppercased()).font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                            Text(run.eventSummary).font(.caption).lineLimit(1)
                                            Spacer()
                                            Text(Date(timeIntervalSince1970: run.createdAt / 1000).formatted(date: .abbreviated, time: .shortened))
                                                .font(.caption2.monospaced()).foregroundStyle(.secondary)
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .roomCard()
                }
            }
        }
        .confirmationDialog(
            "Delete event trigger?",
            isPresented: Binding(get: { deletingRoutine != nil }, set: { if !$0 { deletingRoutine = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                guard let r = deletingRoutine else { return }
                deletingRoutine = nil
                busy = true
                Task {
                    defer { busy = false }
                    do {
                        let _: Receipt = try await model.request("event-routines/\(r.id)", method: "DELETE")
                        await load()
                    } catch { model.report(error) }
                }
            }
            Button("Cancel", role: .cancel) { deletingRoutine = nil }
        } message: {
            Text("Delete \"\(deletingRoutine?.name ?? "this trigger")\"? This action cannot be undone.")
        }
        .task { await load() }
    }
}

struct ConvertRoutineSheet: View {
    @EnvironmentObject var model: Model
    @Environment(\.dismiss) private var dismiss

    let item: Item
    let agentId: String
    let onConverted: () async -> Void

    @State private var triggerType = "webhook"
    @State private var webhookProvider = "generic"
    @State private var webhookSecret = ""
    @State private var filterVal = ""
    @State private var cooldownSec = "60"
    @State private var originalAction = "pause"
    @State private var busy = false
    @State private var errorMessage = ""

    private let triggerOptions: [(String, String)] = [
        ("webhook", "Webhook"),
        ("composio_event", "Connected App (Composio)"),
        ("vault_change", "Vault Note Change"),
        ("feed_match", "Feed Match"),
        ("run_completed", "Agent Run Completed"),
        ("task_completed", "Task Completed"),
        ("librarian_proposal", "Librarian Proposal"),
    ]

    private func filterKey(for trigger: String, provider: String) -> String {
        switch trigger {
        case "webhook": return WebhookProviderCatalog.info(for: provider, from: WebhookProviderCatalog.fallback).filterKey
        case "composio_event": return "toolkit"
        case "vault_change": return "pathPrefix"
        case "run_completed": return "agentId"
        default: return "keyword"
        }
    }

    private func prefillDefaults() {
        let text = ((item.name ?? "") + " " + (item.prompt ?? "")).lowercased()
        if text.contains("gmail") || text.contains("email") || text.contains("inbox") || text.contains("calendar") {
            triggerType = "composio_event"
            filterVal = text.contains("calendar") && !text.contains("gmail") && !text.contains("email") ? "googlecalendar" : "gmail"
        } else if text.contains("github") || text.contains("pull request") {
            triggerType = "webhook"; webhookProvider = "github"
        } else if text.contains("slack") {
            triggerType = "webhook"; webhookProvider = "slack"
        } else if text.contains("linear") {
            triggerType = "webhook"; webhookProvider = "linear"
        } else if text.contains("stripe") || text.contains("invoice") {
            triggerType = "webhook"; webhookProvider = "stripe"
        } else if text.contains("sentry") {
            triggerType = "webhook"; webhookProvider = "sentry"
        } else if text.contains("vault") || text.contains("obsidian") {
            triggerType = "vault_change"
        }
    }

    var body: some View {
        let pInfo = WebhookProviderCatalog.info(for: webhookProvider, from: WebhookProviderCatalog.fallback)
        VStack(alignment: .leading, spacing: 12) {
            Text("Switch to event-driven trigger").font(.title3.bold())
            Text("Convert \"\(item.name ?? "Routine")\" from a polling schedule into an event trigger.")
                .font(.caption).foregroundStyle(.secondary)
            SquareChoices(label: "Trigger source", selection: $triggerType, options: triggerOptions)
            if triggerType == "webhook" {
                SquareChoices(label: "Webhook provider", selection: $webhookProvider, options: WebhookProviderCatalog.fallback.map { ($0.id, $0.label) })
                Text(pInfo.setupHint).font(.caption).foregroundStyle(.secondary)
                SecureField("Signing secret (optional — \(pInfo.signatureHeader))", text: $webhookSecret)
            }
            HStack(spacing: 10) {
                TextField(triggerType == "webhook" ? pInfo.filterPlaceholder : "Filter (optional, comma-separated)", text: $filterVal)
                TextField("Cooldown (sec)", text: $cooldownSec).frame(width: 120)
            }
            SquareChoices(label: "Original schedule", selection: $originalAction, options: [
                ("pause", "Pause original schedule"),
                ("delete", "Delete original schedule"),
                ("keep", "Keep both active"),
            ])
            if !errorMessage.isEmpty {
                Text(errorMessage).font(.caption).foregroundStyle(.red)
            }
            HStack {
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                Spacer()
                Button("Convert to event trigger") {
                    busy = true
                    errorMessage = ""
                    Task {
                        defer { busy = false }
                        do {
                            let fk = filterKey(for: triggerType, provider: webhookProvider)
                            let fv = filterVal.trimmingCharacters(in: .whitespacesAndNewlines)
                            let filter: [String: String] = fv.isEmpty ? [:] : [fk: fv]
                            let cd = max(0, min(86400, Int(cooldownSec) ?? 60))
                            var payload: [String: Any] = [
                                "triggerType": triggerType,
                                "webhookProvider": triggerType == "webhook" ? webhookProvider : "generic",
                                "filter": filter,
                                "cooldownSec": cd,
                                "originalAction": originalAction,
                            ]
                            let trimmedSecret = webhookSecret.trimmingCharacters(in: .whitespacesAndNewlines)
                            if triggerType == "webhook", !trimmedSecret.isEmpty {
                                payload["webhookSecret"] = trimmedSecret
                            }
                            let _: Receipt = try await model.request("routines/\(item.id)/convert-to-event?agentId=\(agentId)", payload)
                            await onConverted()
                            dismiss()
                        } catch {
                            errorMessage = error.localizedDescription
                        }
                    }
                }
                .buttonStyle(RoomControlStyle(primary: true))
                .keyboardShortcut(.defaultAction)
                .disabled(busy)
            }
        }
        .padding(22)
        .frame(width: 520)
        .onAppear { prefillDefaults() }
    }
}

