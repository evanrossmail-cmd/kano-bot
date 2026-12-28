import SwiftUI

struct PlaybookStepDTO: Codable, Identifiable {
    var id: String
    var title: String
    var kind: String
    var prompt: String?
    var agentId: String?
    var sourceStepId: String?
    var operatorName: String?
    var matchValue: String?
    var message: String?
    var priority: String?
    var vaultPath: String?
    var content: String?

    enum CodingKeys: String, CodingKey {
        case id, title, kind, prompt, agentId, sourceStepId, matchValue, message, priority, vaultPath, content
        case operatorName = "operator"
    }
}

struct PlaybookDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String
    let agentId: String
    let enabled: Bool
    let steps: [PlaybookStepDTO]
    let lastRunAt: Double?
    let lastStatus: String?
    let runCount: Int
}

struct PlaybookStepResultDTO: Decodable, Identifiable {
    let stepId: String
    let title: String
    let kind: String
    let status: String
    let output: String
    let error: String?
    var id: String { stepId }
}

struct PlaybookRunDTO: Decodable, Identifiable {
    let id: String
    let playbookId: String
    let playbookName: String
    let agentId: String
    let chatId: String?
    let status: String
    let input: String
    let currentStepIndex: Int
    let stepResults: [PlaybookStepResultDTO]
    let error: String?
    let startedAt: Double
    let endedAt: Double?
}

struct PlaybookTemplateDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String
    let steps: [PlaybookStepDTO]
}

private struct PlaybooksSnapshotDTO: Decodable {
    let playbooks: [PlaybookDTO]
    let runs: [PlaybookRunDTO]
    let templates: [PlaybookTemplateDTO]
}

private struct DraftPlaybookStep: Identifiable {
    let id = UUID()
    var stepId: String
    var title: String
    var kind: String
    var prompt: String = ""
    var message: String = ""
    var vaultPath: String = "Inbox/Playbook-{{date}}.md"
    var content: String = "{{prev}}"
    var matchValue: String = ""
}

struct PlaybooksView: View {
    @ChatModel private var model: ChatStore
    @Binding var showCreateForm: Bool

    @State private var playbooks: [PlaybookDTO] = []
    @State private var runs: [PlaybookRunDTO] = []
    @State private var templates: [PlaybookTemplateDTO] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var runInputs: [String: String] = [:]
    @State private var feedback = ""

    @State private var draftName = ""
    @State private var draftDesc = ""
    @State private var draftAgentId = ""
    @State private var draftSteps: [DraftPlaybookStep] = [
        DraftPlaybookStep(stepId: "step1", title: "Analyze input", kind: "agent", prompt: "Analyze and summarize: {{input}}")
    ]

