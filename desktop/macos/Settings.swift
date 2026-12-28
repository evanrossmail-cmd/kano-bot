import SwiftUI

struct NativeComputer: View {
    struct Snapshot: Decodable {
        struct State: Decodable { struct Setup: Decodable { let title, detail: String; let command:String? }; let setup:Setup?; let provider,providerLabel,status,sleepVerb,sleepNote:String; let billed:Bool; let progress,error:String?; let screens,control:[Value] }
        let settings:Value; let state: State
    }
    @ChatModel var model: ChatStore
    var compact = false
    var onComputerState:(Snapshot.State) -> Void = { _ in }
    @State private var info: Snapshot.State?
    @State private var options:Value?
    @State private var editing = false
    @State private var provider = "local"
    @State private var busy = false
    @State private var confirming: String?
    @State private var loadError = ""
    func refreshOnce() async {
        do {
            let s:Snapshot = try await model.request("computer")
            info = s.state; options = s.settings; loadError = ""; onComputerState(s.state)
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }
    func action(_ path: String) {
        busy = true
        Task {
            defer { busy = false }
            do { let _: Receipt = try await model.request("computer/" + path,["confirm":true]); let s:Snapshot = try await model.request("computer"); info = s.state; options = s.settings; loadError = ""; onComputerState(s.state) }
            catch { model.report(error) }
        }
    }
    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            if let info {
                HStack(spacing: 8) {
                    ServiceMark(id: info.provider, kind: .computer)
                    Text(info.providerLabel).font(.title2.bold())
                }
                Text(info.status.capitalized)
                if let setup = info.setup { Text(setup.title); Text(setup.detail); if let command = setup.command { Text(command).textSelection(.enabled) } }
                if let progress = info.progress { Text(progress) }; if let error = info.error { Text(error) }
                if !loadError.isEmpty { Text(loadError).font(.caption).foregroundStyle(.secondary) }
                if info.status == "running" { Text(info.sleepNote); Button(info.sleepVerb) { confirming = "suspend" } }
                else if ["stopped","suspended","error"].contains(info.status) { Button("Wake computer") { confirming = "wake" } }
                if info.status == "absent" { Button("Set up computer") { confirming = "create" } }
                if !compact, let options {
                    DisclosureGroup("Provider & resources") {
                        VStack(alignment:.leading,spacing:10) {
                        ForEach(options["providers"].elements,id:\.identifier) { item in
                            HStack {
                                ServiceMark(id: item.identifier, kind: .computer, size: 18)
                                Text(item.string("label")); Spacer(minLength:8)
                                if item.identifier == info.provider { Text("Selected") }
                                else { Button("Use provider") { provider = item.identifier; confirming = "provider" } }
                            }
                            if !item.string("detail").isEmpty { Text(item.string("detail")).font(.caption) }
                        }
                        Button("Edit computer settings") { editing = true }
                        if !["unconfigured","absent","creating"].contains(info.status) { Button(info.billed ? "Forget cloud computer" : "Delete local computer") { confirming = "forget" } }
                        }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,8)
                    }.sheet(isPresented:$editing) { ComputerPreferences(options:options) }
                }
            } else if !loadError.isEmpty {
                Text(loadError).foregroundStyle(.secondary)
                Button("Retry") { Task { await refreshOnce() } }
            } else { ProgressView() }
        }.disabled(busy).task {
            var delay = 5
            while !Task.isCancelled {
                do {
                    let s:Snapshot = try await model.request("computer")
                    info = s.state; options = s.settings; loadError = ""; onComputerState(s.state)
                    let transitioning = s.state.progress != nil
                        || ["creating", "starting", "waking", "stopping", "suspending", "deleting"].contains(s.state.status)
                    delay = transitioning ? 3 : 20
                } catch {
                    if Task.isCancelled { break }
                    loadError = error.localizedDescription
                    delay = min(max(delay, 5) * 2, 60)
                }
                try? await Task.sleep(for:.seconds(delay))
            }
        }.confirmationDialog("Change computer state?",isPresented:Binding(get:{confirming != nil},set:{if !$0 { confirming = nil }}),presenting:confirming) { path in
            Button(path == "provider" ? "Switch provider" : path.capitalized,role:path == "forget" ? .destructive : nil) {
                if path == "provider" { Task { do { let s:Snapshot = try await model.request("computer/provider",["provider":provider],method:"PUT"); info = s.state; options = s.settings; loadError = ""; onComputerState(s.state) } catch { model.report(error) } } }
                else { action(path) }
            }
        } message:{ path in
            Text(path == "forget" ? (info?.billed == true ? "This removes the link. Billing can continue until you delete the computer at the provider." : "This deletes the Linux computer and all files saved inside it.") : path == "create" ? (info?.billed == true ? "Creating this computer starts billing with the provider." : "Download Linux and allocate disk space on this Mac.") : path == "provider" ? "Agents will use the selected provider for future computer work." : (info?.sleepNote ?? ""))
        }
    }
}
private struct SettingsSubItem: Identifiable {
    let tab: String
    let symbol: String
    let label: String
    let subtitle: String
    let keywords: String
    var id: String { tab }
}

