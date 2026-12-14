import SwiftUI
import CoreGraphics
#if os(iOS)
import WebKit
#endif

extension Value {
    subscript(_ key: String) -> Value {
        if case .object(let fields) = self { return fields[key] ?? .null }
        return .null
    }
    var elements: [Value] {
        if case .array(let values) = self { return values }
        return []
    }
    func string(_ key: String) -> String {
        if case .string(let value) = self[key] { return value }
        return ""
    }
    var identifier: String { string("id") }
    var foundation: Any {
        switch self {
        case .string(let s): return s
        case .number(let n): return n
        case .bool(let b): return b
        case .null: return NSNull()
        case .array(let a): return a.map(\.foundation)
        case .object(let o): return o.mapValues(\.foundation)
        }
    }
    init(foundation: Any?) {
        switch foundation {
        case nil, is NSNull: self = .null
        case let n as NSNumber:
            if CFGetTypeID(n) == CFBooleanGetTypeID() { self = .bool(n.boolValue) }
            else { self = .number(n.doubleValue) }
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map { Value(foundation: $0) })
        case let d as [String: Any]: self = .object(d.mapValues { Value(foundation: $0) })
        default: self = .string(String(describing: foundation!))
        }
    }
}

private struct WorkspaceBadge: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold, design: .monospaced))
            .foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(color.opacity(0.14))
            .overlay { Rectangle().strokeBorder(color.opacity(0.4)) }
    }
}

private struct WorkspaceSegments: View {
    let label: String
    @Binding var selection: String
    let options: [(value: String, title: String)]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(label).font(.systemLabel).foregroundStyle(.secondary)
            HStack(spacing: 6) {
                ForEach(options, id: \.value) { option in
                    let active = selection == option.value
                    Button { selection = option.value } label: {
                        Text(option.title)
                            .font(.system(size: 12.5, weight: active ? .semibold : .regular))
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .foregroundStyle(active ? Color.canvas : Color.primary)
                            .background(active ? Color.primary : Color.floating)
                            .border(active ? Color.primary : Color.primary.opacity(0.22))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
        }
    }
}

// MARK: - Library (Documents) & Tasks

struct WorkspaceRecordsTab: View {
    @Environment(WorkspaceStore.self) private var store
    let agent: Workspace.Agent
    let documents: Bool
    let openDocument: (String, String) -> Void

    @State private var records: [Value] = []
    @State private var sessions: [Value] = []
    @State private var title = ""
    @State private var note = ""
    @State private var removing: String?
    @State private var busy = false
    @State private var loaded = false
    @State private var loadError = ""

    private func load() async throws {
        guard let api = store.api else { return }
        if documents {
            records = try await api.get("documents", query: [.init(name: "agentId", value: agent.id)])
        } else {
            async let tasks: [Value] = api.get("tasks", query: [.init(name: "agentId", value: agent.id)])
            async let runs: [Value] = api.get("runs", query: [
                .init(name: "agentId", value: agent.id),
                .init(name: "limit", value: "20")
            ])
            (records, sessions) = try await (tasks, runs)
        }
        loaded = true
        loadError = ""
    }

    private func perform(_ action: @escaping (WorkspaceAPI) async throws -> Void) {
        guard let api = store.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await action(api)
                try await load()
            } catch { store.report(error) }
        }
    }

    private func tokenSummary(_ run: Value) -> String {
        [run.string("model"), run["inputTokens"].display + " in", run["outputTokens"].display + " out"].joined(separator: " · ")
    }

    private func addTask(_ start: Bool) {
        let trimmed = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let noteText = note
        perform { api in
            try await api.post(["tasks"], [
                "agentId": .string(agent.id),
                "title": .string(trimmed),
                "note": .string(noteText),
                "start": .bool(start)
            ])
            title = ""
            note = ""
        }
    }

    private func change(_ item: Value, _ state: String) {
        perform { api in
            try await api.post(["tasks", item.identifier], ["state": .string(state)], method: "PATCH")
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(documents ? "Pages and documents" : "Tasks").font(.title2.bold())
                if !loadError.isEmpty {
                    HStack {
                        Text(loadError).font(.caption).foregroundStyle(.red)
                        Spacer()
                        Button("Retry") {
                            Task {
                                do { try await load() }
                                catch {
                                    if !(error is CancellationError) && (error as? ServerError)?.status != 401 {
                                        loadError = error.localizedDescription
                                    }
                                }
                            }
                        }
                    }
                }
                if documents {
                    Button("New note") {
                        perform { api in
                            let row: Value = try await api.send(["documents"], [
                                "agentId": .string(agent.id),
                                "kind": .string("note"),
                                "content": .string(""),
                                "title": .string("Untitled note")
                            ])
                            openDocument(row.identifier, row.string("title"))
                        }
                    }
                } else {
                    TextField("A task for " + agent.name, text: $title)
                    if !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        TextField("Notes (optional)", text: $note, axis: .vertical)
                        HStack(spacing: 8) {
                            Button("Add and start now") { addTask(true) }
                            Button("Add for later") { addTask(false) }
                        }
                    }
                }
                if !loaded && loadError.isEmpty {
                    ProgressView()
                } else if loaded && records.isEmpty {
                    Text(documents ? "Nothing written yet." : "No tasks yet.").foregroundStyle(.secondary)
                }
                ForEach(records, id: \.identifier) { row in
                    if documents {
                        Button { openDocument(row.identifier, row.string("title")) } label: {
                            DetailRow(title: row.string("title"),
                                      subtitle: row.string("kind").capitalized + " · Version " + row["version"].display,
                                      icon: "doc.text").detailSurface()
                        }.buttonStyle(.plain)
                    } else {
                        let closed = ["done", "cancelled", "failed"].contains(row.string("state"))
                        VStack(alignment: .leading, spacing: 6) {
                            Text(row.string("title")).font(.headline)
                            Text(row.string("state").replacingOccurrences(of: "_", with: " ").capitalized)
                                .font(.caption).foregroundStyle(.secondary)
                            if !row.string("note").isEmpty { Text(row.string("note")) }
                            if case .number(let progress) = row["progress"], !closed {
                                ProgressView(value: progress)
                            }
                            HStack(spacing: 8) {
                                Button(closed ? "Reopen" : "Mark done") { change(row, closed ? "todo" : "done") }
                                if !closed { Button("Cancel") { change(row, "cancelled") } }
                                Button("Delete", role: .destructive) { removing = row.identifier }
                            }
                        }
                        .padding(10).detailSurface()
                    }
                }
                if !documents {
                    Text("Work sessions").font(.headline).padding(.top, 6)
                    if loaded && sessions.isEmpty {
                        Text("Nothing has run yet.").foregroundStyle(.secondary)
                    }
                    ForEach(sessions, id: \.identifier) { run in
                        DisclosureGroup(run.string("status").capitalized + " · " + run.string("origin").capitalized) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(run.string("inputPreview")).textSelection(.enabled)
                                Text(tokenSummary(run)).font(.caption).foregroundStyle(.secondary)
                                if !run.string("error").isEmpty {
                                    Text(run.string("error")).foregroundStyle(.red)
                                }
                                if ["queued", "running", "waiting"].contains(run.string("status")) {
                                    Button("Stop run") {
                                        perform { api in
                                            try await api.post(["runs", run.identifier, "stop"], ["tree": .bool(true)])
                                        }
                                    }
                                }
                            }.padding(.top, 4)
                        }
                        .padding(10).detailSurface()
                    }
                }
            }
            .padding(14).settingsTypography().frame(maxWidth: .infinity, alignment: .leading).disabled(busy)
        }
        .scrollDismissesKeyboard(.interactively)
        .task {
            var interval: Double = 5.0
            while !Task.isCancelled {
                do {
                    try await load()
                    interval = 5.0
                } catch {
                    if Task.isCancelled || error is CancellationError || (error as? ServerError)?.status == 401 { return }
                    loadError = error.localizedDescription
                    interval = min(30.0, interval * 2)
                }
                try? await Task.sleep(for: .seconds(interval))
            }
        }
        .confirmationDialog("Delete this task?", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), presenting: removing) { id in
            Button("Delete", role: .destructive) {
                perform { api in try await api.post(["tasks", id], method: "DELETE") }
            }
        }
    }
}

