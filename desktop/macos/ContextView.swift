import SwiftUI

/// What an agent is given, beside the chat: its instructions (SOUL.md), the facts rendered into its memory files,
/// and its skills. Everything is editable in place; "Draft for me" asks the agent to propose new instructions,
/// which only the owner can apply.
struct AgentContextView: View {
    let agent: Agent
    @EnvironmentObject private var model: Model
    @State private var snap: Value?
    @State private var loadError = ""
    // Instructions
    @State private var text = ""
    @State private var baseHash = ""
    @State private var fromDraft: (chatId: String, seq: Int)?
    @State private var drafting = false
    @State private var draftSource = "chats"
    @State private var folder = ""
    @State private var note = ""
    // Memory
    @State private var newFact = ""
    @State private var scope = "shared"
    @State private var editing: String?
    @State private var editText = ""
    @State private var forgetting: String?
    @State private var showFiles = false
    // Skills
    @State private var query = ""
    @State private var busy = false
    @State private var message = ""

    private var instructions: Value { snap?["instructions"] ?? .null }
    private var savedText: String { instructions.string("text") }
    private var limit: Int { Int(instructions["limit"].display) ?? 20_000 }
    private var dirty: Bool { text != savedText || fromDraft != nil }

    func load() async {
        do {
            let next: Value = try await model.request("agents/" + agent.id + "/context")
            let followFile = !dirty
            snap = next; loadError = ""
            if followFile { text = next["instructions"].string("text"); baseHash = next["instructions"].string("hash") }
        } catch { if !Task.isCancelled { loadError = error.localizedDescription } }
    }
    func perform(_ action: @escaping () async throws -> Void) {
        busy = true; message = ""
        Task { defer { busy = false }; do { try await action(); await load() } catch { message = error.localizedDescription } }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if snap == nil {
                    if loadError.isEmpty { ProgressView("Reading what \(agent.name) is given…").controlSize(.small) } else { Text(loadError).foregroundStyle(.red) }
                } else {
                    instructionsSection
                    memorySection
                    skillsSection
                }
                if !message.isEmpty { Text(message).font(.caption).foregroundStyle(.red).textSelection(.enabled) }
            }.font(.system(size: 13)).textFieldStyle(DetailField()).padding(.horizontal, 14).padding(.vertical, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task(id: agent.id) { await load() }
        .onChange(of: model.contextTick) { _, _ in Task { await load() } }
    }