private struct SettingsPillar: Identifiable {
    let id: String
    let compactLabel: String
    let symbol: String
    let label: String
    let subtitle: String
    let items: [SettingsSubItem]
}

private let nativeSettingsPillars: [SettingsPillar] = {
    var list: [SettingsPillar] = [
        SettingsPillar(
            id: "general",
            compactLabel: "Account",
            symbol: "person.crop.circle",
            label: "Account & Alerts",
            subtitle: "Sign-in, iPhone & Mac notifications, and appearance",
            items: [
                SettingsSubItem(tab: "Account", symbol: "person.crop.circle", label: "Account & Alerts", subtitle: "Sign-in, notifications, and appearance", keywords: "account theme appearance dark light notifications apns push iphone passphrase password sign out logout"),
            ]
        ),
        SettingsPillar(
            id: "ai",
            compactLabel: "Models",
            symbol: "sparkles",
            label: "Models & AI",
            subtitle: "Link AI model providers, automatic model choice, and platform keys",
            items: [
                SettingsSubItem(tab: "Model Providers", symbol: "cpu", label: "Model Providers & Auto", subtitle: "Link Antigravity, OpenAI, Anthropic, Gemini, OpenRouter, and let Kanto choose between them", keywords: "auto automatic choose orchestrator models providers fallback quota 429 link connect antigravity openai anthropic claude gemini google openrouter codex xai grok deepseek groq oauth api key sign in"),
                SettingsSubItem(tab: "Platform", symbol: "key", label: "Platform & Keys", subtitle: "Keys for the services Kanto Bot is built on", keywords: "platform api keys composio xai openai voice speech dictation transcription tts realtime honcho orgo agentmail"),
            ]
        ),
        SettingsPillar(
            id: "connections",
            compactLabel: "Connect",
            symbol: "powerplug",
            label: "Connections & Browser",
            subtitle: "Sign in once to websites, connected apps, MCP servers, and secrets",
            items: [
                SettingsSubItem(tab: "Browser Sign-In", symbol: "globe", label: "Browser Sign-In", subtitle: "Sign into websites once so agents reuse persistent browser sessions", keywords: "browser sign in login cookies 2fa persistent session chrome live interactive sites"),
                SettingsSubItem(tab: "Connected apps", symbol: "square.grid.2x2", label: "Connected Apps", subtitle: "Apps your agents can use on your behalf", keywords: "connected apps oauth google gmail calendar github slack linear integrations"),
                SettingsSubItem(tab: "MCP Hub", symbol: "server.rack", label: "MCP Servers", subtitle: "Connect external stdio and HTTP MCP servers with Vault secret injection", keywords: "mcp servers stdio http presets model context protocol tools"),
                SettingsSubItem(tab: "Secrets", symbol: "lock", label: "Secrets Vault", subtitle: "Passwords, API keys and Keychain credentials", keywords: "secrets vault passwords keychain tokens credentials"),
            ]
        ),
        SettingsPillar(
            id: "autonomy",
            compactLabel: "Autonomy",
            symbol: "checkmark.shield",
            label: "Autonomy & Usage",
            subtitle: "Permissions, always-allow presets, spending caps, and undo history",
            items: [
                SettingsSubItem(tab: "Permissions", symbol: "checkmark.shield", label: "Permissions & Autonomy", subtitle: "Autonomy presets, always-allow terminal/tools, and standing rules", keywords: "permissions autonomy presets yolo supervised standing rules approvals terminal shell"),
                SettingsSubItem(tab: "Usage", symbol: "chart.bar", label: "Usage", subtitle: "Tokens, time and cost", keywords: "usage tokens spend cost billing analytics"),
                SettingsSubItem(tab: "History", symbol: "clock.arrow.circlepath", label: "History", subtitle: "Every change and who made it", keywords: "history audit log events changes"),
                SettingsSubItem(tab: "Related", symbol: "point.3.connected.trianglepath.dotted", label: "Related", subtitle: "How your projects, decisions, chats and documents connect", keywords: "related links graph connections projects decisions"),
            ]
        ),
        SettingsPillar(
            id: "advanced",
            compactLabel: "Advanced",
            symbol: "slider.horizontal.3",
            label: "Advanced",
            subtitle: "Computer & macOS, paired devices, Curator, Custom Tools, Runtime",
            items: [
                SettingsSubItem(tab: "Computer", symbol: "desktopcomputer", label: "Computer & macOS", subtitle: "Where agents browse, automate the web, and integrate with macOS apps", keywords: "computer browser linux sandbox macos desktop accessibility"),
                SettingsSubItem(tab: "Devices", symbol: "iphone", label: "Devices & SSH", subtitle: "Cross-device clients, Tailscale mesh and paired SSH machines", keywords: "devices tailscale mesh ssh peers remote handoff"),
                SettingsSubItem(tab: "Curator", symbol: "books.vertical", label: "Skill Curator", subtitle: "Background skill maintenance, pruning, consolidation and rollback", keywords: "curator skills maintenance prune consolidate rollback hermes"),
                SettingsSubItem(tab: "Custom Tools", symbol: "wrench.and.screwdriver", label: "Custom Tools", subtitle: "Build reusable Node/Python/Bash tools agents can invoke directly", keywords: "custom tools forge scripts node python bash"),
                SettingsSubItem(tab: "Runtime", symbol: "terminal", label: "Runtime", subtitle: "Hermes and diagnostics", keywords: "runtime hermes diagnostics logs version health"),
            ]
        ),
    ]
    if ChatStore.supportsLocalMacSettings {
        list.insert(
            SettingsPillar(
                id: "yourmac",
                compactLabel: "My Mac",
                symbol: "desktopcomputer",
                label: "Your Mac",
                subtitle: "Let agents see this Mac's screen and work in its apps",
                items: [
                    SettingsSubItem(tab: "Your Mac", symbol: "desktopcomputer", label: "Your Mac", subtitle: "Agents see this Mac's screen and work in its apps, with push to talk", keywords: "your mac this mac screen control click type accessibility screen recording push to talk voice freefall drive background companion"),
                ]
            ),
            at: 2
        )
    }
    return list
}()

