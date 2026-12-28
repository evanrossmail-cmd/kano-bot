import SwiftUI

struct McpToolInfoDTO: Decodable, Identifiable {
    let name: String
    let description: String
    let taskSupport: String?
    var id: String { name }
}

struct McpSkillDTO: Decodable, Identifiable {
    struct File: Decodable { let uri: String; let name: String }
    let name: String
    let description: String
    let uri: String
    let files: [File]
    var id: String { uri }
}

struct McpPromptDTO: Decodable, Identifiable {
    struct Argument: Decodable { let name: String }
    let name: String
    let description: String
    let arguments: [Argument]
    var id: String { name }
}

struct McpServerDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let transport: String
    let command: String
    let args: [String]
    let url: String
    let headers: [String: String]
    let env: [String: String]
    let enabled: Bool
    let agentIds: [String]
    let cachedTools: [McpToolInfoDTO]
    let cachedSkills: [McpSkillDTO]?
    let cachedPrompts: [McpPromptDTO]?
    let skillsEnabled: Bool?
    let lastStatus: String
    let lastError: String?
}

struct McpPresetDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let description: String
    let transport: String
    let command: String?
    let args: [String]?
    let url: String?
    let env: [String: String]?
    let headers: [String: String]?
}

private struct McpHubSnapshotDTO: Decodable {
    let servers: [McpServerDTO]
    let presets: [McpPresetDTO]
}

struct McpHubView: View {
    @ChatModel private var model: ChatStore

    @State private var servers: [McpServerDTO] = []
    @State private var presets: [McpPresetDTO] = []
    @State private var loaded = false
    @State private var busy = false
    @State private var syncingId: String?
    @State private var statusNote = ""
    @State private var addingOpen = false

    @State private var name = ""
    @State private var transport = "stdio"
    @State private var command = ""
    @State private var argsText = ""
    @State private var url = ""
    @State private var envText = ""
    @State private var headersText = ""

