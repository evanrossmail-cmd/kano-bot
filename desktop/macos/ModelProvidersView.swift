import SwiftUI

// MARK: - Model Providers (Settings -> Models & AI -> Model Providers)

struct ModelProviderOAuthFlowDTO: Decodable, Equatable {
    let id: String
    let slug: String
    let status: String
    let verificationUrl: String?
    let userCode: String?
    let requiresCodeInput: Bool?
    let message: String?
}

struct ModelProviderAgentRefDTO: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let model: String
}

struct ModelProviderEntryDTO: Decodable, Identifiable {
    var id: String { slug }
    let slug: String
    let name: String
    let authenticated: Bool
    let authType: String
    let access: String
    let keyEnv: String?
    let keyStored: Bool
    let keyScopes: [String]
    let modelsCount: Int
    let models: [String]
    let setupHint: String?
    let docsUrl: String?
    let oauthSupported: Bool
    let agentsUsing: [ModelProviderAgentRefDTO]
    let oauthFlow: ModelProviderOAuthFlowDTO?
}

struct ModelProviderAgentSummaryDTO: Decodable, Identifiable {
    let id: String
    let name: String
    let profile: String
    let provider: String
    let model: String
    let status: String
}

struct ModelProvidersOverviewDTO: Decodable {
    let hermesReachable: Bool
    let hermesError: String?
    let providers: [ModelProviderEntryDTO]
    let agents: [ModelProviderAgentSummaryDTO]
}

struct ModelProviderOAuthStatusDTO: Decodable {
    let flow: ModelProviderOAuthFlowDTO?
}

struct ModelProvidersView: View {
    @ChatModel private var model: ChatStore
    @State private var overview: ModelProvidersOverviewDTO?
    @State private var loading = false
    @State private var filter = "all"
    @State private var query = ""
    @State private var addingCustom = false
    @State private var customEnvName = ""
    @State private var customKeyValue = ""
    @State private var customScope = "shared"
    @State private var customError = ""
    @State private var busy = false

    private func load(refresh: Bool = false) async {
        loading = true
        defer { loading = false }
        do {
            overview = try await model.request(refresh ? "model-providers?refresh=1" : "model-providers")
        } catch {
            if !Task.isCancelled { model.report(error) }
        }
    }

    private var providers: [ModelProviderEntryDTO] { overview?.providers ?? [] }
    private var connectedCount: Int { providers.filter(\.authenticated).count }

    private var filtered: [ModelProviderEntryDTO] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return providers.filter { p in
            if filter == "connected" && !p.authenticated { return false }
            if filter == "available" && p.authenticated { return false }
            if q.isEmpty { return true }
            return p.name.lowercased().contains(q)
                || p.slug.lowercased().contains(q)
                || (p.keyEnv ?? "").lowercased().contains(q)
                || p.models.contains { $0.lowercased().contains(q) }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("\(connectedCount) connected · \(max(0, providers.count - connectedCount)) available")
                            .font(.system(size: 13, weight: .medium))
                        Text("API keys are stored in your Mac mini's Keychain; OAuth providers sign in directly with a one-time code.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(addingCustom ? "Close custom key" : "+ Custom key") {
                        addingCustom.toggle()
                        customError = ""
                    }
                    .buttonStyle(RoomControlStyle())
                    Button(loading ? "Refreshing…" : "Refresh") {
                        Task { await load(refresh: true) }
                    }
                    .buttonStyle(RoomControlStyle())
                    .disabled(loading)
                }
                .padding(14).detailSurface()

                if let ov = overview, !ov.hermesReachable {
                    Text("Hermes is currently unreachable (\(ov.hermesError ?? "offline")). You can still store API keys below and they will take effect when Hermes reconnects.")
                        .font(.caption).foregroundStyle(.orange)
                        .padding(12).frame(maxWidth: .infinity, alignment: .leading).detailSurface()
                }

