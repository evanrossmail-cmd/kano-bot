import SwiftUI

struct CuratorConfigDTO: Decodable {
    let enabled: Bool
    let intervalHours: Int
    let minIdleHours: Double
    let staleAfterDays: Int
    let archiveAfterDays: Int
    let consolidate: Bool
    let pruneBuiltins: Bool
    let backupEnabled: Bool
    let backupKeep: Int
}

struct CuratorStateDTO: Decodable {
    let lastRunAt: String?
    let lastRunDurationSeconds: Double?
    let lastRunSummary: String?
    let lastReportPath: String?
    let paused: Bool
    let runCount: Int
}

struct CuratorSkillInfoDTO: Decodable, Identifiable {
    let name: String
    let provenance: String
    let managed: Bool
    let unmanaged: Bool
    let state: String
    let pinned: Bool
    let locked: Bool
    let useCount: Int
    let viewCount: Int
    let patchCount: Int
    let activityCount: Int
    let lastActivityAt: String?
    let createdAt: String?
    let archivedAt: String?
    var id: String { name }
}

struct CuratorBackupInfoDTO: Decodable, Identifiable {
    let id: String
    let reason: String
    let createdAt: String?
    let archiveBytes: Int
    let skillFiles: Int
}

struct CuratorLedgerEntryDTO: Decodable, Identifiable {
    let id: String
    let ts: String
    let actor: String
    let action: String
    let skill: String
    let detail: String?
}

struct CuratorCountsDTO: Decodable {
    let total: Int
    let managed: Int
    let active: Int
    let stale: Int
    let archived: Int
    let pinned: Int
    let locked: Int
    let unmanaged: Int
    let bundled: Int
    let hub: Int
}

struct CuratorAgentSummaryDTO: Decodable, Identifiable {
    let agentId: String
    let name: String
    let profile: String
    let enabled: Bool
    let paused: Bool
    let consolidate: Bool
    let runCount: Int
    let lastRunAt: String?
    let lastRunSummary: String?
    let managedCount: Int
    let staleCount: Int
    let pinnedCount: Int
    let lockedCount: Int
    let unmanagedCount: Int
    let archivedCount: Int
    let backupCount: Int
    var id: String { agentId }
}

struct CuratorAgentSnapshotDTO: Decodable {
    let agentId: String
    let name: String
    let profile: String
    let hermesInstalled: Bool
    let config: CuratorConfigDTO
    let state: CuratorStateDTO
    let counts: CuratorCountsDTO
    let skills: [CuratorSkillInfoDTO]
    let backups: [CuratorBackupInfoDTO]
    let ledger: [CuratorLedgerEntryDTO]
    let lastReport: String?
}

struct CuratorOverviewDTO: Decodable {
    let hermesInstalled: Bool
    let agents: [CuratorAgentSummaryDTO]
    let selected: CuratorAgentSnapshotDTO?
}

struct CuratorActionResultDTO: Decodable {
    let ok: Bool
    let output: String
    let snapshot: CuratorAgentSnapshotDTO
}

private enum CuratorConfirm: Identifiable {
    case applyAll
    case adoptAll(Int)
    case archiveSkill(String)
    case rollbackBackup(String)
    case rollbackEntry(String, String)

    var id: String {
        switch self {
        case .applyAll: return "applyAll"
        case .adoptAll(let n): return "adoptAll-\(n)"
        case .archiveSkill(let s): return "archive-\(s)"
        case .rollbackBackup(let b): return "backup-\(b)"
        case .rollbackEntry(let e, _): return "entry-\(e)"
        }
    }

    var title: String {
        switch self {
        case .applyAll: return "Apply Curator settings to all agents?"
        case .adoptAll(let n): return "Adopt \(n) unmanaged skill(s)?"
        case .archiveSkill(let s): return "Archive skill '\(s)'?"
        case .rollbackBackup(let b): return "Restore snapshot \(b)?"
        case .rollbackEntry(let e, let s): return "Undo mutation \(e) on '\(s)'?"
        }
    }

