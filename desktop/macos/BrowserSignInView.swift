#if os(iOS)
import UIKit
#else
import AppKit
#endif
import SwiftUI

private struct LiveBrowserFrameDTO: Decodable {
    let active: Bool
    let url: String
    let title: String
    let width: Double
    let height: Double
    let dataUrl: String?
}

private struct SavedBrowserSitesDTO: Decodable {
    struct Site: Decodable, Identifiable {
        let domain: String
        let cookies: Int
        var id: String { domain }
    }
    let sites: [Site]
}

struct BrowserSignInView: View {
    @ChatModel private var model: ChatStore
    @State private var urlInput = "https://github.com/login"
    @State private var frame: LiveBrowserFrameDTO?
    @State private var sites: [SavedBrowserSitesDTO.Site] = []
    @State private var textInput = ""
    @State private var busy = false
    @State private var errorMsg = ""
    @State private var infoMsg = ""

    private let quickSites: [(String, String)] = [
        ("Google", "https://accounts.google.com"),
        ("GitHub", "https://github.com/login"),
        ("X", "https://x.com/i/flow/login"),
        ("Amazon", "https://www.amazon.co.uk/ap/signin"),
        ("Notion", "https://www.notion.so/login"),
        ("LinkedIn", "https://www.linkedin.com/login"),
    ]

    private func decodeImage(_ dataUrl: String?) -> Image? {
        guard let dataUrl, let comma = dataUrl.firstIndex(of: ",") else { return nil }
        let b64 = String(dataUrl[dataUrl.index(after: comma)...])
        guard let data = Data(base64Encoded: b64) else { return nil }
        #if os(iOS)
        return UIImage(data: data).map { Image(uiImage: $0) }
        #else
        return NSImage(data: data).map { Image(nsImage: $0) }
        #endif
    }

    private func loadSites() async {
        if let res: SavedBrowserSitesDTO = try? await model.request("browser/live/sites") {
            sites = res.sites
        }
    }