    private func load() async {
        do {
            let snap: PlaybooksSnapshotDTO = try await model.request("playbooks")
            if !Task.isCancelled {
                playbooks = snap.playbooks
                runs = snap.runs
                templates = snap.templates
                loaded = true
            }
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private func serializeSteps(_ steps: [PlaybookStepDTO]) -> [[String: Any]] {
        steps.map { s in
            var dict: [String: Any] = ["id": s.id, "title": s.title, "kind": s.kind]
            if let v = s.prompt { dict["prompt"] = v }
            if let v = s.agentId { dict["agentId"] = v }
            if let v = s.sourceStepId { dict["sourceStepId"] = v }
            if let v = s.operatorName { dict["operator"] = v }
            if let v = s.matchValue { dict["matchValue"] = v }
            if let v = s.message { dict["message"] = v }
            if let v = s.priority { dict["priority"] = v }
            if let v = s.vaultPath { dict["vaultPath"] = v }
            if let v = s.content { dict["content"] = v }
            return dict
        }
    }

    private func installTemplate(_ tpl: PlaybookTemplateDTO) {
        busy = true
        feedback = ""
        Task {
            defer { busy = false }
            do {
                let defaultAgent = model.workspace?.agents.first(where: { $0.isMain })?.id ?? model.workspace?.agents.first?.id ?? ""
                let body: [String: Any] = [
                    "name": tpl.name,
                    "description": tpl.description,
                    "agentId": defaultAgent,
                    "steps": serializeSteps(tpl.steps)
                ]
                let _: Receipt = try await model.request("playbooks", body)
                feedback = "Added playbook \"\(tpl.name)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func createPlaybook() {
        let name = draftName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !draftSteps.isEmpty else { return }
        busy = true
        feedback = ""
        Task {
            defer { busy = false }
            do {
                let stepsPayload: [[String: Any]] = draftSteps.enumerated().map { idx, s in
                    var dict: [String: Any] = [
                        "id": s.stepId.isEmpty ? "step\(idx + 1)" : s.stepId,
                        "title": s.title.isEmpty ? "Step \(idx + 1)" : s.title,
                        "kind": s.kind
                    ]
                    switch s.kind {
                    case "agent":
                        dict["prompt"] = s.prompt
                    case "approval":
                        dict["message"] = s.message.isEmpty ? "Approve continuing to next step?" : s.message
                    case "notify":
                        dict["message"] = s.message.isEmpty ? "{{prev}}" : s.message
                        dict["priority"] = "normal"
                    case "save_vault":
                        dict["vaultPath"] = s.vaultPath
                        dict["content"] = s.content
                    case "condition":
                        dict["operator"] = "contains"
                        dict["matchValue"] = s.matchValue
                    default:
                        break
                    }
                    return dict
                }
                let aid = draftAgentId.isEmpty ? (model.workspace?.agents.first(where: { $0.isMain })?.id ?? model.workspace?.agents.first?.id ?? "") : draftAgentId
                let body: [String: Any] = [
                    "name": name,
                    "description": draftDesc.trimmingCharacters(in: .whitespacesAndNewlines),
                    "agentId": aid,
                    "steps": stepsPayload
                ]
                let _: Receipt = try await model.request("playbooks", body)
                draftName = ""; draftDesc = ""
                draftSteps = [DraftPlaybookStep(stepId: "step1", title: "Analyze input", kind: "agent", prompt: "Analyze and summarize: {{input}}")]
                showCreateForm = false
                feedback = "Created playbook \"\(name)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func runPlaybook(_ pb: PlaybookDTO) {
        busy = true
        feedback = ""
        let input = runInputs[pb.id] ?? ""
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("playbooks/\(pb.id)/run", ["input": input])
                runInputs[pb.id] = ""
                feedback = "Started \"\(pb.name)\"."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func approveRun(_ runId: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("playbooks/runs/\(runId)/approve", [:])
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func cancelRun(_ runId: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("playbooks/runs/\(runId)/cancel", [:])
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func deletePlaybook(_ id: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("playbooks/\(id)", nil, method: "DELETE")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if !feedback.isEmpty {
                Text(feedback).font(.caption).foregroundStyle(.secondary)
            }

            let awaiting = runs.filter { $0.status == "awaiting_approval" }
            if !awaiting.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    RoomEyebrow(text: "Awaiting your approval")
                    ForEach(awaiting) { run in
                        VStack(alignment: .leading, spacing: 8) {
                            ActionRow {
                                Text(run.playbookName).font(.headline)
                            } actions: {
                                Text("APPROVAL GATE").font(.caption.monospaced()).foregroundStyle(.red)
                            }
                            if let waitingStep = run.stepResults.first(where: { $0.status == "awaiting_approval" }) {
                                Text(waitingStep.title).font(.subheadline.bold())
                                if !waitingStep.output.isEmpty {
                                    Text(waitingStep.output).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                                }
                            }
                            FlowLayout(spacing: 8) {
                                Button("Approve & continue") { approveRun(run.id) }
                                    .buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                                Button("Cancel run", role: .destructive) { cancelRun(run.id) }
                                    .disabled(busy)
                            }
                        }
                        .roomCard(compact: true)
                    }
                }
            }

            if showCreateForm {
                VStack(alignment: .leading, spacing: 10) {
                    Text("# New Playbook").font(.systemLabel).foregroundStyle(.secondary)
                    TextField("Playbook name", text: $draftName)
                    TextField("Description", text: $draftDesc)
                    if let agents = model.workspace?.agents, !agents.isEmpty {
                        SquareChoices(
                            label: "Default agent",
                            selection: Binding(
                                get: { draftAgentId.isEmpty ? (agents.first(where: { $0.isMain })?.id ?? agents[0].id) : draftAgentId },
                                set: { draftAgentId = $0 }
                            ),
                            options: model.agentChoices()
                        )
                    }
                    Text("Steps (use {{input}}, {{prev}}, {{steps.<id>.output}}, {{date}})").font(.caption).foregroundStyle(.secondary)
                    ForEach($draftSteps) { $step in
                        VStack(alignment: .leading, spacing: 6) {
                            ActionRow {
                                HStack {
                                    TextField("Step ID", text: $step.stepId).verbatimInput().frame(width: 90)
                                    TextField("Step title", text: $step.title)
                                }
                            } actions: {
                                if draftSteps.count > 1 {
                                    Button("Remove") { draftSteps.removeAll { $0.id == step.id } }
                                }
                            }
                            SquareSegments(label: "Step kind", selection: $step.kind, options: [
                                ("agent", "Agent"),
                                ("approval", "Approval"),
                                ("notify", "Notify"),
                                ("save_vault", "Save Vault"),
                                ("condition", "Condition")
                            ])
                            switch step.kind {
                            case "agent":
                                TextField("Prompt template", text: $step.prompt, axis: .vertical).lineLimit(2...4)
                            case "approval", "notify":
                                TextField("Message template", text: $step.message)
                            case "save_vault":
                                TextField("Inbox/Brief-{{date}}.md", text: $step.vaultPath).verbatimInput().accessibilityLabel("Vault path")
                                TextField("Content template", text: $step.content, axis: .vertical).lineLimit(2...3)
                            case "condition":
                                TextField("Text the last step must contain", text: $step.matchValue)
                            default:
                                EmptyView()
                            }
                        }
                        .padding(10).background(Color.canvas).border(Color.primary.opacity(0.18))
                    }
                    ActionRow(minimum: 100) {
                        Button("+ Add step") {
                            let n = draftSteps.count + 1
                            draftSteps.append(DraftPlaybookStep(stepId: "step\(n)", title: "Step \(n)", kind: "agent", prompt: "Continue with: {{prev}}"))
                        }
                    } actions: {
                        Button("Cancel") { showCreateForm = false }
                        Button(busy ? "Creating…" : "Create playbook") { createPlaybook() }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || draftName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
                .roomCard(compact: true)
            }

            if !templates.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    RoomEyebrow(text: "Starter templates")
                    FlowLayout(spacing: 8) {
                        ForEach(templates) { tpl in
                            Button("+ " + tpl.name) { installTemplate(tpl) }
                                .buttonStyle(RoomControlStyle())
                                .disabled(busy)
                                .help(tpl.description)
                        }
                    }
                }
                .roomCard(compact: true)
            }

            if !loaded {
                ProgressView()
            } else if playbooks.isEmpty {
                VStack(spacing: 8) {
                    Text("No playbooks yet").font(.headline)
                    Text("Chain multi-step agent tasks, approval gates, vault saves, and notifications into reusable workflows. You can also trigger them in chat with /playbook <name>.")
                        .font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center).frame(maxWidth: 460)
                }
                .frame(maxWidth: .infinity).padding(20).detailSurface()
            } else {
                RoomEyebrow(text: "Your playbooks (\(playbooks.count))")
                ForEach(playbooks) { pb in
                    VStack(alignment: .leading, spacing: 10) {
                        ActionRow(minimum: 160) {
                            Text(pb.name).font(.system(size: 17, weight: .semibold))
                        } actions: {
                            Text("\(pb.steps.count) step\(pb.steps.count == 1 ? "" : "s") · \(pb.runCount) run\(pb.runCount == 1 ? "" : "s")")
                                .font(.caption.monospaced()).foregroundStyle(.secondary)
                        }
                        if !pb.description.isEmpty {
                            Text(pb.description).font(.caption).foregroundStyle(.secondary)
                        }
                        FlowLayout(spacing: 6) {
                            ForEach(Array(pb.steps.enumerated()), id: \.offset) { idx, step in
                                Text("\(idx + 1). [\(step.kind)] \(step.title)")
                                    .font(.system(size: 11, design: .monospaced))
                                    .padding(.horizontal, 7).padding(.vertical, 3)
                                    .background(Color.canvas).border(Color.primary.opacity(0.18))
                            }
                        }
                        ActionRow {
                            TextField("Optional input for {{input}}", text: Binding(
                                get: { runInputs[pb.id] ?? "" },
                                set: { runInputs[pb.id] = $0 }
                            ))
                        } actions: {
                            Button("Run") { runPlaybook(pb) }
                                .buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                            Button("Delete", role: .destructive) { deletePlaybook(pb.id) }
                                .disabled(busy)
                        }
                    }
                    .roomCard(compact: true)
                }
            }

            if !runs.isEmpty {
                DisclosureGroup("Recent runs (\(runs.count))") {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(runs.prefix(15)) { run in
                            VStack(alignment: .leading, spacing: 6) {
                                ActionRow(minimum: 160) {
                                    Text(run.playbookName).font(.subheadline.bold())
                                } actions: {
                                    Text(run.status.replacingOccurrences(of: "_", with: " ").uppercased())
                                        .font(.caption.monospaced())
                                        .foregroundStyle(run.status == "failed" ? Color.red : Color.secondary)
                                }
                                if !run.input.isEmpty {
                                    Text("Input: " + run.input).font(.caption).foregroundStyle(.secondary)
                                }
                                ForEach(run.stepResults) { step in
                                    HStack(alignment: .top, spacing: 6) {
                                        Text("[\(step.status)]").font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(step.title).font(.caption.bold())
                                            if !step.output.isEmpty {
                                                Text(step.output).font(.caption).foregroundStyle(.secondary).lineLimit(3).textSelection(.enabled)
                                            }
                                            if let err = step.error, !err.isEmpty {
                                                Text(err).font(.caption).foregroundStyle(.red)
                                            }
                                        }
                                    }
                                }
                                if run.status == "running" || run.status == "awaiting_approval" {
                                    HStack(spacing: 8) {
                                        if run.status == "awaiting_approval" {
                                            Button("Approve & continue") { approveRun(run.id) }
                                                .buttonStyle(RoomControlStyle(primary: true))
                                        }
                                        Button("Cancel", role: .destructive) { cancelRun(run.id) }
                                    }
                                }
                            }
                            .padding(10).background(Color.canvas).border(Color.primary.opacity(0.18))
                        }
                    }.padding(.top, 6)
                }
                .roomCard(compact: true)
            }
        }
        .task { await load() }
        .task(id: runs.contains { $0.status == "running" || $0.status == "awaiting_approval" }) {
            guard runs.contains(where: { $0.status == "running" || $0.status == "awaiting_approval" }) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                if !Task.isCancelled { await load() }
            }
        }
        .onChange(of: model.playbookTick) { _, _ in Task { await load() } }
    }
}