    var message: String {
        switch self {
        case .applyAll:
            return "Every agent's Hermes profile config.yaml will receive these Curator settings."
        case .adoptAll:
            return "Unmanaged custom skills will be handed to Curator for lifecycle tracking. Nothing is archived immediately."
        case .archiveSkill:
            return "Moves the skill into .archive/ and excludes it from the prompt. You can restore it anytime."
        case .rollbackBackup:
            return "Hermes snapshots your current skills first, then restores this backup. Every rollback is itself undoable."
        case .rollbackEntry:
            return "Reverts this single skill mutation using the audit ledger."
        }
    }

    var buttonLabel: String {
        switch self {
        case .applyAll: return "Apply to all"
        case .adoptAll: return "Adopt all"
        case .archiveSkill: return "Archive"
        case .rollbackBackup: return "Restore snapshot"
        case .rollbackEntry: return "Undo mutation"
        }
    }
}

struct CuratorSettingsView: View {
    @ChatModel var model: ChatStore
    @State private var overview: CuratorOverviewDTO?
    @State private var selectedAgentId: String?
    @State private var loadError = ""
    @State private var statusMessage = ""
    @State private var outputTitle = ""
    @State private var outputText = ""
    @State private var showLastReport = false
    @State private var busy = false
    @State private var tab = "skills"
    @State private var filter = "all"
    @State private var showFilter = false
    @State private var moreActionsOpen = false
    @State private var searchText = ""
    @State private var confirming: CuratorConfirm?

    // Editable config fields synced from selected agent
    @State private var cfgEnabled = true
    @State private var cfgConsolidate = false
    @State private var cfgPruneBuiltins = false
    @State private var cfgBackupEnabled = true
    @State private var cfgIntervalHours = "168"
    @State private var cfgMinIdleHours = "2"
    @State private var cfgStaleAfterDays = "14"
    @State private var cfgArchiveAfterDays = "30"
    @State private var cfgBackupKeep = "2"
    @State private var syncedAgentId: String?
    @State private var syncedConfig: [String] = []

    private var configFields: [String] {
        [String(cfgEnabled), String(cfgConsolidate), String(cfgPruneBuiltins), String(cfgBackupEnabled),
         cfgIntervalHours, cfgMinIdleHours, cfgStaleAfterDays, cfgArchiveAfterDays, cfgBackupKeep]
    }

    private func syncConfig(_ cfg: CuratorConfigDTO) {
        cfgEnabled = cfg.enabled
        cfgConsolidate = cfg.consolidate
        cfgPruneBuiltins = cfg.pruneBuiltins
        cfgBackupEnabled = cfg.backupEnabled
        cfgIntervalHours = String(cfg.intervalHours)
        cfgMinIdleHours = cfg.minIdleHours.truncatingRemainder(dividingBy: 1) == 0
            ? String(Int(cfg.minIdleHours))
            : String(cfg.minIdleHours)
        cfgStaleAfterDays = String(cfg.staleAfterDays)
        cfgArchiveAfterDays = String(cfg.archiveAfterDays)
        cfgBackupKeep = String(cfg.backupKeep)
    }