    // MARK: Instructions
    @ViewBuilder private var instructionsSection: some View {
        InspectorSection(name: "Instructions", actionTitle: drafting ? "Cancel" : "Draft for me", action: { drafting.toggle() }) {
            VStack(alignment: .leading, spacing: 10) {
                Text("\(agent.name)’s personality and how it works (SOUL.md). Sent with every conversation.").font(.caption).foregroundStyle(.secondary)
                if let running = snap?["drafting"], case .object = running {
                    HStack {
                        Text("\(agent.name) is drafting new instructions. The proposal appears here when it is ready.").font(.caption)
                        Spacer()
                        Button("Watch") { model.requestedTab = running.string("chatId") }.buttonStyle(RoomControlStyle())
                    }
                } else if drafting { draftForm }
                if let draft = snap?["draft"], case .object = draft {
                    let body = draft["body"]
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) { CardBadge(text: "Proposed by " + agent.name, color: Color(hex24: 0xD99B26)); Text(body.string("summary")).textSelection(.enabled) }
                        HStack(spacing: 8) {
                            Button("Apply as written") { perform { let _: Receipt = try await model.request("chats/" + draft.string("chatId") + "/rows/" + draft["seq"].display + "/instructions", ["action": "apply"]) } }.buttonStyle(RoomControlStyle(primary: true))
                            Button("Edit first") { text = body.string("text"); fromDraft = (draft.string("chatId"), Int(draft["seq"].display) ?? 0) }.buttonStyle(RoomControlStyle())
                            Button("Discard") { perform { let _: Receipt = try await model.request("chats/" + draft.string("chatId") + "/rows/" + draft["seq"].display + "/instructions", ["action": "discard"]) } }.buttonStyle(RoomControlStyle())
                        }.disabled(busy)
                    }.padding(8).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.28)) }
                }
                if fromDraft != nil { Text("Editing \(agent.name)’s proposal. Saving applies it; Revert goes back to the current instructions.").font(.caption).foregroundStyle(.secondary) }
                TextEditor(text: $text).font(.system(size: 12.5, design: .monospaced)).scrollContentBackground(.hidden).padding(8)
                    .frame(minHeight: 260).background(Color.floating).border(Color.primary.opacity(0.22))
                    .accessibilityLabel(agent.name + "’s instructions")
                HStack {
                    Text("\(text.count.formatted()) / \(limit.formatted()) characters").font(.caption).foregroundStyle(text.count > limit ? .red : .secondary)
                    Spacer()
                    if dirty { Button("Revert") { text = savedText; baseHash = instructions.string("hash"); fromDraft = nil }.buttonStyle(RoomControlStyle()) }
                    Button("Save") { save() }.buttonStyle(RoomControlStyle(primary: true))
                        .disabled(busy || !dirty || text.count > limit || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }.padding(8)
        }
    }

    private func save() {
        let body: [String: Any] = fromDraft.map { ["text": text, "draft": ["chatId": $0.chatId, "seq": $0.seq]] } ?? ["text": text, "baseHash": baseHash]
        busy = true; message = ""
        Task {
            defer { busy = false }
            do {
                let next: Value = try await model.request("agents/" + agent.id + "/context/instructions", body, method: "PUT")
                fromDraft = nil; snap = next; text = next["instructions"].string("text"); baseHash = next["instructions"].string("hash")
            } catch { message = error.localizedDescription }
        }
    }

    @ViewBuilder private var draftForm: some View {
        VStack(alignment: .leading, spacing: 8) {
            SquareSegments(label: "Draft from", selection: $draftSource, options: [(value: "chats", title: "Recent chats"), (value: "folder", title: "A folder")])
            if draftSource == "folder" { LabelledField(label: "Folder on the Mac running Kanto", text: $folder) }
            LabelledField(label: "Anything to change or keep (optional)", text: $note)
            Text(draftSource == "folder" ? "\(agent.name) reads the folder’s listing and a few key files (README, AGENTS.md, package files)." : "\(agent.name) reads your recent messages to it.")
                .font(.caption).foregroundStyle(.secondary)
            Text("It proposes new instructions; nothing changes until you apply them.").font(.caption).foregroundStyle(.secondary)
            Button("Start draft") {
                perform {
                    let _: Receipt = try await model.request("agents/" + agent.id + "/context/draft", ["source": draftSource, "folder": folder, "note": note])
                    drafting = false
                }
            }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || (draftSource == "folder" && folder.trimmingCharacters(in: .whitespaces).isEmpty))
        }.padding(8).background(Color.primary.opacity(0.03)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }
    }

    // MARK: Memory
    @ViewBuilder private var memorySection: some View {
        let facts = snap?["facts"].elements ?? []
        let shared = facts.filter { $0.string("scope") == "shared" }, own = facts.filter { $0.string("scope") != "shared" }
        let files = snap?["files"] ?? .null
        InspectorSection(name: "Memory", actionTitle: showFiles ? "Hide files" : "Show files", action: { showFiles.toggle() }) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Facts \(agent.name) has in every session. Editing one updates its memory files straight away.").font(.caption).foregroundStyle(.secondary)
                HStack(spacing: 8) {
                    TextField("Something to remember", text: $newFact).onSubmit(addFact)
                    Button("Add", action: addFact).buttonStyle(RoomControlStyle(primary: true)).disabled(busy || newFact.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                SquareSegments(label: "Who can see it", selection: $scope, options: [(value: "shared", title: "Every agent"), (value: "agent", title: "Only " + agent.name)])
                factGroup("About you · shared with every agent", shared, count: files.string("user").count, limit: files["userLimit"].display, empty: "Nothing shared yet.")
                factGroup("Only " + agent.name, own, count: files.string("memory").count, limit: files["memoryLimit"].display, empty: "\(agent.name) has no private notes yet.")
                if showFiles {
                    Text("USER.md, as \(agent.name) reads it").font(.systemLabel).foregroundStyle(.secondary)
                    Text(files.string("user").isEmpty ? "(empty)" : files.string("user")).font(.caption.monospaced()).textSelection(.enabled)
                    Text("MEMORY.md").font(.systemLabel).foregroundStyle(.secondary)
                    Text(files.string("memory").isEmpty ? "(empty)" : files.string("memory")).font(.caption.monospaced()).textSelection(.enabled)
                }
            }.padding(8)
        }
    }

    private func addFact() {
        let t = newFact.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        perform { let _: Receipt = try await model.request("memory", ["text": t, "scope": scope, "agentId": agent.id]); newFact = "" }
    }

    @ViewBuilder private func factGroup(_ title: String, _ facts: [Value], count: Int, limit: String, empty: String) -> some View {
        HStack { Text(title).font(.systemLabel).foregroundStyle(.secondary); Spacer(); Text("\(count.formatted()) / \(limit) in file").font(.caption).foregroundStyle(.secondary) }
        VStack(alignment: .leading, spacing: 0) {
            if facts.isEmpty { Text(empty).foregroundStyle(.secondary).padding(8) }
            ForEach(facts, id: \.identifier) { fact in
                if editing == fact.identifier {
                    HStack(spacing: 6) {
                        TextField("Fact", text: $editText).onSubmit { saveEdit(fact) }
                        Button("Save") { saveEdit(fact) }.buttonStyle(RoomControlStyle(primary: true))
                        Button("Cancel") { editing = nil }.buttonStyle(RoomControlStyle())
                    }.padding(6)
                } else {
                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(fact.string("text")).textSelection(.enabled)
                            Text(fact.string("basis") == "stated" ? "You said" : "Inferred").font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 6)
                        Button("Edit") { editing = fact.identifier; editText = fact.string("text") }.buttonStyle(.plain).foregroundStyle(.secondary)
                        if forgetting == fact.identifier {
                            Button("Forget") { forgetting = nil; perform { let _: Receipt = try await model.request("memory/" + fact.identifier, method: "DELETE") } }.buttonStyle(RoomControlStyle(primary: true))
                            Button("Keep") { forgetting = nil }.buttonStyle(.plain).foregroundStyle(.secondary)
                        } else { Button("Forget…") { forgetting = fact.identifier }.buttonStyle(.plain).foregroundStyle(.secondary) }
                    }.padding(8)
                }
                Divider()
            }
        }.background(Color.primary.opacity(0.03)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.12)) }.disabled(busy)
    }

    private func saveEdit(_ fact: Value) {
        let t = editText.trimmingCharacters(in: .whitespacesAndNewlines)
        editing = nil
        guard !t.isEmpty, t != fact.string("text") else { return }
        perform { let _: Receipt = try await model.request("memory/" + fact.identifier, ["text": t], method: "PATCH") }
    }

    // MARK: Skills
    @ViewBuilder private var skillsSection: some View {
        let skills = snap?["skills"].elements ?? []
        let shown = query.isEmpty ? skills : skills.filter { $0.string("name").localizedCaseInsensitiveContains(query) || $0.string("description").localizedCaseInsensitiveContains(query) }
        let mcp = snap?["mcpSkills"].elements ?? []
        InspectorSection(name: "Skills") {
            VStack(alignment: .leading, spacing: 8) {
                Text("\(skills.filter { $0["enabled"].display == "true" }.count) of \(skills.count) on. \(agent.name) sees each skill’s name and loads it only when a request needs it.").font(.caption).foregroundStyle(.secondary)
                if !(snap?.string("skillsError") ?? "").isEmpty { Text("Skills could not be read: " + (snap?.string("skillsError") ?? "")).font(.caption).foregroundStyle(.red) }
                if skills.count > 12 { TextField("Search \(skills.count) skills", text: $query) }
                if shown.isEmpty { Text(skills.isEmpty ? "No skills installed for this agent." : "No skills match.").foregroundStyle(.secondary) }
                ForEach(shown, id: \.display) { skill in
                    Toggle(isOn: Binding(get: { skill["enabled"].display == "true" }, set: { on in
                        perform { let _: Value = try await model.request("agents/" + agent.id + "/skills/toggle", ["name": skill.string("name"), "enabled": on]) }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(skill.string("name")).font(.system(size: 13, weight: .medium))
                            if !skill.string("description").isEmpty { Text(skill.string("description")).font(.caption).foregroundStyle(.secondary).lineLimit(2) }
                        }
                    }.toggleStyle(TerminalToggle(trailing: true)).disabled(busy)
                }
                if !mcp.isEmpty {
                    Divider()
                    Text("From connected MCP servers").font(.systemLabel).foregroundStyle(.secondary)
                    ForEach(mcp, id: \.display) { server in
                        let names = server["skills"].elements.map { $0.string("name") } + server["prompts"].elements.map { $0.string("name") + " (prompt)" }
                        HStack(alignment: .top) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(server.string("server")).font(.system(size: 13, weight: .medium))
                                Text(names.joined(separator: ", ")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            CardBadge(text: server["enabled"].display == "true" ? "Allowed" : "Not allowed", color: server["enabled"].display == "true" ? Color(hex24: 0x3D9970) : .secondary)
                        }
                    }
                    Text("Allow or stop a server’s skills in Settings → MCP Hub.").font(.caption).foregroundStyle(.secondary)
                }
            }.padding(8)
        }
    }
}