    private func openUrl(_ raw: String) async {
        let target = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !target.isEmpty else { return }
        busy = true
        errorMsg = ""
        infoMsg = ""
        defer { busy = false }
        do {
            let f: LiveBrowserFrameDTO = try await model.request("browser/live/open", ["url": target])
            frame = f
            if !f.url.isEmpty { urlInput = f.url }
            await loadSites()
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    private func sendInput(_ payload: [String: Any]) async {
        errorMsg = ""
        do {
            let f: LiveBrowserFrameDTO = try await model.request("browser/live/input", payload)
            frame = f
            if !f.url.isEmpty { urlInput = f.url }
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    private func closeLive() async {
        busy = true
        defer { busy = false }
        do {
            let _: Receipt = try await model.request("browser/live/close", [:])
            frame = nil
            infoMsg = "Browser closed. Your logins and cookies stay saved for all agents."
            await loadSites()
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    private func clearSite(_ domain: String) async {
        do {
            let _: Receipt = try await model.request("browser/live/clear-site", ["domain": domain])
            sites.removeAll { $0.domain == domain }
            infoMsg = "Cleared saved session for \(domain)."
        } catch {
            errorMsg = error.localizedDescription
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 10) {
                    Text("Sign in once (Persistent Browser)").font(.headline)
                    Text("Sign into any website — including 2FA prompts — inside Kanto's persistent browser profile. Agents automatically reuse these sessions when using browser tools.")
                        .font(.caption).foregroundStyle(.secondary)

                    if !errorMsg.isEmpty { Text(errorMsg).font(.caption).foregroundStyle(.red) }
                    if !infoMsg.isEmpty { Text(infoMsg).font(.caption).foregroundStyle(.green) }

                    ActionRow(minimum: 300) {
                        TextField("https://example.com/login", text: $urlInput)
                            .verbatimInput().accessibilityLabel("Website address")
                            .frame(minWidth: 0, idealWidth: 300, maxWidth: .infinity)
                            .onSubmit { Task { await openUrl(urlInput) } }
                    } actions: {
                        Button(frame?.active == true ? "Go" : "Open live browser") {
                            Task { await openUrl(urlInput) }
                        }
                        .buttonStyle(RoomControlStyle(primary: true))
                        .disabled(busy)
                        if frame?.active == true {
                            Button("Done & save") { Task { await closeLive() } }
                                .buttonStyle(RoomControlStyle())
                                .disabled(busy)
                        }
                    }

                    FlowLayout(spacing: 6) {
                        ForEach(quickSites, id: \.0) { label, url in
                            Button {
                                urlInput = url
                                Task { await openUrl(url) }
                            } label: {
                                HStack(spacing: 6) {
                                    ServiceMark(id: label, size: 16)
                                    Text(label)
                                }
                            }
                            .buttonStyle(RoomControlStyle())
                            .disabled(busy)
                        }
                    }

                    if let f = frame, f.active, let img = decodeImage(f.dataUrl) {
                        FlowLayout(spacing: 6) {
                            Button("Back") { Task { await sendInput(["type": "back"]) } }.buttonStyle(RoomControlStyle())
                            Button("Reload") { Task { await sendInput(["type": "reload"]) } }.buttonStyle(RoomControlStyle())
                            Button("Tab") { Task { await sendInput(["type": "key", "key": "Tab"]) } }.buttonStyle(RoomControlStyle())
                            Button("Enter") { Task { await sendInput(["type": "key", "key": "Enter"]) } }.buttonStyle(RoomControlStyle())
                            Button("Backspace") { Task { await sendInput(["type": "key", "key": "Backspace"]) } }.buttonStyle(RoomControlStyle())
                        }
                        Text(f.title.isEmpty ? f.url : f.title).font(.caption).foregroundStyle(.secondary).lineLimit(1)

                        GeometryReader { geo in
                            img
                                .resizable()
                                .aspectRatio(contentMode: .fit)
                                .frame(width: geo.size.width)
                                .contentShape(Rectangle())
                                .onTapGesture { loc in
                                    let scaleX = f.width / max(1, geo.size.width)
                                    let renderedH = geo.size.width * (f.height / max(1, f.width))
                                    let scaleY = f.height / max(1, renderedH)
                                    Task { await sendInput(["type": "click", "x": loc.x * scaleX, "y": loc.y * scaleY]) }
                                }
                        }
                        .aspectRatio(f.width / max(1, f.height), contentMode: .fit)
                        .border(Color.primary.opacity(0.2))

                        Text("Select a field in the page above, then type your email, password or 2FA code here.")
                            .font(.caption).foregroundStyle(.secondary)
                        HStack(spacing: 8) {
                            TextField("Text for the selected field", text: $textInput)
                                .verbatimInput()
                                .onSubmit {
                                    let txt = textInput
                                    textInput = ""
                                    Task { await sendInput(["type": "text", "text": txt]) }
                                }
                            Button("Type") {
                                let txt = textInput
                                textInput = ""
                                Task { await sendInput(["type": "text", "text": txt]) }
                            }
                            .buttonStyle(RoomControlStyle(primary: true))
                            .disabled(textInput.isEmpty)
                        }
                    }
                }
                .padding(16)
                .detailSurface()

                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Saved signed-in sites").font(.headline)
                        Spacer()
                        Button("Refresh") { Task { await loadSites() } }.buttonStyle(RoomControlStyle())
                    }
                    if sites.isEmpty {
                        EmptyStateCard(
                            symbol: "globe",
                            title: "No saved browser sessions yet",
                            detail: "Open any site above to sign in once.",
                            compact: true,
                            framed: false
                        )
                    } else {
                        ForEach(sites) { site in
                            ActionRow(minimum: 160) {
                                HStack(spacing: 6) {
                                    ServiceMark(id: site.domain, kind: .site, size: 16)
                                    Text(site.domain).font(.system(size: 13, weight: .medium))
                                }
                                Text("\(site.cookies) cookie\(site.cookies == 1 ? "" : "s")").font(.caption).foregroundStyle(.secondary)
                            } actions: {
                                Button("Open") {
                                    let u = "https://\(site.domain)"
                                    urlInput = u
                                    Task { await openUrl(u) }
                                }.buttonStyle(RoomControlStyle())
                                Button("Sign out") { Task { await clearSite(site.domain) } }.buttonStyle(RoomControlStyle())
                            }
                            .padding(.vertical, 4)
                        }
                    }
                }
                .padding(16)
                .detailSurface()
            }
            .padding(2)
            .padding(.bottom, 28)
        }
        .task {
            if let f: LiveBrowserFrameDTO = try? await model.request("browser/live/frame"), f.active {
                frame = f
                if !f.url.isEmpty { urlInput = f.url }
            }
            await loadSites()
        }
        .task(id: frame?.active) {
            guard frame?.active == true else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(1200))
                if let f: LiveBrowserFrameDTO = try? await model.request("browser/live/frame") {
                    frame = f
                    if !f.active { break }
                }
            }
        }
    }
}

struct ComposerQuickPillsView: View {
    @ChatModel private var model: ChatStore
    let agent: Agent
    let chat: Chat
    @State private var autonomyMode = "ask"
    @State private var busy = false
    @State private var showModelSheet = false
    @State private var showBrowserSheet = false

    private struct AutonomyEnvelope: Decodable {
        struct Profile: Decodable { let mode: String? }
        let effective: [String: Profile]?
    }

    private var auto: Bool { chatUsesAuto(agentAuto: agent.autoModel, override: chat.modelOverride) }
    private var activeProvider: String {
        let override = chat.modelOverride?.string("provider") ?? ""
        return auto ? "auto" : override.isEmpty ? agent.provider : override
    }
    private var activeModel: String {
        if auto { return "Auto" }
        let ov = chat.modelOverride?.string("model") ?? ""
        if !ov.isEmpty { return ov }
        return agent.model.isEmpty ? "Select model" : agent.model
    }
    private var activeEffort: String {
        let ov = chat.modelOverride?.string("effort") ?? ""
        return ov.isEmpty ? (auto ? "" : agent.effort) : ov
    }

