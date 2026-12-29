import SwiftUI

struct ChatReactions: View {
    static let options = [
        (emoji: "👍", label: "Thumbs up"), (emoji: "❤️", label: "Heart"),
        (emoji: "😂", label: "Laugh"), (emoji: "🎉", label: "Celebrate"),
        (emoji: "👀", label: "Eyes"), (emoji: "✅", label: "Check")
    ]

    @ChatModel private var model: ChatStore
    let reactions: [Line.Body.Reaction]
    let react: (String) -> Void

    var body: some View {
        let grouped = Dictionary(grouping: reactions, by: \.emoji)
        let emojis = Array(Set(grouped.keys)).sorted()
        FlowLayout(spacing: 5) {
            ForEach(emojis, id: \.self) { emoji in
                let group = grouped[emoji] ?? []
                let mine = group.contains { $0.by == "owner" }
                let who = group.map { reaction in
                    reaction.by == "owner" ? "You" : model.workspace?.agents.first { $0.id == reaction.by }?.name ?? "An agent"
                }.joined(separator: ", ")
                Button { react(emoji) } label: {
                    Text(emoji + (group.count > 1 ? " \(group.count)" : ""))
                        .font(.system(size: 13, design: .monospaced))
                        .padding(.horizontal, 8).padding(.vertical, 4).background(Color.floating)
                        .border(Color.primary.opacity(mine ? 0.65 : 0.2))
                }
                .buttonStyle(.plain)
                .accessibilityLabel((mine ? "Remove reaction " : "React with ") + emoji)
                .accessibilityValue(who)
                .accessibilityAddTraits(mine ? .isSelected : [])
                .help(who)
            }
        }
    }
}

/// One fetch per transcript, independent of how many replies are visible.
struct ChatMemory {
    struct Source: Decodable, Identifiable {
        let id: String
        let rowSeq: Int?
        let scope, epistemicType, snippet: String
        let vaultPath: String?
        let flagged: Bool
    }
    private struct Snapshot: Decodable {
        let isPrivate: Bool
        let attributions: [Source]
    }

    var isPrivate = false
    var sources: [Int: [Source]] = [:]

    @MainActor static func load(_ id: String, model: ChatStore) async -> Self? {
        guard let snapshot: Snapshot = try? await model.request("brain/chats/\(id)/memory"),
              !Task.isCancelled else { return nil }
        var result = Self(isPrivate: snapshot.isPrivate)
        for source in snapshot.attributions {
            if let seq = source.rowSeq { result.sources[seq, default: []].append(source) }
        }
        return result
    }
}

struct PrivateChatNotice: View {
    var body: some View {
        Label("Private chat · Messages here are excluded from long-term memory.", systemImage: "lock")
            .font(.caption).foregroundStyle(.secondary).padding(8)
            .frame(maxWidth: .infinity, alignment: .leading).background(Color.floating)
    }
}

struct MemoryCitations: View {
    @ChatModel private var model: ChatStore
    let sources: [ChatMemory.Source]
    @State private var expanded = false
    @State private var flagging: String?
    @State private var flagged = Set<String>()

    private func flag(_ source: ChatMemory.Source) {
        guard flagging == nil else { return }
        flagging = source.id
        Task {
            defer { flagging = nil }
            do {
                let _: Receipt = try await model.request("brain/attributions/\(source.id)/flag", ["reason": "Flagged from chat"])
                flagged.insert(source.id)
            } catch { model.report(error) }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { expanded.toggle() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "brain")
                    Text("Memory used · \(sources.count)")
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                }
                .font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                .padding(.vertical, 6).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityValue(expanded ? "Expanded" : "Collapsed")
            if expanded {
                ForEach(sources) { source in
                    let marked = source.flagged || flagged.contains(source.id)
                    VStack(alignment: .leading, spacing: 6) {
                        Text((source.scope + " · " + source.epistemicType).replacingOccurrences(of: "_", with: " ").capitalized)
                            .font(.caption.bold()).foregroundStyle(.secondary)
                        if let path = source.vaultPath, !path.isEmpty { Text(path).font(.caption).textSelection(.enabled) }
                        Text(source.snippet).font(.callout).textSelection(.enabled)
                        HStack {
                            Button("Inspect") { model.openChatRoom("brain") }
                            Button(marked ? "Flagged" : "Flag") { flag(source) }
                                .disabled(marked || flagging != nil)
                        }.buttonStyle(RoomControlStyle())
                    }
                    .padding(10).frame(maxWidth: 560, alignment: .leading).background(Color.floating)
                    .border(Color.primary.opacity(0.15))
                }
            }
        }.interfaceMotion(expanded)
    }
}

struct ApprovalActions: View {
    @ChatModel private var model: ChatStore
    let id: String
    let choices: [String]
    let payload: Value?
    @State private var busy = false
    @State private var resolved = false
    @State private var confirmAlways = false

