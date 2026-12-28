import SwiftUI

enum ClientDeviceIdentity {
    #if os(iOS)
    private static let idKey = "kano.phoneDeviceID"
    static let kind = "iPhone"
    #else
    private static let idKey = "kano.client.deviceId"
    static let kind = "Mac"
    #endif
    private static let nameKey = "kano.client.deviceName"

    static let id: String = {
        if let existing = UserDefaults.standard.string(forKey: idKey), !existing.isEmpty {
            return existing
        }
        #if os(iOS)
        let fresh = UUID().uuidString
        #else
        let fresh = "mac-" + UUID().uuidString.prefix(12).lowercased()
        #endif
        UserDefaults.standard.set(fresh, forKey: idKey)
        return fresh
    }()

    private static let defaultHostName: String = {
        #if os(iOS)
        return "Kanto on iPhone"
        #else
        let raw = ProcessInfo.processInfo.hostName.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleaned = raw.hasSuffix(".local") ? String(raw.dropLast(6)) : raw
        return cleaned.isEmpty ? "Mac (App)" : cleaned
        #endif
    }()

    private static var cachedCustomName: String? = {
        let s = UserDefaults.standard.string(forKey: nameKey)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return s.isEmpty ? nil : s
    }()

    static var name: String {
        cachedCustomName ?? defaultHostName
    }

    static let platform = "macos-app"

    static func setCustomName(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            cachedCustomName = nil
            UserDefaults.standard.removeObject(forKey: nameKey)
        } else {
            let capped = String(trimmed.prefix(80))
            cachedCustomName = capped
            UserDefaults.standard.set(capped, forKey: nameKey)
        }
    }
}

struct DeviceActionPayload: Decodable, Identifiable {
    let id: String
    let targetDeviceId: String?
    let targetName: String?
    let action: String
    let url: String?
    let text: String?
    let title: String?
    let body: String?
    let chatId: String?
    let agentId: String?
    let createdAt: Double
}

struct DevicesOverviewDTO: Decodable {
    struct HostInfo: Decodable {
        let hostname, platform, arch, user, home: String
        let publicUrl: String?
    }
    struct TailscalePeerDTO: Decodable, Identifiable {
        let id, hostname, dnsName, os: String
        let ips: [String]
        let online, active, isSelf, alreadyPaired: Bool
        let lastSeen: String?
    }
    struct TailscaleStatusDTO: Decodable {
        let installed, running: Bool
        let backendState: String
        let selfPeer: TailscalePeerDTO?
        let peers: [TailscalePeerDTO]
        let error: String?
        enum CodingKeys: String, CodingKey {
            case installed, running, backendState, peers, error
            case selfPeer = "self"
        }
    }
    struct ConnectedClientDTO: Decodable, Identifiable {
        let id, name, platform, userAgent: String
        let activeChatId: String?
        let connectedAt, lastSeenAt: Double
    }
    struct RemoteDeviceDTO: Decodable, Identifiable {
        let id, name, kind, host, username, sshKeyPath, workspacePath, os, notes, lastStatus: String
        let port: Int
        let tags: [String]
        let allowShell, allowFiles: Bool
        let lastSeenAt: Double?
        let lastError: String?
        let createdAt, updatedAt: Double
    }
    struct AuthSessionDTO: Decodable, Identifiable {
        let id, label: String
        let createdAt, expiresAt: Double
        let current: Bool
    }
    let host: HostInfo
    let tailscale: TailscaleStatusDTO
    let clients: [ConnectedClientDTO]
    let remoteDevices: [RemoteDeviceDTO]
    let sessions: [AuthSessionDTO]
}

struct DevicePingResponse: Decodable {
    let ok: Bool
    let latencyMs: Int?
    let output: String?
    let error: String?
}

