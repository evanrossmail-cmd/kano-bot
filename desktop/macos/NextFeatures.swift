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

// MARK: - Track 5: Permissions & Autonomy Settings

struct AutonomySettingsView: View {
    @ChatModel var model: ChatStore
    @State private var state: AutonomyStateDTO?
    @State private var busy = false
    @State private var loadError = ""
    @State private var statusMessage = ""
    @State private var showCategories = false
    @State private var showAgents = false

    private let modes: [(id: String, label: String, short: String, desc: String)] = [
        ("ask", "Ask Every Time", "Ask", "Prompt before dangerous terminal commands, destructive writes, and external app actions."),
        ("workspace_auto", "Workspace Auto", "Workspace Auto", "Auto-allow terminal, files, computer, web, and vault tools. Still ask before external sends or secrets."),
        ("full_auto", "Full Auto", "Full Auto", "Auto-allow all tools & terminal commands without prompting. Global Pause and Never Allow rules still apply."),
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
        VStack(alignment: .leading, spacing: 12) {
            if !loadError.isEmpty {
                HStack {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                    Spacer()
                    Button("Retry") { Task { await load() } }
                }.padding(12).detailSurface()
            }
            if !statusMessage.isEmpty {
                Text(statusMessage).font(.caption).foregroundStyle(.secondary)
            }

            if let st = state {
                let activeMode = modes.first { $0.id == st.global.mode } ?? modes[0]
                let customCatCount = st.global.categories.count
                let customAgentCount = st.agents.values.compactMap { $0 }.count

                VStack(alignment: .leading, spacing: 10) {
                    Text("# Default autonomy").font(.systemLabel).foregroundStyle(.secondary)
                    SquareSegments(
                        label: "Global autonomy mode",
                        selection: Binding(
                            get: { st.global.mode },
                            set: { next in
                                let label = modes.first { $0.id == next }?.label ?? next
                                update("autonomy", ["mode": next], note: "Global autonomy set to \(label).")
                            }
                        ),
                        options: modes.map { ($0.id, $0.short) }
                    )
                    .disabled(busy)
                    Text(activeMode.desc).font(.caption).foregroundStyle(.secondary)
                }.padding(14).detailSurface()

                DisclosureGroup(
                    customCatCount > 0 ? "Tool category overrides (\(customCatCount) custom)" : "Tool category overrides",
                    isExpanded: $showCategories
                ) {
                    VStack(alignment: .leading, spacing: 8) {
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
                    }.padding(.top, 8)
                }
                .padding(14)
                .detailSurface()

                if let agents = model.workspace?.agents, !agents.isEmpty {
                    DisclosureGroup(
                        customAgentCount > 0 ? "Per-agent autonomy (\(customAgentCount) custom)" : "Per-agent autonomy (\(agents.count))",
                        isExpanded: $showAgents
                    ) {
                        VStack(alignment: .leading, spacing: 8) {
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
                        }.padding(.top, 8)
                    }
                    .padding(14)
                    .detailSurface()
                }
            } else if loadError.isEmpty {
                ProgressView("Loading autonomy settings…")
            }
        }
        .task { await load() }
    }
}

// MARK: - Track 3: Two-Model Orchestrator Settings

struct OrchestratorSettingsView: View {
    @ChatModel var model: ChatStore
    @State private var state: OrchestratorStateDTO?
    @State private var enabled = false
    @State private var plannerProvider = ""
    @State private var plannerModel = ""
    @State private var plannerEffort = "high"
    @State private var executorProvider = ""
    @State private var executorModel = ""
    @State private var executorEffort = "low"
    @State private var escalateOnError = true
    @State private var showEffort = false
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