                let filterSegments = ScrollView(.horizontal, showsIndicators: false) {
                    SquareSegments(
                        label: "Provider filter",
                        selection: $filter,
                        options: [
                            ("all", "All (\(providers.count))"),
                            ("connected", "Connected (\(connectedCount))"),
                            ("available", "Not linked (\(max(0, providers.count - connectedCount)))"),
                        ]
                    ).fixedSize(horizontal: true, vertical: false)
                }
                let filterSearch = HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(.secondary)
                    TextField("Filter providers or models…", text: $query)
                        .textFieldStyle(.plain)
                        .font(.system(size: 12.5, design: .monospaced))
                    if !query.isEmpty {
                        Button { query = "" } label: {
                            Image(systemName: "xmark").font(.system(size: 10)).foregroundStyle(.secondary)
                        }.buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 8).padding(.vertical, 6)
                .background(Color.floating)
                .border(Color.primary.opacity(0.25))

                #if os(iOS)
                VStack(alignment: .leading, spacing: 8) {
                    filterSegments
                    filterSearch.frame(maxWidth: .infinity)
                }
                #else
                HStack(spacing: 10) {
                    filterSegments
                    Spacer()
                    filterSearch.frame(width: 230)
                }
                #endif

                if addingCustom, let ov = overview {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("# Custom provider environment key").font(.systemLabel).foregroundStyle(.secondary)
                        HStack(spacing: 10) {
                            TextField("Environment variable (e.g. ANTHROPIC_API_KEY)", text: $customEnvName)
                            SecureField("API key", text: $customKeyValue)
                        }
                        SquareChoices(
                            label: "Available to",
                            selection: $customScope,
                            options: [("shared", "All agents")] + ov.agents.map { ($0.profile, "Only \($0.name)") }
                        )
                        if !customError.isEmpty {
                            Text(customError).font(.caption).foregroundStyle(.red)
                        }
                        HStack {
                            Spacer()
                            Button("Cancel") { addingCustom = false; customError = "" }.buttonStyle(RoomControlStyle())
                            Button("Store key") {
                                busy = true
                                Task {
                                    defer { busy = false }
                                    do {
                                        customError = ""
                                        overview = try await model.request(
                                            "model-providers/custom-env/key",
                                            [
                                                "envName": customEnvName.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
                                                "scope": customScope,
                                                "key": customKeyValue.trimmingCharacters(in: .whitespacesAndNewlines),
                                            ],
                                            method: "PUT"
                                        )
                                        customEnvName = ""
                                        customKeyValue = ""
                                        addingCustom = false
                                    } catch {
                                        customError = error.localizedDescription
                                    }
                                }
                            }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || customEnvName.trimmingCharacters(in: .whitespaces).isEmpty || customKeyValue.trimmingCharacters(in: .whitespaces).count < 8)
                        }
                    }
                    .padding(14).detailSurface()
                }

                if overview == nil && loading {
                    ProgressView("Loading model providers…").controlSize(.small).padding(16)
                } else {
                    let connected = filtered.filter(\.authenticated)
                    let available = filtered.filter { !$0.authenticated }
                    let agents = overview?.agents ?? []

                    if !connected.isEmpty {
                        Text("# Connected (\(connected.count))").font(.systemLabel).foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(connected) { entry in
                                ModelProviderRow(entry: entry, agents: agents) { updated in
                                    overview = updated
                                    Task { await model.syncWorkspace() }
                                } onRefresh: {
                                    Task { await load(refresh: true) }
                                }
                            }
                        }
                    }

                    if !available.isEmpty {
                        Text("# Available to link (\(available.count))").font(.systemLabel).foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(available) { entry in
                                ModelProviderRow(entry: entry, agents: agents) { updated in
                                    overview = updated
                                    Task { await model.syncWorkspace() }
                                } onRefresh: {
                                    Task { await load(refresh: true) }
                                }
                            }
                        }
                    }

                    if filtered.isEmpty {
                        Text("No providers match \"\(query)\".").font(.caption).foregroundStyle(.secondary).padding(14).detailSurface()
                    }
                    FallbackModelCard(providers: overview?.providers ?? [])
                }
            }
            .padding(2).padding(.bottom, 28)
        }
        .task { await load(refresh: false) }
    }
}

