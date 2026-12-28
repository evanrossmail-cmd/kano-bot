import SwiftUI

private extension Value {
    var brainKey: String {
        for k in ["id", "path", "nodeId"] {
            let s = string(k)
            if !s.isEmpty { return s }
        }
        return display
    }

    var isNullValue: Bool {
        if case .null = self { return true }
        return false
    }

    func intValue(_ key: String) -> Int {
        if case .number(let n) = self[key] { return Int(n) }
        return 0
    }

    func doubleValue(_ key: String) -> Double? {
        if case .number(let n) = self[key] { return n }
        return nil
    }

    func boolValue(_ key: String) -> Bool {
        if case .bool(let b) = self[key] { return b }
        return false
    }
}

private func brainColorFor(_ type: String) -> Color {
    switch type {
    case "person": return Color(red: 0.06, green: 0.56, blue: 0.52)
    case "place": return Color(red: 0.34, green: 0.58, blue: 0.14)
    case "project": return Color(red: 0.35, green: 0.34, blue: 0.84)
    case "goal": return Color(red: 0.80, green: 0.50, blue: 0.08)
    case "decision": return Color(red: 0.82, green: 0.33, blue: 0.12)
    case "vault": return Color(red: 0.08, green: 0.52, blue: 0.78)
    case "device": return Color(red: 0.82, green: 0.18, blue: 0.35)
    case "topic": return Color(red: 0.58, green: 0.24, blue: 0.80)
    case "preference": return Color(red: 0.72, green: 0.34, blue: 0.14)
    case "model": return Color(red: 0.12, green: 0.52, blue: 0.48)
    default: return Color.primary
    }
}

private let brainFrontmatterRegex = try? NSRegularExpression(
    pattern: #"^---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)"#,
    options: []
)