struct NativeSettings: View {
    @ChatModel private var model: ChatStore
    @Environment(\.dismiss) private var dismiss
    var showClose = false
    @State private var tab: String
    @State private var search = ""
    init(initial: String = "Account", showClose: Bool = false) {
        self.showClose = showClose
        let normalized = initial.trimmingCharacters(in: .whitespacesAndNewlines)
        let mapped: String
        switch normalized.lowercased() {
        case "", "general", "account": mapped = "Account"
        case "models", "model providers": mapped = "Model Providers"
        case "platform", "honcho": mapped = "Platform"
        case "browser", "browser sign-in": mapped = "Browser Sign-In"
        case "apps", "connected apps": mapped = "Connected apps"
        case "mcp", "mcp hub": mapped = "MCP Hub"
        case "secrets", "vault": mapped = "Secrets"
        case "permissions", "memory", "autonomy": mapped = "Permissions"
        case "usage": mapped = "Usage"
        case "history": mapped = "History"
        case "related": mapped = "Related"
        case "computer", "orgo": mapped = "Computer"
        case "devices": mapped = "Devices"
        case "orchestrator": mapped = "Model Providers"
        case "curator": mapped = "Curator"
        case "custom tools", "custom-tools", "tools": mapped = "Custom Tools"
        case "runtime": mapped = "Runtime"
        case "your mac":
            mapped = ChatStore.supportsLocalMacSettings ? "Your Mac" : "Account"
        default: mapped = normalized
        }
        _tab = State(initialValue: mapped)
    }