    private func load(agentId: String? = nil) async {
        let target = agentId ?? selectedAgentId
        let path = target.map { "curator?agentId=\($0)" } ?? "curator"
        do {
            let res: CuratorOverviewDTO = try await model.request(path)
            overview = res
            if let sel = res.selected {
                selectedAgentId = sel.agentId
                // Pinning a skill or taking a snapshot reloads the page; settings being edited stay.
                if sel.agentId != syncedAgentId || configFields == syncedConfig {
                    syncConfig(sel.config)
                    syncedAgentId = sel.agentId
                    syncedConfig = configFields
                }
            }
            loadError = ""
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    private func configPayload(applyToAll: Bool) -> [String: Any] {
        var payload: [String: Any] = [
            "enabled": cfgEnabled,
            "consolidate": cfgConsolidate,
            "pruneBuiltins": cfgPruneBuiltins,
            "backupEnabled": cfgBackupEnabled,
            "intervalHours": Int(cfgIntervalHours) ?? 168,
            "minIdleHours": Double(cfgMinIdleHours) ?? 2,
            "staleAfterDays": Int(cfgStaleAfterDays) ?? 14,
            "archiveAfterDays": Int(cfgArchiveAfterDays) ?? 30,
            "backupKeep": Int(cfgBackupKeep) ?? 2,
        ]
        if applyToAll { payload["applyToAll"] = true }
        return payload
    }

    private func saveConfig(_ snap: CuratorAgentSnapshotDTO, applyToAll: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("curator/\(snap.agentId)/config", configPayload(applyToAll: applyToAll), method: "PUT")
                statusMessage = applyToAll ? "Applied Curator settings to all agents." : "Saved Curator settings for \(snap.name)."
                syncedAgentId = nil
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func togglePaused(_ snap: CuratorAgentSnapshotDTO) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let res: CuratorActionResultDTO = try await model.request(
                    "curator/\(snap.agentId)/paused",
                    ["paused": !snap.state.paused],
                    method: "PUT"
                )
                statusMessage = res.output
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func triggerRun(_ snap: CuratorAgentSnapshotDTO, dryRun: Bool, consolidate: Bool) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let title = dryRun ? "Dry-run preview — \(snap.name)" : consolidate ? "Run + Consolidate — \(snap.name)" : "Curator run — \(snap.name)"
                let res: CuratorActionResultDTO = try await model.request(
                    "curator/\(snap.agentId)/run",
                    ["dryRun": dryRun, "consolidate": consolidate]
                )
                outputTitle = title
                outputText = res.output
                statusMessage = res.ok ? "\(title) finished." : "\(title) returned warnings."
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func takeBackup(_ snap: CuratorAgentSnapshotDTO) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let res: CuratorActionResultDTO = try await model.request(
                    "curator/\(snap.agentId)/backup",
                    ["reason": "manual"]
                )
                outputTitle = "Snapshot — \(snap.name)"
                outputText = res.output
                statusMessage = res.ok ? "Snapshot created for \(snap.name)." : "Snapshot failed."
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func skillAction(_ snap: CuratorAgentSnapshotDTO, skill: String, action: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let encoded = skill.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? skill
                let res: CuratorActionResultDTO = try await model.request(
                    "curator/\(snap.agentId)/skills/\(encoded)/\(action)",
                    [:]
                )
                statusMessage = res.output
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func adoptAll(_ snap: CuratorAgentSnapshotDTO) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let res: CuratorActionResultDTO = try await model.request("curator/\(snap.agentId)/adopt-all", [:])
                outputTitle = "Adopt unmanaged — \(snap.name)"
                outputText = res.output
                statusMessage = res.ok ? "Adopted unmanaged skills." : "Adopt failed."
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func rollback(_ snap: CuratorAgentSnapshotDTO, backupId: String? = nil, entryId: String? = nil, label: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                var payload: [String: Any] = [:]
                if let backupId { payload["backupId"] = backupId }
                if let entryId { payload["entryId"] = entryId }
                let res: CuratorActionResultDTO = try await model.request("curator/\(snap.agentId)/rollback", payload)
                outputTitle = "Rollback (\(label)) — \(snap.name)"
                outputText = res.output
                statusMessage = res.ok ? "Rolled back \(label)." : "Rollback failed."
                await load(agentId: snap.agentId)
            } catch {
                model.report(error)
            }
        }
    }

    private func formatIso(_ iso: String?) -> String {
        guard let iso, !iso.isEmpty else { return "never" }
        let f1 = ISO8601DateFormatter()
        f1.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let f2 = ISO8601DateFormatter()
        guard let date = f1.date(from: iso) ?? f2.date(from: iso) else { return iso }
        let secs = max(0, Date().timeIntervalSince(date))
        if secs < 60 { return "just now" }
        if secs < 3600 { return "\(Int(secs / 60))m ago" }
        if secs < 86400 { return "\(Int(secs / 3600))h ago" }
        return "\(Int(secs / 86400))d ago"
    }

    private func formatBytes(_ n: Int) -> String {
        if n < 1024 { return "\(n) B" }
        if n < 1024 * 1024 { return String(format: "%.1f KB", Double(n) / 1024.0) }
        return String(format: "%.1f MB", Double(n) / (1024.0 * 1024.0))
    }

    private func badge(_ text: String, highlight: Bool = false) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium, design: .monospaced))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .foregroundStyle(highlight ? Color.canvas : Color.secondary)
            .background(highlight ? Color.primary : Color.floating)
            .border(Color.primary.opacity(highlight ? 0.9 : 0.22))
    }

    private func filteredSkills(_ snap: CuratorAgentSnapshotDTO) -> [CuratorSkillInfoDTO] {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return snap.skills.filter { s in
            if filter == "managed" && !s.managed { return false }
            if filter == "unmanaged" && !s.unmanaged { return false }
            if filter == "pinned" && !s.pinned { return false }
            if filter == "locked" && !s.locked { return false }
            if filter == "archived" && s.state != "archived" { return false }
            if !q.isEmpty && !s.name.lowercased().contains(q) && !s.provenance.lowercased().contains(q) { return false }
            return true
        }
    }

    private var filterDisplayLabel: String {
        switch filter {
        case "managed": return "Managed"
        case "unmanaged": return "Unmanaged"
        case "pinned": return "Pinned"
        case "locked": return "Locked"
        case "archived": return "Archived"
        default: return "All"
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !loadError.isEmpty {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                }
                if !statusMessage.isEmpty {
                    Text(statusMessage).font(.caption).foregroundStyle(.secondary)
                }

                if let data = overview, let snap = data.selected {
                    if !data.hermesInstalled {
                        Text("Hermes is not installed on this machine. Config can be edited, but runs, snapshots, and rollbacks require Hermes.")
                            .font(.caption).foregroundStyle(.orange)
                            .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                            .background(Color.floating).border(Color.orange.opacity(0.4))
                    }

                    // Agent selector + Refresh bar
                    HStack(spacing: 8) {
                        if data.agents.count > 1 {
                            ScrollView(.horizontal) {
                                HStack(spacing: 6) {
                                    ForEach(data.agents) { a in
                                        let isSel = a.agentId == snap.agentId
                                        let tag = !a.enabled ? "off" : a.paused ? "paused" : "\(a.managedCount)m"
                                        Button("\(a.name) (\(tag))") {
                                            outputText = ""
                                            showLastReport = false
                                            Task { await load(agentId: a.agentId) }
                                        }
                                        .buttonStyle(RoomControlStyle(primary: isSel))
                                        .disabled(busy)
                                    }
                                }
                            }.scrollIndicators(.hidden)
                        } else {
                            Spacer()
                        }
                        Button("Refresh") { Task { await load() } }
                            .buttonStyle(RoomControlStyle())
                            .disabled(busy)
                    }

                    // Compact status & primary actions strip
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Text(snap.name).font(.system(size: 13.5, weight: .semibold))
                            badge(!snap.config.enabled ? "DISABLED" : snap.state.paused ? "PAUSED" : "ACTIVE", highlight: snap.config.enabled && !snap.state.paused)
                            if snap.config.consolidate { badge("CONSOLIDATE") }
                            Spacer()
                            Button("Run now") { triggerRun(snap, dryRun: false, consolidate: false) }
                                .buttonStyle(RoomControlStyle(primary: true))
                                .disabled(busy || !data.hermesInstalled)
                            Button(snap.state.paused ? "Resume" : "Pause") { togglePaused(snap) }
                                .buttonStyle(RoomControlStyle())
                                .disabled(busy)
                            Button("⋯") { moreActionsOpen.toggle() }
                                .buttonStyle(RoomControlStyle())
                                .accessibilityLabel("More curator actions")
                                .actionPanel("Curator actions", isPresented: $moreActionsOpen, alignTrailing: true) {
                                    PanelAction("Preview (Dry run)") { triggerRun(snap, dryRun: true, consolidate: false) }
                                        .disabled(busy || !data.hermesInstalled)
                                    PanelAction("Run + Consolidate") { triggerRun(snap, dryRun: false, consolidate: true) }
                                        .disabled(busy || !data.hermesInstalled)
                                    PanelAction("Take snapshot") { takeBackup(snap) }
                                        .disabled(busy || !data.hermesInstalled)
                                    if let report = snap.lastReport, !report.isEmpty {
                                        PanelAction.divider
                                        PanelAction(showLastReport ? "Hide last report" : "View last report") {
                                            showLastReport.toggle()
                                        }
                                    }
                                }
                        }

                        Text("\(snap.state.runCount) \(snap.state.runCount == 1 ? "run" : "runs") · Last run: \(formatIso(snap.state.lastRunAt)) · \(snap.counts.managed) managed, \(snap.counts.stale) stale, \(snap.counts.archived) archived, \(snap.backups.count) \(snap.backups.count == 1 ? "snapshot" : "snapshots")")
                            .font(.caption).foregroundStyle(.secondary)

                        if let summary = snap.state.lastRunSummary, !summary.isEmpty {
                            Text(summary)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }

                        if !outputText.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(outputTitle).font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                    Spacer()
                                    Button("Clear") { outputText = "" }.buttonStyle(RoomControlStyle())
                                }
                                Text(outputText)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(10)
                            .background(Color.canvas)
                            .border(Color.primary.opacity(0.2))
                        }

                        if showLastReport, let report = snap.lastReport {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text("Last curator report").font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                                    Spacer()
                                    Button("Hide") { showLastReport = false }.buttonStyle(RoomControlStyle())
                                }
                                Text(report)
                                    .font(.system(size: 11.5, design: .monospaced))
                                    .textSelection(.enabled)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .padding(10)
                            .background(Color.canvas)
                            .border(Color.primary.opacity(0.2))
                        }
                    }
                    .padding(14)
                    .detailSurface()

                    // Sub-tabs
                    SquareSegments(label: "Curator section", selection: $tab, options: [
                        ("skills", "Skills (\(snap.counts.total))"),
                        ("settings", "Settings"),
                        ("history", "Snapshots & Ledger (\(snap.backups.count + snap.ledger.count))")
                    ])

                    if tab == "skills" {
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(spacing: 8) {
                                TextField("Filter skills by name…", text: $searchText)
                                Button(filter == "all" ? "Filter" : "Filter: \(filterDisplayLabel)") {
                                    showFilter.toggle()
                                }.buttonStyle(RoomControlStyle(primary: filter != "all"))
                                if filter != "all" {
                                    Button("Clear") { filter = "all" }.buttonStyle(RoomControlStyle())
                                }
                                if snap.counts.unmanaged > 0 && data.hermesInstalled {
                                    Button("Adopt all (\(snap.counts.unmanaged))") {
                                        confirming = .adoptAll(snap.counts.unmanaged)
                                    }
                                    .buttonStyle(RoomControlStyle())
                                    .disabled(busy)
                                }
                            }
                            .padding(14)

                            if showFilter {
                                Divider()
                                ScrollView(.horizontal, showsIndicators: false) {
                                    SquareSegments(
                                        label: "Skill filter",
                                        selection: $filter,
                                        options: [
                                            ("all", "All (\(snap.counts.total))"),
                                            ("managed", "Managed (\(snap.counts.managed))"),
                                            ("unmanaged", "Unmanaged (\(snap.counts.unmanaged))"),
                                            ("pinned", "Pinned (\(snap.counts.pinned))"),
                                            ("locked", "Locked (\(snap.counts.locked))"),
                                            ("archived", "Archived (\(snap.counts.archived))"),
                                        ]
                                    )
                                }
                                .padding(.horizontal, 14).padding(.vertical, 10)
                            }

                            Divider()
                            let visible = filteredSkills(snap)
                            if visible.isEmpty {
                                Text("No skills match this filter.").font(.caption).foregroundStyle(.secondary).padding(14)
                            } else {
                                ForEach(Array(visible.prefix(80).enumerated()), id: \.element.id) { index, s in
                                    if index > 0 { Divider() }
                                    CuratorSkillRow(
                                        skill: s,
                                        hermesInstalled: data.hermesInstalled,
                                        busy: busy,
                                        lastActiveText: formatIso(s.lastActivityAt),
                                        onAction: { action in skillAction(snap, skill: s.name, action: action) },
                                        onArchive: { confirming = .archiveSkill(s.name) }
                                    )
                                    .padding(.horizontal, 14).padding(.vertical, 9)
                                }
                            }
                        }
                        .detailSurface()
                    } else if tab == "settings" {
                        VStack(alignment: .leading, spacing: 12) {
                            Text("# Schedule & lifecycle (\(snap.name))")
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(.secondary)

                            Toggle("Enable background Curator", isOn: $cfgEnabled)
                            Toggle("LLM consolidation pass (opt-in — merges overlapping skills)", isOn: $cfgConsolidate)
                            Toggle("Automatic rollback snapshots before runs", isOn: $cfgBackupEnabled)
                            Toggle("Prune unused built-in skills", isOn: $cfgPruneBuiltins)

                            Divider()

                            DisclosureGroup("Timing & retention thresholds") {
                                VStack(alignment: .leading, spacing: 10) {
                                    HStack(alignment: .top, spacing: 12) {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text("Review interval (hours)").font(.caption).foregroundStyle(.secondary)
                                            TextField("168", text: $cfgIntervalHours)
                                        }
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text("Min idle before run (hours)").font(.caption).foregroundStyle(.secondary)
                                            TextField("2", text: $cfgMinIdleHours)
                                        }
                                    }
                                    HStack(alignment: .top, spacing: 12) {
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text("Mark stale after (days)").font(.caption).foregroundStyle(.secondary)
                                            TextField("14", text: $cfgStaleAfterDays)
                                        }
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text("Archive after (days)").font(.caption).foregroundStyle(.secondary)
                                            TextField("30", text: $cfgArchiveAfterDays)
                                        }
                                        VStack(alignment: .leading, spacing: 4) {
                                            Text("Snapshots to keep").font(.caption).foregroundStyle(.secondary)
                                            TextField("2", text: $cfgBackupKeep)
                                        }
                                    }
                                }.padding(.top, 8)
                            }

                            HStack(spacing: 8) {
                                Button("Save for \(snap.name)") { saveConfig(snap, applyToAll: false) }
                                    .buttonStyle(RoomControlStyle(primary: true))
                                    .disabled(busy)
                                if data.agents.count > 1 {
                                    Button("Apply to all agents") { confirming = .applyAll }
                                        .buttonStyle(RoomControlStyle())
                                        .disabled(busy)
                                }
                            }
                        }
                        .padding(14)
                        .detailSurface()
                    } else {
                        // Rollback snapshots
                        VStack(alignment: .leading, spacing: 0) {
                            HStack {
                                Text("# Rollback snapshots (\(snap.backups.count))")
                                    .font(.system(size: 11, weight: .medium, design: .monospaced))
                                    .foregroundStyle(.secondary)
                                Spacer()
                                Button("Take snapshot") { takeBackup(snap) }
                                    .buttonStyle(RoomControlStyle())
                                    .disabled(busy || !data.hermesInstalled)
                            }
                            .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 8)
                            if snap.backups.isEmpty {
                                Text("No snapshots yet. Take a snapshot or run Curator to create one automatically.")
                                    .font(.caption).foregroundStyle(.secondary)
                                    .padding(.horizontal, 14).padding(.bottom, 12)
                            } else {
                                ForEach(Array(snap.backups.enumerated()), id: \.element.id) { index, b in
                                    Divider()
                                    HStack(spacing: 10) {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(b.id).font(.system(size: 12.5, weight: .medium, design: .monospaced))
                                            Text("Reason: \(b.reason) · \(b.skillFiles) \(b.skillFiles == 1 ? "file" : "files") · \(formatBytes(b.archiveBytes)) · \(formatIso(b.createdAt))")
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Button("Rollback") { confirming = .rollbackBackup(b.id) }
                                            .buttonStyle(RoomControlStyle())
                                            .disabled(busy || !data.hermesInstalled)
                                    }
                                    .padding(.horizontal, 14).padding(.vertical, 9)
                                }
                            }
                        }
                        .detailSurface()

                        // Audit Ledger
                        VStack(alignment: .leading, spacing: 0) {
                            Text("# Audit ledger (\(snap.ledger.count))")
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 8)
                            if snap.ledger.isEmpty {
                                Text("No skill mutations recorded in the ledger yet.")
                                    .font(.caption).foregroundStyle(.secondary)
                                    .padding(.horizontal, 14).padding(.bottom, 12)
                            } else {
                                ForEach(Array(snap.ledger.enumerated()), id: \.element.id) { index, entry in
                                    Divider()
                                    HStack(spacing: 10) {
                                        VStack(alignment: .leading, spacing: 2) {
                                            HStack(spacing: 6) {
                                                Text("\(entry.action) · \(entry.skill)").font(.system(size: 12.5, weight: .medium))
                                                badge(entry.actor, highlight: entry.actor == "curator")
                                                Text(entry.id).font(.system(size: 10.5, design: .monospaced)).foregroundStyle(.secondary)
                                            }
                                            Text(entry.detail.map { "\(formatIso(entry.ts)) · \($0)" } ?? formatIso(entry.ts))
                                                .font(.caption).foregroundStyle(.secondary)
                                        }
                                        Spacer()
                                        Button("Undo") { confirming = .rollbackEntry(entry.id, entry.skill) }
                                            .buttonStyle(RoomControlStyle())
                                            .disabled(busy || !data.hermesInstalled)
                                    }
                                    .padding(.horizontal, 14).padding(.vertical, 9)
                                }
                            }
                        }
                        .detailSurface()
                    }
                } else if overview != nil {
                    Text("No agents exist yet. Create an agent first to use Curator.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if loadError.isEmpty {
                    ProgressView()
                }
            }
            .padding(2)
            .padding(.bottom, 24)
        }
        .task { await load() }
        .confirmationDialog(
            confirming?.title ?? "",
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            presenting: confirming
        ) { item in
            Button(item.buttonLabel, role: .destructive) {
                guard let snap = overview?.selected else { return }
                switch item {
                case .applyAll: saveConfig(snap, applyToAll: true)
                case .adoptAll: adoptAll(snap)
                case .archiveSkill(let s): skillAction(snap, skill: s, action: "archive")
                case .rollbackBackup(let b): rollback(snap, backupId: b, label: b)
                case .rollbackEntry(let e, _): rollback(snap, entryId: e, label: "entry \(e)")
                }
            }
        } message: { item in
            Text(item.message)
        }
    }
}