private func stripFrontmatter(_ md: String) -> String {
    guard let regex = brainFrontmatterRegex else { return md }
    let range = NSRange(md.startIndex..., in: md)
    guard let match = regex.firstMatch(in: md, options: [], range: range),
          let swiftRange = Range(match.range, in: md) else {
        return md
    }
    return String(md[swiftRange.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
}

private struct BrainGraphCanvas: View {
    let nodes: [Value]
    let edges: [Value]
    let loadError: String
    let softEdge: Color
    @Binding var selectedNodeId: String?

    @State private var zoom: CGFloat = 1.0
    @State private var pan: CGSize = .zero
    @State private var dragStart: CGSize = .zero

    private func nodePosition(_ id: String, index: Int, total: Int, in size: CGSize) -> CGPoint {
        var h: UInt64 = 14695981039346656037
        for b in id.utf8 { h ^= UInt64(b); h = h &* 1099511628211 }
        let angle = (Double(index) / Double(max(1, total))) * .pi * 2.0 + Double(h % 360) * 0.002
        let rFrac = 0.22 + 0.62 * Double((h >> 12) % 1000) / 1000.0
        let rx = (size.width * 0.42) * rFrac
        let ry = (size.height * 0.40) * rFrac
        return CGPoint(
            x: size.width / 2 + CGFloat(cos(angle) * rx) * zoom + pan.width,
            y: size.height / 2 + CGFloat(sin(angle) * ry) * zoom + pan.height
        )
    }

    var body: some View {
        ZStack(alignment: .bottomTrailing) {
            GeometryReader { geo in
                let posMap: [String: CGPoint] = Dictionary(nodes.enumerated().map { idx, n in
                    (n.string("id"), nodePosition(n.string("id"), index: idx, total: nodes.count, in: geo.size))
                }, uniquingKeysWith: { first, _ in first })
                Canvas { ctx, size in
                    let step: CGFloat = 36
                    var gridPath = Path()
                    var gx: CGFloat = 0
                    while gx < size.width {
                        gridPath.move(to: CGPoint(x: gx, y: 0))
                        gridPath.addLine(to: CGPoint(x: gx, y: size.height))
                        gx += step
                    }
                    var gy: CGFloat = 0
                    while gy < size.height {
                        gridPath.move(to: CGPoint(x: 0, y: gy))
                        gridPath.addLine(to: CGPoint(x: size.width, y: gy))
                        gy += step
                    }
                    ctx.stroke(gridPath, with: .color(Color.primary.opacity(0.028)), lineWidth: 1)

                    var normalEdges = Path()
                    var activeEdges = Path()
                    for e in edges {
                        let from = e.string("from"), to = e.string("to")
                        guard let a = posMap[from], let b = posMap[to] else { continue }
                        if selectedNodeId != nil && (from == selectedNodeId || to == selectedNodeId) {
                            activeEdges.move(to: a); activeEdges.addLine(to: b)
                        } else {
                            normalEdges.move(to: a); normalEdges.addLine(to: b)
                        }
                    }
                    if !normalEdges.isEmpty {
                        ctx.stroke(normalEdges, with: .color(Color.primary.opacity(selectedNodeId == nil ? 0.18 : 0.06)), lineWidth: 1)
                    }
                    if !activeEdges.isEmpty {
                        ctx.stroke(activeEdges, with: .color(Color.primary.opacity(0.72)), lineWidth: 1.5)
                    }

                    for n in nodes {
                        let id = n.string("id")
                        guard let pt = posMap[id] else { continue }
                        let isSel = id == selectedNodeId
                        let deg = n.intValue("degree")
                        let half = CGFloat(min(11, 5 + min(5, deg)))
                        let col = brainColorFor(n.string("type"))
                        let rect = CGRect(x: pt.x - half, y: pt.y - half, width: half * 2, height: half * 2)
                        ctx.fill(Path(rect), with: .color(col))
                        if isSel {
                            ctx.stroke(Path(rect.insetBy(dx: -2, dy: -2)), with: .color(Color.primary), lineWidth: 2)
                        }
                        let lbl = String(n.string("label").prefix(22))
                        ctx.draw(Text(lbl).font(.system(size: 10, design: .monospaced)).foregroundStyle(isSel ? Color.primary : Color.secondary), at: CGPoint(x: pt.x, y: pt.y + half + 9))
                    }
                }
                .contentShape(Rectangle())
                .onTapGesture { loc in
                    let hit = nodes.reversed().first { n in
                        guard let pt = posMap[n.string("id")] else { return false }
                        return abs(pt.x - loc.x) <= 18 && abs(pt.y - loc.y) <= 18
                    }
                    selectedNodeId = hit?.string("id")
                }
                .gesture(DragGesture().onChanged { val in
                    pan = CGSize(width: dragStart.width + val.translation.width, height: dragStart.height + val.translation.height)
                }.onEnded { _ in dragStart = pan })
            }

            if nodes.isEmpty && loadError.isEmpty {
                VStack(spacing: 6) {
                    Text("No connections yet").font(.system(size: 13, weight: .medium, design: .monospaced))
                    Text("Add memories, link Vault notes with [[WikiLinks]], or create projects.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .allowsHitTesting(false)
            }

            HStack(spacing: 4) {
                Button("+") { zoom = min(2.4, zoom * 1.2) }.buttonStyle(RoomControlStyle())
                Button("−") { zoom = max(0.4, zoom * 0.82) }.buttonStyle(RoomControlStyle())
                Button("Fit") { zoom = 1.0; pan = .zero; dragStart = .zero }.buttonStyle(RoomControlStyle())
            }.padding(8)
        }.frame(minHeight: 460).background(Color.floating).border(softEdge)
    }
}

struct BrainView: View {
    @ChatModel private var model: ChatStore
    @State private var tab = "overview"
    @State private var busy = false
    @State private var notice = ""
    @State private var loadError = ""

    // Overview
    @State private var overview: Value?
    @State private var quickText = ""
    @State private var quickScope = "global"

    // Memories
    @State private var memories: [Value] = []
    @State private var memScope = ""
    @State private var memEpistemic = ""
    @State private var memQuery = ""
    @State private var memMode = "list"
    @State private var recallHits: [Value] = []
    @State private var reflectAnswer = ""
    @State private var composerOpen = false
    @State private var newMemText = ""
    @State private var newMemScope = "global"
    @State private var newMemEpistemic = "user_explicit"
    @State private var newMemPinned = false
    @State private var editingMemId: String?
    @State private var editMemText = ""
    @State private var editSupersede = true

    // Knowledge Vault
    @State private var vault: Value?
    @State private var vaultFolder = ""
    @State private var vaultSearch = ""
    @State private var vaultSearchHits: [Value] = []
    @State private var selectedVaultPath: String?
    @State private var vaultNoteData: Value?
    @State private var vaultNoteLoading = false
    @State private var vaultNoteError = ""
    @State private var noteLoadSeq = 0
    @State private var vaultMode = "preview"
    @State private var draftContent = ""
    @State private var vaultDirty = false
    @State private var showVersions = false
    @State private var creatingNote = false
    @State private var newNotePath = "Knowledge/"

    // Projects
    @State private var projects: [Value] = []
    @State private var selectedProjectId: String?
    @State private var projectDetail: Value?
    @State private var creatingProject = false
    @State private var newProjName = ""
    @State private var newProjSummary = ""
    @State private var newProjMem = ""

    // Connections
    @State private var connections: Value?
    @State private var selectedNodeId: String?
    @State private var hiddenTypes: Set<String> = []

    // Activity
    @State private var activityEvents: [Value] = []
    @State private var activityKind = ""

    // Settings & MCP
    @State private var brainSettings: Value?
    @State private var setMode = "local"
    @State private var setProvider = "openai-codex"
    @State private var setModel = ""
    @State private var setRemoteUrl = ""
    @State private var setLlmKey = ""
    @State private var setVaultPath = ""
    @State private var setAutoRecall = true
    @State private var setAutoRetain = true
    @State private var setEventLibrarian = true
    @State private var mcp: Value?
    @State private var tokenName = ""
    @State private var tokenScope = "read_write"
    @State private var freshSecret = ""
    @State private var confirmDeleteMemId: String?
    @State private var confirmDeleteVaultPath: String?
    @State private var confirmRevokeTokenId: String?

    private let softEdge = Color.primary.opacity(0.14)
    private let allGraphTypes = ["fact", "person", "place", "project", "goal", "decision", "vault", "device", "topic", "preference", "model", "document"]

    private func friendlyEpistemic(_ raw: String) -> String {
        switch raw {
        case "user_explicit": return "User stated"
        case "verified_external": return "Verified"
        case "agent_observed": return "Observed"
        case "inferred": return "Inferred"
        case "unconfirmed": return "Unconfirmed"
        default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func friendlyScope(_ raw: String) -> String {
        switch raw {
        case "read_write": return "Read & write"
        case "read": return "Read only"
        default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func friendlySyncState(_ raw: String) -> String {
        switch raw {
        case "synced": return "Synced"
        case "pending": return "Pending sync"
        case "local_only": return "Local only"
        case "error", "failed": return "Sync error"
        default: return raw.replacingOccurrences(of: "_", with: " ").capitalized
        }
    }

    private func formatError(_ error: Error) -> String {
        let msg = error.localizedDescription
        if msg.contains("404") || msg.contains("not found") {
            let whereHost = model.base.host ?? model.base.absoluteString
            return "Second Brain endpoints were not found on \(whereHost). Update and restart the Kanto server."
        }
        return msg
    }

    private func runAction(_ success: String? = nil, _ work: @escaping () async throws -> Void) {
        busy = true
        loadError = ""
        Task {
            defer { busy = false }
            do {
                try await work()
                if let s = success { notice = s }
            } catch {
                if !(error is AuthExpiredError) { loadError = formatError(error) }
            }
        }
    }

    private func loadActiveTab() async {
        do {
            switch tab {
            case "overview":
                overview = try await model.request("brain/overview")
            case "memories":
                var c = URLComponents()
                var items: [URLQueryItem] = [URLQueryItem(name: "limit", value: "200")]
                if !memScope.isEmpty { items.append(URLQueryItem(name: "scope", value: memScope)) }
                if !memEpistemic.isEmpty { items.append(URLQueryItem(name: "epistemic", value: memEpistemic)) }
                if memMode == "list", !memQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    items.append(URLQueryItem(name: "q", value: memQuery.trimmingCharacters(in: .whitespacesAndNewlines)))
                }
                c.queryItems = items
                let r: Value = try await model.request("brain/memories?" + (c.percentEncodedQuery ?? ""))
                memories = r["memories"].elements
            case "knowledge":
                var path = "brain/vault"
                if !vaultFolder.isEmpty {
                    var c = URLComponents()
                    c.queryItems = [URLQueryItem(name: "folder", value: vaultFolder)]
                    path += "?" + (c.percentEncodedQuery ?? "")
                }
                let v: Value = try await model.request(path)
                vault = v
                if selectedVaultPath == nil, let first = v["notes"].elements.first {
                    await openVaultNote(first.string("path"))
                } else if let cur = selectedVaultPath, vaultNoteData == nil && !vaultNoteLoading && vaultNoteError.isEmpty {
                    await openVaultNote(cur)
                }
            case "projects":
                let r: Value = try await model.request("brain/projects")
                projects = r["projects"].elements
                if selectedProjectId == nil, let first = projects.first {
                    selectedProjectId = first.string("id")
                }
                if let pid = selectedProjectId {
                    projectDetail = try await model.request("brain/projects/" + pid)
                }
            case "connections":
                connections = try await model.request("brain/connections")
            case "activity":
                var path = "brain/activity?limit=120"
                if !activityKind.isEmpty { path += "&kind=" + activityKind }
                let r: Value = try await model.request(path)
                activityEvents = r["events"].elements
            case "settings":
                async let s: Value = model.request("brain/settings")
                async let m: Value = model.request("brain/mcp/tokens")
                let (sv, mv) = try await (s, m)
                brainSettings = sv
                mcp = mv
                let cfg = sv["settings"]
                setMode = cfg.string("mode").isEmpty ? "local" : cfg.string("mode")
                setProvider = cfg.string("llmProvider").isEmpty ? "none" : cfg.string("llmProvider")
                setModel = cfg.string("llmModel")
                setRemoteUrl = cfg.string("remoteUrl")
                setVaultPath = cfg.string("vaultPath")
                setAutoRecall = cfg.boolValue("autoRecall")
                setAutoRetain = cfg.boolValue("autoRetain")
                setEventLibrarian = cfg.boolValue("librarianEventDriven")
            default:
                break
            }
            loadError = ""
        } catch {
            if !(error is AuthExpiredError) { loadError = formatError(error) }
        }
    }

    private func unwrapVaultNote(_ res: Value) -> Value {
        res["note"].isNullValue ? res : res["note"]
    }

    /// Edits not saved yet, by note: opening another note or another page must not throw them away.
    @MainActor private enum VaultDrafts { static var unsaved: [String: String] = [:] }

    private func editDraft(_ text: String, of path: String) {
        guard text != draftContent else { return }
        VaultDrafts.unsaved[path] = text
        draftContent = text
        vaultDirty = true
    }

    private func saveVaultNote(_ path: String) {
        let sent = draftContent
        runAction("Saved \(path)") {
            let saved: Value = try await model.request("brain/vault/note", ["path": path, "content": sent, "reason": "Edited in macOS app"], method: "PUT")
            // Anything typed while it was being saved stays, still unsaved.
            if VaultDrafts.unsaved[path] == sent { VaultDrafts.unsaved[path] = nil }
            if selectedVaultPath == path {
                vaultNoteData = saved
                vaultDirty = VaultDrafts.unsaved[path] != nil
            }
            await loadActiveTab()
        }
    }

    private func openVaultNote(_ path: String, resolve: Bool = false, silent: Bool = false) async {
        var rawTarget = path
        if resolve {
            let name: Substring = path.split(separator: "|").first ?? Substring(path)
            if let note = name.split(separator: "#").first { rawTarget = note.trimmingCharacters(in: .whitespacesAndNewlines) }
        }
        guard !rawTarget.isEmpty else { return }
        noteLoadSeq += 1
        let seq = noteLoadSeq
        if !resolve && !silent {
            selectedVaultPath = rawTarget
            vaultNoteLoading = true
            vaultNoteError = ""
            showVersions = false
        }
        do {
            var c = URLComponents()
            var items = [URLQueryItem(name: "path", value: rawTarget)]
            if resolve { items.append(URLQueryItem(name: "resolve", value: "1")) }
            c.queryItems = items
            let res: Value = try await model.request("brain/vault/note?" + (c.percentEncodedQuery ?? ""))
            guard seq == noteLoadSeq else { return }
            let note = unwrapVaultNote(res)
            let canonicalPath = note.string("path").isEmpty ? rawTarget : note.string("path")
            selectedVaultPath = canonicalPath
            vaultNoteData = res
            if let unsaved = VaultDrafts.unsaved[canonicalPath] {
                draftContent = unsaved
                vaultDirty = true
                if !silent { vaultMode = "edit" }
            } else {
                draftContent = note.string("content")
                vaultDirty = false
            }
            if !silent { showVersions = false }
            vaultNoteLoading = false
            vaultNoteError = ""
        } catch {
            guard seq == noteLoadSeq else { return }
            if error is AuthExpiredError { return }
            vaultNoteLoading = false
            if resolve {
                notice = "Note \"\(rawTarget)\" not found yet — create it with + New note"
            } else if !silent {
                vaultNoteData = nil
                vaultNoteError = error.localizedDescription.localizedCaseInsensitiveContains("not found")
                    ? "This note was not found. It may have been moved or deleted." : formatError(error)
            }
        }
    }

    private func createVaultNote(at rawPath: String) {
        let clean = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { return }
        let finalPath = clean.hasSuffix(".md") ? clean : clean + ".md"
        let title = URL(fileURLWithPath: finalPath).deletingPathExtension().lastPathComponent
            .replacingOccurrences(of: "-", with: " ")
            .replacingOccurrences(of: "_", with: " ")
        let tpl = "---\ntitle: \(title)\ntype: note\ntags: []\nepistemic: user_explicit\n---\n\n# \(title)\n\n"
        runAction("Created \(finalPath)") {
            let _: Value = try await model.request("brain/vault/note", ["path": finalPath, "content": tpl, "reason": "Created note", "create": true], method: "PUT")
            creatingNote = false
            vaultMode = "edit"
            selectedVaultPath = finalPath
            vaultNoteError = ""
            await loadActiveTab()
            await openVaultNote(finalPath)
        }
    }

    private func jumpToVault(_ path: String) {
        selectedVaultPath = path
        vaultNoteError = ""
        tab = "knowledge"
        Task { await openVaultNote(path) }
    }

    private var primaryTab: String {
        switch tab {
        case "overview": return "overview"
        case "memories", "projects": return "memories"
        case "knowledge": return "vault"
        default: return "setup"
        }
    }

    private var primaryTabBinding: Binding<String> {
        Binding(
            get: { primaryTab },
            set: { next in
                switch next {
                case "overview": tab = "overview"
                case "memories": if tab != "memories" && tab != "projects" { tab = "memories" }
                case "vault": tab = "knowledge"
                case "setup": if tab != "settings" && tab != "connections" && tab != "activity" { tab = "settings" }
                default: break
                }
            }
        )
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                ActionRow {
                    Text("Second Brain").font(.title2.bold())
                    Text("Memories, Knowledge Vault, projects, and Hindsight engine")
                        .font(.caption).foregroundStyle(.secondary)
                } actions: {
                    if let ov = overview {
                        let hs = ov["health"].string("state")
                        if !hs.isEmpty {
                            HStack(spacing: 6) {
                                Rectangle()
                                    .fill(hs == "ready" ? Color.green : (hs == "error" ? Color.red : Color.orange))
                                    .frame(width: 6, height: 6)
                                Text("Hindsight: \(hs)")
                                    .font(.system(size: 11, design: .monospaced))
                                    .foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 8).padding(.vertical, 5)
                            .background(Color.floating)
                            .border(softEdge)
                        }
                    }
                    Button("Refresh") {
                        Task {
                            await loadActiveTab()
                            if tab == "knowledge", !vaultDirty, let cur = selectedVaultPath {
                                await openVaultNote(cur, silent: true)
                            }
                        }
                    }.buttonStyle(RoomControlStyle()).disabled(busy)
                }

                VStack(alignment: .leading, spacing: 8) {
                    SquareSegments(label: "Second brain sections", selection: primaryTabBinding, options: [
                        ("overview", "Overview"),
                        ("memories", "Memories"),
                        ("vault", "Vault"),
                        ("setup", "Setup"),
                    ], icon: { id in
                        ChoiceIcon.symbol(id == "overview" ? "square.grid.2x2" : id == "memories" ? "brain" : id == "vault" ? "book" : "gearshape")
                    })

                    if primaryTab == "memories" {
                        SquareSegments(label: "Memories view", selection: $tab, options: [
                            ("memories", "All Memories"),
                            ("projects", "Projects"),
                        ], icon: { ChoiceIcon.symbol($0 == "memories" ? "list.bullet" : "folder") })
                    } else if primaryTab == "setup" {
                        SquareSegments(label: "Setup tools", selection: $tab, options: [
                            ("settings", "Engine & MCP"),
                            ("connections", "Graph Explorer"),
                            ("activity", "Activity Log"),
                        ], icon: { id in
                            ChoiceIcon.symbol(id == "settings" ? "cpu" : id == "connections" ? "point.3.connected.trianglepath.dotted" : "clock.arrow.circlepath")
                        })
                    }
                }

                if !loadError.isEmpty {
                    Text(loadError).font(.caption).foregroundStyle(.red).padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }
                if !notice.isEmpty {
                    HStack {
                        Text(notice).font(.caption)
                        Spacer()
                        Button("Dismiss") { notice = "" }.buttonStyle(RoomControlStyle())
                    }.padding(8).detailSurface()
                }

                switch tab {
                case "overview": overviewSection
                case "memories": memoriesSection
                case "knowledge": knowledgeSection
                case "projects": projectsSection
                case "connections": connectionsSection
                case "activity": activitySection
                default: settingsSection
                }
            }
            .padding(20)
            .background(TranscriptScrollAnchor())
        }
        .background(Color.canvas)
        .task(id: tab) { await loadActiveTab() }
        .task(id: vaultSearch) {
            let q = vaultSearch.trimmingCharacters(in: .whitespacesAndNewlines)
            guard tab == "knowledge", q.count >= 2 else { vaultSearchHits = []; return }
            try? await Task.sleep(for: .milliseconds(180))
            guard !Task.isCancelled else { return }
            var c = URLComponents()
            c.queryItems = [URLQueryItem(name: "q", value: q), URLQueryItem(name: "limit", value: "30")]
            if let r: Value = try? await model.request("brain/vault/search?" + (c.percentEncodedQuery ?? "")) {
                vaultSearchHits = r["results"].elements
            }
        }
        .task(id: model.brainTick) {
            guard model.brainTick > 0 else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled else { return }
            await loadActiveTab()
            if !Task.isCancelled, tab == "knowledge", !vaultDirty, let cur = selectedVaultPath {
                await openVaultNote(cur, silent: true)
            }
        }
        .onChange(of: memScope) { _, _ in if tab == "memories" { Task { await loadActiveTab() } } }
        .onChange(of: memEpistemic) { _, _ in if tab == "memories" { Task { await loadActiveTab() } } }
        .onChange(of: vaultFolder) { _, _ in if tab == "knowledge" { Task { await loadActiveTab() } } }
        .onChange(of: activityKind) { _, _ in if tab == "activity" { Task { await loadActiveTab() } } }
        .confirmationDialog(
            "Delete memory?",
            isPresented: Binding(get: { confirmDeleteMemId != nil }, set: { if !$0 { confirmDeleteMemId = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                guard let mid = confirmDeleteMemId else { return }
                confirmDeleteMemId = nil
                runAction("Memory deleted") {
                    let _: Value = try await model.request("brain/memories/" + mid, method: "DELETE")
                    await loadActiveTab()
                }
            }
            Button("Cancel", role: .cancel) { confirmDeleteMemId = nil }
        } message: {
            Text("This memory record will be permanently removed.")
        }
        .confirmationDialog(
            "Delete vault note?",
            isPresented: Binding(get: { confirmDeleteVaultPath != nil }, set: { if !$0 { confirmDeleteVaultPath = nil } }),
            titleVisibility: .visible
        ) {
            Button("Delete", role: .destructive) {
                guard let selPath = confirmDeleteVaultPath else { return }
                confirmDeleteVaultPath = nil
                runAction("Deleted \(selPath)") {
                    var c = URLComponents(); c.queryItems = [URLQueryItem(name: "path", value: selPath)]
                    let _: Value = try await model.request("brain/vault/note?" + (c.percentEncodedQuery ?? ""), method: "DELETE")
                    VaultDrafts.unsaved[selPath] = nil
                    selectedVaultPath = nil
                    vaultNoteData = nil
                    draftContent = ""
                    vaultDirty = false
                    await loadActiveTab()
                }
            }
            Button("Cancel", role: .cancel) { confirmDeleteVaultPath = nil }
        } message: {
            Text("This will delete \(confirmDeleteVaultPath ?? "the selected note") from your Knowledge Vault.")
        }
        .confirmationDialog(
            "Revoke MCP token?",
            isPresented: Binding(get: { confirmRevokeTokenId != nil }, set: { if !$0 { confirmRevokeTokenId = nil } }),
            titleVisibility: .visible
        ) {
            Button("Revoke", role: .destructive) {
                guard let tid = confirmRevokeTokenId else { return }
                confirmRevokeTokenId = nil
                runAction("MCP token revoked") {
                    let _: Receipt = try await model.request("brain/mcp/tokens/" + tid, method: "DELETE")
                    await loadActiveTab()
                }
            }
            Button("Cancel", role: .cancel) { confirmRevokeTokenId = nil }
        } message: {
            Text("Clients using this token will lose access immediately.")
        }
    }

    // MARK: - 1. Overview

    @ViewBuilder private var overviewSection: some View {
        if let ov = overview {
            let health = ov["health"]
            let counts = ov["counts"]
            let stateStr = health.string("state")
            let engineUrl = health.string("baseUrl").isEmpty ? health.string("url") : health.string("baseUrl")
            let queuePending = health["queuePending"].isNullValue ? health.intValue("queueDepth") : health.intValue("queuePending")

            let statusBadges = FlowLayout(spacing: 8) {
                Text("HINDSIGHT: \(stateStr.uppercased())")
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .padding(.horizontal, 8).padding(.vertical, 4)
                    .background(Color.primary.opacity(0.10))
                Text("mode: \(health.string("mode"))").font(.caption).foregroundStyle(.secondary)
                if !engineUrl.isEmpty {
                    Text(engineUrl).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                }
                if queuePending > 0 {
                    Text("\(queuePending) queued")
                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Color.primary.opacity(0.08))
                }
            }
            let engineButtons = FlowLayout(spacing: 8) {
                if !health.boolValue("installed") && health.string("mode") == "local" {
                    Button("Install Hindsight") {
                        runAction("Local Hindsight installed") {
                            let _: Value = try await model.request("brain/hindsight/install", [:])
                            await loadActiveTab()
                        }
                    }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                }
                Button("Restart Engine") {
                    runAction("Engine restart requested") {
                        let _: Value = try await model.request("brain/hindsight/restart", [:])
                        await loadActiveTab()
                    }
                }.buttonStyle(RoomControlStyle()).disabled(busy)
                Button("Run Librarian") {
                    runAction {
                        let res: Value = try await model.request("brain/librarian/run", [:])
                        let msg = res.string("message")
                        notice = msg.isEmpty ? "Librarian pass complete" : msg
                        await loadActiveTab()
                    }
                }.buttonStyle(RoomControlStyle()).disabled(busy)
            }
            #if os(iOS)
            VStack(alignment: .leading, spacing: 10) {
                statusBadges
                engineButtons
            }.frame(maxWidth: .infinity, alignment: .leading).padding(12).detailSurface()
            #else
            HStack(spacing: 10) {
                statusBadges
                Spacer()
                engineButtons
            }.padding(12).detailSurface()
            #endif

            #if os(iOS)
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
                statBox("Memories", "\(counts.intValue("memories"))", "Hindsight + SQLite")
                statBox("Vault Notes", "\(counts.intValue("documents"))", ov["vault"].boolValue("external") ? "External Obsidian" : "Managed Markdown")
                statBox("Projects", "\(counts.intValue("projects"))", "Isolated banks")
                statBox("Librarian Queue", "\(counts.intValue("pendingProposals"))", "Needs review")
            }
            #else
            HStack(spacing: 10) {
                statBox("Memories", "\(counts.intValue("memories"))", "Hindsight + SQLite")
                statBox("Vault Notes", "\(counts.intValue("documents"))", ov["vault"].boolValue("external") ? "External Obsidian" : "Managed Markdown")
                statBox("Projects", "\(counts.intValue("projects"))", "Isolated banks")
                statBox("Librarian Queue", "\(counts.intValue("pendingProposals"))", "Needs review")
            }
            #endif

            VStack(alignment: .leading, spacing: 8) {
                Text("Quick remember").font(.system(size: 12, weight: .semibold, design: .monospaced))
                let quickField = TextField("A fact, preference or decision", text: $quickText)
                    .textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                let quickScopePicker = SquareSegments(label: "Scope", selection: $quickScope, options: [("global", "Global"), ("core", "Core")])
                let quickSave = Button("Save") {
                    let txt = quickText.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !txt.isEmpty else { return }
                    runAction("Saved to Second Brain") {
                        let _: Value = try await model.request("brain/memories", ["content": txt, "scope": quickScope, "epistemicType": "user_explicit", "importance": 3])
                        quickText = ""
                        await loadActiveTab()
                    }
                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || quickText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                #if os(iOS)
                VStack(alignment: .leading, spacing: 8) {
                    quickField
                    HStack(spacing: 8) {
                        quickScopePicker
                        Spacer()
                        quickSave
                    }
                }
                #else
                HStack(spacing: 8) {
                    quickField
                    quickScopePicker
                    quickSave
                }
                #endif
            }.padding(12).detailSurface()

            let proposals = ov["pendingProposals"].elements
            if !proposals.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text("LIBRARIAN REVIEW QUEUE (\(proposals.count))").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                    ForEach(proposals, id: \.brainKey) { p in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(p.string("kind").replacingOccurrences(of: "_", with: " ").uppercased())
                                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                    .padding(.horizontal, 6).padding(.vertical, 2).background(Color.primary.opacity(0.08))
                                Text(p.string("title")).font(.system(size: 13, weight: .semibold))
                                Spacer()
                            }
                            Text(p.string("summary")).font(.caption).foregroundStyle(.secondary)
                            HStack(spacing: 8) {
                                Button("Approve") {
                                    runAction("Proposal approved") {
                                        let _: Value = try await model.request("brain/librarian/proposals/\(p.string("id"))/approve", [:])
                                        await loadActiveTab()
                                    }
                                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                                Button("Dismiss") {
                                    runAction("Proposal dismissed") {
                                        let _: Value = try await model.request("brain/librarian/proposals/\(p.string("id"))/reject", [:])
                                        await loadActiveTab()
                                    }
                                }.buttonStyle(RoomControlStyle()).disabled(busy)
                            }
                        }.padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                    }
                }
            }

            let recentMemories = VStack(alignment: .leading, spacing: 6) {
                Text("RECENT MEMORIES").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                ForEach(ov["recentMemories"].elements, id: \.brainKey) { m in
                    Button { tab = "memories" } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(friendlyScope(m.string("scope"))) · \(friendlyEpistemic(m.string("epistemicType")))").font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                            Text(m.string("content")).font(.system(size: 12)).lineLimit(2)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(8).background(Color.floating).border(softEdge).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)

            let recentNotes = VStack(alignment: .leading, spacing: 6) {
                Text("RECENT VAULT NOTES").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                ForEach(ov["recentDocs"].elements, id: \.brainKey) { d in
                    Button { jumpToVault(d.string("path")) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(d.string("title")).font(.system(size: 12, weight: .semibold))
                            Text(d.string("path")).font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(8).background(Color.floating).border(softEdge).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)

            #if os(iOS)
            VStack(alignment: .leading, spacing: 14) {
                recentMemories
                recentNotes
            }
            #else
            HStack(alignment: .top, spacing: 14) {
                recentMemories
                recentNotes
            }
            #endif
        } else {
            Text("Loading Second Brain overview…").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func statBox(_ title: String, _ val: String, _ sub: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(title.uppercased()).font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
            Text(val).font(.system(size: 20, weight: .bold, design: .monospaced))
            Text(sub).font(.caption2).foregroundStyle(.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading).padding(10).detailSurface()
    }

    // MARK: - 2. Memories

    @ViewBuilder private var memoriesSection: some View {
        ActionRow {
            TextField(memMode == "reflect" ? "What should the brief cover?" : "Search memories…", text: $memQuery)
                .textFieldStyle(.plain).padding(8).background(Color.floating).border(softEdge)
                .onSubmit { runMemQuery() }
        } actions: {
            SquareSegments(label: "Mode", selection: $memMode, options: [("list", "List"), ("recall", "Recall"), ("reflect", "Reflect")], icon: { id in
                ChoiceIcon.symbol(id == "list" ? "list.bullet" : id == "recall" ? "magnifyingglass" : "sparkles")
            })
            if memMode != "list" {
                Button(memMode == "reflect" ? "Reflect" : "Recall") { runMemQuery() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
            } else {
                Button("Filter") { Task { await loadActiveTab() } }.buttonStyle(RoomControlStyle()).disabled(busy)
            }
            Button(composerOpen ? "Close" : "+ New") { composerOpen.toggle() }.buttonStyle(RoomControlStyle(primary: composerOpen))
        }

        FieldColumns(minimum: 280, spacing: 12) {
            SquareChoices(label: "Scope", selection: $memScope, options: [
                ("", "All"), ("global", "Global"), ("project", "Project"), ("agent", "Agent"), ("core", "Core"), ("conversation", "Conversation"),
            ])
            SquareChoices(label: "Trust", selection: $memEpistemic, options: [
                ("", "All"), ("user_explicit", "User stated"), ("verified_external", "Verified"), ("agent_observed", "Observed"), ("inferred", "Inferred"), ("unconfirmed", "Unconfirmed"),
            ])
        }

        if composerOpen {
            VStack(alignment: .leading, spacing: 8) {
                Text("ADD MEMORY RECORD").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                TextField("One clear fact or preference", text: $newMemText, axis: .vertical)
                    .lineLimit(2...5).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                ActionRow {
                    FlowLayout(spacing: 12, lineSpacing: 4) {
                        SquareSegments(label: "Scope", selection: $newMemScope, options: [("global", "Global"), ("core", "Core"), ("agent", "Agent")])
                        Toggle("Pin to Core", isOn: $newMemPinned).toggleStyle(TerminalToggle())
                    }
                } actions: {
                    Button("Save memory") {
                        let txt = newMemText.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !txt.isEmpty else { return }
                        runAction("Memory saved") {
                            let _: Value = try await model.request("brain/memories", [
                                "content": txt,
                                "scope": newMemScope,
                                "epistemicType": newMemEpistemic,
                                "pinnedCore": newMemPinned || newMemScope == "core",
                            ])
                            newMemText = ""
                            newMemPinned = false
                            composerOpen = false
                            await loadActiveTab()
                        }
                    }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || newMemText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }.padding(12).detailSurface()
        }

        if !reflectAnswer.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("HINDSIGHT REFLECTION").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                    Spacer()
                    Button("Clear") { reflectAnswer = "" }.buttonStyle(RoomControlStyle())
                }
                RichMessage(source: reflectAnswer, accent: MessageColor(Color.accentColor))
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10).background(Color.canvas).border(softEdge)
            }.padding(12).detailSurface()
        }

        if !recallHits.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("HYBRID RECALL HITS (\(recallHits.count))").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                    Spacer()
                    Button("Clear") { recallHits = [] }.buttonStyle(RoomControlStyle())
                }
                ForEach(recallHits, id: \.brainKey) { h in
                    VStack(alignment: .leading, spacing: 4) {
                        FlowLayout(spacing: 8) {
                            Text("\(friendlyScope(h.string("scope"))) · \(friendlyEpistemic(h.string("epistemicType")))").font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                            if let score = h.doubleValue("score") {
                                Text(String(format: "score %.2f", score)).font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                            }
                            let vp = h.string("vaultPath")
                            if !vp.isEmpty {
                                Button(vp) { jumpToVault(vp) }.buttonStyle(RoomControlStyle())
                            }
                        }
                        Text(h.string("content")).font(.system(size: 13)).textSelection(.enabled)
                    }.padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }
            }
        }

        if memories.isEmpty {
            EmptyStateCard(
                symbol: "brain",
                title: "No matching memories",
                detail: "Adjust filters or add a memory above.",
                actionTitle: composerOpen ? nil : "Add memory",
                action: { composerOpen = true },
                compact: true
            )
        } else {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(memories, id: \.brainKey) { m in
                    let mid = m.string("id")
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            HStack(spacing: 4) {
                                Image(systemName: ServiceMarks.memorySymbol(for: m.string("scope"))).font(.system(size: 9)).accessibilityHidden(true)
                                Text(friendlyScope(m.string("scope")).uppercased())
                            }.font(.system(size: 10, weight: .semibold, design: .monospaced)).padding(.horizontal, 6).padding(.vertical, 2).background(Color.primary.opacity(0.08))
                            HStack(spacing: 4) {
                                Image(systemName: ServiceMarks.memorySymbol(for: m.string("epistemicType"))).font(.system(size: 9)).accessibilityHidden(true)
                                Text(friendlyEpistemic(m.string("epistemicType")))
                            }.font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                            if m.boolValue("pinnedCore") {
                                HStack(spacing: 3) {
                                    Image(systemName: "pin").font(.system(size: 9)).accessibilityHidden(true)
                                    Text("PINNED CORE")
                                }.font(.system(size: 10, weight: .semibold, design: .monospaced)).padding(.horizontal, 6).padding(.vertical, 2).background(Color.primary.opacity(0.14))
                            }
                            Spacer()
                            Text(friendlySyncState(m.string("syncState"))).font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                        }

                        if editingMemId == mid {
                            TextField("Memory content", text: $editMemText, axis: .vertical)
                                .lineLimit(2...5).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                            ActionRow {
                                Toggle("Supersede old (keep history)", isOn: $editSupersede).toggleStyle(TerminalToggle())
                            } actions: {
                                Button("Save") {
                                    runAction("Memory updated") {
                                        let _: Value = try await model.request("brain/memories/" + mid, ["content": editMemText.trimmingCharacters(in: .whitespacesAndNewlines), "supersedeOld": editSupersede], method: "PATCH")
                                        editingMemId = nil
                                        await loadActiveTab()
                                    }
                                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                                Button("Cancel") { editingMemId = nil }.buttonStyle(RoomControlStyle())
                            }
                        } else {
                            Text(m.string("content")).font(.system(size: 13)).textSelection(.enabled)
                            let confPct = Int(((m.doubleValue("confidence") ?? 0.8) * 100).rounded())
                            let srcPath = m.string("sourceVaultPath")
                            ActionRow(minimum: 300) {
                                Text("Bank: \(m.string("bankId")) · Importance: \(m.intValue("importance"))/3 · Confidence: \(confPct)%")
                                    .font(.system(size: 10, design: .monospaced)).foregroundStyle(.secondary)
                                if !srcPath.isEmpty {
                                    Button(srcPath) { jumpToVault(srcPath) }.buttonStyle(RoomControlStyle())
                                }
                            } actions: {
                                Button("Edit") {
                                    editingMemId = mid
                                    editMemText = m.string("content")
                                    editSupersede = true
                                }.buttonStyle(RoomControlStyle())
                                Button(m.boolValue("pinnedCore") ? "Unpin" : "Pin Core") {
                                    runAction("Updated core pin") {
                                        let _: Value = try await model.request("brain/memories/" + mid, ["pinnedCore": !m.boolValue("pinnedCore")], method: "PATCH")
                                        await loadActiveTab()
                                    }
                                }.buttonStyle(RoomControlStyle()).disabled(busy)
                                Button("Delete") {
                                    confirmDeleteMemId = mid
                                }.buttonStyle(RoomControlStyle()).disabled(busy)
                            }
                        }
                    }.padding(12).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }
            }
        }
    }

    private func runMemQuery() {
        let q = memQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { recallHits = []; reflectAnswer = ""; return }
        if memMode == "recall" {
            runAction {
                var c = URLComponents()
                c.queryItems = [URLQueryItem(name: "q", value: q), URLQueryItem(name: "limit", value: "20")]
                let r: Value = try await model.request("brain/memories/search?" + (c.percentEncodedQuery ?? ""))
                let primary = r["results"].elements
                recallHits = primary.isEmpty ? r["items"].elements : primary
                reflectAnswer = ""
            }
        } else if memMode == "reflect" {
            runAction {
                let r: Value = try await model.request("brain/memories/reflect", ["query": q])
                let ans = r.string("answer")
                reflectAnswer = ans.isEmpty ? r.string("text") : ans
                recallHits = []
            }
        } else {
            Task { await loadActiveTab() }
        }
    }

    // MARK: - 3. Knowledge Vault

    @ViewBuilder private var knowledgeSection: some View {
        let notes = vault?["notes"].elements ?? []
        let folders = vault?["folders"].elements.map(\.display) ?? []
        let rawRoot = vault?.string("root") ?? ""
        let rawVaultPath = vault?.string("vaultPath") ?? ""
        let root = !rawRoot.isEmpty ? rawRoot : (!rawVaultPath.isEmpty ? rawVaultPath : "~/.kanobot/vault")
        let trimmedSearch = vaultSearch.trimmingCharacters(in: .whitespacesAndNewlines)
        let filteredNotes: [Value] = {
            if trimmedSearch.isEmpty { return notes }
            if trimmedSearch.count >= 2 && !vaultSearchHits.isEmpty {
                let byPath = Dictionary(notes.map { ($0.string("path"), $0) }, uniquingKeysWith: { first, _ in first })
                return vaultSearchHits.map { hit in byPath[hit.string("path")] ?? hit }
            }
            return notes.filter {
                $0.string("title").localizedCaseInsensitiveContains(trimmedSearch) ||
                $0.string("path").localizedCaseInsensitiveContains(trimmedSearch)
            }
        }()

        ActionRow {
            Text(root).font(.system(size: 11, design: .monospaced)).lineLimit(1).truncationMode(.middle)
        } actions: {
            Button("+ New note") { creatingNote.toggle() }.buttonStyle(RoomControlStyle(primary: creatingNote))
            Button("Reindex") {
                runAction("Reindexed Knowledge Vault") {
                    let _: Value = try await model.request("brain/vault/reindex", [:])
                    await loadActiveTab()
                }
            }.buttonStyle(RoomControlStyle()).disabled(busy)
        }.padding(10).detailSurface()

        if creatingNote {
            HStack(spacing: 8) {
                TextField("Folder/Note-Name.md", text: $newNotePath).verbatimInput().textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                Button("Create") {
                    createVaultNote(at: newNotePath)
                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
            }.padding(10).detailSurface()
        }

        let vaultSidebar = VStack(alignment: .leading, spacing: 8) {
                TextField("Search vault notes…", text: $vaultSearch).textFieldStyle(.plain).padding(7).background(Color.canvas).border(softEdge)
                SquareChoices(label: "Folder", selection: $vaultFolder, options: [("", "All folders")] + folders.map { ($0, $0) })
                LazyVStack(alignment: .leading, spacing: 8) {
                    ForEach(filteredNotes, id: \.brainKey) { n in
                        let p = n.string("path")
                        let sel = selectedVaultPath == p
                        Button { Task { await openVaultNote(p) } } label: {
                            HStack(spacing: 7) {
                                Image(systemName: ServiceMarks.fileSymbol(name: p)).font(.system(size: 12))
                                    .foregroundStyle(sel ? Color.canvas.opacity(0.85) : .secondary).frame(width: 15).accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(n.string("title").isEmpty ? p : n.string("title")).font(.system(size: 12, weight: .semibold)).lineLimit(1)
                                    Text(p).font(.system(size: 10, design: .monospaced)).foregroundStyle(sel ? Color.canvas.opacity(0.8) : .secondary).lineLimit(1)
                                }
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(7)
                                .background(sel ? Color.primary : Color.canvas)
                                .foregroundStyle(sel ? Color.canvas : Color.primary)
                                .border(softEdge)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
                if filteredNotes.isEmpty {
                    EmptyStateCard(symbol: "doc.text", title: "No notes found", compact: true, framed: false)
                }
            }

        let vaultEditor = VStack(alignment: .leading, spacing: 10) {
                if vaultNoteLoading && vaultNoteData == nil {
                    Text("Loading note…").font(.caption).foregroundStyle(.secondary).padding(20)
                } else if !vaultNoteError.isEmpty, let selPath = selectedVaultPath {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Could not open \(selPath)").font(.headline)
                        Text(vaultNoteError).font(.caption).foregroundStyle(.red)
                        FlowLayout(spacing: 8) {
                            if vaultNoteError.localizedCaseInsensitiveContains("not found") {
                                Button("Create \(selPath)") { createVaultNote(at: selPath) }
                                    .buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                            }
                            Button("Retry") { Task { await openVaultNote(selPath) } }
                                .buttonStyle(RoomControlStyle()).disabled(busy)
                        }
                    }.padding(12)
                } else if let nd = vaultNoteData, let openPath = selectedVaultPath {
                    let note = unwrapVaultNote(nd)
                    // The note on screen: another one may be selected and still loading.
                    let selPath = note.string("path").isEmpty ? openPath : note.string("path")
                    let versions = nd["versions"].elements
                    let related = nd["related"].elements
                    let tags = note["tags"].elements.map(\.display).filter { !$0.isEmpty }
                    let wordCount = note.intValue("wordCount")
                    let noteTitle = note.string("title").isEmpty ? URL(fileURLWithPath: selPath).deletingPathExtension().lastPathComponent : note.string("title")

                    ActionRow {
                        Text(noteTitle).font(.headline)
                        Text(selPath + (wordCount > 0 ? " · \(wordCount)\u{a0}word\(wordCount == 1 ? "" : "s")" : ""))
                            .font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                    } actions: {
                        SquareSegments(label: "View mode", selection: $vaultMode, options: [("preview", "Preview"), ("edit", "Edit")], icon: { ChoiceIcon.symbol($0 == "preview" ? "eye" : "pencil") })
                        Button("Versions (\(versions.count))") { showVersions.toggle() }.buttonStyle(RoomControlStyle())
                        if vaultDirty {
                            Button("Save") { saveVaultNote(selPath) }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        }
                        Button("Delete") {
                            confirmDeleteVaultPath = selPath
                        }.buttonStyle(RoomControlStyle()).disabled(busy)
                    }

                    if !tags.isEmpty {
                        FlowLayout(spacing: 4) {
                            ForEach(tags, id: \.self) { t in
                                Text("#\(t)")
                                    .font(.system(size: 10, weight: .medium, design: .monospaced))
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Color.canvas).border(softEdge)
                            }
                        }
                    }

                    if showVersions {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("VERSION HISTORY").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                            if versions.isEmpty {
                                Text("No previous versions recorded yet.").font(.caption).foregroundStyle(.secondary)
                            } else {
                                ForEach(versions, id: \.brainKey) { ver in
                                    let verSummary = ver.string("summary")
                                    let verReason = !verSummary.isEmpty ? verSummary : (ver.string("reason").isEmpty ? "Edit" : ver.string("reason"))
                                    ActionRow {
                                        Text("\(ver.string("actor")) · \(verReason)").font(.caption)
                                    } actions: {
                                        Button("Restore") {
                                            runAction("Restored version") {
                                                let _: Value = try await model.request("brain/vault/restore", ["path": selPath, "versionId": ver.string("id")])
                                                VaultDrafts.unsaved[selPath] = nil
                                                vaultDirty = false
                                                await loadActiveTab()
                                                await openVaultNote(selPath)
                                            }
                                        }.buttonStyle(RoomControlStyle()).disabled(busy)
                                    }
                                }
                            }
                        }.padding(8).background(Color.canvas).border(softEdge)
                    }

                    if vaultMode == "preview" {
                        VStack(alignment: .leading, spacing: 0) {
                            if stripFrontmatter(draftContent).isEmpty {
                                Text("This note has no body content yet. Switch to Edit to start writing.")
                                    .font(.caption).foregroundStyle(.secondary)
                            } else {
                                RichMessage(
                                    source: draftContent,
                                    accent: MessageColor(Color.accentColor),
                                    obsidian: true,
                                    attachmentBase: model.base,
                                    attachmentSession: model.fileSession,
                                    onWikilink: { target in
                                        Task { await openVaultNote(target, resolve: true) }
                                    }
                                )
                            }
                        }
                        .frame(maxWidth: .infinity, minHeight: 340, alignment: .topLeading)
                        .padding(14).background(Color.canvas).border(softEdge)
                    } else {
                        TextEditor(text: Binding(get: { draftContent }, set: { editDraft($0, of: selPath) }))
                            .font(.system(size: 12, design: .monospaced))
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 380).padding(6).background(Color.canvas).border(softEdge)
                        HStack(spacing: 8) {
                            Button("Save changes") { saveVaultNote(selPath) }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || !vaultDirty)
                            if vaultDirty {
                                Button("Discard") {
                                    VaultDrafts.unsaved[selPath] = nil
                                    draftContent = note.string("content")
                                    vaultDirty = false
                                }.buttonStyle(RoomControlStyle())
                            }
                        }
                    }

                    let wikilinks = note["wikilinks"].elements.map(\.display)
                    let backlinks = note["backlinks"].elements.map(\.display)
                    if !wikilinks.isEmpty || !backlinks.isEmpty || !related.isEmpty {
                        FieldColumns(minimum: 220, spacing: 12) {
                            if !wikilinks.isEmpty {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("OUTGOING [[WIKILINKS]]").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                                    FlowLayout(spacing: 4) {
                                        ForEach(wikilinks, id: \.self) { wl in
                                            Button("[[\(wl)]]") {
                                                Task { await openVaultNote(wl, resolve: true) }
                                            }.buttonStyle(RoomControlStyle())
                                        }
                                    }
                                }
                            }
                            if !backlinks.isEmpty {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("BACKLINKS").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                                    FlowLayout(spacing: 4) {
                                        ForEach(backlinks, id: \.self) { bl in
                                            Button(bl) { Task { await openVaultNote(bl) } }.buttonStyle(RoomControlStyle())
                                        }
                                    }
                                }
                            }
                            if !related.isEmpty {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("RELATED NOTES").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                                    FlowLayout(spacing: 4) {
                                        ForEach(related, id: \.brainKey) { r in
                                            Button(r.string("title").isEmpty ? r.string("path") : r.string("title")) {
                                                Task { await openVaultNote(r.string("path")) }
                                            }.buttonStyle(RoomControlStyle())
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Text("Select a Markdown note or create a new one.").font(.caption).foregroundStyle(.secondary).padding(20)
                }
            }.frame(maxWidth: .infinity, alignment: .leading).padding(12).detailSurface()

        #if os(iOS)
        VStack(alignment: .leading, spacing: 12) {
            vaultSidebar.frame(maxWidth: .infinity, alignment: .leading).padding(10).detailSurface()
            vaultEditor
        }
        #else
        HStack(alignment: .top, spacing: 14) {
            vaultSidebar.frame(width: 240).padding(10).detailSurface()
            vaultEditor
        }
        #endif
    }

    // MARK: - 4. Projects

    @ViewBuilder private var projectsSection: some View {
        ActionRow {
            Text("Projects share an isolated Hindsight bank and Knowledge Vault folder across authorized agents.")
                .font(.caption).foregroundStyle(.secondary)
        } actions: {
            Button(creatingProject ? "Close" : "+ New project") { creatingProject.toggle() }.buttonStyle(RoomControlStyle(primary: creatingProject))
        }

        if creatingProject {
            ActionRow {
                FieldColumns(spacing: 8) {
                    TextField("Project name", text: $newProjName).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                    TextField("Summary (optional)", text: $newProjSummary).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                }
            } actions: {
                Button("Create") {
                    let n = newProjName.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !n.isEmpty else { return }
                    runAction("Project created") {
                        let created: Value = try await model.request("brain/projects", ["name": n, "summary": newProjSummary])
                        newProjName = ""; newProjSummary = ""; creatingProject = false
                        selectedProjectId = created.string("id")
                        await loadActiveTab()
                    }
                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || newProjName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }.padding(10).detailSurface()
        }

        if projects.isEmpty {
            EmptyStateCard(
                symbol: "folder",
                title: "No projects yet",
                detail: "Create one above to scope memories and vault docs across agents.",
                actionTitle: creatingProject ? nil : "New project",
                action: { creatingProject = true },
                compact: true
            )
        } else {
            let projectList = VStack(alignment: .leading, spacing: 6) {
                    ForEach(projects, id: \.brainKey) { p in
                        let pid = p.string("id")
                        let sel = selectedProjectId == pid
                        Button {
                            selectedProjectId = pid
                            Task { await loadActiveTab() }
                        } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.string("name")).font(.system(size: 13, weight: .semibold))
                                Text("\(p["counts"].intValue("memories")) mem · \(p["counts"].intValue("documents")) docs")
                                    .font(.system(size: 10, design: .monospaced)).foregroundStyle(sel ? Color.canvas.opacity(0.8) : .secondary)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(8)
                                .background(sel ? Color.primary : Color.canvas)
                                .foregroundStyle(sel ? Color.canvas : Color.primary)
                                .border(softEdge)
                        }.buttonStyle(.plain)
                    }
                }
            let projectBody = Group {
                if let d = projectDetail {
                    let proj = d["project"]
                    let pid = proj.string("id")
                    VStack(alignment: .leading, spacing: 12) {
                        ActionRow {
                            Text(proj.string("name")).font(.headline)
                            Text("bank: kano-project-\(pid) · vault: \(proj.string("vaultFolder"))").font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary)
                        } actions: {
                            Button("Open Overview.md") { jumpToVault(proj.string("vaultFolder") + "/Overview.md") }.buttonStyle(RoomControlStyle())
                        }

                        VStack(alignment: .leading, spacing: 6) {
                            Text("AGENT ACCESS MATRIX").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                            ForEach(d["agents"].elements, id: \.brainKey) { a in
                                let aid = a.string("id")
                                let access = a.string("access")
                                ActionRow {
                                    Text(a.string("name")).font(.system(size: 12, weight: .medium))
                                } actions: {
                                    SquareSegments(label: "Access", selection: Binding(
                                        get: { access },
                                        set: { nextRole in
                                            runAction("Updated access") {
                                                let _: Value = try await model.request("brain/projects/\(pid)/access", ["agentId": aid, "role": nextRole], method: "PUT")
                                                await loadActiveTab()
                                            }
                                        }
                                    ), options: [("none", "None"), ("read", "Read"), ("write", "Read & write")])
                                }
                            }
                        }.padding(10).background(Color.canvas).border(softEdge)

                        VStack(alignment: .leading, spacing: 6) {
                            Text("PROJECT MEMORIES (\(d["memories"].elements.count))").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                            HStack(spacing: 8) {
                                TextField("Requirement or decision", text: $newProjMem).textFieldStyle(.plain).padding(7).background(Color.canvas).border(softEdge)
                                Button("Add") {
                                    let t = newProjMem.trimmingCharacters(in: .whitespacesAndNewlines)
                                    guard !t.isEmpty else { return }
                                    runAction("Added project memory") {
                                        let _: Value = try await model.request("brain/memories", ["content": t, "scope": "project", "projectId": pid, "epistemicType": "user_explicit", "importance": 3])
                                        newProjMem = ""
                                        await loadActiveTab()
                                    }
                                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || newProjMem.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                            ForEach(d["memories"].elements, id: \.brainKey) { m in
                                Text(m.string("content")).font(.system(size: 12)).padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color.canvas).border(softEdge)
                            }
                        }

                        let projDocs = d["documents"].elements
                        if !projDocs.isEmpty {
                            VStack(alignment: .leading, spacing: 6) {
                                Text("PROJECT VAULT NOTES (\(projDocs.count))").font(.system(size: 10, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                                FlowLayout(spacing: 4) {
                                    ForEach(projDocs, id: \.brainKey) { doc in
                                        let dp = doc.string("path")
                                        Button(doc.string("title").isEmpty ? dp : doc.string("title")) {
                                            jumpToVault(dp)
                                        }.buttonStyle(RoomControlStyle())
                                    }
                                }
                            }
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(12).detailSurface()
                }
            }
            #if os(iOS)
            VStack(alignment: .leading, spacing: 12) {
                projectList.frame(maxWidth: .infinity, alignment: .leading).padding(10).detailSurface()
                projectBody
            }
            #else
            HStack(alignment: .top, spacing: 14) {
                projectList.frame(width: 230).padding(10).detailSurface()
                projectBody
            }
            #endif
        }
    }

    // MARK: - 5. Connections

    @ViewBuilder private var connectionsSection: some View {
        let allNodes = connections?["nodes"].elements ?? []
        let allEdges = connections?["edges"].elements ?? []
        let visibleNodes = allNodes.filter { !hiddenTypes.contains($0.string("type")) }
        let visibleIds = Set(visibleNodes.map { $0.string("id") })
        let visibleEdges = allEdges.filter { visibleIds.contains($0.string("from")) && visibleIds.contains($0.string("to")) }
        let selected = visibleNodes.first { $0.string("id") == selectedNodeId }

        FlowLayout(spacing: 8) {
            ForEach(allGraphTypes.filter { t in allNodes.contains { $0.string("type") == t } }, id: \.self) { t in
                let on = !hiddenTypes.contains(t)
                Button {
                    if on { hiddenTypes.insert(t) } else { hiddenTypes.remove(t) }
                } label: {
                    HStack(spacing: 5) {
                        Rectangle().fill(brainColorFor(t)).frame(width: 7, height: 7)
                        Text(t).font(.system(size: 11, design: .monospaced))
                    }.opacity(on ? 1 : 0.4)
                }.buttonStyle(.plain)
            }
        }

        let graphCanvas = BrainGraphCanvas(nodes: visibleNodes, edges: visibleEdges, loadError: loadError, softEdge: softEdge, selectedNodeId: $selectedNodeId)
            .frame(maxWidth: .infinity)
        let nodeInspector = Group {
            if let node = selected {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(node.string("label")).font(.headline)
                        Spacer()
                        Button("Close") { selectedNodeId = nil }.buttonStyle(RoomControlStyle())
                    }
                    Text(node.string("subtitle")).font(.caption).foregroundStyle(.secondary)
                    Text(node.string("detail")).font(.system(size: 12)).textSelection(.enabled)
                    if !node.string("path").isEmpty {
                        Button("Open in Knowledge Vault") { jumpToVault(node.string("path")) }.buttonStyle(RoomControlStyle(primary: true))
                    }
                }
            }
        }
        #if os(iOS)
        VStack(alignment: .leading, spacing: 12) {
            graphCanvas
            if selected != nil {
                nodeInspector.frame(maxWidth: .infinity, alignment: .leading).padding(12).detailSurface()
            }
        }
        #else
        HStack(alignment: .top, spacing: 14) {
            graphCanvas
            if selected != nil {
                nodeInspector.frame(width: 280).padding(12).detailSurface()
            }
        }
        #endif
    }

    // MARK: - 6. Activity

    @ViewBuilder private var activitySection: some View {
        SquareChoices(label: "Filter events", selection: $activityKind, options: [
            ("", "All"), ("retain", "Retain"), ("recall", "Recall"), ("update", "Update"), ("delete", "Delete"), ("vault", "Vault"), ("librarian", "Librarian"), ("flag", "Flagged"),
        ])

        if activityEvents.isEmpty {
            EmptyStateCard(symbol: "clock.arrow.circlepath", title: "No memory activity recorded yet", compact: true)
        } else {
            LazyVStack(alignment: .leading, spacing: 14) {
                ForEach(activityEvents, id: \.brainKey) { ev in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 6) {
                            HStack(spacing: 4) {
                                Image(systemName: ServiceMarks.memorySymbol(for: ev.string("kind"))).font(.system(size: 9)).accessibilityHidden(true)
                                Text(ev.string("kind").uppercased())
                            }.font(.system(size: 10, weight: .semibold, design: .monospaced)).padding(.horizontal, 6).padding(.vertical, 2).background(Color.primary.opacity(0.08))
                            Text(ev.string("actor")).font(.system(size: 12, weight: .semibold))
                            if !ev.string("scope").isEmpty {
                                Text("scope: \(ev.string("scope"))").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        Text(ev.string("summary")).font(.system(size: 12))
                    }.padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }
            }
        }
    }

    // MARK: - 7. Settings & MCP

    @ViewBuilder private var settingsSection: some View {
        if let bs = brainSettings {
            let health = bs["health"]
            let qPending = health["queuePending"].isNullValue ? health.intValue("queueDepth") : health.intValue("queuePending")
            VStack(alignment: .leading, spacing: 10) {
                ActionRow {
                    Text("HINDSIGHT MEMORY ENGINE").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                } actions: {
                    Button("Flush queue (\(qPending))") {
                        runAction {
                            let res: Value = try await model.request("brain/hindsight/flush", [:])
                            let n = res["processed"].isNullValue ? res.intValue("flushed") : res.intValue("processed")
                            notice = "Flushed \(n) queued items"
                            await loadActiveTab()
                        }
                    }.buttonStyle(RoomControlStyle()).disabled(busy)
                    Button("Run migration") {
                        runAction("Legacy migration complete") {
                            let _: Value = try await model.request("brain/migrate", ["force": true])
                            await loadActiveTab()
                        }
                    }.buttonStyle(RoomControlStyle()).disabled(busy)
                }

                SquareChoices(label: "Engine mode", selection: $setMode, options: [
                    ("local", "Local managed"), ("remote", "Self-hosted remote"), ("cloud", "Hindsight Cloud"), ("disabled", "SQLite fallback only"),
                ])

                SquareChoices(label: "Extraction LLM provider", selection: $setProvider, options: [
                    ("none", "None"), ("openai-codex", "OpenAI Codex"), ("openai", "OpenAI"), ("anthropic", "Anthropic"), ("gemini", "Gemini"), ("openrouter", "OpenRouter"), ("ollama", "Ollama"),
                ], icon: ChoiceIcon.provider)

                FieldColumns(minimum: 260, spacing: 8) {
                    TextField("Extraction model (optional)", text: $setModel).verbatimInput().textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                    SecureField("LLM API key (stored in Keychain)", text: $setLlmKey).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                }

                if setMode == "remote" || setMode == "cloud" {
                    TextField("Remote Hindsight URL", text: $setRemoteUrl).verbatimInput(code: true).textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                }

                VStack(alignment: .leading, spacing: 4) {
                    TextField("Obsidian vault folder (optional)", text: $setVaultPath).verbatimInput().textFieldStyle(.plain).padding(8).background(Color.canvas).border(softEdge)
                    Text("Leave this blank to use ~/.kanobot/vault.").font(.caption).foregroundStyle(.secondary)
                }

                FlowLayout(spacing: 16, lineSpacing: 4) {
                    Toggle("Auto pre-turn recall", isOn: $setAutoRecall).toggleStyle(TerminalToggle())
                    Toggle("Auto post-turn retain", isOn: $setAutoRetain).toggleStyle(TerminalToggle())
                    Toggle("Event-driven Librarian", isOn: $setEventLibrarian).toggleStyle(TerminalToggle())
                }

                Button("Save settings") {
                    runAction("Second Brain settings saved") {
                        var payload: [String: Any] = [
                            "mode": setMode,
                            "llmProvider": setProvider,
                            "llmModel": setModel,
                            "remoteUrl": setRemoteUrl,
                            "vaultPath": setVaultPath,
                            "autoRecall": setAutoRecall,
                            "autoRetain": setAutoRetain,
                            "librarianEventDriven": setEventLibrarian,
                        ]
                        if !setLlmKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                            payload["llmApiKey"] = setLlmKey.trimmingCharacters(in: .whitespacesAndNewlines)
                        }
                        let _: Value = try await model.request("brain/settings", payload, method: "PATCH")
                        setLlmKey = ""
                        await loadActiveTab()
                    }
                }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
            }.padding(12).detailSurface()

            VStack(alignment: .leading, spacing: 8) {
                Text("PER-AGENT MEMORY POLICIES").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                ForEach(bs["agents"].elements, id: \.brainKey) { a in
                    let aid = a.string("id")
                    let pol = a["policy"]
                    VStack(alignment: .leading, spacing: 6) {
                        Text("\(a.string("name")) · bank: kano-agent-\(aid)").font(.system(size: 12, weight: .semibold, design: .monospaced))
                        FlowLayout(spacing: 16, lineSpacing: 4) {
                            policyToggle("Read Global", aid, "readGlobal", pol.boolValue("readGlobal"))
                            policyToggle("Write Global", aid, "writeGlobal", pol.boolValue("writeGlobal"))
                            policyToggle("Read Own", aid, "readAgent", pol.boolValue("readAgent"))
                            policyToggle("Write Own", aid, "writeAgent", pol.boolValue("writeAgent"))
                            policyToggle("Vault Read", aid, "vaultRead", pol.boolValue("vaultRead"))
                            policyToggle("Vault Write", aid, "vaultWrite", pol.boolValue("vaultWrite"))
                            policyToggle("Auto Recall", aid, "autoRecall", pol.boolValue("autoRecall"))
                            policyToggle("Auto Retain", aid, "autoRetain", pol.boolValue("autoRetain"))
                        }
                    }.padding(10).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }
            }

            if let m = mcp {
                VStack(alignment: .leading, spacing: 8) {
                    Text("REMOTE MCP ACCESS").font(.system(size: 11, weight: .semibold, design: .monospaced)).foregroundStyle(.secondary)
                    ActionRow {
                        Text(m.string("endpoint")).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                    } actions: {
                        Button("Copy URL") {
                            copyChatText(m.string("endpoint"))
                            notice = "Copied MCP endpoint"
                        }.buttonStyle(RoomControlStyle())
                    }
                    if !freshSecret.isEmpty {
                        ActionRow {
                            Text("New token (shown once): \(freshSecret)").font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                        } actions: {
                            Button("Copy") {
                                copyChatText(freshSecret)
                                notice = "Copied MCP token"
                            }.buttonStyle(RoomControlStyle())
                        }.padding(8).background(Color.canvas).border(softEdge)
                    }
                    ActionRow {
                        TextField("Token name, e.g. Claude Code", text: $tokenName).textFieldStyle(.plain).padding(7).background(Color.canvas).border(softEdge)
                    } actions: {
                        SquareSegments(label: "Scope", selection: $tokenScope, options: [("read_write", "Read & write"), ("read", "Read only")])
                        Button("Create token") {
                            let n = tokenName.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !n.isEmpty else { return }
                            runAction("MCP token created") {
                                let res: Value = try await model.request("brain/mcp/tokens", ["name": n, "scope": tokenScope])
                                freshSecret = res.string("secret")
                                tokenName = ""
                                await loadActiveTab()
                            }
                        }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy || tokenName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                    ForEach(m["tokens"].elements, id: \.brainKey) { t in
                        ActionRow {
                            Text("\(t.string("name")) · \(t.string("tokenPrefix"))… · \(friendlyScope(t.string("scope")))").font(.system(size: 12, design: .monospaced))
                        } actions: {
                            if t["revokedAt"].isNullValue {
                                Button("Revoke") {
                                    confirmRevokeTokenId = t.string("id")
                                }.buttonStyle(RoomControlStyle()).disabled(busy)
                            } else {
                                Text("REVOKED").font(.caption2).foregroundStyle(.red)
                            }
                        }.padding(8).background(Color.canvas).border(softEdge)
                    }
                }.padding(12).detailSurface()
            }
        } else {
            Text("Loading Second Brain settings…").font(.caption).foregroundStyle(.secondary)
        }
    }

    private func policyToggle(_ title: String, _ agentId: String, _ key: String, _ value: Bool) -> some View {
        Toggle(title, isOn: Binding(
            get: { value },
            set: { next in
                runAction {
                    let _: Value = try await model.request("brain/policies/agent/\(agentId)", [key: next], method: "PUT")
                    await loadActiveTab()
                }
            }
        )).toggleStyle(TerminalToggle())
    }
}