    private var activePillar: SettingsPillar {
        nativeSettingsPillars.first { p in p.items.contains { $0.tab == tab } } ?? nativeSettingsPillars[0]
    }
    private var activeItem: SettingsSubItem {
        activePillar.items.first { $0.tab == tab } ?? activePillar.items[0]
    }
    private var trimmedQuery: String {
        search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }
    private var matchingPillars: [SettingsPillar] {
        guard !trimmedQuery.isEmpty else { return nativeSettingsPillars }
        return nativeSettingsPillars.filter { p in
            p.label.lowercased().contains(trimmedQuery)
                || p.subtitle.lowercased().contains(trimmedQuery)
                || p.items.contains {
                    $0.label.lowercased().contains(trimmedQuery)
                        || $0.subtitle.lowercased().contains(trimmedQuery)
                        || $0.keywords.contains(trimmedQuery)
                }
        }
    }
    private var directMatches: [SettingsSubItem] {
        guard !trimmedQuery.isEmpty else { return [] }
        return nativeSettingsPillars.flatMap(\.items).filter {
            $0.label.lowercased().contains(trimmedQuery)
                || $0.subtitle.lowercased().contains(trimmedQuery)
                || $0.keywords.contains(trimmedQuery)
        }
    }

    private func pillarButton(_ pillar: SettingsPillar, compact: Bool = false) -> some View {
        let isSelected = activePillar.id == pillar.id
        return Button {
            if !isSelected { tab = pillar.items[0].tab }
            search = ""
        } label: {
            Group {
                if compact {
                    VStack(spacing: 4) {
                        Image(systemName: pillar.symbol).font(.system(size: 16)).frame(height: 18).accessibilityHidden(true)
                        Text(pillar.compactLabel).font(.tabLabel(size: 11, weight: isSelected ? .semibold : .regular))
                            .lineLimit(1).minimumScaleFactor(0.8)
                    }.frame(maxWidth: .infinity, minHeight: 48)
                } else {
                    HStack(spacing: 8) {
                        Image(systemName: pillar.symbol).font(.system(size: 14)).frame(width: 16).accessibilityHidden(true)
                        Text(pillar.label)
                            .font(.system(size: 13, weight: isSelected ? .semibold : .regular))
                            .multilineTextAlignment(.leading)
                        Spacer(minLength: 4)
                        if pillar.items.count > 1 {
                            Text("\(pillar.items.count)")
                                .font(.system(size: 11, design: .monospaced))
                                .foregroundStyle(isSelected ? Color.canvas.opacity(0.75) : .secondary)
                        }
                    }.padding(.horizontal, 10).padding(.vertical, 7)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isSelected ? Color.primary : Color.clear)
            .foregroundStyle(isSelected ? Color.canvas : Color.primary)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(pillar.label)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }

    private func searchBox(compact: Bool = false) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass")
                .font(.system(size: 11))
                .foregroundStyle(.secondary)
            TextField("Search settings", text: $search).verbatimInput()
                .accessibilityLabel("Search settings")
                .textFieldStyle(.plain)
                .font(.system(size: 12.5, design: .monospaced))
            if !search.isEmpty {
                Button { search = "" } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 10))
                        .foregroundStyle(.secondary)
                        .frame(width: 18, height: 18)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(minHeight: compact ? 44 : nil)
        .background(Color.floating)
        .border(Color.primary.opacity(0.25))
    }