// MARK: - Document Tab

struct WorkspaceDocumentTab: View {
    @Environment(WorkspaceStore.self) private var store
    let id: String
    var onTitle: (String) -> Void = { _ in }
    var onClose: () -> Void

    @State private var document: Value?
    @State private var mode = "Read"
    @State private var version: Int?
    @State private var base = 0
    @State private var title = ""
    @State private var content = ""
    @State private var error = ""
    @State private var busy = false
    @State private var remove = false
    @State private var revision = 0

    private func action(_ perform: @escaping (WorkspaceAPI) async throws -> Void) {
        guard let api = store.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await perform(api)
                error = ""
            } catch { self.error = error.localizedDescription }
        }
    }

    @ViewBuilder private func documentBody(_ row: Value) -> some View {
        let source = row.string("content")
        let html = row.string("mime") == "text/html"
            || source.range(of: #"^\s*(<!doctype html|<html[\s>])"#, options: [.regularExpression, .caseInsensitive]) != nil
        if html {
            #if os(iOS)
            SandboxedHTMLPreview(source: source)
                .frame(maxWidth: .infinity, minHeight: 220, maxHeight: .infinity)
                .background(Color.floating).border(Color.primary.opacity(0.22))
            #else
            ScrollView { Text(source).font(.caption.monospaced()).frame(maxWidth: .infinity, alignment: .leading) }
            #endif
        } else {
            ScrollView {
                if source.isEmpty {
                    Text("This note is empty.").foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else if let styled = try? AttributedString(markdown: source, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)) {
                    Text(styled).font(.system(size: 14)).lineSpacing(4).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text(source).font(.system(size: 14)).lineSpacing(4).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let document {
                Text(document.string("title")).font(.title3.bold())
                if mode != "Edit" {
                    HStack(spacing: 8) {
                        Button("Read") { version = nil; mode = "Read" }.buttonStyle(RoomControlStyle(primary: mode == "Read"))
                        Button("Version history") { mode = "History" }.buttonStyle(RoomControlStyle(primary: mode == "History"))
                    }
                }
                if mode == "History" {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(Array(document["versions"].elements.enumerated()), id: \.offset) { _, row in
                                Button {
                                    version = Int(row["version"].display)
                                    mode = "Read"
                                } label: {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("Version " + row["version"].display).fontWeight(.medium)
                                        Text(row.string("actor") + " · " + row.string("reason"))
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .padding(10).detailSurface()
                                }.buttonStyle(.plain).accessibilityLabel("Version " + row["version"].display)
                            }
                            Button("Delete document", role: .destructive) { remove = true }
                                .buttonStyle(RoomControlStyle())
                                .padding(.top, 8)
                        }
                    }
                } else if mode == "Edit" {
                    TextField("Title", text: $title).textFieldStyle(DetailField())
                    TextEditor(text: $content)
                        .font(.system(size: 13.5, design: .monospaced))
                        .scrollContentBackground(.hidden).padding(8)
                        .background(Color.floating).border(Color.primary.opacity(0.22))
                    HStack {
                        Button("Cancel") { mode = "Read" }.buttonStyle(RoomControlStyle())
                        Spacer()
                        Button("Save as a new version") {
                            action { api in
                                try await api.post(["documents", id], [
                                    "title": .string(title),
                                    "content": .string(content),
                                    "baseVersion": .number(Double(base))
                                ], method: "PUT")
                                mode = "Read"
                                version = nil
                                revision += 1
                            }
                        }
                        .buttonStyle(RoomControlStyle(primary: true))
                        .disabled(title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                } else {
                    if document["version"].display != document["shownVersion"].display {
                        Text("Viewing version " + document["shownVersion"].display).font(.caption).foregroundStyle(.secondary)
                        HStack(spacing: 8) {
                            Button("Current version") { version = nil }.buttonStyle(RoomControlStyle())
                            Button("Restore this version") {
                                action { api in
                                    try await api.post(["documents", id, "restore"], [
                                        "version": .number(Double(Int(document["shownVersion"].display) ?? 0)),
                                        "expectedCurrent": .number(Double(Int(document["version"].display) ?? 0))
                                    ])
                                    version = nil
                                    revision += 1
                                }
                            }.buttonStyle(RoomControlStyle(primary: true))
                        }
                    } else {
                        Button("Edit") {
                            title = document.string("title")
                            content = document.string("content")
                            base = Int(document["version"].display) ?? 0
                            mode = "Edit"
                        }.buttonStyle(RoomControlStyle())
                    }
                    documentBody(document)
                }
            } else if error.isEmpty {
                ProgressView("Loading document…")
            }
            if !error.isEmpty {
                Text(error).foregroundStyle(.red).textSelection(.enabled)
                HStack(spacing: 8) {
                    Button("Reload document") { mode = "Read"; version = nil; revision += 1 }.buttonStyle(RoomControlStyle())
                    Button("Close") { onClose() }.buttonStyle(RoomControlStyle())
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .disabled(busy)
        .confirmationDialog("Delete this document?", isPresented: $remove) {
            Button("Delete", role: .destructive) {
                action { api in
                    try await api.post(["documents", id], method: "DELETE")
                    onClose()
                }
            }
        } message: { Text("You can restore it in Settings → History.") }
        .task(id: "\(id)-\(version ?? 0)-\(revision)") {
            guard let api = store.api else { return }
            do {
                let query = version.map { [URLQueryItem(name: "version", value: String($0))] } ?? []
                let data: Value = try await api.get(["documents", id], query: query)
                try Task.checkCancellation()
                document = data
                error = ""
                if version == nil { onTitle(data.string("title")) }
            } catch {
                if !Task.isCancelled { self.error = error.localizedDescription }
            }
        }
    }
}

#if os(iOS)
private struct SandboxedHTMLPreview: UIViewRepresentable {
    let source: String

    final class Coordinator: NSObject, WKNavigationDelegate {
        var displayed: String?
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            let initial = action.navigationType == .other && action.targetFrame?.isMainFrame == true && action.request.url?.absoluteString == "about:blank"
            decisionHandler(initial ? .allow : .cancel)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        guard context.coordinator.displayed != source else { return }
        context.coordinator.displayed = source
        let policy = "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'"
        view.loadHTMLString("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\">" + source, baseURL: nil)
    }
}
#endif

// MARK: - Context (Instructions, Memory, Skills)

struct WorkspaceContextTab: View {
    @Environment(WorkspaceStore.self) private var store
    let agent: Workspace.Agent
    let watchChat: (String) -> Void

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

    private func load() async {
        guard let api = store.api else { return }
        do {
            let next: Value = try await api.get(["agents", agent.id, "context"])
            try Task.checkCancellation()
            let followFile = !dirty
            snap = next
            loadError = ""
            if followFile {
                text = next["instructions"].string("text")
                baseHash = next["instructions"].string("hash")
            }
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    private func perform(_ action: @escaping (WorkspaceAPI) async throws -> Void) {
        guard let api = store.api else { return }
        busy = true
        message = ""
        Task {
            defer { busy = false }
            do {
                try await action(api)
                await load()
            } catch { message = error.localizedDescription }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                if snap == nil {
                    if loadError.isEmpty {
                        ProgressView("Reading what \(agent.name) is given…").controlSize(.small)
                    } else {
                        Text(loadError).foregroundStyle(.red)
                    }
                } else {
                    instructionsSection
                    memorySection
                    skillsSection
                }
                if !message.isEmpty {
                    Text(message).font(.caption).foregroundStyle(.red).textSelection(.enabled)
                }
            }
            .font(.system(size: 13))
            .textFieldStyle(DetailField())
            .padding(.horizontal, 14).padding(.vertical, 16)
        }
        .scrollDismissesKeyboard(.interactively)
        .task(id: "\(agent.id)-\(store.contextTick)") { await load() }
    }

    @ViewBuilder private var instructionsSection: some View {
        InspectorSection(name: "Instructions", actionTitle: drafting ? "Cancel" : "Draft for me", action: { drafting.toggle() }) {
            VStack(alignment: .leading, spacing: 10) {
                Text("\(agent.name)’s personality and how it works (SOUL.md). Sent with every conversation.")
                    .font(.caption).foregroundStyle(.secondary)
                if let running = snap?["drafting"], case .object = running {
                    HStack {
                        Text("\(agent.name) is drafting new instructions. The proposal appears here when it is ready.").font(.caption)
                        Spacer()
                        Button("Watch") { watchChat(running.string("chatId")) }.buttonStyle(RoomControlStyle())
                    }
                } else if drafting {
                    draftForm
                }
                if let draft = snap?["draft"], case .object = draft {
                    let body = draft["body"]
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            WorkspaceBadge(text: "Proposed by " + agent.name, color: Color(hex24: 0xD99B26))
                            Text(body.string("summary")).textSelection(.enabled)
                        }
                        HStack(spacing: 8) {
                            Button("Apply as written") {
                                perform { api in
                                    try await api.post(["chats", draft.string("chatId"), "rows", draft["seq"].display, "instructions"],
                                                       ["action": .string("apply")])
                                }
                            }.buttonStyle(RoomControlStyle(primary: true))
                            Button("Edit first") {
                                text = body.string("text")
                                fromDraft = (draft.string("chatId"), Int(draft["seq"].display) ?? 0)
                            }.buttonStyle(RoomControlStyle())
                            Button("Discard") {
                                perform { api in
                                    try await api.post(["chats", draft.string("chatId"), "rows", draft["seq"].display, "instructions"],
                                                       ["action": .string("discard")])
                                }
                            }.buttonStyle(RoomControlStyle())
                        }.disabled(busy)
                    }.padding(8).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.28)) }
                }
                if fromDraft != nil {
                    Text("Editing \(agent.name)’s proposal. Saving applies it; Revert goes back to the current instructions.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                TextEditor(text: $text)
                    .font(.system(size: 12.5, design: .monospaced))
                    .scrollContentBackground(.hidden).padding(8)
                    .frame(minHeight: 220)
                    .background(Color.floating).border(Color.primary.opacity(0.22))
                    .accessibilityLabel(agent.name + "’s instructions")
                HStack {
                    Text("\(text.count.formatted()) / \(limit.formatted()) characters")
                        .font(.caption).foregroundStyle(text.count > limit ? .red : .secondary)
                    Spacer()
                    if dirty {
                        Button("Revert") {
                            text = savedText
                            baseHash = instructions.string("hash")
                            fromDraft = nil
                        }.buttonStyle(RoomControlStyle())
                    }
                    Button("Save") { saveInstructions() }
                        .buttonStyle(RoomControlStyle(primary: true))
                        .disabled(busy || !dirty || text.count > limit || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }.padding(8)
        }
    }

    private func saveInstructions() {
        guard let api = store.api else { return }
        let body: [String: Value]
        if let draft = fromDraft {
            body = [
                "text": .string(text),
                "draft": .object(["chatId": .string(draft.chatId), "seq": .number(Double(draft.seq))])
            ]
        } else {
            body = ["text": .string(text), "baseHash": .string(baseHash)]
        }
        busy = true
        message = ""
        Task {
            defer { busy = false }
            do {
                let next: Value = try await api.send(["agents", agent.id, "context", "instructions"], body, method: "PUT")
                fromDraft = nil
                snap = next
                text = next["instructions"].string("text")
                baseHash = next["instructions"].string("hash")
            } catch { message = error.localizedDescription }
        }
    }

    private var draftForm: some View {
        VStack(alignment: .leading, spacing: 8) {
            WorkspaceSegments(label: "Draft from", selection: $draftSource, options: [
                (value: "chats", title: "Recent chats"),
                (value: "folder", title: "A folder")
            ])
            if draftSource == "folder" {
                Text("Folder on the Mac running Kano").font(.systemLabel).foregroundStyle(.secondary)
                TextField("Folder path", text: $folder)
            }
            Text("Anything to change or keep (optional)").font(.systemLabel).foregroundStyle(.secondary)
            TextField("Optional note", text: $note)
            Text(draftSource == "folder"
                 ? "\(agent.name) reads the folder’s listing and a few key files (README, AGENTS.md, package files)."
                 : "\(agent.name) reads your recent messages to it.")
                .font(.caption).foregroundStyle(.secondary)
            Text("It proposes new instructions; nothing changes until you apply them.")
                .font(.caption).foregroundStyle(.secondary)
            Button("Start draft") {
                perform { api in
                    try await api.post(["agents", agent.id, "context", "draft"], [
                        "source": .string(draftSource),
                        "folder": .string(folder),
                        "note": .string(note)
                    ])
                    drafting = false
                }
            }
            .buttonStyle(RoomControlStyle(primary: true))
            .disabled(busy || (draftSource == "folder" && folder.trimmingCharacters(in: .whitespaces).isEmpty))
        }
        .padding(8)
        .background(Color.primary.opacity(0.03))
        .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }
    }

    @ViewBuilder private var memorySection: some View {
        let facts = snap?["facts"].elements ?? []
        let shared = facts.filter { $0.string("scope") == "shared" }
        let own = facts.filter { $0.string("scope") != "shared" }
        let files = snap?["files"] ?? .null
        InspectorSection(name: "Memory", actionTitle: showFiles ? "Hide files" : "Show files", action: { showFiles.toggle() }) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Facts \(agent.name) has in every session. Editing one updates its memory files straight away.")
                    .font(.caption).foregroundStyle(.secondary)
                HStack(spacing: 8) {
                    TextField("Something to remember", text: $newFact).onSubmit(addFact)
                    Button("Add", action: addFact)
                        .buttonStyle(RoomControlStyle(primary: true))
                        .disabled(busy || newFact.trimmingCharacters(in: .whitespaces).isEmpty)
                }
                WorkspaceSegments(label: "Who can see it", selection: $scope, options: [
                    (value: "shared", title: "Every agent"),
                    (value: "agent", title: "Only " + agent.name)
                ])
                factGroup("About you · shared with every agent", shared,
                          count: files.string("user").count, limit: files["userLimit"].display,
                          empty: "Nothing shared yet.")
                factGroup("Only " + agent.name, own,
                          count: files.string("memory").count, limit: files["memoryLimit"].display,
                          empty: "\(agent.name) has no private notes yet.")
                if showFiles {
                    Text("USER.md, as \(agent.name) reads it").font(.systemLabel).foregroundStyle(.secondary)
                    Text(files.string("user").isEmpty ? "(empty)" : files.string("user"))
                        .font(.caption.monospaced()).textSelection(.enabled)
                    Text("MEMORY.md").font(.systemLabel).foregroundStyle(.secondary)
                    Text(files.string("memory").isEmpty ? "(empty)" : files.string("memory"))
                        .font(.caption.monospaced()).textSelection(.enabled)
                }
            }.padding(8)
        }
    }

    private func addFact() {
        let t = newFact.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return }
        perform { api in
            try await api.post(["memory"], [
                "text": .string(t),
                "scope": .string(scope),
                "agentId": .string(agent.id)
            ])
            newFact = ""
        }
    }

    @ViewBuilder private func factGroup(_ title: String, _ facts: [Value], count: Int, limit: String, empty: String) -> some View {
        HStack {
            Text(title).font(.systemLabel).foregroundStyle(.secondary)
            Spacer()
            Text("\(count.formatted()) / \(limit) in file").font(.caption).foregroundStyle(.secondary)
        }
        VStack(alignment: .leading, spacing: 0) {
            if facts.isEmpty {
                Text(empty).foregroundStyle(.secondary).padding(8)
            }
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
                            Text(fact.string("basis") == "stated" ? "You said" : "Inferred")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 6)
                        Button("Edit") {
                            editing = fact.identifier
                            editText = fact.string("text")
                        }.buttonStyle(.plain).foregroundStyle(.secondary)
                        if forgetting == fact.identifier {
                            Button("Forget") {
                                forgetting = nil
                                perform { api in try await api.post(["memory", fact.identifier], method: "DELETE") }
                            }.buttonStyle(RoomControlStyle(primary: true))
                            Button("Keep") { forgetting = nil }.buttonStyle(.plain).foregroundStyle(.secondary)
                        } else {
                            Button("Forget…") { forgetting = fact.identifier }.buttonStyle(.plain).foregroundStyle(.secondary)
                        }
                    }.padding(8)
                }
                Divider()
            }
        }
        .background(Color.primary.opacity(0.03))
        .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.12)) }
        .disabled(busy)
    }

    private func saveEdit(_ fact: Value) {
        let t = editText.trimmingCharacters(in: .whitespacesAndNewlines)
        editing = nil
        guard !t.isEmpty, t != fact.string("text") else { return }
        perform { api in
            try await api.post(["memory", fact.identifier], ["text": .string(t)], method: "PATCH")
        }
    }

    @ViewBuilder private var skillsSection: some View {
        let skills = snap?["skills"].elements ?? []
        let shown = query.isEmpty ? skills : skills.filter {
            $0.string("name").localizedCaseInsensitiveContains(query)
                || $0.string("description").localizedCaseInsensitiveContains(query)
        }
        let mcp = snap?["mcpSkills"].elements ?? []
        InspectorSection(name: "Skills") {
            VStack(alignment: .leading, spacing: 8) {
                Text("\(skills.filter { $0["enabled"].display == "true" }.count) of \(skills.count) on. \(agent.name) sees each skill’s name and loads it only when a request needs it.")
                    .font(.caption).foregroundStyle(.secondary)
                if !(snap?.string("skillsError") ?? "").isEmpty {
                    Text("Skills could not be read: " + (snap?.string("skillsError") ?? ""))
                        .font(.caption).foregroundStyle(.red)
                }
                if skills.count > 12 {
                    TextField("Search \(skills.count) skills", text: $query)
                }
                if shown.isEmpty {
                    Text(skills.isEmpty ? "No skills installed for this agent." : "No skills match.")
                        .foregroundStyle(.secondary)
                }
                ForEach(shown, id: \.display) { skill in
                    Toggle(isOn: Binding(get: { skill["enabled"].display == "true" }, set: { on in
                        perform { api in
                            try await api.post(["agents", agent.id, "skills", "toggle"], [
                                "name": .string(skill.string("name")),
                                "enabled": .bool(on)
                            ])
                        }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(skill.string("name")).font(.system(size: 13, weight: .medium))
                            if !skill.string("description").isEmpty {
                                Text(skill.string("description")).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                            }
                        }
                    }.toggleStyle(TerminalToggle(trailing: true)).disabled(busy)
                }
                if !mcp.isEmpty {
                    Divider()
                    Text("From connected MCP servers").font(.systemLabel).foregroundStyle(.secondary)
                    ForEach(mcp, id: \.display) { server in
                        let names = server["skills"].elements.map { $0.string("name") }
                            + server["prompts"].elements.map { $0.string("name") + " (prompt)" }
                        HStack(alignment: .top) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(server.string("server")).font(.system(size: 13, weight: .medium))
                                Text(names.joined(separator: ", ")).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            WorkspaceBadge(
                                text: server["enabled"].display == "true" ? "Allowed" : "Not allowed",
                                color: server["enabled"].display == "true" ? Color(hex24: 0x3D9970) : .secondary
                            )
                        }
                    }
                    Text("Allow or stop a server’s skills in Settings → MCP Hub.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }.padding(8)
        }
    }
}

// MARK: - Pinned App Tab

private enum MobileAppDocument {
    static let csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none';"

    static func build(kind: String, content: String) -> String {
        let meta = "<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
        let style = """
        <style>
          html, body { margin: 0; padding: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; background: transparent; color: #181818; }
          @media (prefers-color-scheme: dark) { html, body { color: #e8e8e8; } }
          svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
        </style>
        """
        if kind != "svg", content.range(of: "<html[\\s>]", options: [.regularExpression, .caseInsensitive]) != nil {
            if let head = content.range(of: "<head[^>]*>", options: [.regularExpression, .caseInsensitive]) {
                return content.replacingCharacters(in: head, with: content[head] + meta)
            }
            if let html = content.range(of: "<html[^>]*>", options: [.regularExpression, .caseInsensitive]) {
                return content.replacingCharacters(in: html, with: content[html] + "<head>" + meta + "</head>")
            }
        }
        return "<!doctype html><html><head>\(meta)\(style)</head><body>\(content)</body></html>"
    }

    static func bootstrap() -> String {
        """
        (function(){
          var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.kano;
          function call(op, args) { return h ? h.postMessage({ op: op, args: args }) : Promise.reject(new Error('Unavailable')); }
          var kano = { pinned: true,
            state: {
              get: function (k) { return call('state.get', { key: k == null ? '' : String(k) }); },
              set: function (k, v) { return call('state.set', { key: String(k), value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }); },
              remove: function (k) { return call('state.set', { key: String(k), value: null }); }
            },
            ask: function (t) { return call('ask', { text: String(t == null ? '' : t) }); }
          };
          try { Object.defineProperty(window, 'kano', { value: Object.freeze(kano), writable: false, configurable: false }); } catch (_) { window.kano = kano; }
        })();
        """
    }
}

#if os(iOS)
@MainActor private final class MobileAppBridge: NSObject, WKScriptMessageHandlerWithReply {
    let perform: (String, [String: Any]) async throws -> Any?
    init(perform: @escaping (String, [String: Any]) async throws -> Any?) { self.perform = perform }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else {
            replyHandler(nil, "Bad call")
            return
        }
        let args = body["args"] as? [String: Any] ?? [:]
        let perform = self.perform
        Task { @MainActor in
            do { replyHandler(try await perform(op, args) ?? NSNull(), nil) }
            catch { replyHandler(nil, error.localizedDescription) }
        }
    }
}

private struct SandboxedAppWebView: UIViewRepresentable {
    let html: String
    let handler: MobileAppBridge

    final class Coordinator: NSObject, WKNavigationDelegate {
        var displayed: String?
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(navigationAction.navigationType == .other && navigationAction.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: MobileAppDocument.bootstrap(), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addScriptMessageHandler(handler, contentWorld: .page, name: "kano")
        config.userContentController = content
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.isOpaque = false
        return view
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.displayed != html else { return }
        context.coordinator.displayed = html
        webView.loadHTMLString(html, baseURL: nil)
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "kano", contentWorld: .page)
    }
}
#endif

struct WorkspacePinnedAppTab: View {
    @Environment(WorkspaceStore.self) private var store
    let appId: String
    var onUnpinned: () -> Void = {}

    @State private var app: Value?
    @State private var gone = false
    @State private var loadError = ""
    @State private var busy = false
    @State private var confirmUnpin = false
    #if os(iOS)
    @State private var handler: MobileAppBridge?
    #endif

    private var agentName: String {
        store.workspace?.agents.first(where: { $0.id == app?.string("agentId") })?.name ?? "its agent"
    }

    private func load() async {
        guard let api = store.api else { return }
        do {
            app = try await api.get(["pinned-apps", appId])
            gone = false
            loadError = ""
        } catch {
            if Task.isCancelled { return }
            if (error as? ServerError)?.status == 404 { gone = true }
            else { loadError = error.localizedDescription }
        }
    }

    private func setAllow(_ on: Bool) {
        guard let api = store.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do { app = try await api.send(["pinned-apps", appId], ["allowAsk": .bool(on)], method: "PATCH") }
            catch { store.report(error) }
        }
    }

    private func unpin() {
        guard let api = store.api else { return }
        busy = true
        Task {
            defer { busy = false; confirmUnpin = false }
            do {
                try await api.post(["pinned-apps", appId], method: "DELETE")
                gone = true
                onUnpinned()
            } catch { store.report(error) }
        }
    }

    #if os(iOS)
    private func makeBridge() -> MobileAppBridge {
        let store = self.store
        let appId = self.appId
        return MobileAppBridge { op, args in
            guard let api = store.api else { throw URLError(.notConnectedToInternet) }
            let key = args["key"] as? String ?? ""
            switch op {
            case "state.get":
                let query = key.isEmpty ? [] : [URLQueryItem(name: "key", value: key)]
                let r: Value = try await api.get(["pinned-apps", appId, "state"], query: query)
                return r["value"].foundation
            case "state.set":
                try await api.post(["pinned-apps", appId, "state"], [
                    "key": .string(key),
                    "value": Value(foundation: args["value"])
                ], method: "PUT")
                return nil
            case "ask":
                let started: Value = try await api.send(["pinned-apps", appId, "ask"], [
                    "text": .string(args["text"] as? String ?? "")
                ])
                let runId = started.string("runId")
                let until = Date().addingTimeInterval(600)
                while Date() < until {
                    try await Task.sleep(for: .milliseconds(1500))
                    let r: Value = try await api.get(["pinned-apps", appId, "ask", runId])
                    switch r.string("status") {
                    case "completed": return r.string("output")
                    case "failed", "cancelled", "interrupted":
                        let err = r.string("error")
                        throw ServerError(status: 0, message: err.isEmpty ? "The agent’s turn \(r.string("status"))." : err)
                    default: continue
                    }
                }
                throw ServerError(status: 0, message: "The agent did not answer within ten minutes.")
            default:
                throw ServerError(status: 0, message: "Unknown call.")
            }
        }
    }
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if gone {
                Text("This app is no longer pinned").font(.headline)
                Text("It was unpinned, so its saved state is gone. The artifact is still in the chat it came from.")
                    .foregroundStyle(.secondary)
            } else if let app {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.string("title")).font(.system(size: 15, weight: .semibold)).lineLimit(2)
                        let bytes = Int(app["stateBytes"].display) ?? 0
                        Text("Version \(app["version"].display)" + (bytes > 2 ? " · \(max(1, bytes / 1024)) KB saved" : ""))
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if confirmUnpin {
                        Button("Unpin and erase") { unpin() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Keep") { confirmUnpin = false }.buttonStyle(RoomControlStyle())
                    } else {
                        Button("Unpin…") { confirmUnpin = true }.buttonStyle(RoomControlStyle())
                    }
                }
                Toggle(isOn: Binding(get: { app["allowAsk"].display == "true" }, set: { setAllow($0) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Can message \(agentName)")
                        Text(app["allowAsk"].display == "true"
                             ? "Its messages start turns in its own chat, with \(agentName)’s usual permissions."
                             : "Off: the app can only keep its own data. It never has network access.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .toggleStyle(TerminalToggle()).disabled(busy)
                .padding(8).background(Color.primary.opacity(0.03))
                .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }

                #if os(iOS)
                if let handler {
                    SandboxedAppWebView(html: MobileAppDocument.build(kind: app.string("kind"), content: app.string("content")), handler: handler)
                        .id(app["version"].display)
                        .frame(maxWidth: .infinity, minHeight: 300, maxHeight: .infinity)
                        .background(Color.floating).border(Color.primary.opacity(0.22))
                }
                #else
                Text(app.string("title")).frame(maxWidth: .infinity, maxHeight: .infinity)
                #endif
            } else if !loadError.isEmpty {
                Text(loadError).foregroundStyle(.red)
            } else {
                ProgressView("Opening app…").controlSize(.small)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: "\(appId)-\(store.appsTick)") {
            #if os(iOS)
            if handler == nil { handler = makeBridge() }
            #endif
            await load()
        }
    }
}

// MARK: - Computer Tab (Status + Live RFB Desktop)

@MainActor private final class DesktopScreenClient: ObservableObject {
    @Published var frame: CGImage?
    @Published var status = "Connecting…"
    @Published var controlling = false
    private var ws: URLSessionWebSocketTask?
    private(set) var width = 0
    private(set) var height = 0

    private func send(_ bytes: [UInt8]) async throws {
        guard let ws else { throw URLError(.networkConnectionLost) }
        try await ws.send(.data(Data(bytes)))
    }

    private nonisolated static func u16(_ data: Data, _ index: Int) -> Int { Int(data[index]) << 8 | Int(data[index + 1]) }
    private nonisolated static func u32(_ data: Data, _ index: Int) -> Int { u16(data, index) << 16 | u16(data, index + 2) }
    private nonisolated static func pair(_ n: Int) -> [UInt8] { [UInt8(truncatingIfNeeded: n >> 8), UInt8(truncatingIfNeeded: n)] }

    func disconnect() {
        ws?.cancel(with: .goingAway, reason: nil)
    }

    private nonisolated static func runRFB(
        socket: URLSessionWebSocketTask,
        onSize: @MainActor @Sendable @escaping (Int, Int) -> Void,
        onFrame: @MainActor @Sendable @escaping (CGImage) -> Void
    ) async throws {
        var buffer = Data()
        var cursor = 0
        func read(_ count: Int) async throws -> Data {
            guard count >= 0, count <= 32_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
            while buffer.count - cursor < count {
                try Task.checkCancellation()
                guard case .data(let part) = try await socket.receive() else { throw URLError(.networkConnectionLost) }
                if cursor > 0 && (cursor == buffer.count || cursor >= 65_536) {
                    if cursor == buffer.count { buffer.removeAll(keepingCapacity: true) }
                    else { buffer.removeFirst(cursor) }
                    cursor = 0
                }
                buffer.append(part)
            }
            let result = buffer.subdata(in: cursor..<(cursor + count))
            cursor += count
            if cursor == buffer.count {
                buffer.removeAll(keepingCapacity: true)
                cursor = 0
            } else if cursor >= 262_144 {
                buffer.removeFirst(cursor)
                cursor = 0
            }
            return result
        }
        func write(_ bytes: [UInt8]) async throws { try await socket.send(.data(Data(bytes))) }

        guard try await read(12) == Data("RFB 003.008\n".utf8) else { throw URLError(.badServerResponse) }
        try await write(Array("RFB 003.008\n".utf8))
        guard try await read(2) == Data([1, 1]) else { throw URLError(.userAuthenticationRequired) }
        try await write([1])
        guard try await read(4) == Data(repeating: 0, count: 4) else { throw URLError(.userAuthenticationRequired) }
        try await write([1])
        let initData = try await read(24)
        let width = u16(initData, 0), height = u16(initData, 2)
        guard width > 0, height > 0, width * height <= 8_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
        _ = try await read(u32(initData, 20))
        await onSize(width, height)
        var pixels = Data(count: width * height * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue)
        try await write([0, 0, 0, 0, 32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 0, 8, 16, 0, 0, 0])
        try await write([2, 0, 0, 1, 0, 0, 0, 0])
        let region = [UInt8](repeating: 0, count: 4) + pair(width) + pair(height)
        try await write([3, 0] + region)
        while !Task.isCancelled {
            let type = try await read(1)[0]
            if type == 2 { continue }
            if type == 3 { let header = try await read(7); _ = try await read(u32(header, 3)); continue }
            guard type == 0 else { throw URLError(.cannotDecodeContentData) }
            let header = try await read(3)
            for _ in 0..<u16(header, 1) {
                let r = try await read(12)
                let x = u16(r, 0), y = u16(r, 2), w = u16(r, 4), h = u16(r, 6)
                guard u32(r, 8) == 0, x + w <= width, y + h <= height else { throw URLError(.cannotDecodeContentData) }
                let rowBytes = w * 4
                let block = try await read(rowBytes * h)
                let strideBytes = width * 4
                pixels.withUnsafeMutableBytes { dstBuf in
                    block.withUnsafeBytes { srcBuf in
                        guard let dstBase = dstBuf.baseAddress, let srcBase = srcBuf.baseAddress else { return }
                        for row in 0..<h {
                            let dstOffset = (y + row) * strideBytes + x * 4
                            let srcOffset = row * rowBytes
                            memcpy(dstBase.advanced(by: dstOffset), srcBase.advanced(by: srcOffset), rowBytes)
                        }
                    }
                }
            }
            guard let provider = CGDataProvider(data: pixels as CFData),
                  let cg = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                                   bytesPerRow: width * 4, space: colorSpace, bitmapInfo: bitmapInfo,
                                   provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
            else { throw URLError(.cannotDecodeContentData) }
            await onFrame(cg)
            try await write([3, 1] + region)
        }
    }

    func connect(agentID: String, api: WorkspaceAPI) async {
        let socket: URLSessionWebSocketTask
        do { socket = try api.webSocket(["agents", agentID, "screen"], subprotocol: "binary") }
        catch { status = error.localizedDescription; return }
        socket.maximumMessageSize = 32_000_000
        ws = socket
        frame = nil
        status = "Connecting…"
        socket.resume()
        defer {
            socket.cancel(with: .goingAway, reason: nil)
            if ws === socket { ws = nil; frame = nil }
        }
        do {
            try await Self.runRFB(
                socket: socket,
                onSize: { [weak self] w, h in
                    guard let self, self.ws === socket else { return }
                    self.width = w
                    self.height = h
                },
                onFrame: { [weak self] cg in
                    guard let self, self.ws === socket else { return }
                    self.frame = cg
                    if self.status != "Live" { self.status = "Live" }
                }
            )
        } catch {
            if !Task.isCancelled, ws === socket { status = error.localizedDescription }
        }
    }

    func tap(_ x: CGFloat, _ y: CGFloat) async throws {
        guard controlling, width > 0, height > 0 else { return }
        let px = Self.pair(max(0, min(width - 1, Int(x * CGFloat(width)))))
        let py = Self.pair(max(0, min(height - 1, Int(y * CGFloat(height)))))
        try await send([5, 1] + px + py)
        try await send([5, 0] + px + py)
    }

    func typeText(_ text: String) async throws {
        guard controlling else { return }
        for char in text.unicodeScalars {
            let v = char.value == 10 ? 0xff0d : char.value > 255 ? 0x01000000 | char.value : char.value
            let key = [UInt8(truncatingIfNeeded: v >> 24), UInt8(truncatingIfNeeded: v >> 16),
                       UInt8(truncatingIfNeeded: v >> 8), UInt8(truncatingIfNeeded: v)]
            try await send([4, 1, 0, 0] + key)
            try await send([4, 0, 0, 0] + key)
        }
    }
}

struct WorkspaceComputerTab: View {
    @Environment(WorkspaceStore.self) private var store
    let agent: Workspace.Agent
    @StateObject private var screen = DesktopScreenClient()
    @State private var info: ComputerSnapshot.State?
    @State private var loadError = ""
    @State private var busy = false
    @State private var confirming: String?
    @State private var watching = false
    @State private var text = ""
    @State private var switching = false
    @State private var fullScreen = false

    private var hasDesktop: Bool {
        ["remote", "host"].contains(agent.execTarget ?? "")
    }

    private func applyControl(_ state: ComputerSnapshot.State) {
        guard let local = state.screens.first(where: { $0.string("agentId") == agent.id }) else {
            screen.controlling = false
            return
        }
        screen.controlling = state.control.contains {
            $0.string("screenId") == local.string("screenId") && $0.string("owner") == "owner"
        }
    }

    private func refreshOnce() async {
        guard let api = store.api else { return }
        do {
            let snap: ComputerSnapshot = try await api.get("computer")
            try Task.checkCancellation()
            info = snap.state
            loadError = ""
            if !switching { applyControl(snap.state) }
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    private func performAction(_ path: String) {
        guard let api = store.api else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                try await api.post(["computer", path], ["confirm": .bool(true)])
                await refreshOnce()
            } catch { store.report(error) }
        }
    }

    private func changeControl() async {
        guard !switching, let api = store.api else { return }
        switching = true
        defer { switching = false }
        let action = screen.controlling ? "handback" : "takeover"
        do {
            let state: ComputerSnapshot.State = try await api.send(["agents", agent.id, action])
            applyControl(state)
        } catch { store.report(error) }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let info {
                    Text(info.providerLabel).font(.title2.bold())
                    Text(info.status.capitalized).font(.systemLabel).foregroundStyle(.secondary)
                    if let setup = info.setup {
                        Text(setup.title).font(.headline)
                        Text(setup.detail).foregroundStyle(.secondary)
                        if let command = setup.command {
                            Text(command).font(.caption.monospaced()).textSelection(.enabled)
                                .padding(8).detailSurface()
                        }
                    }
                    if let progress = info.progress { Text(progress) }
                    if let error = info.error { Text(error).foregroundStyle(.red) }
                    if !loadError.isEmpty { Text(loadError).font(.caption).foregroundStyle(.secondary) }
                    if info.status == "running" {
                        Text(info.sleepNote).font(.caption).foregroundStyle(.secondary)
                        Button(info.sleepVerb) { confirming = "suspend" }.buttonStyle(RoomControlStyle())
                    } else if ["stopped", "suspended", "error"].contains(info.status) {
                        Button("Wake computer") { confirming = "wake" }.buttonStyle(RoomControlStyle(primary: true))
                    }
                    if info.status == "absent" {
                        Button("Set up computer") { confirming = "create" }.buttonStyle(RoomControlStyle(primary: true))
                    }
                } else if !loadError.isEmpty {
                    Text(loadError).foregroundStyle(.secondary)
                    Button("Retry") { Task { await refreshOnce() } }.buttonStyle(RoomControlStyle())
                } else {
                    ProgressView("Checking computer…")
                }

                if hasDesktop {
                    Divider()
                    Toggle("View desktop", isOn: $watching).toggleStyle(TerminalToggle())
                    if watching {
                        Text(screen.status).font(.caption).foregroundStyle(.secondary)
                        if screen.frame != nil {
                            desktopPicture
                            HStack(spacing: 8) {
                                Button("Full screen") { fullScreen = true }.buttonStyle(RoomControlStyle())
                                Button(screen.controlling ? "Hand back" : "Take control") {
                                    Task { await changeControl() }
                                }.buttonStyle(RoomControlStyle(primary: !screen.controlling)).disabled(switching)
                            }
                            if screen.controlling {
                                TextField("Type on desktop", text: $text)
                                    .textFieldStyle(DetailField())
                                    .onSubmit {
                                        let entry = text
                                        guard !entry.isEmpty else { return }
                                        text = ""
                                        Task {
                                            do { try await screen.typeText(entry + "\n") }
                                            catch { store.report(error) }
                                        }
                                    }
                            }
                        }
                    }
                }
            }
            .padding(14).frame(maxWidth: .infinity, alignment: .leading).disabled(busy)
        }
        .scrollDismissesKeyboard(.interactively)
        .task {
            var delay = 5
            while !Task.isCancelled {
                await refreshOnce()
                let transitioning = info?.progress != nil
                    || ["creating", "starting", "waking", "stopping", "suspending", "deleting"].contains(info?.status ?? "")
                delay = loadError.isEmpty ? (transitioning ? 3 : 20) : min(max(delay, 5) * 2, 60)
                try? await Task.sleep(for: .seconds(delay))
            }
        }
        .task(id: watching) {
            if watching, let api = store.api {
                await screen.connect(agentID: agent.id, api: api)
            }
        }
        .onChange(of: watching) { _, value in
            if !value { fullScreen = false; screen.disconnect() }
        }
        .onDisappear { fullScreen = false; screen.disconnect() }
        .confirmationDialog("Change computer state?", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }), presenting: confirming) { path in
            Button(path.capitalized) { performAction(path) }
        } message: { path in
            Text(path == "create"
                 ? (info?.billed == true ? "Creating this computer starts billing with the provider." : "Download Linux and allocate disk space on this Mac.")
                 : (info?.sleepNote ?? ""))
        }
        .sheet(isPresented: $fullScreen) {
            VStack(spacing: 8) {
                HStack {
                    Text(screen.controlling ? "You have control" : "Viewing desktop").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Button(screen.controlling ? "Hand back" : "Take control") {
                        Task { await changeControl() }
                    }.buttonStyle(RoomControlStyle()).disabled(switching || screen.frame == nil)
                    Button("Done") { fullScreen = false }.buttonStyle(RoomControlStyle(primary: true))
                }.padding(12)
                desktopPicture.frame(maxWidth: .infinity, maxHeight: .infinity)
            }.kanoStyle().background(Color.canvas.ignoresSafeArea())
        }
    }

    @ViewBuilder private var desktopPicture: some View {
        if let cg = screen.frame {
            let ratio = screen.width > 0 && screen.height > 0 ? CGFloat(screen.width) / CGFloat(screen.height) : 16.0 / 9.0
            GeometryReader { geo in
                Image(decorative: cg, scale: 1)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(width: geo.size.width, height: geo.size.height)
                    .contentShape(Rectangle())
                    .gesture(SpatialTapGesture().onEnded { value in
                        guard screen.controlling, geo.size.width > 0, geo.size.height > 0 else { return }
                        let nx = max(0, min(1, value.location.x / geo.size.width))
                        let ny = max(0, min(1, value.location.y / geo.size.height))
                        Task {
                            do { try await screen.tap(nx, ny) }
                            catch { store.report(error) }
                        }
                    })
            }
            .aspectRatio(ratio, contentMode: .fit)
            .border(Color.primary.opacity(0.22))
        }
    }
}