    private var autonomyLabel: String {
        switch autonomyMode {
        case "full_auto": return "Full Auto"
        case "workspace_auto": return "Auto"
        default: return "Ask"
        }
    }

    private func cycleAutonomy() async {
        guard !busy else { return }
        let order = ["ask", "workspace_auto", "full_auto"]
        let idx = order.firstIndex(of: autonomyMode) ?? 0
        let next = order[(idx + 1) % order.count]
        let prev = autonomyMode
        autonomyMode = next
        busy = true
        defer { busy = false }
        do {
            let _: Receipt = try await model.request("autonomy/\(agent.id)", ["mode": next], method: "PUT")
        } catch {
            autonomyMode = prev
            model.report(error)
        }
    }

    var body: some View {
        HStack(spacing: 6) {
            Button { showModelSheet = true } label: {
                HStack(spacing: 4) {
                    ServiceMark(id: activeProvider, kind: .provider, size: 14)
                    Text(activeModel).lineLimit(1)
                    if !activeEffort.isEmpty {
                        Text("· \(activeEffort)").foregroundStyle(.secondary)
                    }
                }
                .font(.system(size: 11, design: .monospaced))
                .padding(.horizontal, 7).padding(.vertical, 3)
                .border(Color.primary.opacity(0.18))
            }
            .buttonStyle(.plain)
            .help("Change model or reasoning effort")

            Button { Task { await cycleAutonomy() } } label: {
                HStack(spacing: 4) {
                    Image(systemName: "shield").font(.system(size: 10))
                    Text(autonomyLabel)
                }
                .font(.system(size: 11, design: .monospaced))
                .padding(.horizontal, 7).padding(.vertical, 3)
                .border(Color.primary.opacity(0.18))
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .help("Switch autonomy preset (Ask → Auto → Full Auto)")

            Button { showBrowserSheet = true } label: {
                HStack(spacing: 4) {
                    Image(systemName: "globe").font(.system(size: 10))
                    Text("Browser Sign-In")
                }
                .font(.system(size: 11, design: .monospaced))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 7).padding(.vertical, 3)
                .border(Color.primary.opacity(0.14))
            }
            .buttonStyle(.plain)
            .help("Sign into websites once in Kanto's persistent browser")

            Spacer(minLength: 0)
        }
        .padding(.top, 2)
        .sheet(isPresented: $showModelSheet) {
            AgentEditor(agent: agent, initial: "Model")
        }
        .sheet(isPresented: $showBrowserSheet) {
            VStack(spacing: 0) {
                HStack {
                    Text("Browser Sign-In").font(.headline)
                    Spacer()
                    Button("Done") { showBrowserSheet = false }.buttonStyle(RoomControlStyle())
                }
                .padding(14)
                Divider()
                BrowserSignInView().padding(14)
            }
            #if os(macOS)
            .frame(minWidth: 720, idealWidth: 900, minHeight: 540, idealHeight: 680)
            #endif
        }
        .task(id: agent.id) {
            if let res: AutonomyEnvelope = try? await model.request("autonomy") {
                autonomyMode = res.effective?[agent.id]?.mode ?? "ask"
            }
        }
    }
}

struct QuickAutomationBarView: View {
    @ChatModel private var model: ChatStore
    let onCreated: (String) -> Void
    @State private var prompt = ""
    @State private var selectedAgentId = ""
    @State private var busy = false
    @State private var statusMsg = ""
    @State private var isError = false

    private struct AutomationCreatedDTO: Decodable {
        let kind: String
        let summary: String
    }

    private func submit() async {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !busy else { return }
        busy = true
        statusMsg = ""
        isError = false
        defer { busy = false }
        let fallbackAgent = model.workspace?.agents.first(where: \.isMain)?.id ?? model.workspace?.agents.first?.id ?? ""
        let aid = selectedAgentId.isEmpty ? fallbackAgent : selectedAgentId
        do {
            let res: AutomationCreatedDTO = try await model.request("automations/from-prompt", [
                "description": trimmed,
                "agentId": aid,
            ])
            prompt = ""
            statusMsg = res.summary
            onCreated(res.kind)
        } catch {
            isError = true
            statusMsg = error.localizedDescription
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("# Describe an automation in plain English")
                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                .foregroundStyle(.secondary)
            ActionRow(minimum: 300) {
                TextField("Every day at 8am check my inbox", text: $prompt)
                    .textFieldStyle(.plain)
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .background(Color.canvas)
                    .border(Color.primary.opacity(0.22))
                    .accessibilityLabel("Describe an automation")
                    .onSubmit { Task { await submit() } }
            } actions: {
                Button(busy ? "Creating…" : "Automate") {
                    Task { await submit() }
                }
                .buttonStyle(RoomControlStyle(primary: true))
                .disabled(busy || prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if !statusMsg.isEmpty {
                Text(statusMsg).font(.caption).foregroundStyle(isError ? .red : .green)
            }
        }
        .padding(12)
        .detailSurface()
    }
}