    private func openBrainButton(compact: Bool = false) -> some View {
        Button {
            model.openChatRoom("brain")
            dismiss()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "brain").font(.system(size: 14)).frame(width: 16).accessibilityHidden(true)
                Text(compact ? "Memory" : "Open Second Brain")
                if !compact { Spacer() }
                Image(systemName: "arrow.up.right").font(.system(size: 11)).accessibilityHidden(true)
            }
            .font(.system(size: 12.5, design: .monospaced))
            .padding(.horizontal, 10).padding(.vertical, 7)
            .frame(minHeight: compact ? 44 : nil)
            .foregroundStyle(.secondary)
            .background(Color.floating)
            .border(Color.primary.opacity(0.25))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Open Second Brain")
        .padding(.top, compact ? 0 : 8)
    }

    @ViewBuilder var pane:some View {
        switch tab {
        case "Model Providers": ModelProvidersView()
        case "Curator": CuratorSettingsView()
        case "Browser Sign-In": BrowserSignInView()
        case "Connected apps": ConnectedAppsView()
        case "MCP Hub": McpHubView()
        case "Custom Tools": ScrollView { CustomToolsPanelView().padding(2).padding(.bottom, 28) }
        case "Computer": ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                NativeComputer().padding(16).detailSurface()
                StructuredBrowserAndMacosPanel()
            }.padding(2).padding(.bottom, 28)
        }
        case "Devices": DevicesSettingsView()
        case "Your Mac":
            if let localMac = model.localMacSettingsView { localMac }
            else { AccountPanel() }
        case "Account": AccountPanel()
        default: Administration(section:tab).id(tab)
        }
    }

    var body:some View {
        GeometryReader { geo in
            let narrow = geo.size.width < 620
            VStack(alignment:.leading,spacing:0) {
                HStack(alignment: .top, spacing: 12) {
                    VStack(alignment:.leading,spacing:3) {
                        // On a phone the buttons just below already name the section.
                        Text(activePillar.items.count > 1 && !narrow ? "\(activePillar.label) · \(activeItem.label)" : activeItem.label)
                            .font(.system(size:19,weight:.semibold))
                        Text(activeItem.subtitle).font(.system(size:13)).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    if showClose {
                        Button("Done") { dismiss() }
                            .buttonStyle(RoomControlStyle())
                            .frame(minWidth: 54, minHeight: 36)
                            .accessibilityLabel("Close workspace page")
                    }
                }.padding(.leading,narrow ? 16 : 28).padding(.trailing, showClose ? 16 : (narrow ? 56 : 68)).padding(.vertical,16)
                Divider()
                if narrow {
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            searchBox(compact: true)
                            if trimmedQuery.isEmpty { openBrainButton(compact: true).fixedSize() }
                        }
                        HStack(spacing: 2) {
                            ForEach(matchingPillars) { pillar in
                                pillarButton(pillar, compact: true)
                            }
                            if matchingPillars.isEmpty {
                                Text("No matching settings").font(.caption).foregroundStyle(.secondary)
                            }
                        }
                        if !directMatches.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 6) {
                                    ForEach(directMatches) { item in
                                        Button {
                                            tab = item.tab
                                            search = ""
                                        } label: {
                                            Label(item.label, systemImage: item.symbol)
                                        }.buttonStyle(RoomControlStyle()).accessibilityLabel(item.label)
                                    }
                                }
                            }
                        }
                    }
                    .padding(.horizontal, 12).padding(.vertical, 8)
                }
                HStack(alignment:.top,spacing:narrow ? 0 : 28) {
                    if !narrow {
                        ScrollView {
                            VStack(alignment:.leading,spacing:12) {
                                searchBox()
                                VStack(alignment:.leading,spacing:2) {
                                    Text("# Settings").accessibilityLabel("Settings")
                                        .font(.system(size:10.5,weight:.medium,design:.monospaced))
                                        .foregroundStyle(.secondary)
                                        .padding(.horizontal,10).padding(.bottom,4)
                                    ForEach(matchingPillars) { pillar in
                                        pillarButton(pillar)
                                    }
                                    if matchingPillars.isEmpty {
                                        Text("No settings match \"\(search)\"")
                                            .font(.system(size: 12, design: .monospaced))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal, 10).padding(.vertical, 6)
                                    }
                                }
                                if !directMatches.isEmpty {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("# Jump to").accessibilityLabel("Jump to")
                                            .font(.system(size:10.5,weight:.medium,design:.monospaced))
                                            .foregroundStyle(.secondary)
                                            .padding(.horizontal,10).padding(.bottom,4)
                                        ForEach(directMatches) { item in
                                            DetailNavButton(title: item.label, symbol: item.symbol, selected: tab == item.tab) {
                                                tab = item.tab
                                                search = ""
                                            }
                                        }
                                    }
                                }
                                openBrainButton()
                            }.padding(2)
                        }.frame(width:236)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        if activePillar.items.count > 1 {
                            SquareSegments(
                                label: "\(activePillar.label) sections",
                                selection: $tab,
                                options: activePillar.items.map { ($0.tab, $0.label) },
                                icon: { tab in .symbol(activePillar.items.first { $0.tab == tab }?.symbol ?? "gearshape") }
                            ).id(activePillar.id)
                        }
                        pane.settingsTypography().frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                    }
                    .frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                }.padding(.horizontal,narrow ? 16 : 26).padding(.top,narrow ? 4 : 20).frame(maxWidth:1120).frame(maxWidth:.infinity)
            }.background(Color.canvas)
        }
    }
}