    /// An agent's own switch leaves default settings that are being edited alone.
    func load(syncDefaults: Bool = true) async {
        do {
            let s: OrchestratorStateDTO = try await model.request("orchestrator")
            state = s
            if syncDefaults { syncFields(s.default) }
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
                await load(syncDefaults: false)
                model.scheduleBootstrapRefresh()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if !loadError.isEmpty {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                }
                if !statusMessage.isEmpty {
                    Text(statusMessage).font(.caption).foregroundStyle(.secondary)
                }

                if let st = state {
                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Toggle("Enable two-model Orchestrator by default", isOn: $enabled)
                            Spacer()
                            Text("Also toggleable per chat via /orchestrator")
                                .font(.caption).foregroundStyle(.secondary)
                        }

                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Planner provider").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. anthropic, openai-codex", text: $plannerProvider)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Planner model").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. claude-opus-4-6, gemini-2.5-pro", text: $plannerModel)
                            }
                        }

                        HStack(alignment: .top, spacing: 10) {
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Executor provider").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. anthropic, google", text: $executorProvider)
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                Text("Executor model").font(.caption).foregroundStyle(.secondary)
                                TextField("e.g. claude-sonnet-4-6, gemini-2.5-flash", text: $executorModel)
                            }
                        }

                        Button(showEffort ? "Hide effort & escalation" : "+ Effort & escalation (\(plannerEffort) / \(executorEffort))") {
                            showEffort.toggle()
                        }

                        if showEffort {
                            VStack(alignment: .leading, spacing: 10) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("Planner reasoning effort").font(.caption).foregroundStyle(.secondary)
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        SquareSegments(label: "Planner reasoning effort", selection: $plannerEffort, options: efforts)
                                    }
                                }
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("Executor reasoning effort").font(.caption).foregroundStyle(.secondary)
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        SquareSegments(label: "Executor reasoning effort", selection: $executorEffort, options: efforts)
                                    }
                                }
                                Toggle("Escalate Executor failures to Planner for recovery diagnosis", isOn: $escalateOnError)
                            }
                        }

                        HStack {
                            Button("Save defaults") { saveDefault() }
                                .buttonStyle(RoomControlStyle(primary: true))
                                .disabled(busy)
                            Spacer()
                            Button("Refresh") { Task { await load() } }
                        }
                    }
                    .padding(14)
                    .detailSurface()

                    if let agents = model.workspace?.agents, !agents.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            Text("# Per-agent override")
                                .font(.systemLabel)
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 14)
                                .padding(.top, 12)
                                .padding(.bottom, 8)
                            ForEach(Array(agents.enumerated()), id: \.element.id) { idx, agent in
                                let ov = st.agents[agent.id] ?? nil
                                let mode = ov == nil ? "inherit" : (ov?.enabled == true ? "on" : "off")
                                let eff = st.effective[agent.id] ?? st.default
                                if idx > 0 { Divider() }
                                HStack(spacing: 10) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(agent.name).font(.system(size: 13, weight: .medium))
                                        Text(eff.enabled
                                             ? "\(eff.plannerModel.isEmpty ? agent.model : eff.plannerModel) → \(eff.executorModel.isEmpty ? agent.model : eff.executorModel)"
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
                                .padding(.horizontal, 14)
                                .padding(.vertical, 9)
                            }
                        }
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
    @ChatModel var model: ChatStore
    @Binding var showCreateForm: Bool

    @State private var routines: [EventRoutineDTO] = []
    @State private var webhookProviders: [WebhookProviderInfoDTO] = WebhookProviderCatalog.fallback
    @State private var loaded = false
    @State private var loadError = ""
    @State private var busy = false
    @State private var statusBanner = ""
    @State private var expandedId: String?
    @State private var historyOpenId: String?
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
    @State private var showCreateAdvanced = false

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
                newName = ""; newFilter = ""; newPrompt = ""; newCooldown = "60"; newWebhookSecret = ""; newWebhookProvider = "generic"; showCreateAdvanced = false
                showCreateForm = false
                statusBanner = "Event trigger created."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if !loadError.isEmpty {
                HStack {
                    Text(loadError).foregroundStyle(.red)
                    Spacer()
                    Button("Retry") { Task { await load() } }
                }.roomCard(compact: true)
            }

            if routines.contains(where: { $0.triggerType == "composio_event" }) {
                HStack(spacing: 10) {
                    Text("Connected apps (Gmail & Calendar) poll every 2 min; inbound webhooks are live.")
                        .font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Check now") { pollComposioNow() }.disabled(busy)
                }.padding(12).detailSurface()
            }

            if !statusBanner.isEmpty {
                Text(statusBanner).font(.caption).foregroundStyle(.secondary)
            }

            if showCreateForm {
                let m = meta(for: newTrigger)
                let pInfo = WebhookProviderCatalog.info(for: newWebhookProvider, from: webhookProviders)
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("# New event trigger").font(.systemLabel).foregroundStyle(.secondary)
                        Spacer()
                        Button("Cancel") { showCreateForm = false }
                    }
                    TextField("Trigger name", text: $newName)
                    SquareChoices(label: "Agent", selection: $newAgentId, options: model.agentChoices("Main agent"))
                    SquareChoices(label: "Trigger source", selection: $newTrigger, options: triggerMeta.map { ($0.id, $0.label) })
                    if newTrigger == "webhook" {
                        SquareChoices(label: "Webhook provider", selection: $newWebhookProvider, options: webhookProviders.map { ($0.id, $0.label) })
                    }
                    TextField("Prompt for agent when triggered", text: $newPrompt, axis: .vertical)
                    Button(showCreateAdvanced ? "Hide advanced" : "+ Advanced (filter, cooldown\(newTrigger == "webhook" ? ", signing secret" : ""))") {
                        showCreateAdvanced.toggle()
                    }
                    if showCreateAdvanced {
                        VStack(alignment: .leading, spacing: 8) {
                            if newTrigger == "webhook" {
                                Text(pInfo.setupHint).font(.caption).foregroundStyle(.secondary)
                                SecureField("Signing secret (optional — verifies \(pInfo.signatureHeader))", text: $newWebhookSecret)
                            }
                            HStack(spacing: 10) {
                                TextField(newTrigger == "webhook" ? pInfo.filterPlaceholder : m.filterPlaceholder, text: $newFilter)
                                TextField("Cooldown (sec)", text: $newCooldown).frame(width: 130)
                            }
                        }
                    }
                    HStack {
                        Button("Create trigger") { createTrigger() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || newName.trimmingCharacters(in: .whitespaces).isEmpty || newPrompt.trimmingCharacters(in: .whitespaces).isEmpty)
                    }
                }
                .roomCard(compact: true)
            }

            if !loaded {
                ProgressView("Loading event triggers…")
            } else if routines.isEmpty {
                VStack(spacing: 10) {
                    Image(systemName: "bolt").font(.system(size: 24))
                    Text("No event triggers yet").font(.headline)
                    Text("Fire agents instantly on verified GitHub, Slack, Linear, Stripe, Sentry, or generic webhooks, Knowledge Vault edits, Feed matches, or Composio events.")
                        .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 440)
                    Button("Create event trigger") { showCreateForm = true }
                        .buttonStyle(RoomControlStyle(primary: true))
                }.frame(maxWidth: .infinity).padding(24).detailSurface()
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(routines.enumerated()), id: \.element.id) { idx, r in
                        let agentName = model.workspace?.agents.first(where: { $0.id == r.agentId })?.name ?? "Agent"
                        let m = meta(for: r.triggerType)
                        let pInfo = r.triggerType == "webhook" ? WebhookProviderCatalog.info(for: r.webhookProvider, from: webhookProviders) : nil
                        let badgeText = (pInfo != nil && pInfo!.id != "generic") ? pInfo!.label : m.label
                        let isExpanded = expandedId == r.id
                        let url = fullWebhookUrl(r.webhookPath)

                        if idx > 0 { Divider() }

                        VStack(alignment: .leading, spacing: 0) {
                            HStack(spacing: 10) {
                                Button {
                                    expandedId = isExpanded ? nil : r.id
                                    if !isExpanded { editingSecretRoutineId = nil; historyOpenId = nil }
                                } label: {
                                    HStack(spacing: 8) {
                                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                                            .font(.system(size: 10, weight: .semibold))
                                            .foregroundStyle(.secondary)
                                            .frame(width: 12)
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack(spacing: 6) {
                                                Text(r.name).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                                                Text(badgeText)
                                                    .font(.system(size: 10.5, weight: .medium, design: .monospaced))
                                                    .foregroundStyle(.secondary)
                                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                                    .background(Color.sidebar, in: RoundedRectangle(cornerRadius: 0))
                                                if r.triggerType == "webhook", r.hasWebhookSecret == true {
                                                    Text("SIGNED")
                                                        .font(.system(size: 9.5, weight: .bold, design: .monospaced))
                                                        .padding(.horizontal, 5).padding(.vertical, 2)
                                                        .background(Color.primary.opacity(0.1))
                                                }
                                            }
                                            Text("\(agentName) · \(r.enabled ? "Armed" : "Paused") · \(r.fireCount) fire\(r.fireCount == 1 ? "" : "s")" + (r.filter.isEmpty ? "" : " · " + r.filter.map { "\($0.key)=\($0.value)" }.joined(separator: ", ")))
                                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                        }
                                        Spacer(minLength: 8)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)

                                if let url {
                                    Button("Copy URL") {
                                        copyChatText(url)
                                        statusBanner = "Copied webhook URL to clipboard."
                                    }
                                }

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
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)

                            if isExpanded {
                                VStack(alignment: .leading, spacing: 10) {
                                    Text(r.prompt).font(.system(size: 13)).foregroundStyle(.secondary)
                                    Text("Cooldown: \(r.cooldownSec)s").font(.caption.monospaced()).foregroundStyle(.secondary)

                                    if let url {
                                        VStack(alignment: .leading, spacing: 6) {
                                            HStack(spacing: 8) {
                                                Text(url).font(.system(size: 11.5, design: .monospaced)).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                                                Spacer()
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
                                        .border(Color.primary.opacity(0.18))
                                    }

                                    if editingSecretRoutineId == r.id {
                                        HStack(spacing: 8) {
                                            SecureField("New signing secret (stored in Keychain)", text: $secretDraft)
                                            Button("Save") {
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
                                            }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || secretDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                            if r.hasWebhookSecret == true {
                                                Button("Clear") {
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
                                        Button("Test fire") {
                                            busy = true
                                            Task {
                                                defer { busy = false }
                                                do {
                                                    let _: Receipt = try await model.request("event-routines/\(r.id)/test", [:])
                                                    statusBanner = "Test trigger fired for \"\(r.name)\"."
                                                    await load()
                                                    if historyOpenId == r.id { await loadRuns(r.id) }
                                                } catch { model.report(error) }
                                            }
                                        }.disabled(busy)

                                        if r.triggerType == "webhook" {
                                            Button(r.hasWebhookSecret == true ? "Signing secret" : "Add secret") {
                                                editingSecretRoutineId = (editingSecretRoutineId == r.id) ? nil : r.id
                                                secretDraft = ""
                                            }.disabled(busy)
                                        }

                                        Button(historyOpenId == r.id ? "Hide history" : "History") {
                                            if historyOpenId == r.id { historyOpenId = nil }
                                            else {
                                                historyOpenId = r.id
                                                Task { await loadRuns(r.id) }
                                            }
                                        }

                                        Spacer()

                                        Button("Delete", role: .destructive) {
                                            deletingRoutine = r
                                        }.disabled(busy)
                                    }

                                    if historyOpenId == r.id {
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
                                .padding(.horizontal, 14)
                                .padding(.bottom, 12)
                                .padding(.top, 4)
                                .background(Color.canvas.opacity(0.45))
                            }
                        }
                    }
                }
                .detailSurface()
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
        .task(id: model.workTick) { await load() }
    }
}

struct ConvertRoutineSheet: View {
    @ChatModel var model: ChatStore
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
    @State private var showAdvanced = false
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
            }
            SquareChoices(label: "Original schedule", selection: $originalAction, options: [
                ("pause", "Pause original"),
                ("delete", "Delete original"),
                ("keep", "Keep both"),
            ])
            Button(showAdvanced ? "Hide advanced" : "+ Advanced (filter, cooldown\(triggerType == "webhook" ? ", signing secret" : ""))") {
                showAdvanced.toggle()
            }
            if showAdvanced {
                VStack(alignment: .leading, spacing: 8) {
                    if triggerType == "webhook" {
                        Text(pInfo.setupHint).font(.caption).foregroundStyle(.secondary)
                        SecureField("Signing secret (optional — \(pInfo.signatureHeader))", text: $webhookSecret)
                    }
                    HStack(spacing: 10) {
                        TextField(triggerType == "webhook" ? pInfo.filterPlaceholder : "Filter (optional, comma-separated)", text: $filterVal)
                        TextField("Cooldown (sec)", text: $cooldownSec).frame(width: 120)
                    }
                }
            }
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
        #if os(macOS)
        .frame(width: 520)
        #endif
        .onAppear { prefillDefaults() }
    }
}

