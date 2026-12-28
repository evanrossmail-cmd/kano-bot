import SwiftUI

// MARK: - Watchers Panel (integrated inside Routines)

struct WatcherDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let kind: String
    let target: String
    let selector: String
    let conditionType: String
    let conditionValue: String
    let intervalSec: Int
    let agentId: String
    let prompt: String
    let enabled: Bool
    let lastStatus: String
    let lastError: String?
    let changeCount: Int
    let lastCheckedAt: Double?
}

struct WatcherEventDTO: Decodable, Identifiable {
    let id: String
    let watcherId: String
    let summary: String
    let diffText: String
    let createdAt: Double
}

private struct WatchersSnapshotDTO: Decodable {
    let watchers: [WatcherDTO]
    let events: [WatcherEventDTO]
}

private struct WatcherCheckResponseDTO: Decodable {
    let ok: Bool
    let changed: Bool
    let summary: String
}

struct WatchersPanelView: View {
    @ChatModel private var model: ChatStore
    @Binding var showCreateForm: Bool

    @State private var watchers: [WatcherDTO] = []
    @State private var events: [WatcherEventDTO] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var checkingId: String?
    @State private var statusNote = ""

    @State private var name = ""
    @State private var kind = "web"
    @State private var target = ""
    @State private var selector = ""
    @State private var conditionType = "any_change"
    @State private var conditionValue = ""
    @State private var intervalSec = 900
    @State private var prompt = ""