struct AccountPanel:View {
    @ChatModel private var model: ChatStore
    @Environment(\.dismiss) private var dismiss
    @AppStorage("nativeAppearance") private var appearance = "System"
    @State private var current = ""
    @State private var next = ""
    @State private var confirmation = ""
    @State private var result = ""
    @State private var changePassphraseOpen = false
    @State private var busy = false
    func credential(_ label:String,_ value:Binding<String>) -> some View {
        VStack(alignment:.leading,spacing:4) { Text(label).font(.system(size:13,weight:.medium)); SecureField("",text:value).accessibilityLabel(label) }
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:12) {
                VStack(alignment:.leading,spacing:8) {
                    SettingsHeading("Appearance", symbol: "circle.lefthalf.filled")
                    SquareSegments(label:"Theme",selection:Binding(get:{
                        let serverTheme = model.uiTheme
                        return serverTheme.isEmpty ? appearance : serverTheme.capitalized
                    },set:{ theme in
                        Task {
                            do { let _:Receipt = try await model.request("ui",["theme":theme.lowercased()],method:"PUT"); appearance = theme; await model.syncWorkspace() }
                            catch { model.report(error) }
                        }
                    }),options:[("System","Match this device"),("Light","Light"),("Dark","Dark")], icon: {
                        .symbol($0 == "Light" ? "sun.max" : $0 == "Dark" ? "moon" : "display")
                    })
                    Text("Dates and times are shown in " + model.timezoneIdentifier + " time.").font(.caption).foregroundStyle(.secondary)
                }.padding(14).detailSurface()

                NotificationPreferencesSection()

                GoogleAccountPanel().padding(14).detailSurface()

                VStack(alignment:.leading,spacing:10) {
                    VStack(alignment:.leading,spacing:8) {
                        VStack(alignment:.leading,spacing:2) {
                            SettingsHeading("Sign-in & passphrase", symbol: "key")
                            Text("Your passphrase works even when Google sign-in is unavailable.").font(.caption).foregroundStyle(.secondary)
                        }
                        FlowLayout(spacing: 8) {
                            Button(changePassphraseOpen ? "Cancel" : "Change passphrase") {
                                changePassphraseOpen.toggle()
                                if !changePassphraseOpen { current = ""; next = ""; confirmation = "" }
                            }
                            Button("Sign out") {
                                busy = true
                                Task {
                                    defer { busy = false }
                                    await model.signOutAccount()
                                    dismiss()
                                }
                            }.disabled(busy)
                        }
                    }
                    if !result.isEmpty { Text(result).font(.caption).foregroundStyle(.secondary) }
                    if changePassphraseOpen {
                        Divider()
                        credential("Current passphrase",$current)
                        ViewThatFits(in:.horizontal) {
                            HStack(alignment:.top,spacing:12) { credential("New passphrase",$next).frame(minWidth:155); credential("Confirm new passphrase",$confirmation).frame(minWidth:155) }
                            VStack(alignment:.leading,spacing:8) { credential("New passphrase",$next); credential("Confirm new passphrase",$confirmation) }
                        }
                        ActionRow {
                            Text("At least 10 characters.").font(.caption).foregroundStyle(.secondary)
                        } actions: {
                            Button("Save passphrase") {
                                busy = true
                                Task { defer { busy = false }
                                    do { let _:Receipt = try await model.request("auth/passphrase",["current":current,"next":next]); current = ""; next = ""; confirmation = ""; changePassphraseOpen = false; result = "Passphrase changed." }
                                    catch { model.report(error) }
                                }
                            }.buttonStyle(RoomControlStyle(primary:true)).disabled(busy || current.isEmpty || next.count < 10 || confirmation != next)
                        }
                    }
                }.padding(14).detailSurface()

                if ChatStore.supportsLocalMacSettings {
                    DisclosureGroup("Using Kanto Bot from your iPhone") {
                        Text("With Tailscale configured, open this Mac’s private HTTPS address on your iPhone and sign in with the same passphrase.")
                            .font(.caption).foregroundStyle(.secondary).padding(.top,6)
                    }.padding(14).detailSurface()
                }

                ActionRow {
                    Text("Kanto Bot " + (model.workspace?.config.version ?? "")).font(.caption.monospaced()).foregroundStyle(.secondary)
                } actions: {
                    Button("Show welcome guide") {
                        busy = true
                        Task { defer { busy = false }
                            do { let _:Receipt = try await model.request("onboarding/reopen",[:]); dismiss(); await model.syncWorkspace() }
                            catch { model.report(error) }
                        }
                    }.disabled(busy)
                }.padding(12).detailSurface()
            }.frame(maxWidth:.infinity,alignment:.leading).padding(2).padding(.bottom,28)
        }
    }
}

