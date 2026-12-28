import SwiftUI

struct WorkList: View {
    let section: String
    @ChatModel var model: ChatStore
    @State private var items: [Item]?
    @State private var operating = false
    @State private var focusedItem: Item?
    @State private var scheduleIssues = ""
    @State private var loadError = ""

    private enum ActiveSheet: Identifiable {
        case editor(UUID, Item?)
        case review(UUID, Item, Item.Step)
        case addStep(Item)
        case adopt(UUID, String, Item.Variant)
        case convert(Item, String)

        var id: String {
            switch self {
            case .editor(let id, _): "editor-\(id)"
            case .review(let id, _, _): "review-\(id)"
            case .addStep(let item): "step-\(item.id)"
            case .adopt(let id, _, _): "adopt-\(id)"
            case .convert(let item, _): "convert-\(item.id)"
            }
        }
    }

    @State private var activeSheet: ActiveSheet?
    @State private var evidence = ""
    @State private var stepText = ""
    @State private var routineMode = "scheduled"
    @State private var addingEventTrigger = false
    @State private var addingWatcher = false
    @State private var addingPlaybook = false
    @State private var routineMenuId: String?
    @State private var deletingRoutine: Item?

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

    func saveSteps(_ item: Item, toggle: String? = nil, append: String? = nil) {
        var steps: [[String: Any]] = (item.nextSteps ?? []).map {
            ["id": $0.id, "text": $0.text, "done": $0.id == toggle ? !$0.done : $0.done,
             "evidence": $0.id == toggle ? evidence : ($0.evidence ?? ""), "suggestedBy": $0.suggestedBy ?? "owner"]
        }
        if let append { steps.append(["text": append, "done": false]) }
        operating = true
        Task {
            defer { operating = false }
            do {
                let _: Receipt = try await model.request("goals/" + item.id, ["nextSteps": steps], method: "PATCH")
                _ = await load()
            } catch { model.report(error) }
        }
    }

    func runRequest(_ path: String, _ body: [String: Any] = [:], method: String = "POST") {
        operating = true
        Task {
            defer { operating = false }
            do {
                let _: Receipt = try await model.request(path, body, method: method)
                _ = await load()
            } catch { model.report(error) }
        }
    }

    func action(_ label: String, _ path: String, _ body: [String: Any] = [:], method: String = "POST") -> some View {
        Button(label) { runRequest(path, body, method: method) }.disabled(operating)
    }

    @ViewBuilder func controls(_ item: Item) -> some View {
        if section == "Goals" {
            ForEach(item.nextSteps ?? []) { step in
                VStack(alignment: .leading) {
                    Button {
                        evidence = step.evidence ?? ""
                        activeSheet = .review(UUID(), item, step)
                    } label: {
                        Label(step.text, systemImage: step.done ? "checkmark.circle.fill" : "circle")
                    }.disabled(operating)
                    if let evidence = step.evidence, !evidence.isEmpty {
                        DisclosureGroup("Evidence") { Text(evidence).textSelection(.enabled) }
                    }
                }
            }
            FlowLayout(spacing: 8) {
                Button("Add milestone") { stepText = ""; activeSheet = .addStep(item) }.disabled(operating)
                Button("Edit goal") { activeSheet = .editor(UUID(), item) }.disabled(operating)
            }
            FlowLayout(spacing: 8) {
                action(item.status == "done" ? "Reopen goal" : "Complete goal", "goals/\(item.id)", ["status": item.status == "done" ? "active" : "done"], method: "PATCH")
                action("Suggest next step", "goals/\(item.id)/suggest")
                action(item.status == "paused" ? "Resume" : "Pause", "goals/\(item.id)", ["status": item.status == "paused" ? "active" : "paused"], method: "PATCH")
            }
        } else if section == "Routines", let agent = item.agentId {
            FlowLayout(spacing: 10) {
                if let at = item.nextRunAt {
                    let tz = model.timezone
                    let tzLabel = model.timezoneIdentifier.split(separator: "/").last.map { String($0).replacingOccurrences(of: "_", with: " ") } ?? model.timezoneIdentifier
                    Text("Next · " + Date(timeIntervalSince1970: at / 1000).formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: Locale(identifier: "en_GB"), timeZone: tz)) + " " + tzLabel)
                        .font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                if item.continuity == true {
                    Text("Continuity on").font(.caption.monospaced()).foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.sidebar, in: RoundedRectangle(cornerRadius: 0))
                }
                if let execution = item.execution {
                    Label(execution.string("status"), systemImage: "clock").font(.caption)
                } else if item.enabled == true, item.manualRunPending == true {
                    Label("starting", systemImage: "clock").font(.caption)
                }
            }
            if let error = item.lastError { Text(error).font(.caption).foregroundStyle(.red) }
            RoutineCode(item: item) { runRequest("routines/\(item.id)/script?agentId=\(agent)", method: "DELETE") }.disabled(operating)