struct FallbackModelDTO: Decodable {
    let enabled: Bool
    let provider: String
    let model: String
    let effort: String?
}

private struct FallbackModelCard: View {
    @ChatModel private var model: ChatStore
    let providers: [ModelProviderEntryDTO]
    @State private var enabled = true
    @State private var providerSlug = "auto"
    @State private var fallbackModel = ""
    @State private var statusMsg = ""
    @State private var busy = false

    private var connected: [ModelProviderEntryDTO] { providers.filter(\.authenticated) }
    private var selectedProvider: ModelProviderEntryDTO? { connected.first { $0.slug == providerSlug } }

    private func save() async {
        busy = true
        defer { busy = false }
        do {
            let res: FallbackModelDTO = try await model.request("fallback-model", [
                "enabled": enabled,
                "provider": providerSlug,
                "model": providerSlug == "auto" ? "" : fallbackModel,
            ], method: "PUT")
            enabled = res.enabled
            providerSlug = res.provider
            fallbackModel = res.model
            statusMsg = "Saved."
        } catch {
            statusMsg = error.localizedDescription
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Automatic quota fallback").font(.headline)
                    Text("When a model hits a 429 rate limit or quota cap, Kano automatically retries once on another connected provider.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                Toggle("", isOn: Binding(
                    get: { enabled },
                    set: { val in enabled = val; Task { await save() } }
                )).labelsHidden()
            }
            if enabled {
                HStack(spacing: 10) {
                    SquareChoices(
                        label: "Provider",
                        selection: Binding(
                            get: { providerSlug },
                            set: { slug in
                                providerSlug = slug
                                fallbackModel = slug == "auto" ? "" : (connected.first { $0.slug == slug }?.models.first ?? "")
                                Task { await save() }
                            }
                        ),
                        options: [("auto", "Auto (next connected provider)")] + connected.map { ($0.slug, $0.name) }
                    )
                    .frame(maxWidth: 260)
                    if providerSlug != "auto", let p = selectedProvider, !p.models.isEmpty {
                        SquareChoices(
                            label: "Model",
                            selection: Binding(
                                get: { fallbackModel.isEmpty ? (p.models.first ?? "") : fallbackModel },
                                set: { m in fallbackModel = m; Task { await save() } }
                            ),
                            options: p.models.map { ($0, $0) }
                        )
                        .frame(maxWidth: 240)
                    }
                    if !statusMsg.isEmpty {
                        Text(statusMsg).font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(14)
        .detailSurface()
        .task {
            if let res: FallbackModelDTO = try? await model.request("fallback-model") {
                enabled = res.enabled
                providerSlug = res.provider
                fallbackModel = res.model
            }
        }
    }
}

private struct ModelProviderRow: View {
    let entry: ModelProviderEntryDTO
    let agents: [ModelProviderAgentSummaryDTO]
    let onOverview: (ModelProvidersOverviewDTO) -> Void
    let onRefresh: () -> Void

    @ChatModel private var model: ChatStore
    @State private var editingKey = false
    @State private var keyValue = ""
    @State private var scope = "shared"
    @State private var assigning = false
    @State private var assignAgentId = ""
    @State private var assignModel = ""
    @State private var assignNote = ""
    @State private var flow: ModelProviderOAuthFlowDTO?
    @State private var oauthCode = ""
    @State private var copiedCode = false
    @State private var confirmingRemove = false
    @State private var confirmingDisconnect = false
    @State private var busy = false
    @State private var error = ""

    private var canAddKey: Bool {
        guard let env = entry.keyEnv, !env.isEmpty else { return false }
        return entry.authType == "api_key" || !entry.oauthSupported
    }

    private var flowActive: Bool {
        guard let f = flow else { return false }
        return f.status == "starting" || f.status == "waiting"
    }

    private var accessLabel: String {
        switch entry.access {
        case "api-key-billing": return "API key"
        case "subscription-login": return "Account sign-in"
        case "local": return "Local"
        default: return entry.access
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 8) {
                        Text(entry.name).font(.system(size: 14, weight: .semibold))
                        Text(entry.authenticated ? "Connected" : flowActive ? "Signing in…" : "Not linked")
                            .font(.caption.monospaced())
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(entry.authenticated ? Color.green.opacity(0.16) : flowActive ? Color.orange.opacity(0.18) : Color.primary.opacity(0.08))
                            .foregroundStyle(entry.authenticated ? Color.green : flowActive ? Color.orange : Color.secondary)
                        Text(accessLabel)
                            .font(.caption.monospaced())
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.primary.opacity(0.06))
                            .foregroundStyle(.secondary)
                    }
                    HStack(spacing: 6) {
                        if entry.modelsCount > 0 {
                            Text("\(entry.modelsCount) model\(entry.modelsCount == 1 ? "" : "s")")
                        }
                        if let env = entry.keyEnv, !env.isEmpty {
                            Text(entry.modelsCount > 0 ? "· \(env)" : env)
                        }
                        if entry.slug == "antigravity", let hint = entry.setupHint, !hint.isEmpty {
                            Text(entry.modelsCount > 0 ? "· \(hint)" : hint)
                        }
                        if !entry.agentsUsing.isEmpty {
                            let summary = entry.agentsUsing.map { "\($0.name) (\($0.model.isEmpty ? "unset" : $0.model))" }.joined(separator: ", ")
                            Text("· Used by \(summary)")
                        }
                    }
                    .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                }
                Spacer()
                HStack(spacing: 6) {
                    if entry.authenticated && !agents.isEmpty {
                        Button("Use on agent") {
                            if assignAgentId.isEmpty { assignAgentId = agents.first?.id ?? "all" }
                            if assignModel.isEmpty { assignModel = entry.models.first ?? "" }
                            assigning.toggle()
                            editingKey = false
                        }
                        .buttonStyle(RoomControlStyle())
                    }
                    if entry.oauthSupported && !flowActive {
                        Button(entry.authenticated ? "Re-link" : "Sign in") {
                            startOAuth()
                        }
                        .buttonStyle(RoomControlStyle(primary: !entry.authenticated))
                        .disabled(busy)
                    }
                    if canAddKey && !editingKey {
                        Button(entry.authenticated || entry.keyStored ? "Replace key" : "Add API key") {
                            editingKey = true
                            assigning = false
                            error = ""
                        }
                        .buttonStyle(RoomControlStyle(primary: !entry.authenticated))
                    }
                    if entry.keyStored {
                        Button("Remove") { confirmingRemove = true }
                            .buttonStyle(RoomControlStyle())
                            .disabled(busy)
                    }
                    if entry.oauthSupported && entry.authenticated && !entry.keyStored {
                        Button("Disconnect") { confirmingDisconnect = true }
                            .buttonStyle(RoomControlStyle())
                            .disabled(busy)
                    }
                    if let urlStr = entry.docsUrl, let url = URL(string: urlStr) {
                        Button(entry.oauthSupported ? "Account" : "Get key") {
                            openExternalURL(url)
                        }
                        .buttonStyle(RoomControlStyle())
                    }
                }
            }