struct ComputerPreferences:View {
    let options:Value
    @ChatModel private var model: ChatStore
    @Environment(\.dismiss) private var dismiss
    @State private var idle:Int
    @State private var wake:Bool
    @State private var cpus:Int
    @State private var memory:Int
    @State private var screens:Int
    @State private var busy = false
    init(options:Value) {
        self.options = options
        _idle = State(initialValue:Int(options["idleSuspendMinutes"].display) ?? 0)
        _wake = State(initialValue:options["autoWake"].display == "true")
        _cpus = State(initialValue:Int(options["local"]["cpus"].display) ?? 2)
        _memory = State(initialValue:Int(options["local"]["memoryGb"].display) ?? 4)
        _screens = State(initialValue:Int(options["local"]["maxScreens"].display) ?? 1)
    }
    var body:some View {
        Form {
            Text("Computer settings").font(.title2.bold())
            Toggle("Wake automatically",isOn:$wake)
            TextField("Idle minutes before sleep (0 disables)",value:$idle,format:.number)
            Stepper("Local CPU cores · " + String(cpus),value:$cpus,in:1...max(cpus,(Int(options["host"]["cores"].display) ?? 3)-2))
            Stepper("Local memory · " + String(memory) + " GB",value:$memory,in:2...max(memory,(Int(options["host"]["memoryGb"].display) ?? 4)/2))
            Text("CPU and memory apply when you next set up a local computer.").font(.caption).foregroundStyle(.secondary)
            Stepper("Local desktops · " + String(screens),value:$screens,in:1...4)
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Save") {
                busy = true; Task { defer { busy = false }; do {
                    let _:Receipt = try await model.request("computer/settings",["idleSuspendMinutes":idle,"autoWake":wake,"localCpus":cpus,"localMemoryGb":memory,"localMaxScreens":screens],method:"PUT")
                    dismiss()
                } catch { model.report(error) } }
            }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(busy || !(0...1440).contains(idle)) }
        }.formStyle(SquareForm()).settingsTypography().padding(22).background(Color.detailBody)
        #if os(macOS)
        .frame(width:560)
        #endif
    }
}

private struct BrowserStatusDTO: Decodable {
    let available: Bool
    let executablePath: String?
    let activeSessions: Int
    let cdpUrl: String?
}

private struct MacosNativeSettingsDTO: Codable {
    var supported: Bool
    var enabled: Bool
    var calendar: Bool
    var reminders: Bool
    var notes: Bool
    var contacts: Bool
    var shortcuts: Bool
    var clipboard: Bool
    var finder: Bool?
    var mail: Bool?
}

struct StructuredBrowserAndMacosPanel: View {
    @ChatModel private var model: ChatStore
    @State private var browser: BrowserStatusDTO?
    @State private var cdpUrl = ""
    @State private var macos: MacosNativeSettingsDTO?
    @State private var feedback = ""
    @State private var busy = false

    private func load() async {
        do {
            let b: BrowserStatusDTO = try await model.request("browser/status")
            let m: MacosNativeSettingsDTO = try await model.request("macos-native")
            if !Task.isCancelled {
                browser = b
                cdpUrl = b.cdpUrl ?? ""
                macos = m
            }
        } catch {
            if !Task.isCancelled { feedback = error.localizedDescription }
        }
    }

    private func saveMacos(_ next: MacosNativeSettingsDTO) {
        macos = next
        Task {
            do {
                let updated: MacosNativeSettingsDTO = try await model.request("macos-native", [
                    "enabled": next.enabled,
                    "calendar": next.calendar,
                    "reminders": next.reminders,
                    "notes": next.notes,
                    "contacts": next.contacts,
                    "shortcuts": next.shortcuts,
                    "clipboard": next.clipboard,
                    "finder": next.finder ?? true,
                    "mail": next.mail ?? false
                ], method: "PUT")
                macos = updated
            } catch {
                model.report(error)
            }
        }
    }