    private func load() async {
        do {
            let snap: WatchersSnapshotDTO = try await model.request("watchers")
            if !Task.isCancelled {
                watchers = snap.watchers
                events = snap.events
                loaded = true
            }
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private func createWatcher() {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTarget = target.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty, !trimmedTarget.isEmpty else { return }
        busy = true
        statusNote = ""
        Task {
            defer { busy = false }
            do {
                let body: [String: Any] = [
                    "name": trimmedName,
                    "kind": kind,
                    "target": trimmedTarget,
                    "selector": selector.trimmingCharacters(in: .whitespacesAndNewlines),
                    "conditionType": kind == "web" ? conditionType : "any_change",
                    "conditionValue": kind == "web" ? conditionValue.trimmingCharacters(in: .whitespacesAndNewlines) : "",
                    "intervalSec": intervalSec,
                    "prompt": prompt.trimmingCharacters(in: .whitespacesAndNewlines),
                    "enabled": true
                ]
                let _: Receipt = try await model.request("watchers", body)
                name = ""; target = ""; selector = ""; conditionValue = ""; prompt = ""
                showCreateForm = false
                statusNote = "Created watcher \"\(trimmedName)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func checkNow(_ w: WatcherDTO) {
        checkingId = w.id
        statusNote = ""
        Task {
            defer { checkingId = nil }
            do {
                let res: WatcherCheckResponseDTO = try await model.request("watchers/\(w.id)/check", [:])
                statusNote = "\(w.name): \(res.summary)"
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func toggle(_ w: WatcherDTO, _ enabled: Bool) {
        Task {
            do {
                let _: Receipt = try await model.request("watchers/\(w.id)", ["enabled": enabled], method: "PATCH")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func schedule(_ w: WatcherDTO) -> String {
        let rule: String
        switch w.conditionType {
        case "contains": rule = "When it contains \(w.conditionValue)"
        case "not_contains": rule = "When \(w.conditionValue) is missing"
        case "regex": rule = "When it matches \(w.conditionValue)"
        case "price_below": rule = "When the price is below \(w.conditionValue)"
        default: rule = "On any change"
        }
        let minutes = max(1, w.intervalSec / 60)
        let often = minutes == 1440 ? "day" : minutes == 60 ? "hour" : minutes % 60 == 0 ? "\(minutes / 60) hours" : minutes == 1 ? "minute" : "\(minutes) minutes"
        return rule + " · checked every " + often
    }

    private func remove(_ w: WatcherDTO) {
        Task {
            do {
                let _: Receipt = try await model.request("watchers/\(w.id)", nil, method: "DELETE")
                statusNote = "Removed watcher \"\(w.name)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !statusNote.isEmpty {
                Text(statusNote).font(.caption).foregroundStyle(.secondary)
                    .padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
            }

            if showCreateForm {
                VStack(alignment: .leading, spacing: 10) {
                    Text("# New Watcher").font(.systemLabel).foregroundStyle(.secondary)
                    TextField("Name, e.g. Mac Studio price", text: $name)
                    SquareSegments(label: "Type", selection: $kind, options: [
                        ("web", "Web page"),
                        ("folder", "Local folder")
                    ], icon: { ChoiceIcon.symbol($0 == "web" ? "globe" : "folder") })
                    TextField(kind == "web" ? "https://…" : "Folder, e.g. ~/Downloads", text: $target).verbatimInput(code: true)
                    TextField(kind == "web" ? "CSS selector (optional)" : "File filter, e.g. *.pdf, *.csv", text: $selector).verbatimInput(code: true)
                    if kind == "web" {
                        SquareChoices(label: "Trigger condition", selection: $conditionType, options: [
                            ("any_change", "Any change"),
                            ("contains", "Contains text"),
                            ("not_contains", "Missing text"),
                            ("regex", "Regex"),
                            ("price_below", "Price below ($)")
                        ])
                        if conditionType != "any_change" {
                            TextField(conditionType == "price_below" ? "Target price, e.g. 1499" : "Match text", text: $conditionValue).verbatimInput()
                        }
                        SquareChoices(label: "Check interval", selection: $intervalSec, options: [
                            (300, "5m"),
                            (900, "15m"),
                            (1800, "30m"),
                            (3600, "1h"),
                            (21600, "6h"),
                            (86400, "Daily")
                        ])
                    }
                    LabelledField(label: "What the agent should do", text: $prompt, axis: .vertical, prompt: "Leave blank to only notify").lineLimit(2...4)
                    HStack {
                        Spacer()
                        Button("Cancel") { showCreateForm = false }
                        Button(busy ? "Saving…" : "Save watcher") { createWatcher() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || target.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(14)
                .detailSurface()
            }

            if !loaded {
                ProgressView()
            } else if watchers.isEmpty {
                EmptyStateCard(
                    symbol: "eye",
                    title: "No watchers yet",
                    detail: "Watch web pages for price drops or updates, or watch local folders like ~/Downloads for new files. Watchers stay silent until something changes.",
                    actionTitle: "Add a watcher",
                    action: { showCreateForm = true }
                )
            } else {
                ForEach(watchers) { w in
                    VStack(alignment: .leading, spacing: 8) {
                        ActionRow {
                            FlowLayout(spacing: 8) {
                            WatcherMark(kind: w.kind, target: w.target, size: 16)
                            Text(w.name).font(.headline)
                            Text(w.lastStatus.uppercased())
                                .font(.caption.monospaced())
                                .padding(.horizontal, 6).padding(.vertical, 2)
                                .background(Color.canvas).border(Color.primary.opacity(0.25))
                            if w.changeCount > 0 {
                                Text("\(w.changeCount) trigger\(w.changeCount == 1 ? "" : "s")")
                                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                            }
                        } actions: {
                            Toggle("Enabled", isOn: Binding(get: { w.enabled }, set: { toggle(w, $0) }))
                            if w.kind == "web" {
                                Button(checkingId == w.id ? "Checking…" : "Check") { checkNow(w) }
                                    .disabled(checkingId == w.id)
                            }
                            Button("Remove") { remove(w) }
                        }
                        Text(w.target + (w.selector.isEmpty ? "" : " · " + w.selector)).font(.caption.monospaced()).foregroundStyle(.secondary).lineLimit(3)
                        if w.kind == "web" { Text(schedule(w)).font(.caption).foregroundStyle(.secondary) }
                        if let err = w.lastError, !err.isEmpty {
                            Text(err).font(.caption).foregroundStyle(.red)
                        }
                    }
                    .roomCard(compact: true)
                }
            }

            if !events.isEmpty {
                DisclosureGroup("Recent watcher triggers (\(events.count))") {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(events.prefix(12)) { ev in
                            VStack(alignment: .leading, spacing: 4) {
                                Text(ev.summary).font(.caption.bold())
                                if !ev.diffText.isEmpty {
                                    Text(ev.diffText.prefix(500))
                                        .font(.system(size: 11, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.canvas).border(Color.primary.opacity(0.18))
                        }
                    }.padding(.top, 6)
                }
                .padding(12)
                .detailSurface()
            }
        }
        .task(id: model.workTick) { await load() }
    }
}

// MARK: - Tool Forge Custom Tools Panel (integrated inside Settings -> MCP Hub)

struct CustomToolDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String
    let runtime: String
    let code: String
    let risk: String
    let secretNames: [String]
    let enabled: Bool
    let runCount: Int
    let lastStatus: String
    let lastError: String?
}

private struct CustomToolsSnapshotDTO: Decodable {
    let tools: [CustomToolDTO]
}

private struct CustomToolRunRespDTO: Decodable {
    let ok: Bool
    let stdout: String
    let stderr: String
    let durationMs: Int
    let error: String?
}

struct CustomToolsPanelView: View {
    @ChatModel private var model: ChatStore

    @State private var tools: [CustomToolDTO] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var addingOpen = false
    @State private var runningId: String?
    @State private var runOutputs: [String: String] = [:]
    @State private var statusNote = ""

    @State private var name = ""
    @State private var description = ""
    @State private var runtime = "node"
    @State private var risk = "internal"
    @State private var secretsText = ""
    @State private var code = "const args = JSON.parse(process.env.KANO_TOOL_ARGS || '{}');\nconsole.log(JSON.stringify({ ok: true, echo: args }));"

    private func load() async {
        do {
            let snap: CustomToolsSnapshotDTO = try await model.request("custom-tools")
            if !Task.isCancelled {
                tools = snap.tools
                loaded = true
            }
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private func createTool() {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty, !code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        busy = true
        statusNote = ""
        Task {
            defer { busy = false }
            do {
                let secrets = secretsText.split(whereSeparator: { $0 == "," || $0.isNewline })
                    .map { $0.trimmingCharacters(in: .whitespaces) }
                    .filter { !$0.isEmpty }
                let body: [String: Any] = [
                    "name": trimmedName,
                    "description": description.trimmingCharacters(in: .whitespacesAndNewlines),
                    "runtime": runtime,
                    "risk": risk,
                    "secretNames": secrets,
                    "code": code
                ]
                let _: Receipt = try await model.request("custom-tools", body)
                name = ""; description = ""; secretsText = ""
                addingOpen = false
                statusNote = "Saved custom tool \"\(trimmedName)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func testRun(_ t: CustomToolDTO) {
        runningId = t.id
        statusNote = ""
        Task {
            defer { runningId = nil }
            do {
                let res: CustomToolRunRespDTO = try await model.request("custom-tools/\(t.id)/run", ["args": [:]])
                let out = res.ok ? (res.stdout.isEmpty ? "(no output)" : res.stdout) : (res.error ?? res.stderr)
                runOutputs[t.id] = "\(res.ok ? "OK" : "ERROR") (\(res.durationMs)ms)\n\(out)"
                await load()
            } catch {
                runOutputs[t.id] = "ERROR: \(error.localizedDescription)"
            }
        }
    }

    private func toggle(_ t: CustomToolDTO, _ enabled: Bool) {
        Task {
            do {
                let _: Receipt = try await model.request("custom-tools/\(t.id)", ["enabled": enabled], method: "PATCH")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func remove(_ t: CustomToolDTO) {
        Task {
            do {
                let _: Receipt = try await model.request("custom-tools/\(t.id)", nil, method: "DELETE")
                statusNote = "Removed custom tool \"\(t.name)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                ActionRow {
                    Text("# Tool Forge (Custom Tools)").font(.systemLabel).foregroundStyle(.secondary)
                    Text("Persistent Node.js or Python tools created by you or your agents. Vault secrets inject as KANO_SECRET_<NAME> and are scrubbed from output.")
                        .font(.caption).foregroundStyle(.secondary)
                } actions: {
                    Button(addingOpen ? "Close form" : "New tool") { addingOpen.toggle() }
                        .buttonStyle(RoomControlStyle(primary: !addingOpen))
                }
                if !statusNote.isEmpty {
                    Text(statusNote).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(14)
            .detailSurface()

            if addingOpen {
                VStack(alignment: .leading, spacing: 10) {
                    Text("# New Custom Tool").font(.systemLabel).foregroundStyle(.secondary)
                    TextField("Name, e.g. fetch_orders", text: $name).verbatimInput(code: true)
                    TextField("Description", text: $description)
                    SquareSegments(label: "Runtime", selection: $runtime, options: [
                        ("node", "Node.js"),
                        ("python", "Python 3")
                    ], icon: { ChoiceIcon.symbol($0 == "node" ? "chevron.left.forwardslash.chevron.right" : "terminal") })
                    SquareSegments(label: "Risk level", selection: $risk, options: [
                        ("read", "Read"),
                        ("internal", "Internal"),
                        ("external-send", "External")
                    ], icon: { ChoiceIcon.symbol($0 == "read" ? "eye" : $0 == "internal" ? "wrench" : "paperplane") })
                    TextField("Vault secrets, comma-separated", text: $secretsText).verbatimInput()
                    Text("Script source").font(.caption).foregroundStyle(.secondary)
                    TextField("Source code", text: $code, axis: .vertical).lineLimit(5...12).verbatimInput(code: true)
                        .font(.system(size: 12, design: .monospaced))
                    HStack {
                        Spacer()
                        Button("Cancel") { addingOpen = false }
                        Button(busy ? "Saving…" : "Save tool") { createTool() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .padding(14)
                .detailSurface()
            }

            if !loaded {
                ProgressView()
            } else if tools.isEmpty {
                EmptyStateCard(
                    symbol: "wrench.and.screwdriver",
                    title: "No custom tools yet",
                    detail: "Create one above or ask an agent in chat to forge a reusable tool.",
                    actionTitle: addingOpen ? nil : "New tool",
                    action: { addingOpen = true }
                )
            } else {
                ForEach(tools) { t in
                    VStack(alignment: .leading, spacing: 8) {
                        ActionRow {
                            FlowLayout(spacing: 8) {
                            Image(systemName: "wrench").foregroundStyle(.secondary)
                            Text(t.name).font(.headline.monospaced())
                            Text(t.runtime.uppercased()).font(.caption.monospaced())
                                .padding(.horizontal, 5).padding(.vertical, 2)
                                .background(Color.canvas).border(Color.primary.opacity(0.25))
                            Text(t.lastStatus.uppercased()).font(.caption.monospaced()).foregroundStyle(.secondary)
                            }
                        } actions: {
                            Toggle("Enabled", isOn: Binding(get: { t.enabled }, set: { toggle(t, $0) }))
                            Button(runningId == t.id ? "Running…" : "Test") { testRun(t) }
                                .disabled(runningId == t.id)
                            Button("Remove") { remove(t) }
                        }
                        if !t.description.isEmpty {
                            Text(t.description).font(.caption).foregroundStyle(.secondary)
                        }
                        if let out = runOutputs[t.id] {
                            Text(out).font(.system(size: 11, design: .monospaced))
                                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.canvas).border(Color.primary.opacity(0.2))
                        }
                        DisclosureGroup("Inspect code (\(t.runCount) run\(t.runCount == 1 ? "" : "s"))") {
                            Text(t.code)
                                .font(.system(size: 11, design: .monospaced))
                                .textSelection(.enabled)
                                .padding(8).frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.canvas).border(Color.primary.opacity(0.18))
                                .padding(.top, 6)
                        }
                    }
                    .padding(14)
                    .detailSurface()
                }
            }
        }
        .task { await load() }
    }
}