// MARK: - Terminal Tab

struct WorkspaceTerminalTab: View {
    @Environment(WorkspaceStore.self) private var store
    struct Event: Decodable {
        let type: String
        let data, note, error, target, cwd: String?
        let code: Int?
    }

    let agent: Workspace.Agent
    @State private var socket: URLSessionWebSocketTask?
    @State private var output = ""
    @State private var command = ""
    @State private var ready = false
    @State private var busy = false
    @State private var local = false
    @State private var retry = 0
    @FocusState private var commandFocused: Bool

    private func send(_ msg: [String: String]) async throws {
        guard let socket else { throw URLError(.notConnectedToInternet) }
        try await socket.send(.string(String(decoding: try JSONEncoder().encode(msg), as: UTF8.self)))
    }

    private func runCommand() {
        let text = command
        guard ready, !busy, !text.isEmpty else { return }
        command = ""
        busy = true
        output += "\n$ " + text + "\n"
        Task {
            do { try await send(["type": "run", "command": text, "id": UUID().uuidString]) }
            catch {
                output += error.localizedDescription
                busy = false
                commandFocused = true
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ScrollView {
                Text(output.isEmpty ? "Connecting to terminal…" : output)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .defaultScrollAnchor(.bottom)
            .background(Color.floating).border(Color.primary.opacity(0.22))
            .scrollDismissesKeyboard(.interactively)

            HStack(spacing: 8) {
                TextField("Command", text: $command)
                    .textFieldStyle(DetailField())
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                    .focused($commandFocused)
                    .onSubmit(runCommand)
                    .disabled(!ready || busy)
                Button("Run", action: runCommand)
                    .buttonStyle(RoomControlStyle(primary: true))
                    .disabled(!ready || busy || command.isEmpty)
            }
            HStack(spacing: 8) {
                if busy && local {
                    Button("Interrupt") { Task { try? await send(["type": "interrupt"]) } }
                        .buttonStyle(RoomControlStyle())
                }
                if socket == nil {
                    Button("Reconnect") { retry += 1 }.buttonStyle(RoomControlStyle())
                }
            }
        }
        .padding(12)
        .onChange(of: busy) { _, now in if !now && ready { commandFocused = true } }
        .task(id: retry) {
            guard let api = store.api else { output = "Not connected."; return }
            let ws: URLSessionWebSocketTask
            do { ws = try api.webSocket(["agents", agent.id, "terminal"]) }
            catch { output += "\n" + error.localizedDescription; return }
            socket = ws
            ws.resume()
            defer {
                ws.cancel(with: .goingAway, reason: nil)
                socket = nil
                ready = false
                busy = false
            }
            do {
                while !Task.isCancelled {
                    let message = try await ws.receive()
                    guard case .string(let json) = message else { continue }
                    let event = try JSONDecoder().decode(Event.self, from: Data(json.utf8))
                    switch event.type {
                    case "ready":
                        ready = event.target != "none"
                        local = event.target == "local"
                        output = event.note ?? ""
                    case "output":
                        output = String((output + (event.data ?? "")).suffix(200_000))
                    case "exit", "error":
                        busy = false
                        output += event.error ?? (event.code.map { "\nExit " + String($0) } ?? "")
                    default: break
                    }
                }
            } catch {
                if !Task.isCancelled { output += "\n" + error.localizedDescription }
            }
        }
        .onDisappear { socket?.cancel(with: .goingAway, reason: nil) }
    }
}

// MARK: - Inline Chat Tab (used for watching instruction draft runs)

struct WorkspaceChatTab: View {
    @Environment(WorkspaceStore.self) private var store
    let chatID: String
    let agent: Workspace.Agent
    let openInMain: () -> Void
    @State private var rows: [Row] = []
    @State private var error = ""

    private var entries: [TranscriptEntry] { TranscriptEntry.entries(rows) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if store.workspace?.chat(chatID)?.isUserConversation == true {
                HStack {
                    Text(store.workspace?.chat(chatID)?.title ?? "Chat").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Button("Open conversation", action: openInMain).buttonStyle(RoomControlStyle())
                }.padding(10)
                Divider()
            }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if !error.isEmpty {
                        Text(error).foregroundStyle(.red)
                    } else if rows.isEmpty {
                        ProgressView("Loading…")
                    } else {
                        ForEach(entries) { item in
                            TranscriptBlock(item: item, focus: nil) {
                                TranscriptRow(row: item.first, agent: agent, chatID: chatID)
                            }
                        }
                    }
                }.padding(12)
            }.defaultScrollAnchor(.bottom)
        }
        .task(id: chatID) {
            while !Task.isCancelled {
                if let api = store.api {
                    do {
                        let snap: Snapshot = try await api.get(["chats", chatID])
                        try Task.checkCancellation()
                        rows = snap.rows
                        error = ""
                    } catch {
                        if !Task.isCancelled { self.error = error.localizedDescription }
                    }
                }
                try? await Task.sleep(for: .seconds(3))
            }
        }
    }
}