            if !assignNote.isEmpty {
                Text(assignNote).font(.caption).foregroundStyle(.green)
            }

            if editingKey, let env = entry.keyEnv {
                Divider()
                VStack(alignment: .leading, spacing: 8) {
                    Text("Paste your \(entry.name) API key (\(env)). Stored securely in Keychain and never shown in chat or prompts.")
                        .font(.caption).foregroundStyle(.secondary)
                    HStack(spacing: 8) {
                        SecureField(env, text: $keyValue)
                        SquareChoices(
                            label: "",
                            selection: $scope,
                            options: [("shared", "All agents")] + agents.map { ($0.profile, "Only \($0.name)") }
                        ).frame(maxWidth: 180)
                        Button("Store key") { saveKey(env: env) }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(busy || keyValue.trimmingCharacters(in: .whitespaces).count < 8)
                        Button("Cancel") { editingKey = false; keyValue = ""; error = "" }
                            .buttonStyle(RoomControlStyle())
                    }
                }
            }

            if let f = flow {
                Divider()
                VStack(alignment: .leading, spacing: 8) {
                    Text(f.status == "succeeded" ? "\(entry.name) connected" : f.status == "failed" ? "\(entry.name) sign-in failed" : "Sign in to \(entry.name)")
                        .font(.system(size: 13, weight: .semibold))
                    if let msg = f.message, !msg.isEmpty {
                        Text(msg).font(.caption).foregroundStyle(f.status == "failed" ? .red : .secondary)
                    }
                    if f.status == "starting" || f.status == "waiting" {
                        if let code = f.userCode, !code.isEmpty {
                            HStack(spacing: 8) {
                                Text(code)
                                    .font(.system(size: 16, weight: .bold, design: .monospaced))
                                    .padding(.horizontal, 10).padding(.vertical, 6)
                                    .background(Color.floating)
                                    .border(Color.primary.opacity(0.28))
                                    .textSelection(.enabled)
                                Button(copiedCode ? "Copied" : "Copy code") {
                                    copyChatText(code)
                                    copiedCode = true
                                    Task { try? await Task.sleep(for: .seconds(2)); copiedCode = false }
                                }
                                .buttonStyle(RoomControlStyle())
                            }
                        }
                        HStack(spacing: 8) {
                            if let urlStr = f.verificationUrl, let url = URL(string: urlStr) {
                                Button("Open sign-in page") { openExternalURL(url) }
                                    .buttonStyle(RoomControlStyle(primary: true))
                            }
                            Button("Cancel") { cancelOAuth() }
                                .buttonStyle(RoomControlStyle())
                                .disabled(busy)
                        }
                        if f.requiresCodeInput == true && f.status == "waiting" {
                            HStack(spacing: 8) {
                                TextField("Paste authorization code or callback URL…", text: $oauthCode)
                                Button("Complete sign-in") { submitOAuthCode() }
                                    .buttonStyle(RoomControlStyle(primary: true))
                                    .disabled(busy || oauthCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            }
                        }
                        if let urlStr = f.verificationUrl {
                            Text(urlStr).font(.caption2.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                        }
                    } else if f.status == "failed" {
                        HStack(spacing: 8) {
                            Button("Try again") { startOAuth() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                            Button("Dismiss") { flow = nil }.buttonStyle(RoomControlStyle())
                        }
                    } else if f.status == "succeeded" {
                        Button("Done") { flow = nil }.buttonStyle(RoomControlStyle())
                    }
                }
            }

            if assigning {
                Divider()
                HStack(spacing: 8) {
                    SquareChoices(
                        label: "",
                        selection: $assignAgentId,
                        options: agents.map { ($0.id, $0.name) } + (agents.count > 1 ? [("all", "All agents (\(agents.count))")] : [])
                    ).frame(maxWidth: 180)
                    if !entry.models.isEmpty {
                        SquareChoices(
                            label: "",
                            selection: $assignModel,
                            options: entry.models.map { ($0, $0) }
                        )
                    } else {
                        TextField("Model ID", text: $assignModel)
                    }
                    Button("Apply") { applyModel() }
                        .buttonStyle(RoomControlStyle(primary: true))
                        .disabled(busy || assignModel.trimmingCharacters(in: .whitespaces).isEmpty)
                    Button("Cancel") { assigning = false }
                        .buttonStyle(RoomControlStyle())
                }
            }

            if !error.isEmpty {
                Text(error).font(.caption).foregroundStyle(.red)
            }
        }
        .padding(14).detailSurface()
        .onAppear {
            if flow == nil, let initial = entry.oauthFlow { flow = initial }
        }
        .task(id: flowActive ? (flow?.id ?? "") : "") {
            guard flowActive else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                guard !Task.isCancelled else { return }
                do {
                    let res: ModelProviderOAuthStatusDTO = try await model.request("model-providers/\(entry.slug)/oauth/status")
                    if let updated = res.flow {
                        flow = updated
                        if updated.status == "succeeded" {
                            onRefresh()
                            return
                        }
                        if updated.status != "starting" && updated.status != "waiting" {
                            return
                        }
                    }
                } catch { /* retry */ }
            }
        }
        .confirmationDialog("Remove \(entry.name) API key?", isPresented: $confirmingRemove) {
            Button("Remove key", role: .destructive) { removeKey() }
        }
        .confirmationDialog("Disconnect \(entry.name)?", isPresented: $confirmingDisconnect) {
            Button("Disconnect", role: .destructive) { disconnectOAuth() }
        }
    }