struct DeviceHandoffBanner: View {
    let action: DeviceActionPayload
    let onDismiss: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: action.action == "open_url" ? "arrow.up.right.square" : action.action == "clipboard" ? "doc.on.clipboard" : "bell")
                .font(.system(size: 13))
            VStack(alignment: .leading, spacing: 2) {
                Text(action.title ?? (action.action == "open_url" ? "Link handoff" : action.action == "clipboard" ? "Clipboard handoff" : "Device notice"))
                    .font(.system(size: 12.5, weight: .semibold, design: .monospaced))
                let detail = action.body ?? action.url ?? action.text ?? ""
                if !detail.isEmpty {
                    Text(detail)
                        .font(.system(size: 12, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer()
            if action.action == "open_url", let raw = action.url, let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                Button("Open") {
                    openExternalURL(url)
                    onDismiss()
                }
            }
            if action.action == "clipboard", let clip = action.text, !clip.isEmpty {
                Button("Copy") {
                    copyChatText(clip)
                    onDismiss()
                }
            }
            Button {
                onDismiss()
            } label: {
                Image(systemName: "xmark").frame(width: 24, height: 24).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss handoff")
            .help("Dismiss handoff")
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(Color.floating)
        .overlay(alignment: .bottom) {
            Rectangle()
                .strokeBorder(Color.primary.opacity(0.6), style: StrokeStyle(lineWidth: 1, dash: [2, 3]))
                .frame(height: 1)
        }
    }
}

struct DevicesSettingsView: View {
    @ChatModel private var model: ChatStore
    @State private var overview: DevicesOverviewDTO?
    @State private var loading = false
    @State private var loadError = ""
    @State private var statusMessage = ""
    @State private var pingResults: [String: String] = [:]

    @State private var localName = ClientDeviceIdentity.name
    @State private var renamingLocal = false
    @State private var showPairForm = false
    @State private var showAdvancedPair = false

    @State private var devName = ""
    @State private var devKind = "mac"
    @State private var devHost = ""
    @State private var devPort = "22"
    @State private var devUser = ""
    @State private var devKeyPath = ""
    @State private var devWorkspace = ""
    @State private var devNotes = ""
    @State private var devAllowShell = true
    @State private var devAllowFiles = true
    @State private var busy = false
    @State private var removingDevice: DevicesOverviewDTO.RemoteDeviceDTO?

    private func statusLabel(_ raw: String) -> String {
        switch raw.lowercased() {
        case "ok", "online", "connected": return "CONNECTED"
        case "error", "failed", "offline": return "UNREACHABLE"
        case "unknown", "": return "NOT TESTED"
        default: return raw.replacingOccurrences(of: "_", with: " ").uppercased()
        }
    }

    private func reload() async {
        loading = true
        defer { loading = false }
        do {
            overview = try await model.request("devices")
            loadError = ""
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }

    private func addDevice() {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("devices", [
                    "name": devName.trimmingCharacters(in: .whitespacesAndNewlines),
                    "kind": devKind,
                    "host": devHost.trimmingCharacters(in: .whitespacesAndNewlines),
                    "port": Int(devPort) ?? 22,
                    "username": devUser.trimmingCharacters(in: .whitespacesAndNewlines),
                    "sshKeyPath": devKeyPath.trimmingCharacters(in: .whitespacesAndNewlines),
                    "workspacePath": devWorkspace.trimmingCharacters(in: .whitespacesAndNewlines),
                    "notes": devNotes.trimmingCharacters(in: .whitespacesAndNewlines),
                    "allowShell": devAllowShell,
                    "allowFiles": devAllowFiles,
                ])
                devName = ""; devHost = ""; devPort = "22"; devUser = ""; devKeyPath = ""; devWorkspace = ""; devNotes = ""
                showPairForm = false
                showAdvancedPair = false
                statusMessage = "Remote machine paired."
                await reload()
            } catch { model.report(error) }
        }
    }

    private func testSsh(_ id: String) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let res: DevicePingResponse = try await model.request("devices/\(id)/ping", [:])
                if res.ok {
                    let ms = res.latencyMs.map { "\($0)ms" } ?? "ok"
                    pingResults[id] = "SSH ok (\(ms))" + (res.output.map { $0.isEmpty ? "" : " · \($0)" } ?? "")
                } else {
                    pingResults[id] = res.error ?? "SSH failed"
                }
                await reload()
            } catch { model.report(error) }
        }
    }

    private func pingClient(_ client: DevicesOverviewDTO.ConnectedClientDTO) {
        busy = true
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("devices/handoff", [
                    "target": client.id,
                    "action": "notify",
                    "title": "Kanto cross-device ping",
                    "body": "Hello from \(ClientDeviceIdentity.name)! Cross-device handoff to \(client.name) is live.",
                ])
                statusMessage = "Ping sent to \(client.name)."
            } catch { model.report(error) }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if !statusMessage.isEmpty {
                    Text(statusMessage).font(.caption).foregroundStyle(.secondary)
                }
                if !loadError.isEmpty {
                    ActionRow {
                        Text(loadError).font(.caption).foregroundStyle(.red)
                    } actions: {
                        Button("Retry") { Task { await reload() } }.buttonStyle(RoomControlStyle()).disabled(loading)
                    }.padding(12).detailSurface()
                }

                if let d = overview {
                    // Compact Host & Tailscale strip
                    VStack(alignment: .leading, spacing: 8) {
                        ActionRow(minimum: 380) {
                                FlowLayout(spacing: 8) {
                                    Text("HOST").font(.system(size: 10.5, weight: .bold, design: .monospaced)).foregroundStyle(.secondary)
                                    Text(d.host.hostname).font(.system(size: 13, weight: .semibold, design: .monospaced))
                                    Text("\(d.host.platform)/\(d.host.arch) · \(d.host.user)").font(.caption).foregroundStyle(.secondary)
                                }
                                FlowLayout(spacing: 8) {
                                    Text("TAILSCALE").font(.system(size: 10.5, weight: .bold, design: .monospaced)).foregroundStyle(.secondary)
                                    Text(d.tailscale.running ? d.tailscale.backendState : d.tailscale.installed ? "Stopped" : "Not installed")
                                        .font(.caption)
                                    if let dns = d.tailscale.selfPeer?.dnsName, !dns.isEmpty {
                                        Text(dns).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                                    }
                                }
                                if let pub = d.host.publicUrl, !pub.isEmpty {
                                    Text("URL: \(pub)").font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                                }
                        } actions: {
                            Button(renamingLocal ? "Cancel" : "Rename this \(ClientDeviceIdentity.kind)") {
                                renamingLocal.toggle()
                                if renamingLocal { localName = ClientDeviceIdentity.name }
                            }.buttonStyle(RoomControlStyle())
                            Button("Refresh") { Task { await reload() } }
                                .buttonStyle(RoomControlStyle())
                                .disabled(loading)
                        }
                        if renamingLocal {
                            Divider()
                            HStack(spacing: 8) {
                                TextField("Name this \(ClientDeviceIdentity.kind)", text: $localName)
                                Button("Save name") {
                                    ClientDeviceIdentity.setCustomName(localName)
                                    localName = ClientDeviceIdentity.name
                                    renamingLocal = false
                                    statusMessage = "This \(ClientDeviceIdentity.kind) is now called \"\(localName)\". Reopen Kanto Bot to show the new name everywhere."
                                }.buttonStyle(RoomControlStyle(primary: true))
                            }
                        }
                    }
                    .padding(14)
                    .detailSurface()

                    // Live connected clients
                    VStack(alignment: .leading, spacing: 0) {
                        Text("# Live connected clients (\(d.clients.count))")
                            .font(.system(size: 11, weight: .medium, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 8)
                        if d.clients.isEmpty {
                            Text("No live clients detected.").font(.caption).foregroundStyle(.secondary)
                                .padding(.horizontal, 14).padding(.bottom, 12)
                        } else {
                            ForEach(Array(d.clients.enumerated()), id: \.element.id) { index, client in
                                if index > 0 { Divider() }
                                ActionRow(minimum: 180) {
                                        FlowLayout(spacing: 6) {
                                            Text(client.name).font(.system(size: 13, weight: .medium, design: .monospaced))
                                            if client.id == ClientDeviceIdentity.id {
                                                Text("THIS \(ClientDeviceIdentity.kind.uppercased())")
                                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                                    .border(Color.primary.opacity(0.4))
                                            }
                                        }
                                        Text(client.platform).font(.caption).foregroundStyle(.secondary)
                                } actions: {
                                    Button("Test ping") { pingClient(client) }
                                        .buttonStyle(RoomControlStyle())
                                        .disabled(busy)
                                }
                                .padding(.horizontal, 14).padding(.vertical, 9)
                            }
                        }
                    }
                    .detailSurface()

                    // Paired remote machines
                    VStack(alignment: .leading, spacing: 0) {
                        ActionRow {
                            Text("# Paired remote machines (\(d.remoteDevices.count))")
                                .font(.system(size: 11, weight: .medium, design: .monospaced))
                                .foregroundStyle(.secondary)
                        } actions: {
                            Button(showPairForm ? "Close" : "+ Pair machine") {
                                showPairForm.toggle()
                            }.buttonStyle(RoomControlStyle(primary: !showPairForm && d.remoteDevices.isEmpty))
                        }
                        .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 8)

                        if showPairForm {
                            Divider()
                            VStack(alignment: .leading, spacing: 10) {
                                SquareChoices(label: "Kind", selection: $devKind, options: [
                                    ("mac", "Mac"), ("linux", "Linux"), ("windows", "Windows"), ("server", "Server"), ("vps", "VPS"), ("other", "Other")
                                ])
                                FieldColumns(minimum: 250) {
                                    TextField("Name (e.g. MacBook Pro)", text: $devName)
                                    TextField("Host or Tailscale DNS", text: $devHost).verbatimInput()
                                }
                                ActionRow(minimum: 170) {
                                    TextField("SSH username", text: $devUser).verbatimInput()
                                } actions: {
                                    Button(showAdvancedPair ? "Hide SSH options" : "+ SSH options") {
                                        showAdvancedPair.toggle()
                                    }.buttonStyle(RoomControlStyle())
                                }
                                if showAdvancedPair {
                                    FieldColumns(minimum: 250) {
                                        LabelledField(label: "Port", text: $devPort, prompt: "22")
                                        LabelledField(label: "SSH key path", text: $devKeyPath, prompt: "Optional")
                                        LabelledField(label: "Workspace path", text: $devWorkspace, prompt: "Optional")
                                    }.verbatimInput()
                                    TextField("Notes (optional)", text: $devNotes)
                                    FlowLayout(spacing: 16, lineSpacing: 4) {
                                        Toggle("Allow shell commands", isOn: $devAllowShell)
                                        Toggle("Allow file operations", isOn: $devAllowFiles)
                                    }.font(.caption)
                                }
                                FlowLayout(spacing: 8) {
                                    Button("Pair remote machine") { addDevice() }
                                        .buttonStyle(RoomControlStyle(primary: true))
                                        .disabled(busy || devName.trimmingCharacters(in: .whitespaces).isEmpty || devHost.trimmingCharacters(in: .whitespaces).isEmpty)
                                    Button("Cancel") { showPairForm = false }
                                        .buttonStyle(RoomControlStyle())
                                }
                            }
                            .padding(14)
                            .background(Color.canvas.opacity(0.6))
                        }

                        if d.remoteDevices.isEmpty {
                            if !showPairForm {
                                EmptyStateCard(
                                    symbol: "network",
                                    title: "No remote SSH/Tailscale machines paired yet",
                                    compact: true,
                                    framed: false
                                )
                            }
                        } else {
                            ForEach(Array(d.remoteDevices.enumerated()), id: \.element.id) { index, dev in
                                Divider()
                                let addr = (dev.username.isEmpty ? "" : "\(dev.username)@") + dev.host + (dev.port != 22 ? ":\(dev.port)" : "")
                                DisclosureGroup {
                                    VStack(alignment: .leading, spacing: 8) {
                                        Text(addr + (dev.workspacePath.isEmpty ? "" : " · cwd \(dev.workspacePath)"))
                                            .font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                                        if !dev.notes.isEmpty {
                                            Text(dev.notes).font(.caption).foregroundStyle(.secondary)
                                        }
                                        if let err = dev.lastError, !err.isEmpty {
                                            Text(err).font(.caption).foregroundStyle(.red)
                                        }
                                        if let res = pingResults[dev.id] {
                                            Text(res).font(.caption).foregroundStyle(.secondary)
                                        }
                                        FlowLayout(spacing: 16) {
                                            Toggle("Allow shell", isOn: Binding(
                                                get: { dev.allowShell },
                                                set: { val in
                                                    busy = true
                                                    Task {
                                                        defer { busy = false }
                                                        do {
                                                            let _: Receipt = try await model.request("devices/\(dev.id)", ["allowShell": val], method: "PATCH")
                                                            await reload()
                                                        } catch { model.report(error) }
                                                    }
                                                }
                                            )).disabled(busy)
                                            Toggle("Allow files", isOn: Binding(
                                                get: { dev.allowFiles },
                                                set: { val in
                                                    busy = true
                                                    Task {
                                                        defer { busy = false }
                                                        do {
                                                            let _: Receipt = try await model.request("devices/\(dev.id)", ["allowFiles": val], method: "PATCH")
                                                            await reload()
                                                        } catch { model.report(error) }
                                                    }
                                                }
                                            )).disabled(busy)
                                            Button("Remove", role: .destructive) {
                                                removingDevice = dev
                                            }.buttonStyle(RoomControlStyle()).disabled(busy)
                                        }.font(.caption)
                                    }.padding(.top, 6)
                                } label: {
                                    ActionRow {
                                            FlowLayout(spacing: 6) {
                                                Text(dev.name).font(.system(size: 13, weight: .semibold, design: .monospaced))
                                                Text(statusLabel(dev.lastStatus))
                                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                                    .border(Color.primary.opacity(0.35))
                                                Text(dev.kind.uppercased())
                                                    .font(.system(size: 10, design: .monospaced))
                                                    .foregroundStyle(.secondary)
                                            }
                                            Text(pingResults[dev.id] ?? addr)
                                                .font(.caption).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.leading)
                                    } actions: {
                                        Button("Test SSH") { testSsh(dev.id) }
                                            .buttonStyle(RoomControlStyle())
                                            .disabled(busy)
                                    }
                                }
                                .padding(.horizontal, 14).padding(.vertical, 10)
                            }
                        }
                    }
                    .detailSurface()
                    .confirmationDialog(
                        "Remove \(removingDevice?.name ?? "this machine")?",
                        isPresented: Binding(get: { removingDevice != nil }, set: { if !$0 { removingDevice = nil } }),
                        presenting: removingDevice
                    ) { dev in
                        Button("Remove machine", role: .destructive) {
                            busy = true
                            Task {
                                defer { busy = false }
                                do {
                                    let _: Receipt = try await model.request("devices/\(dev.id)", nil, method: "DELETE")
                                    statusMessage = "Removed \(dev.name)."
                                    await reload()
                                } catch { model.report(error) }
                            }
                        }
                    } message: { dev in
                        Text("Agents will no longer be able to connect to \(dev.name) over SSH.")
                    }

                    // Tailscale peers (collapsible)
                    if !d.tailscale.peers.isEmpty {
                        DisclosureGroup("Discovered on Tailscale (\(d.tailscale.peers.count))") {
                            VStack(alignment: .leading, spacing: 0) {
                                ForEach(Array(d.tailscale.peers.enumerated()), id: \.element.id) { index, peer in
                                    if index > 0 { Divider() }
                                    ActionRow {
                                            Text("\(peer.hostname) · \(peer.online ? "Online" : "Offline")\(peer.alreadyPaired ? " · Paired" : "")")
                                                .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                                            Text((peer.dnsName.isEmpty ? (peer.ips.first ?? "") : peer.dnsName) + (peer.os.isEmpty ? "" : " · \(peer.os)"))
                                                .font(.caption).foregroundStyle(.secondary)
                                    } actions: {
                                        if !peer.alreadyPaired {
                                            Button("Pre-fill") {
                                                devName = peer.hostname
                                                devHost = peer.dnsName.isEmpty ? (peer.ips.first ?? peer.hostname) : peer.dnsName
                                                if devUser.isEmpty { devUser = d.host.user }
                                                let lowerOs = peer.os.lowercased()
                                                devKind = lowerOs.contains("mac") ? "mac" : lowerOs.contains("win") ? "windows" : "linux"
                                                devNotes = peer.os.isEmpty ? "Tailscale peer" : "Tailscale peer (\(peer.os))"
                                                showPairForm = true
                                                statusMessage = "Pre-filled \(peer.hostname) in the pairing form above."
                                            }.buttonStyle(RoomControlStyle())
                                        }
                                    }
                                    .padding(.vertical, 8)
                                }
                            }.padding(.top, 6)
                        }
                        .padding(14)
                        .detailSurface()
                    }

                    // Signed-in sessions (collapsible)
                    DisclosureGroup("Signed-in sessions (\(d.sessions.count))") {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(d.sessions.enumerated()), id: \.element.id) { index, s in
                                if index > 0 { Divider() }
                                ActionRow {
                                        Text((s.label.isEmpty ? "Browser / App session" : s.label) + (s.current ? " (This session)" : ""))
                                            .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                                        Text(Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened))
                                            .font(.caption).foregroundStyle(.secondary)
                                } actions: {
                                    if !s.current {
                                        Button("Sign out") {
                                            busy = true
                                            Task {
                                                defer { busy = false }
                                                do {
                                                    let _: Receipt = try await model.request("devices/sessions/\(s.id)", nil, method: "DELETE")
                                                    await reload()
                                                } catch { model.report(error) }
                                            }
                                        }.buttonStyle(RoomControlStyle()).disabled(busy)
                                    }
                                }
                                .padding(.vertical, 8)
                            }
                        }.padding(.top, 6)
                    }
                    .padding(14)
                    .detailSurface()
                } else if loading {
                    ProgressView("Loading devices…")
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(2)
            .padding(.bottom, 28)
        }
        .task(id: model.deviceTick) {
            await reload()
        }
    }
}