    private func decide(_ choice: String) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await model.submitApproval(id, choice: choice)
                resolved = true
            } catch { model.report(error) }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let payload {
                DisclosureGroup("Exactly what will be done") {
                    Text(payload.display).font(.caption.monospaced()).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(10).background(Color.canvas)
                }
            }
            if resolved { Text("Decision recorded") }
            else {
                FlowLayout(spacing: 8) {
                    ForEach(choices, id: \.self) { choice in
                        if let label = ["once": "Allow once", "session": "Allow for session", "always": "Always allow", "deny": "Deny"][choice] {
                            Button(label) {
                                if choice == "always" { confirmAlways = true }
                                else { decide(choice) }
                            }.buttonStyle(RoomControlStyle())
                        }
                    }
                }.disabled(busy || !model.online)
            }
        }
        .confirmationDialog("Always allow this action?", isPresented: $confirmAlways, titleVisibility: .visible) {
            Button("Always allow") { decide("always") }
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct ChatDetails: View {
    let chat: Chat
    var initialShowTrace = false
    @ChatModel private var model: ChatStore
    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var provider: String
    @State private var chosenModel: String
    @State private var effort: String
    /// nil until it is touched: this chat then keeps whatever it has.
    @State private var chosenAuto: Bool?
    @State private var isPrivate: Bool
    @State private var initialPrivate: Bool
    @State private var providers: [Value] = []
    @State private var loadingModels = false
    @State private var busy = false
    @State private var trace: Value?
    @State private var showTrace: Bool

    init(chat: Chat, initialShowTrace: Bool = false) {
        self.chat = chat
        self.initialShowTrace = initialShowTrace
        _title = State(initialValue: chat.title)
        _provider = State(initialValue: chat.modelOverride?.string("provider") ?? "")
        _chosenModel = State(initialValue: chat.modelOverride?.string("model") ?? "")
        _effort = State(initialValue: chat.modelOverride?.string("effort") ?? "")
        let priv = chat.isPrivate == true
        _isPrivate = State(initialValue: priv)
        _initialPrivate = State(initialValue: priv)
        _showTrace = State(initialValue: initialShowTrace)
    }

    private var agentAuto: Bool { model.workspace?.agents.first { $0.id == chat.agentId }?.autoModel == true }
    private var auto: Bool { chosenAuto ?? chatUsesAuto(agentAuto: agentAuto, override: chat.modelOverride) }
    private var single: Bool { ["main", "chat"].contains(chat.kind) }

    private func loadModels(refresh: Bool) async {
        loadingModels = true
        defer { loadingModels = false }
        do {
            let p: Value = try await model.request("agents/" + chat.agentId + "/models" + (refresh ? "?refresh=1" : ""))
            providers = p["providers"].elements
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private var providerDropdownOptions: [DropdownOption<String>] {
        var list = [DropdownOption(value: "", title: "Use agent’s provider")]
        for item in providers {
            let slug = item.string("slug")
            guard !slug.isEmpty else { continue }
            let authed = item["authenticated"].display == "true"
            let access = item.string("access")
            let count = item["models"].elements.count
            let badge: String?
            if access == "unsupported" { badge = "Unsupported" }
            else if access == "local" { badge = count > 0 ? "\(count)" : "Local" }
            else if authed { badge = count > 0 ? "Connected · \(count)" : "Connected" }
            else { badge = "Needs sign-in" }
            list.append(DropdownOption(
                value: slug,
                title: item.string("name").isEmpty ? slug : item.string("name"),
                badge: badge,
                badgeGreen: authed && access != "local" && access != "unsupported",
                disabled: access == "unsupported"
            ))
        }
        return list
    }

    private var providerSelectionBinding: Binding<String> {
        Binding(
            get: { provider },
            set: { nextSlug in
                let prev = provider
                provider = nextSlug
                if nextSlug != prev {
                    if nextSlug.isEmpty {
                        chosenModel = ""
                    } else {
                        let nextModels = providers.first(where: { $0.string("slug") == nextSlug })?["models"].elements.map(\.display).filter { !$0.isEmpty } ?? []
                        if !nextModels.contains(chosenModel) {
                            chosenModel = nextModels.first ?? ""
                        }
                    }
                }
            }
        )
    }

    private func save() async {
        busy = true
        defer { busy = false }
        var fields: [String: Any] = [:]
        if chat.kind != "main" {
            let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty { fields["title"] = trimmed }
        }
        if single {
            var override: [String: String] = [:]
            let fixed = !auto && !provider.isEmpty && !chosenModel.isEmpty
            if fixed { override["provider"] = provider; override["model"] = chosenModel }
            if !effort.isEmpty { override["effort"] = effort }
            // Only a difference from the agent's own setting is kept with the chat.
            if !fixed, auto != agentAuto { override["mode"] = auto ? "auto" : "fixed" }
            fields["modelOverride"] = override.isEmpty ? NSNull() as Any : override
        }
        do {
            if !fields.isEmpty {
                let _: Receipt = try await model.request("chats/" + chat.id, fields, method: "PATCH")
            }
            if isPrivate != initialPrivate {
                let _: Receipt = try await model.request("brain/chats/" + chat.id + "/memory", ["isPrivate": isPrivate], method: "PATCH")
                model.brainTick += 1
            }
            await model.syncWorkspace()
            dismiss()
        } catch {
            model.report(error)
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text(initialShowTrace ? "Runtime trace & options" : "Conversation options")
                        .font(.title2.bold())
                    Spacer()
                    Button("Close") { dismiss() }.buttonStyle(RoomControlStyle())
                }
                if chat.kind != "main" {
                    LabelledField(label: "Name", text: $title)
                } else {
                    Text(chat.title).font(.headline)
                }
                Toggle("Private chat (exclude from long-term memory)", isOn: $isPrivate)
                    .toggleStyle(TerminalToggle())
                if single {
                    Text("Model for this chat only").font(.headline)
                    Toggle("Let Kanto choose the model for each message", isOn: Binding(get: { auto }, set: { chosenAuto = $0 }))
                        .toggleStyle(TerminalToggle())
                    if !auto {
                        SquareDropdown(
                            label: "Provider",
                            selection: providerSelectionBinding,
                            options: providerDropdownOptions,
                            placeholder: "Choose a provider…",
                            icon: { $0.isEmpty ? ChoiceIcon.symbol("person") : ChoiceIcon.provider($0) },
                            refreshing: loadingModels,
                            onRefresh: { Task { await loadModels(refresh: true) } }
                        )
                        if !provider.isEmpty {
                            let selectedProvider = providers.first(where: { $0.string("slug") == provider })
                            let available = (selectedProvider?["models"].elements ?? []).map(\.display).filter { !$0.isEmpty }
                            let total = Int(selectedProvider?["totalModels"].display ?? "") ?? available.count
                            ModelDropdown(
                                label: "Model",
                                selection: $chosenModel,
                                models: available,
                                totalCount: total,
                                refreshing: loadingModels,
                                onRefresh: { Task { await loadModels(refresh: true) } }
                            )
                        }
                    }
                    SquareDropdown(
                        label: "Reasoning effort",
                        selection: $effort,
                        options: [
                            (value: "", title: "Use agent’s effort"),
                            (value: "none", title: "None"),
                            (value: "minimal", title: "Minimal"),
                            (value: "low", title: "Low"),
                            (value: "medium", title: "Medium"),
                            (value: "high", title: "High"),
                            (value: "xhigh", title: "Extra high")
                        ]
                    )
                } else {
                    let members = Set(chat.memberIds + [chat.agentId] + [chat.peerAgentId].compactMap { $0 })
                    Text((model.workspace?.agents.filter { members.contains($0.id) }.map(\.name) ?? []).joined(separator: ", "))
                        .foregroundStyle(.secondary)
                }
                DisclosureGroup("Runtime trace", isExpanded: $showTrace) {
                    if let trace {
                        ScrollView {
                            VStack(alignment: .leading, spacing: 8) {
                                if !trace.string("profile").isEmpty {
                                    Text("Profile · " + trace.string("profile")).font(.caption.monospaced()).foregroundStyle(.secondary)
                                }
                                Text(trace.string("sessionId")).font(.caption.monospaced())
                                if !trace.string("error").isEmpty {
                                    Text(trace.string("error")).foregroundStyle(.red)
                                }
                                ForEach(Array(trace["runs"].elements.enumerated()), id: \.offset) { _, run in
                                    Text(run.string("status") + " · " + run.identifier).font(.caption.monospaced())
                                }
                                ForEach(Array(trace["messages"].elements.enumerated()), id: \.offset) { _, msg in
                                    Text(msg.string("role")).bold()
                                    Text(msg["content"].display).font(.caption.monospaced())
                                }
                            }
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(maxHeight: 240)
                    } else {
                        ProgressView().padding(.vertical, 6)
                    }
                }
                .task(id: showTrace) {
                    guard showTrace else { return }
                    do {
                        trace = try await model.request("chats/" + chat.id + "/trace?agentId=" + chat.agentId)
                    } catch {
                        if !Task.isCancelled { model.report(error) }
                    }
                }
                HStack {
                    Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                    Spacer()
                    Button("Save") { Task { await save() } }
                        .buttonStyle(RoomControlStyle(primary: true))
                        .keyboardShortcut(.defaultAction)
                        .disabled(busy || (chat.kind != "main" && title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty))
                }
            }
            .settingsTypography()
            .padding(20)
        }
        .background(Color.detailBody)
        #if os(macOS)
        .frame(width: 580, height: 560)
        #endif
        .task(id: chat.id) {
            if let meta = await ChatMemory.load(chat.id, model: model) {
                isPrivate = meta.isPrivate
                initialPrivate = meta.isPrivate
            }
            guard single else { return }
            await loadModels(refresh: false)
        }
    }
}