private struct CuratorSkillRow: View {
    let skill: CuratorSkillInfoDTO
    let hermesInstalled: Bool
    let busy: Bool
    let lastActiveText: String
    let onAction: (String) -> Void
    let onArchive: () -> Void
    @State private var menuOpen = false

    private func badge(_ text: String, highlight: Bool = false) -> some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium, design: .monospaced))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .foregroundStyle(highlight ? Color.canvas : Color.secondary)
            .background(highlight ? Color.primary : Color.floating)
            .border(Color.primary.opacity(highlight ? 0.9 : 0.22))
    }

    var body: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(skill.name).font(.system(size: 13, weight: .medium))
                    if skill.state != "active" { badge(skill.state, highlight: skill.state == "stale") }
                    badge(skill.provenance)
                    if skill.unmanaged { badge("unmanaged") }
                    if skill.pinned { badge("pinned", highlight: true) }
                    if skill.locked { badge("locked") }
                }
                Text("Uses: \(skill.useCount) · Views: \(skill.viewCount) · Patches: \(skill.patchCount) · Last active: \(lastActiveText)")
                    .font(.caption).foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            if skill.state == "archived" {
                Button("Restore") { onAction("restore") }
                    .buttonStyle(RoomControlStyle(primary: true))
                    .disabled(busy || !hermesInstalled)
            } else {
                Button("⋯") { menuOpen.toggle() }
                    .buttonStyle(RoomControlStyle())
                    .accessibilityLabel("Actions for \(skill.name)")
                    .actionPanel(skill.name, isPresented: $menuOpen, alignTrailing: true) {
                        PanelAction(skill.pinned ? "Unpin" : "Pin") { onAction(skill.pinned ? "unpin" : "pin") }.disabled(busy)
                        PanelAction(skill.locked ? "Unlock" : "Lock") { onAction(skill.locked ? "unlock" : "lock") }.disabled(busy)
                        if skill.unmanaged {
                            PanelAction("Adopt") { onAction("adopt") }.disabled(busy)
                        }
                        if skill.provenance != "bundled" && skill.provenance != "hub" && hermesInstalled {
                            PanelAction.divider
                            PanelAction("Archive", role: .destructive) { onArchive() }.disabled(busy)
                        }
                    }
            }
        }
    }
}