    private func saveCdp() {
        busy = true
        feedback = ""
        Task {
            defer { busy = false }
            do {
                let updated: BrowserStatusDTO = try await model.request("browser/config", ["cdpUrl": cdpUrl], method: "PUT")
                browser = updated
                feedback = cdpUrl.isEmpty ? "Using local Chrome/Chromium." : "Custom CDP endpoint saved."
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 8) {
                ActionRow(centered: false) {
                    Text("# Structured Browser Automation (CDP)").font(.systemLabel).foregroundStyle(.secondary)
                    Text("DOM accessibility refs (e1, e2…), structured extraction, and Vault domain-matched login autofill.")
                        .font(.caption).foregroundStyle(.secondary)
                } actions: {
                    if let browser {
                        Text(browser.available ? "READY" : "UNAVAILABLE")
                            .font(.caption.monospaced())
                            .foregroundStyle(browser.available ? Color.primary : Color.red)
                    }
                }
                if let browser {
                    if let exe = browser.executablePath, !exe.isEmpty {
                        Text("Browser: " + exe).font(.caption.monospaced()).foregroundStyle(.secondary)
                    }
                    Text("Active agent tabs: \(browser.activeSessions)").font(.caption.monospaced()).foregroundStyle(.secondary)
                    DisclosureGroup("Remote CDP endpoint (optional)") {
                        HStack(spacing: 8) {
                            TextField("http://127.0.0.1:9222 or ws://...", text: $cdpUrl).verbatimInput()
                            Button("Save") { saveCdp() }.disabled(busy)
                        }.padding(.top, 6)
                    }
                } else {
                    ProgressView()
                }
            }
            .padding(16)
            .detailSurface()

            VStack(alignment: .leading, spacing: 8) {
                ActionRow(centered: false) {
                    Text("# Native macOS Integration & Quick-Bar").font(.systemLabel).foregroundStyle(.secondary)
                    Text("Let agents read/write Apple Calendar, Reminders, Notes, Contacts, Shortcuts, Clipboard, Finder/Spotlight, and Apple Mail. On the Mac, press ⌘⇧Space anywhere to open Quick-Bar.")
                        .font(.caption).foregroundStyle(.secondary)
                } actions: {
                    if ChatStore.supportsLocalMacSettings {
                        Button("Open Quick-Bar") { model.openQuickBar() }
                    }
                }

                if let m = macos {
                    if !m.supported {
                        Text("Native macOS tools are only available when running Kanto Server on macOS.")
                            .font(.caption).foregroundStyle(.secondary)
                    } else {
                        Toggle("Enable native macOS tools", isOn: Binding(
                            get: { m.enabled },
                            set: { var n = m; n.enabled = $0; saveMacos(n) }
                        ))
                        DisclosureGroup("Per-app permissions") {
                            VStack(alignment: .leading, spacing: 8) {
                                Toggle("Apple Calendar (list & create events)", isOn: Binding(get: { m.calendar }, set: { var n = m; n.calendar = $0; saveMacos(n) }))
                                Toggle("Apple Reminders (list, create, complete)", isOn: Binding(get: { m.reminders }, set: { var n = m; n.reminders = $0; saveMacos(n) }))
                                Toggle("Apple Notes (search & create notes)", isOn: Binding(get: { m.notes }, set: { var n = m; n.notes = $0; saveMacos(n) }))
                                Toggle("Apple Contacts (search contacts)", isOn: Binding(get: { m.contacts }, set: { var n = m; n.contacts = $0; saveMacos(n) }))
                                Toggle("Apple Shortcuts (list & run)", isOn: Binding(get: { m.shortcuts }, set: { var n = m; n.shortcuts = $0; saveMacos(n) }))
                                Toggle("macOS Clipboard (read & write)", isOn: Binding(get: { m.clipboard }, set: { var n = m; n.clipboard = $0; saveMacos(n) }))
                                Toggle("Finder & Spotlight (search, list, reveal, move)", isOn: Binding(get: { m.finder ?? true }, set: { var n = m; n.finder = $0; saveMacos(n) }))
                                Toggle("Apple Mail (search & read messages)", isOn: Binding(get: { m.mail ?? false }, set: { var n = m; n.mail = $0; saveMacos(n) }))
                            }
                            .padding(.top, 6)
                            .disabled(!m.enabled)
                        }
                    }
                } else {
                    ProgressView()
                }
                if !feedback.isEmpty {
                    Text(feedback).font(.caption).foregroundStyle(.secondary)
                }
            }
            .padding(16)
            .detailSurface()
        }
        .task { await load() }
        .onChange(of: model.deviceTick) { _, _ in Task { await load() } }
    }
}