            if isPollingRoutine(item) {
                ActionRow {
                    Text("Looks like a frequent polling loop — an event trigger runs instantly without idle checks.")
                        .font(.caption).foregroundStyle(.secondary)
                } actions: {
                    Button("Convert →") { activeSheet = .convert(item, agent) }.disabled(operating)
                }
                .padding(.horizontal, 10).padding(.vertical, 7)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.18))
            }

            HStack(spacing: 8) {
                action("Run now", "routines/\(item.id)/run?agentId=\(agent)")
                action(item.enabled == true ? "Pause" : "Resume", "routines/\(item.id)?agentId=\(agent)", ["enabled": item.enabled != true], method: "PATCH")
                Spacer()
                Button("⋯") {
                    routineMenuId = (routineMenuId == item.id) ? nil : item.id
                }
                .accessibilityLabel("More actions for \(item.name ?? "routine")")
                .actionPanel("Routine actions", isPresented: Binding(
                    get: { routineMenuId == item.id },
                    set: { if !$0 && routineMenuId == item.id { routineMenuId = nil } }
                ), alignTrailing: true) {
                    PanelAction("Edit schedule", symbol: "calendar.badge.clock") { activeSheet = .editor(UUID(), item) }
                    PanelAction(item.continuity == true ? "Turn continuity off" : "Turn continuity on", symbol: "arrow.triangle.2.circlepath") {
                        runRequest("routines/\(item.id)?agentId=\(agent)", ["continuity": item.continuity != true], method: "PATCH")
                    }
                    if let codeMode = item.codeMode {
                        PanelAction(codeMode ? "Turn Code Mode off" : "Turn Code Mode on", symbol: "chevron.left.forwardslash.chevron.right") {
                            runRequest("routines/\(item.id)?agentId=\(agent)", ["codeMode": !codeMode], method: "PATCH")
                        }
                    }
                    PanelAction("Switch to event trigger", symbol: "bolt") { activeSheet = .convert(item, agent) }
                    PanelAction.divider
                    PanelAction("Delete routine", symbol: "trash", role: .destructive) { deletingRoutine = item }
                }
                .disabled(operating)
            }
        } else if section == "Feed" {
            FlowLayout(spacing: 8) {
                if let text = item.url, let url = URL(string: text), ["https", "http"].contains(url.scheme) { Link(item.source ?? "Original source", destination: url) }
                action(item.saved == true ? "Unsave" : "Save", "feed/items/\(item.id)", ["saved": item.saved != true], method: "PATCH")
            }
        } else if section == "Experiments" {
            ExperimentComparison(item: item, onApply: { variant in activeSheet = .adopt(UUID(), item.id, variant) }, reload: { _ = await load() })
            if item.status == "draft" { action("Start experiment", "experiments/\(item.id)/start") }
            if item.status == "running" { action("Cancel experiment", "experiments/\(item.id)/cancel") }
        }
    }

    @discardableResult
    func load() async -> Bool {
        do {
            if section == "Feed" {
                let feed: Feed = try await model.request("feed")
                items = feed.items
            } else if section == "Routines" {
                let snapshot: RoutinesSnapshot = try await model.request("routines")
                scheduleIssues = snapshot.errors.map(\.error).joined(separator: "\n")
                items = snapshot.routines.sorted { ($0.nextRunAt ?? .infinity) < ($1.nextRunAt ?? .infinity) }
            } else {
                items = try await model.request(section.lowercased())
            }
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

    var singular: String { section == "Goals" ? "goal" : section == "Routines" ? "routine" : "experiment" }
    func create() { activeSheet = .editor(UUID(), nil) }

    @ViewBuilder func entry(_ item: Item) -> some View {
        let companionName = section == "Goals" ? model.workspace?.agents.first(where: { $0.id == item.agentId })?.name : nil
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                RoomEyebrow(text: section == "Goals" ? (item.kind ?? "personal") + " goal" : (item.scheduleDisplay ?? singular))
                Spacer()
                Text(item.status == "active" ? "In progress" : (item.status ?? (item.enabled == false ? "Paused" : "Scheduled")).capitalized)
                    .font(.caption.monospaced()).foregroundStyle(.secondary)
            }
            Text(item.title ?? item.name ?? section).font(.system(size: 19, weight: .semibold))
            if let detail = item.detail ?? item.goal ?? item.prompt, !detail.isEmpty {
                Text(detail).font(.system(size: 13.5)).foregroundStyle(.secondary).lineLimit(3)
            }
            if section == "Goals" {
                HStack(spacing: 14) {
                    if let agent = model.workspace?.agents.first(where: { $0.id == item.agentId }) { CharacterPortrait(agent: agent, size: 52, still: true) }
                    VStack(alignment: .leading, spacing: 4) {
                        RoomEyebrow(text: item.status == "paused" ? "Ready when you are" : "Next step")
                        Text(item.nextSteps?.first(where: { !$0.done })?.text ?? "Choose a first milestone, or ask your companion for a suggestion.")
                            .font(.system(size: 13.5))
                        if let name = companionName { DiscussItem(section: "goals", id: item.id, agent: item.agentId, title: "Plan with " + name) }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.1))

                if let steps = item.nextSteps, !steps.isEmpty {
                    Text("\(steps.filter(\.done).count) of \(steps.count) milestones complete").font(.caption).foregroundStyle(.secondary)
                }
                DisclosureGroup("Plan & evidence") { controls(item) }
            } else {
                controls(item)
            }
            if section == "Routines" { RoutineHistory(item: item) }
            if companionName == nil {
                DiscussItem(section: section.lowercased(), id: item.id, agent: item.agentId)
            }
        }.roomCard(compact: true)
    }

    private var primaryCreateButton: some View {
        let routines = section == "Routines"
        return Button {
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
                systemImage: routines && (routineMode == "events" && addingEventTrigger || routineMode == "watchers" && addingWatcher || routineMode == "playbooks" && addingPlaybook) ? "xmark" : "plus"
            )
        }.buttonStyle(RoomControlStyle(primary: true))
    }

    var body: some View {
        let goals = section == "Goals", routines = section == "Routines"
        let tzDisplay = model.timezoneIdentifier.replacingOccurrences(of: "/", with: " / ").replacingOccurrences(of: "_", with: " ")
        RoomPage(
            title: section,
            subtitle: goals ? "Small steps towards something that matters" : routines ? "Scheduled work, event triggers, watchers, and multi-step playbooks" : "Compare approaches on real evidence before choosing one",
            eyebrow: goals ? "" : routines ? (routineMode == "events" ? "EVENT-DRIVEN AUTOMATION" : routineMode == "watchers" ? "STATEFUL WATCHERS" : routineMode == "playbooks" ? "MULTI-STEP WORKFLOWS" : tzDisplay) : "",
            heading: "",
            introduction: ""
        ) {
            primaryCreateButton
        } content: {
            if routines {
                SquareSegments(label: "Routine mode", selection: $routineMode, options: [
                    ("scheduled", "Scheduled"), ("events", "Events"), ("watchers", "Watchers"), ("playbooks", "Playbooks")
                ], icon: { id in
                    ChoiceIcon.symbol(id == "scheduled" ? "calendar.badge.clock" : id == "events" ? "bolt" : id == "watchers" ? "eye" : "list.bullet.rectangle")
                })
                QuickAutomationBarView { kind in
                    if kind == "watcher" { routineMode = "watchers" }
                    else if kind == "goal" { model.openChatRoom("goals") }
                    else { routineMode = "scheduled"; Task { _ = await load() } }
                }
            }
            if routines && routineMode == "events" {
                EventRoutinesPanel(showCreateForm: $addingEventTrigger)
            } else if routines && routineMode == "watchers" {
                WatchersPanelView(showCreateForm: $addingWatcher)
            } else if routines && routineMode == "playbooks" {
                PlaybooksView(showCreateForm: $addingPlaybook)
            } else {
                if !loadError.isEmpty {
                    ActionRow {
                        Text(loadError).foregroundStyle(.red)
                    } actions: {
                        Button("Retry") { Task { _ = await load() } }
                    }.roomCard(compact: true)
                }
                if !scheduleIssues.isEmpty { Text(scheduleIssues); Button("Retry") { Task { _ = await load() } } }
                if let items {
                    if let focusedItem, let latest = items.first(where: { $0.id == focusedItem.id }) {
                        Button("Back to all " + section.lowercased()) { self.focusedItem = nil }
                        entry(latest)
                    } else if items.isEmpty {
                        EmptyStateCard(
                            symbol: goals ? "target" : routines ? "clock" : "flask",
                            title: goals ? "Start with something you care about" : "No " + section.lowercased() + " yet",
                            detail: goals ? "Choose an outcome. Your agent can help you find a manageable first step." : routines ? "Turn a regular request into a schedule. Your agent keeps the same permissions and asks when approval is needed." : "Describe a change to a project and two or more ways of doing it. An agent builds each in its own branch, your check command is run against each, and you pick the winner.",
                            actionTitle: (goals || routines) ? (goals ? "Create your first goal" : "Plan a routine") : nil,
                            action: (goals || routines) ? create : nil
                        )
                    } else if routines {
                        let upcomingLabel = "Coming up · " + model.timezoneIdentifier
                        ForEach(["Right now", upcomingLabel, "On hold"], id: \.self) { group in
                            let entries = items.filter { group == "Right now" ? $0.execution != nil : $0.execution == nil && ($0.enabled == true) == (group != "On hold") }
                            if !entries.isEmpty {
                                RoomEyebrow(text: group)
                                ForEach(entries) { entry($0) }
                            }
                        }
                    } else {
                        ForEach(items) { entry($0) }
                    }
                } else if loadError.isEmpty {
                    ProgressView()
                }
            }
        }
        .task(id: "\(section):\(routineMode):\(model.workTick)") {
            if routines && routineMode != "scheduled" { return }
            var interval: Double = 5.0
            repeat {
                let ok = await load()
                if !routines && section != "Experiments" { break }
                let hasActive = routines
                    ? (items?.contains { $0.execution != nil || ($0.enabled == true && $0.manualRunPending == true) } == true)
                    : (items?.contains { $0.status == "running" } == true)
                let baseInterval = hasActive ? 5.0 : 30.0
                interval = ok ? baseInterval : min(30.0, max(5.0, interval * 2))
                try? await Task.sleep(for: .seconds(interval))
            } while !Task.isCancelled
        }
        .sheet(item: $activeSheet) { sheet in
            switch sheet {
            case .editor(_, let item):
                WorkEditor(section: section, existing: item, owner: model.workspace?.agents.first?.id ?? "", saved: { _ = await load() })
            case .review(_, let item, let step):
                VStack(alignment: .leading, spacing: 14) {
                    Text(step.done ? "Milestone evidence" : "Complete a milestone").font(.title2.bold())
                    Text(step.text)
                    TextField("Evidence or a note", text: $evidence, axis: .vertical)
                    HStack {
                        Button("Cancel") { activeSheet = nil }.keyboardShortcut(.cancelAction)
                        Spacer()
                        Button(step.done ? "Reopen milestone" : "Confirm completion") {
                            saveSteps(item, toggle: step.id)
                            activeSheet = nil
                        }.buttonStyle(RoomControlStyle(primary: true)).keyboardShortcut(.defaultAction)
                    }
                }
                .settingsTypography().padding(24).background(Color.detailBody)
                #if os(macOS)
                .frame(width: 540)
                #endif
            case .addStep(let item):
                VStack(alignment: .leading, spacing: 12) {
                    Text("Add milestone").font(.headline)
                    TextField("Milestone", text: $stepText)
                    HStack {
                        Button("Cancel") { activeSheet = nil }.keyboardShortcut(.cancelAction)
                        Spacer()
                        Button("Add") {
                            saveSteps(item, append: stepText)
                            activeSheet = nil
                        }.buttonStyle(RoomControlStyle(primary: true)).keyboardShortcut(.defaultAction)
                            .disabled(stepText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .settingsTypography().padding(20).background(Color.detailBody)
                #if os(macOS)
                .frame(width: 460)
                #endif
            case .adopt(_, let experiment, let variant):
                AdoptReview(experiment: experiment, variant: variant, saved: { _ = await load() })
            case .convert(let item, let agentId):
                ConvertRoutineSheet(item: item, agentId: agentId) {
                    _ = await load()
                    routineMode = "events"
                }
            }
        }
        .alert("Delete \(deletingRoutine?.name ?? "this routine")?", isPresented: Binding(get: { deletingRoutine != nil }, set: { if !$0 { deletingRoutine = nil } }), presenting: deletingRoutine) { item in
            Button("Cancel", role: .cancel) { deletingRoutine = nil }
            Button("Delete", role: .destructive) {
                deletingRoutine = nil
                if focusedItem?.id == item.id { focusedItem = nil }
                if let agent = item.agentId { runRequest("routines/\(item.id)?agentId=\(agent)", method: "DELETE") }
            }
        } message: { _ in
            Text("Its schedule stops and it won't run again. Past results stay in the agent's Main chat.")
        }
    }
}