    private func load() async {
        do {
            let snap: McpHubSnapshotDTO = try await model.request("mcp-hub/servers")
            if !Task.isCancelled {
                servers = snap.servers
                presets = snap.presets
                loaded = true
            }
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private func applyPreset(_ preset: McpPresetDTO) {
        name = preset.name
        transport = preset.transport
        command = preset.command ?? ""
        argsText = (preset.args ?? []).map(Self.quoted).joined(separator: " ")
        url = preset.url ?? ""
        envText = (preset.env ?? [:]).map { "\($0.key)=\($0.value)" }.sorted().joined(separator: "\n")
        headersText = (preset.headers ?? [:]).map { "\($0.key): \($0.value)" }.sorted().joined(separator: "\n")
        addingOpen = true
        statusNote = "Loaded \(preset.name) preset — review any vault:<secret> placeholders before adding."
    }

    /// Splits as a shell would, so a quoted path keeps its spaces: `-y "/Users/me/My Files"`.
    static func splitArguments(_ raw: String) -> [String] {
        var out: [String] = [], current = "", quote: Character?, started = false
        for character in raw.replacingOccurrences(of: "“", with: "\"").replacingOccurrences(of: "”", with: "\"") {
            if let open = quote {
                if character == open { quote = nil } else { current.append(character) }
            } else if character == "\"" || character == "'" {
                quote = character; started = true
            } else if character.isWhitespace {
                if started { out.append(current); current = ""; started = false }
            } else { current.append(character); started = true }
        }
        if started { out.append(current) }
        return out
    }
    private static func quoted(_ argument: String) -> String {
        argument.isEmpty || argument.contains(where: \.isWhitespace) ? "\"" + argument + "\"" : argument
    }

    private func parseKeyValues(_ raw: String, separator: Character) -> [String: String] {
        var out: [String: String] = [:]
        for line in raw.split(whereSeparator: \.isNewline) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            guard !trimmed.isEmpty, let idx = trimmed.firstIndex(of: separator) else { continue }
            let k = trimmed[..<idx].trimmingCharacters(in: .whitespaces)
            let v = trimmed[trimmed.index(after: idx)...].trimmingCharacters(in: .whitespaces)
            if !k.isEmpty { out[String(k)] = String(v) }
        }
        return out
    }

    private func addServer() {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return }
        busy = true
        statusNote = ""
        Task {
            defer { busy = false }
            do {
                let args = Self.splitArguments(argsText)
                let body: [String: Any] = [
                    "name": trimmedName,
                    "transport": transport,
                    "command": command.trimmingCharacters(in: .whitespacesAndNewlines),
                    "args": args,
                    "url": url.trimmingCharacters(in: .whitespacesAndNewlines),
                    "env": parseKeyValues(envText, separator: "="),
                    "headers": parseKeyValues(headersText, separator: ":"),
                    "enabled": true,
                    "agentIds": [String]()
                ]
                let _: Receipt = try await model.request("mcp-hub/servers", body)
                name = ""; command = ""; argsText = ""; url = ""; envText = ""; headersText = ""
                addingOpen = false
                statusNote = "Server added. Click Sync tools to verify connectivity."
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func syncServer(_ id: String) {
        syncingId = id
        statusNote = ""
        Task {
            defer { syncingId = nil }
            do {
                let _: Receipt = try await model.request("mcp-hub/servers/\(id)/sync", [:])
                statusNote = "Synced tools."
                await load()
            } catch {
                model.report(error)
                await load()
            }
        }
    }

    private func toggleEnabled(_ server: McpServerDTO, _ enabled: Bool) {
        Task {
            do {
                let _: Receipt = try await model.request("mcp-hub/servers/\(server.id)", ["enabled": enabled], method: "PATCH")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    /// An empty list means every agent, so the last one ticked cannot simply be unticked.
    private func updateGrants(_ server: McpServerDTO, _ next: [String]) {
        Task {
            do {
                let _: Receipt = try await model.request("mcp-hub/servers/\(server.id)", ["agentIds": next], method: "PATCH")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    private func deleteServer(_ id: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("mcp-hub/servers/\(id)", nil, method: "DELETE")
                await load()
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 8) {
                    ActionRow {
                        HStack(spacing: 7) {
                            ServiceMark(id: "mcp", size: 16)
                            Text("# Client-Side MCP Hub").font(.systemLabel).accessibilityLabel("Client-Side MCP Hub")
                        }.foregroundStyle(.secondary)
                        Text("Connect external stdio or HTTP MCP servers. Use vault:<secret-name> in env or headers for server-side secret injection.")
                            .font(.caption).foregroundStyle(.secondary)
                    } actions: {
                        Button(addingOpen ? "Close form" : "Add server") { addingOpen.toggle() }
                            .buttonStyle(RoomControlStyle(primary: !addingOpen))
                    }

                    if !presets.isEmpty {
                        Text("Quick presets").font(.caption).foregroundStyle(.secondary)
                        FlowLayout(spacing: 6) {
                            ForEach(presets) { preset in
                                Button { applyPreset(preset) } label: {
                                    HStack(spacing: 6) {
                                        ServiceMark(id: preset.id, kind: .server, size: 16)
                                        Text(preset.name)
                                    }
                                }
                                .buttonStyle(RoomControlStyle())
                                .accessibilityLabel("Add " + preset.name)
                                .help(preset.description)
                            }
                        }
                    }

                    if !statusNote.isEmpty {
                        Text(statusNote).font(.caption).foregroundStyle(.secondary)
                    }
                }
                .padding(14)
                .detailSurface()

                if addingOpen {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("# New MCP Server").font(.systemLabel).foregroundStyle(.secondary)
                        TextField("Server name (e.g. GitHub)", text: $name)
                        SquareSegments(label: "Transport", selection: $transport, options: [
                            ("stdio", "Stdio command"),
                            ("http", "Streamable HTTP")
                        ])
                        if transport == "stdio" {
                            TextField("Command (e.g. npx)", text: $command).verbatimInput(code: true)
                            TextField("Arguments (quote any with spaces)", text: $argsText).verbatimInput(code: true)
                            Text("Environment (KEY=value or KEY=vault:secret_name per line)").font(.caption).foregroundStyle(.secondary)
                            TextField("GITHUB_PERSONAL_ACCESS_TOKEN=vault:github_token", text: $envText, axis: .vertical).lineLimit(2...5).verbatimInput(code: true)
                        } else {
                            TextField("Endpoint URL (https://...)", text: $url).verbatimInput()
                            Text("HTTP Headers (Header: value or Authorization: Bearer vault:token per line)").font(.caption).foregroundStyle(.secondary)
                            TextField("Authorization: Bearer vault:api_token", text: $headersText, axis: .vertical).lineLimit(2...5).verbatimInput(code: true)
                        }
                        HStack {
                            Spacer()
                            Button("Cancel") { addingOpen = false }
                            Button(busy ? "Adding…" : "Add MCP server") { addServer() }
                                .buttonStyle(RoomControlStyle(primary: true))
                                .disabled(busy || name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || (transport == "stdio" ? command.isEmpty : url.isEmpty))
                        }
                    }
                    .padding(14)
                    .detailSurface()
                }

                if !loaded {
                    ProgressView()
                } else if servers.isEmpty {
                    EmptyStateCard(
                        symbol: "server.rack",
                        title: "No MCP servers configured yet",
                        detail: "Pick a quick preset above or add a custom stdio or HTTP server.",
                        compact: true
                    )
                } else {
                    ForEach(servers) { server in
                        VStack(alignment: .leading, spacing: 8) {
                            FlowLayout(spacing: 8) {
                                HStack(spacing: 8) {
                                    ServiceMark(id: server.name, kind: .server)
                                    Text(server.name).font(.headline)
                                }
                                Text(server.transport.uppercased())
                                    .font(.system(size: 10.5, design: .monospaced))
                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                    .background(Color.canvas).border(Color.primary.opacity(0.22))
                                Text("\(server.cachedTools.count) tool\(server.cachedTools.count == 1 ? "" : "s")")
                                    .font(.caption.monospaced()).foregroundStyle(.secondary)
                                Text(server.lastStatus.uppercased())
                                    .font(.caption.monospaced())
                                    .foregroundStyle(server.lastStatus == "error" ? Color.red : Color.secondary)
                            }

                            Text(server.transport == "stdio" ? ([server.command] + server.args).joined(separator: " ") : server.url)
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)

                            if let err = server.lastError, !err.isEmpty {
                                Text(err).font(.caption).foregroundStyle(.red)
                            }

                            ActionRow {
                                Toggle("Enabled", isOn: Binding(
                                    get: { server.enabled },
                                    set: { toggleEnabled(server, $0) }
                                ))
                            } actions: {
                                Button(syncingId == server.id ? "Syncing…" : "Sync tools") { syncServer(server.id) }
                                    .disabled(syncingId == server.id)
                                Button("Remove", role: .destructive) { deleteServer(server.id) }
                                    .disabled(busy)
                            }

                            DisclosureGroup("Tools & agent access") {
                                VStack(alignment: .leading, spacing: 8) {
                                    let agents = model.workspace?.agents ?? []
                                    if !agents.isEmpty {
                                        Text("Allowed agents").font(.caption).foregroundStyle(.secondary)
                                        FlowLayout(spacing: 16, lineSpacing: 4) {
                                            Toggle("All agents", isOn: Binding(
                                                get: { server.agentIds.isEmpty },
                                                set: { updateGrants(server, $0 ? [] : agents.map(\.id)) }
                                            ))
                                            if !server.agentIds.isEmpty {
                                                ForEach(agents) { agent in
                                                    Toggle(agent.name, isOn: Binding(
                                                        get: { server.agentIds.contains(agent.id) },
                                                        set: { updateGrants(server, $0 ? server.agentIds + [agent.id] : server.agentIds.filter { $0 != agent.id }) }
                                                    )).disabled(server.agentIds == [agent.id])
                                                }
                                            }
                                        }
                                        if server.agentIds.count == 1 {
                                            Text("Turn the server off to block every agent.").font(.caption).foregroundStyle(.secondary)
                                        }
                                    }
                                    if server.cachedTools.isEmpty {
                                        Text("No tools discovered yet. Click Sync tools to query this server.")
                                            .font(.caption).foregroundStyle(.secondary)
                                    } else {
                                        Divider()
                                        Text("Discovered tools").font(.caption).foregroundStyle(.secondary)
                                        ForEach(server.cachedTools) { tool in
                                            VStack(alignment: .leading, spacing: 2) {
                                                HStack(spacing: 6) {
                                                    Text(tool.name).font(.system(size: 12, weight: .semibold, design: .monospaced))
                                                    if tool.taskSupport != nil { CardBadge(text: "Background", color: .secondary).help("Runs as a background task: the chat stays free and the result comes back when it ends") }
                                                }
                                                if !tool.description.isEmpty {
                                                    Text(tool.description).font(.caption).foregroundStyle(.secondary)
                                                }
                                            }
                                        }
                                    }
                                }.frame(maxWidth: .infinity, alignment: .leading).padding(.top, 6)
                            }
                            if !(server.cachedSkills ?? []).isEmpty || !(server.cachedPrompts ?? []).isEmpty {
                                McpSkillsSection(server: server)
                            }
                        }
                        .padding(14)
                        .detailSurface()
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(2)
            .padding(.bottom, 28)
        }
        .task { await load() }
        .onChange(of: model.mcpTick) { _, _ in Task { await load() } }
    }
}


/// Skills (SKILL.md workflows) and prompts a server ships. Third-party instructions, so off until the owner allows them.
private struct McpSkillsSection: View {
    let server: McpServerDTO
    @ChatModel private var model: ChatStore
    @State private var arming = false
    @State private var busy = false
    @State private var preview: (name: String, text: String)?
    @State private var note = ""

    var body: some View {
        let skills = server.cachedSkills ?? [], prompts = server.cachedPrompts ?? []
        let allowed = server.skillsEnabled == true
        VStack(alignment: .leading, spacing: 8) {
            ActionRow {
                Text("Skills & prompts (\(skills.count + prompts.count))").font(.system(size: 13, weight: .semibold))
                CardBadge(text: allowed ? "Agents can use them" : "Not allowed", color: allowed ? Color(hex24: 0x3D9970) : .secondary)
            } actions: {
                if allowed { Button("Stop using") { set(false) }.buttonStyle(RoomControlStyle()).disabled(busy) }
                else if arming {
                    Button("Allow") { set(true) }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                    Button("Cancel") { arming = false }.buttonStyle(RoomControlStyle())
                } else { Button("Allow…") { arming = true }.buttonStyle(RoomControlStyle()) }
            }
            if arming && !allowed {
                Text("These are instructions written by \(server.name)’s publisher. Agents with access to this server will see their names and load one when a request matches. They never grant permissions. Preview them first if you are unsure.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            ForEach(skills) { skill in
                ActionRow(minimum: 180) {
                    Text(skill.name).font(.system(size: 12, weight: .semibold, design: .monospaced))
                    Text(skill.description + (skill.files.isEmpty ? "" : " · \(skill.files.count) file\(skill.files.count == 1 ? "" : "s")")).font(.caption).foregroundStyle(.secondary)
                } actions: {
                    Button("Preview") { show(skill) }.buttonStyle(.plain).foregroundStyle(.secondary).disabled(busy)
                }
            }
            ForEach(prompts) { prompt in
                VStack(alignment: .leading, spacing: 4) {
                    FlowLayout(spacing: 6) {
                        Text(prompt.name).font(.system(size: 12, weight: .semibold, design: .monospaced))
                        CardBadge(text: "Prompt", color: .secondary)
                    }
                    Text(prompt.description + (prompt.arguments.isEmpty ? "" : " (" + prompt.arguments.map(\.name).joined(separator: ", ") + ")")).font(.caption).foregroundStyle(.secondary)
                }
            }
            if let preview {
                HStack { Text(preview.name).font(.system(size: 12, weight: .semibold)); Spacer(); Button("Close") { self.preview = nil }.buttonStyle(.plain).foregroundStyle(.secondary) }
                ScrollView { Text(preview.text.isEmpty ? "(empty)" : preview.text).font(.caption.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                    .frame(maxHeight: 260).padding(8).background(Color.primary.opacity(0.04)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
            }
            if !note.isEmpty { Text(note).font(.caption).foregroundStyle(.red) }
        }
        .padding(10).background(Color.primary.opacity(0.03)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.12)) }
    }

    private func set(_ enabled: Bool) {
        busy = true; note = ""
        Task {
            defer { busy = false; arming = false }
            do { let _: Receipt = try await model.request("mcp-hub/servers/\(server.id)/skills", ["enabled": enabled, "confirm": true]); model.mcpTick += 1 }
            catch { note = error.localizedDescription }
        }
    }

    private func show(_ skill: McpSkillDTO) {
        busy = true; note = ""
        Task {
            defer { busy = false }
            do {
                let uri = skill.uri.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? skill.uri
                let r: Value = try await model.request("mcp-hub/servers/\(server.id)/skills/read?uri=" + uri)
                preview = (skill.name, r.string("text"))
            } catch { note = error.localizedDescription }
        }
    }
}
