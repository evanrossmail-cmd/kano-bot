import SwiftUI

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

struct ResearchRunDTO: Decodable, Identifiable {
    let id: String
    let chatId: String
    let agentId: String
    let topic: String
    let status: String
    let phase: String
    let subQuestions: [String]
}

struct ChatAutomationsDTO: Decodable {
    let goals: [GoalRunDTO]
    let loops: [LoopRunDTO]
    let swarms: [SwarmRunDTO]
    let research: [ResearchRunDTO]?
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

// MARK: - Fallback Slash Commands

enum SlashCatalog {
    static let fallback: [SlashCommandDTO] = [
        SlashCommandDTO(name: "goal", usage: "/goal <desired outcome>", description: "Work non-stop in execute-verify iterations until verified complete", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "research", usage: "/research <topic> [--pdf] [--deep]", description: "Run parallel deep research, save a cited brief to Knowledge Vault, and optionally attach PDF", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "btw", usage: "/btw <question>", description: "Temporary floating side chat using current context (not saved to chat)", category: "chat", insertsOnly: true),
        SlashCommandDTO(name: "auto", usage: "/auto [on|off|status|reset]", description: "Let Kanto choose the model for each message in this chat", category: "chat", insertsOnly: nil),
        SlashCommandDTO(name: "curator", usage: "/curator [status|dry-run|run|consolidate|pause|resume|backup]", description: "Inspect or run Hermes Skill Curator maintenance for this agent", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "playbook", usage: "/playbook [list | <name> [input]]", description: "Run a saved multi-step Playbook workflow or list available playbooks", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "grill-me", usage: "/grill-me [topic]", description: "Interview you one sharp question at a time before acting", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "loop", usage: "/loop [5m|30s|3x] <task>", description: "Repeat a prompt on an interval or fixed count until stopped", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "swarm", usage: "/swarm <task>", description: "Split task across parallel workers + verifier and synthesize results", category: "execution", insertsOnly: nil),
        SlashCommandDTO(name: "plan", usage: "/plan <task>", description: "Create a step-by-step plan and wait for approval before acting", category: "workflow", insertsOnly: nil),
        SlashCommandDTO(name: "remember", usage: "/remember <fact>", description: "Save directly to Second Brain memory", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "recall", usage: "/recall <query>", description: "Search Second Brain memories and Knowledge Vault inline", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "vault", usage: "/vault [new Title | body] or <query>", description: "Search or create a Knowledge Vault note", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "private", usage: "/private [on|off]", description: "Toggle Private Chat mode (pauses auto memory retention)", category: "memory", insertsOnly: nil),
        SlashCommandDTO(name: "model", usage: "/model [auto|provider/model|reset]", description: "Fix a model for this chat, or let Kanto choose", category: "chat", insertsOnly: nil),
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
                #if os(macOS)
                Text("↑↓ navigate · Tab complete · Enter run · Esc close")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                #else
                Text("Tap to insert or run")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                #endif
                Button(action: onClose) {
                    Image(systemName: "xmark").font(.system(size: 11)).frame(width: 24, height: 24).contentShape(Rectangle())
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
                                    Image(systemName: ServiceMarks.slashSymbol(for: cmd.name))
                                        .font(.system(size: 12))
                                        .frame(width: 16)
                                        .foregroundStyle(selected ? Color.canvas : Color.secondary)
                                        .accessibilityHidden(true)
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
    @ChatModel var model: ChatStore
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
                            #if os(macOS)
                            Text("Ask a quick tangential question without interrupting or cluttering this conversation. Press Esc to dismiss.")
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(.secondary)
                            #else
                            Text("Ask a quick tangential question without interrupting or cluttering this conversation.")
                                .font(.system(size: 12, design: .monospaced))
                                .foregroundStyle(.secondary)
                            #endif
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
    @ChatModel var model: ChatStore
    let chatId: String
    @State private var data: ChatAutomationsDTO?
    @State private var stoppingId: String?
    @State private var stoppingAll = false
    @State private var expanded = false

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

    func stopAll(goals: [GoalRunDTO], research: [ResearchRunDTO], loops: [LoopRunDTO], swarms: [SwarmRunDTO]) {
        stoppingAll = true
        Task {
            defer { stoppingAll = false }
            for g in goals { let _: Receipt? = try? await model.request("slash/goals/\(g.id)/stop", [:]) }
            for r in research { let _: Receipt? = try? await model.request("slash/research/\(r.id)/stop", [:]) }
            for l in loops { let _: Receipt? = try? await model.request("slash/loops/\(l.id)/stop", [:]) }
            for s in swarms { let _: Receipt? = try? await model.request("slash/swarms/\(s.id)/stop", [:]) }
            await load()
        }
    }

    var body: some View {
        let activeGoals = (data?.goals ?? []).filter { $0.status == "running" }
        let activeLoops = (data?.loops ?? []).filter { $0.status == "running" }
        let activeSwarms = (data?.swarms ?? []).filter { ["planning", "running", "verifying"].contains($0.status) }
        let activeResearch = (data?.research ?? []).filter { $0.status == "running" }
        let total = activeGoals.count + activeLoops.count + activeSwarms.count + activeResearch.count
        let showRows = total == 1 || expanded

        Group {
            if total > 0 {
                VStack(alignment: .leading, spacing: 0) {
                    if total > 1 {
                        HStack(spacing: 8) {
                            Rectangle().fill(Color.green).frame(width: 6, height: 6)
                            Text("\(total) active automations")
                                .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                            if !activeGoals.isEmpty {
                                Text("/GOAL\(activeGoals.count > 1 ? " ×\(activeGoals.count)" : "")")
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(Color.primary.opacity(0.1))
                            }
                            if !activeResearch.isEmpty {
                                Text("/RESEARCH\(activeResearch.count > 1 ? " ×\(activeResearch.count)" : "")")
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(Color.primary.opacity(0.1))
                            }
                            if !activeLoops.isEmpty {
                                Text("/LOOP\(activeLoops.count > 1 ? " ×\(activeLoops.count)" : "")")
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(Color.primary.opacity(0.1))
                            }
                            if !activeSwarms.isEmpty {
                                Text("/SWARM\(activeSwarms.count > 1 ? " ×\(activeSwarms.count)" : "")")
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .padding(.horizontal, 4).padding(.vertical, 1)
                                    .background(Color.primary.opacity(0.1))
                            }
                            Spacer()
                            Button(expanded ? "Hide" : "Details") { expanded.toggle() }
                                .buttonStyle(RoomControlStyle())
                            Button("Stop all") {
                                stopAll(goals: activeGoals, research: activeResearch, loops: activeLoops, swarms: activeSwarms)
                            }
                            .buttonStyle(RoomControlStyle())
                            .disabled(stoppingAll)
                        }
                        .padding(.horizontal, 10).padding(.vertical, 6)
                    }

                    if showRows {
                        if total > 1 { Divider() }
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(activeGoals) { g in
                                HStack(spacing: 8) {
                                    Text("/GOAL").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                        .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                                    Text("\(g.objective) · iter \(g.iteration)/\(g.maxIterations)\(g.summary.isEmpty ? "" : " · " + g.summary)")
                                        .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                                    Spacer()
                                    Button("Stop") { stop(kind: "goals", id: g.id) }.buttonStyle(RoomControlStyle()).disabled(stoppingId == g.id)
                                }
                            }
                            ForEach(activeResearch) { r in
                                HStack(spacing: 8) {
                                    Text("/RESEARCH").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                        .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                                    Text("\(r.topic) · \(r.phase)\(r.subQuestions.isEmpty ? "" : " (\(r.subQuestions.count) threads)")")
                                        .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                                    Spacer()
                                    Button("Stop") { stop(kind: "research", id: r.id) }.buttonStyle(RoomControlStyle()).disabled(stoppingId == r.id)
                                }
                            }
                            ForEach(activeLoops) { l in
                                HStack(spacing: 8) {
                                    Text("/LOOP").font(.system(size: 10.5, weight: .bold, design: .monospaced))
                                        .padding(.horizontal, 5).padding(.vertical, 2).background(Color.primary).foregroundStyle(Color.canvas)
                                    Text("\(l.prompt) · iter \(l.iteration)\(l.maxIterations > 0 ? "/\(l.maxIterations)" : "") · every \(l.intervalSec)s")
                                        .font(.system(size: 12, design: .monospaced)).lineLimit(1).truncationMode(.tail)
                                    Spacer()
                                    Button("Stop") { stop(kind: "loops", id: l.id) }.buttonStyle(RoomControlStyle()).disabled(stoppingId == l.id)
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
                                    Button("Stop") { stop(kind: "swarms", id: s.id) }.buttonStyle(RoomControlStyle()).disabled(stoppingId == s.id)
                                }
                            }
                        }
                        .padding(.horizontal, 10).padding(.vertical, 7)
                    }
                }
                .background(Color.floating)
                .border(Color.primary.opacity(0.32))
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
            }
        }
        .task(id: "\(chatId):\(model.slashTick)") { await load() }
    }
}