    private func saveKey(env: String) {
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do {
                let updated: ModelProvidersOverviewDTO = try await model.request(
                    "model-providers/\(entry.slug)/key",
                    ["key": keyValue.trimmingCharacters(in: .whitespacesAndNewlines), "scope": scope, "envName": env],
                    method: "PUT"
                )
                keyValue = ""
                editingKey = false
                onOverview(updated)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func removeKey() {
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do {
                let scopes = entry.keyScopes.isEmpty ? ["shared"] : entry.keyScopes
                var latest: ModelProvidersOverviewDTO?
                for sc in scopes {
                    var q = URLComponents()
                    q.queryItems = [URLQueryItem(name: "scope", value: sc)] + (entry.keyEnv.map { [URLQueryItem(name: "envName", value: $0)] } ?? [])
                    latest = try await model.request("model-providers/\(entry.slug)/key?" + (q.percentEncodedQuery ?? ""), method: "DELETE")
                }
                if let latest { onOverview(latest) } else { onRefresh() }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func startOAuth() {
        busy = true
        error = ""
        oauthCode = ""
        Task {
            defer { busy = false }
            do {
                let started: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(entry.slug)/oauth/start", [:])
                flow = started
                if started.status == "succeeded" { onRefresh() }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func submitOAuthCode() {
        busy = true
        error = ""
        let code = oauthCode.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            defer { busy = false }
            do {
                let next: ModelProviderOAuthFlowDTO = try await model.request("model-providers/\(entry.slug)/oauth/code", ["code": code])
                flow = next
                oauthCode = ""
                if next.status == "succeeded" { onRefresh() }
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func cancelOAuth() {
        busy = true
        oauthCode = ""
        Task {
            defer { busy = false }
            _ = try? await model.request("model-providers/\(entry.slug)/oauth/cancel", [:]) as Receipt
            flow = nil
        }
    }

    private func disconnectOAuth() {
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do {
                let updated: ModelProvidersOverviewDTO = try await model.request("model-providers/\(entry.slug)/oauth/disconnect", [:])
                flow = nil
                onOverview(updated)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    private func applyModel() {
        busy = true
        error = ""
        Task {
            defer { busy = false }
            do {
                let chosen = assignModel.trimmingCharacters(in: .whitespacesAndNewlines)
                let updated: ModelProvidersOverviewDTO = try await model.request(
                    "model-providers/assign",
                    ["agentId": assignAgentId, "provider": entry.slug, "model": chosen]
                )
                let who = assignAgentId == "all" ? "all agents" : (agents.first { $0.id == assignAgentId }?.name ?? "agent")
                assignNote = "Switched \(who) to \(chosen)."
                assigning = false
                onOverview(updated)
            } catch {
                self.error = error.localizedDescription
            }
        }
    }
}
