import SwiftUI

// Settings -> Models & AI: whether and how Kanto chooses the model for each message. Shared by the Mac and iPhone apps.

struct AutoModelStateDTO: Decodable {
    struct Config: Decodable { let enabled: Bool; let goal: String; let allowPaid: Bool; let paidDailyUsd: Double; let rescueFixed: Bool }
    struct AgentSetting: Decodable { let setting: Bool?; let active: Bool }
    struct Provider: Decodable, Identifiable {
        var id: String { slug }
        let slug, name, billing: String
        let usable: Bool
        let note: String?
        let usedPercent, resetsAt: Double?
    }
    struct Pick: Decodable { let provider, model, why: String }
    let config: Config
    let agents: [String: AgentSetting]
    let providers: [Provider]
    let examples: [String: Pick?]
    let paidTodayUsd: Double
    let onlyPaid: Bool
}

/// Whether Kanto chooses the model in this chat: the same rule as chatUsesAuto on the server.
func chatUsesAuto(agentAuto: Bool?, override: Value?) -> Bool {
    let mode = override?.string("mode") ?? ""
    if !(override?.string("model") ?? "").isEmpty || mode == "fixed" { return false }
    return mode == "auto" || mode == "orchestrator" || agentAuto == true
}

struct AutoModelsCard: View {
    @ChatModel private var model: ChatStore
    @State private var state: AutoModelStateDTO?
    @State private var limit = ""
    @State private var error = ""
    @State private var busy = false

    private static let goals = [("save", "Save money"), ("balanced", "Balanced"), ("best", "Best quality")]
    private static let hints = [
        "save": "Light models wherever they will do.",
        "balanced": "Light models for quick questions, strong ones for hard work.",
        "best": "Strong models for everything. Uses your allowance up sooner.",
    ]

    private func show(_ next: AutoModelStateDTO) {
        state = next
        limit = String(format: "%g", next.config.paidDailyUsd)
        error = ""
    }

    private func put(_ path: String, _ body: [String: Any]) {
        busy = true
        Task {
            defer { busy = false }
            do {
                show(try await model.request(path, body, method: "PUT"))
                await model.syncWorkspace()
            } catch { self.error = error.localizedDescription }
        }
    }

    private func saveLimit() {
        guard let amount = Double(limit.replacingOccurrences(of: ",", with: ".")), amount >= 0 else {
            limit = String(format: "%g", state?.config.paidDailyUsd ?? 0)
            return
        }
        if amount != state?.config.paidDailyUsd { put("auto-models", ["paidDailyUsd": amount]) }
    }

    private func toggle(_ title: String, _ detail: String, _ on: Bool, _ key: String) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { put("auto-models", [key: $0]) })) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 13, weight: .medium))
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func detail(_ p: AutoModelStateDTO.Provider) -> String {
        if let note = p.note { return note }
        guard let used = p.usedPercent else { return "Does not say how much is left; Kanto notices when it runs out" }
        guard let at = p.resetsAt else { return "\(Int(used))% used" }
        return "\(Int(used))% used, resets " + Date(timeIntervalSince1970: at / 1000).formatted(.dateTime.weekday().hour().minute())
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Automatic model choice").font(.headline)
                Text("Kanto picks the model for each message from the providers you have linked: what the task needs, what is left of each allowance, and what it costs. If one cannot answer, the next best takes over.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
            if let s = state { settings(s) } else if error.isEmpty { ProgressView().controlSize(.small) }
        }
        .padding(14)
        .detailSurface()
        .disabled(busy)
        .task {
            do { show(try await model.request("auto-models")) }
            catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }

    @ViewBuilder private func settings(_ s: AutoModelStateDTO) -> some View {
        toggle("Choose automatically", "The default for every agent, now and later. A model you fix for an agent or a chat is always used instead.", s.config.enabled, "enabled")
        VStack(alignment: .leading, spacing: 5) {
            SquareSegments(label: "Aim for", selection: Binding(get: { s.config.goal }, set: { put("auto-models", ["goal": $0]) }), options: Self.goals)
            Text(Self.hints[s.config.goal] ?? "").font(.caption).foregroundStyle(.secondary)
        }
        toggle("Pay per use when subscriptions run out",
               s.onlyPaid ? "No subscription is signed in, so your API keys are used either way." : "Off: when every allowance is used up, Kanto waits for it to reset instead of spending on API keys.",
               s.config.allowPaid, "allowPaid")
        if s.config.allowPaid {
            VStack(alignment: .leading, spacing: 6) {
                Text("Most to spend in a day, in US dollars").font(.caption)
                HStack(spacing: 8) {
                    TextField("Daily limit", text: $limit).frame(width: 90).onSubmit(saveLimit)
                        #if os(iOS)
                        .keyboardType(.decimalPad)
                        #endif
                    Button("Save", action: saveLimit)
                }
                Text(String(format: "About $%.2f so far today", s.paidTodayUsd)).font(.caption).foregroundStyle(.secondary)
            }
        }
        toggle("Stand in for a fixed model that fails", "If a model you fixed is out of quota or down, finish that one reply on another.", s.config.rescueFixed, "rescueFixed")

        Divider()
        Text("# Would choose now").font(.systemLabel).foregroundStyle(.secondary)
        ForEach([("quick", "Quick questions"), ("normal", "Everyday tasks"), ("hard", "Hard tasks")], id: \.0) { level, title in
            HStack(alignment: .top, spacing: 12) {
                Text(title)
                Spacer(minLength: 0)
                HStack(spacing: 6) {
                    if let pick = s.examples[level] ?? nil {
                        ServiceMark(id: pick.provider, kind: .provider, size: 16)
                        Text(pick.model)
                    } else { Text("Nothing available right now") }
                }.foregroundStyle(.secondary).multilineTextAlignment(.trailing)
            }.font(.system(size: 13))
        }

        if !s.providers.isEmpty {
            Divider()
            Text("# Chooses from").font(.systemLabel).foregroundStyle(.secondary)
            ForEach(s.providers) { p in
                HStack(alignment: .top) {
                    ServiceMark(id: p.slug, kind: .provider, size: 18)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(p.name + " · " + (["subscription": "subscription", "paid": "billed per use", "free": "free"][p.billing] ?? p.billing)).font(.system(size: 13))
                        Text(detail(p)).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Text(p.usable ? "In use" : "Not used now").font(.caption).foregroundStyle(p.usable ? Color.primary : Color.secondary).lineLimit(1).fixedSize()
                }
            }
        }

        if let agents = model.workspace?.agents, !agents.isEmpty {
            Divider()
            Text("# Per agent").font(.systemLabel).foregroundStyle(.secondary)
            ForEach(agents) { agent in
                let mine = s.agents[agent.id]
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(agent.name).font(.system(size: 13, weight: .medium)).layoutPriority(1)
                        Spacer(minLength: 8)
                        Text(mine?.active == true ? "Kanto chooses" : agent.model.isEmpty ? "No model yet" : agent.model).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    SquareSegments(
                        label: "Automatic choice for " + agent.name,
                        selection: Binding(
                            get: { mine?.setting.map { $0 ? "on" : "off" } ?? "default" },
                            set: { put("auto-models/" + agent.id, ["auto": $0 == "default" ? NSNull() as Any : $0 == "on"]) }
                        ),
                        options: [("default", "Default"), ("on", "Auto"), ("off", "Fixed")]
                    )
                }
                .padding(.vertical, 2)
            }
        }
    }
}
