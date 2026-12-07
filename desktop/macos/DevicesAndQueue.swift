import AppKit
import SwiftUI

enum ClientDeviceIdentity {
    private static let idKey = "kano.client.deviceId"
    private static let nameKey = "kano.client.deviceName"

    static var id: String {
        if let existing = UserDefaults.standard.string(forKey: idKey), !existing.isEmpty {
            return existing
        }
        let fresh = "mac-" + UUID().uuidString.prefix(12).lowercased()
        UserDefaults.standard.set(fresh, forKey: idKey)
        return fresh
    }

    static var name: String {
        if let custom = UserDefaults.standard.string(forKey: nameKey)?.trimmingCharacters(in: .whitespacesAndNewlines), !custom.isEmpty {
            return custom
        }
        let host = Host.current().localizedName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return host.isEmpty ? "Mac (App)" : host
    }

    static let platform = "macos-app"

    static func setCustomName(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
            UserDefaults.standard.removeObject(forKey: nameKey)
        } else {
            UserDefaults.standard.set(String(trimmed.prefix(80)), forKey: nameKey)
        }
    }
}

struct QueuedPromptItem: Decodable, Identifiable {
    let id: String
    let chatId: String
    let agentId: String?
    let text: String
    let attachmentIds: [String]
    let attachments: [FileAttachment]
    let autoSend: Bool
    let originDevice: String?
    let createdAt: Double
}

struct QueueListResponse: Decodable {
    let items: [QueuedPromptItem]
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

struct PromptQueueTray: View {
    let chatId: String
    let items: [QueuedPromptItem]
    let busy: Bool
    let onRunOne: (QueuedPromptItem) -> Void
    let onEdit: (QueuedPromptItem) -> Void
    let onRemove: (QueuedPromptItem) -> Void
    let onRunAll: () -> Void
    let onClearAll: () -> Void
    @State private var confirmingClear = false

    var body: some View {
        if !items.isEmpty {
            let hasStaged = items.contains { !$0.autoSend }
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Text("PROMPT QUEUE · \(items.count)")
                        .font(.system(size: 11, weight: .bold, design: .monospaced))
                    Text(busy ? "auto-runs next when current reply finishes" : hasStaged ? "staged in queue · press Run or send a message" : "waiting to run")
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                    Spacer()
                    if !busy {
                        Button {
                            onRunAll()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "play.fill").font(.system(size: 9))
                                Text("Run queue")
                            }
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .foregroundStyle(Color.canvas)
                            .background(Color.primary)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if items.count > 1 {
                        Button {
                            confirmingClear = true
                        } label: {
                            Text("Clear")
                                .font(.system(size: 11, design: .monospaced))
                                .padding(.horizontal, 7).padding(.vertical, 3)
                                .background(Color.canvas)
                                .border(Color.primary.opacity(0.28))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }

                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    Text("#\(idx + 1) IN QUEUE")
                                        .font(.system(size: 11, weight: .bold, design: .monospaced))
                                    Text(item.autoSend ? "runs next" : "staged")
                                        .font(.system(size: 10.5, design: .monospaced))
                                        .foregroundStyle(.secondary)
                                        .padding(.horizontal, 5).padding(.vertical, 1)
                                        .overlay {
                                            Rectangle()
                                                .strokeBorder(Color.primary.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                                        }
                                    if let origin = item.originDevice, !origin.isEmpty {
                                        Text("from \(origin)")
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(.secondary)
                                            .lineLimit(1)
                                            .truncationMode(.tail)
                                    }
                                    Spacer()
                                    Button {
                                        onRunOne(item)
                                    } label: {
                                        HStack(spacing: 3) {
                                            Image(systemName: "play.fill").font(.system(size: 9))
                                            Text("Run")
                                        }
                                        .font(.system(size: 11, design: .monospaced))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(Color.canvas)
                                        .border(Color.primary.opacity(0.28))
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .help("Run now")

                                    Button {
                                        onEdit(item)
                                    } label: {
                                        HStack(spacing: 3) {
                                            Image(systemName: "pencil").font(.system(size: 9))
                                            Text("Edit")
                                        }
                                        .font(.system(size: 11, design: .monospaced))
                                        .padding(.horizontal, 6).padding(.vertical, 2)
                                        .background(Color.canvas)
                                        .border(Color.primary.opacity(0.28))
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .help("Move back to composer to edit")

                                    Button {
                                        onRemove(item)
                                    } label: {
                                        Image(systemName: "xmark")
                                            .font(.system(size: 10))
                                            .frame(width: 22, height: 20)
                                            .background(Color.canvas)
                                            .border(Color.primary.opacity(0.28))
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Remove queued prompt")
                                    .help("Remove from queue")
                                }
                                if !item.text.isEmpty {
                                    Text(item.text)
                                        .font(.system(size: 13, design: .monospaced))
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                        .textSelection(.enabled)
                                }
                                if !item.attachments.isEmpty {
                                    ScrollView(.horizontal, showsIndicators: false) {
                                        HStack(spacing: 6) {
                                            ForEach(item.attachments) { file in
                                                HStack(spacing: 4) {
                                                    Image(systemName: "doc").font(.system(size: 10))
                                                    Text(file.name)
                                                        .font(.system(size: 11, design: .monospaced))
                                                        .lineLimit(1)
                                                        .truncationMode(.middle)
                                                }
                                                .foregroundStyle(.secondary)
                                                .padding(.horizontal, 6).padding(.vertical, 2)
                                                .overlay {
                                                    Rectangle()
                                                        .strokeBorder(Color.primary.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                            .padding(.horizontal, 10).padding(.vertical, 8)
                            .background(Color.floating)
                            .overlay {
                                Rectangle()
                                    .strokeBorder(Color.primary.opacity(0.75), style: StrokeStyle(lineWidth: 1.5, dash: [2, 3]))
                                    .allowsHitTesting(false)
                            }
                        }
                    }
                }
                .frame(maxHeight: 200)
            }
            .padding(.horizontal, 16)
            .padding(.top, 4)
            .confirmationDialog("Clear all \(items.count) queued prompts?", isPresented: $confirmingClear) {
                Button("Clear queue", role: .destructive) { onClearAll() }
            }
        }
    }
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
                    NSWorkspace.shared.open(url)
                    onDismiss()
                }
            }
            if action.action == "clipboard", let clip = action.text, !clip.isEmpty {
                Button("Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(clip, forType: .string)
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
    @EnvironmentObject private var model: Model
    @State private var overview: DevicesOverviewDTO?
    @State private var loading = false
    @State private var loadError = ""
    @State private var statusMessage = ""
    @State private var pingResults: [String: String] = [:]

    @State private var localName = ClientDeviceIdentity.name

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
                    "title": "Kano cross-device ping",
                    "body": "Hello from \(ClientDeviceIdentity.name)! Cross-device handoff to \(client.name) is live.",
                ])
                statusMessage = "Ping sent to \(client.name)."
            } catch { model.report(error) }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                HStack {
                    Text("Cross-device mesh").font(.headline)
                    Spacer()
                    Button("Refresh") { Task { await reload() } }.disabled(loading)
                }
                Text("Agents can run commands, read/write files, transfer attachments, and hand off links or clipboard items across this host, your VM, paired Tailscale/SSH machines, and live browsers/apps.")
                    .font(.caption).foregroundStyle(.secondary)

                if !statusMessage.isEmpty {
                    Text(statusMessage).font(.caption).foregroundStyle(.secondary)
                }
                if !loadError.isEmpty {
                    Text(loadError).font(.caption).foregroundStyle(.red)
                }

                if let d = overview {
                    // Host & Tailscale
                    VStack(alignment: .leading, spacing: 8) {
                        HStack(spacing: 8) {
                            Text("HOST").font(.system(size: 11, weight: .bold, design: .monospaced))
                            Text(d.host.hostname).font(.system(size: 13, weight: .semibold, design: .monospaced))
                            Text("\(d.host.platform)/\(d.host.arch) · \(d.host.user)").font(.caption).foregroundStyle(.secondary)
                        }
                        HStack(spacing: 8) {
                            Text("TAILSCALE").font(.system(size: 11, weight: .bold, design: .monospaced))
                            Text(d.tailscale.running ? d.tailscale.backendState : d.tailscale.installed ? "Stopped" : "Not installed")
                                .font(.caption)
                            if let dns = d.tailscale.selfPeer?.dnsName, !dns.isEmpty {
                                Text(dns).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                            }
                        }
                        if let pub = d.host.publicUrl, !pub.isEmpty {
                            Text("URL: \(pub)").font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                        }
                        HStack(spacing: 8) {
                            TextField("Name this Mac", text: $localName)
                            Button("Rename this Mac") {
                                ClientDeviceIdentity.setCustomName(localName)
                                localName = ClientDeviceIdentity.name
                                statusMessage = "Named this Mac \"\(localName)\". Reconnect or reopen to announce the new name."
                            }
                        }
                    }
                    .padding(12)
                    .detailSurface()

                    // Live connected clients
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Live connected clients (\(d.clients.count))").font(.headline)
                        if d.clients.isEmpty {
                            Text("No live clients detected.").font(.caption).foregroundStyle(.secondary)
                        } else {
                            ForEach(d.clients) { client in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(client.name).font(.system(size: 13, weight: .semibold, design: .monospaced))
                                            if client.id == ClientDeviceIdentity.id {
                                                Text("THIS MAC")
                                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                                    .border(Color.primary.opacity(0.4))
                                            }
                                        }
                                        Text(client.platform).font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Button("Test ping") { pingClient(client) }.disabled(busy)
                                }
                                .padding(10)
                                .detailSurface()
                            }
                        }
                    }

                    // Paired remote machines
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Paired remote machines (\(d.remoteDevices.count))").font(.headline)
                        if d.remoteDevices.isEmpty {
                            Text("No remote SSH/Tailscale machines paired yet.").font(.caption).foregroundStyle(.secondary)
                        } else {
                            ForEach(d.remoteDevices) { dev in
                                VStack(alignment: .leading, spacing: 8) {
                                    HStack(alignment: .top) {
                                        VStack(alignment: .leading, spacing: 3) {
                                            HStack(spacing: 6) {
                                                Text(dev.name).font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                                                Text(statusLabel(dev.lastStatus))
                                                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                                    .border(Color.primary.opacity(0.35))
                                                Text(dev.kind.uppercased())
                                                    .font(.system(size: 10, design: .monospaced))
                                                    .foregroundStyle(.secondary)
                                            }
                                            let addr = (dev.username.isEmpty ? "" : "\(dev.username)@") + dev.host + (dev.port != 22 ? ":\(dev.port)" : "")
                                            Text(addr + (dev.workspacePath.isEmpty ? "" : " · cwd \(dev.workspacePath)"))
                                                .font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
                                            if !dev.notes.isEmpty {
                                                Text(dev.notes).font(.caption).foregroundStyle(.secondary)
                                            }
                                            if let err = dev.lastError, !err.isEmpty {
                                                Text(err).font(.caption).foregroundStyle(.red)
                                            }
                                            if let res = pingResults[dev.id] {
                                                Text(res).font(.caption).foregroundStyle(.secondary)
                                            }
                                        }
                                        Spacer()
                                        HStack(spacing: 6) {
                                            Button("Test SSH") { testSsh(dev.id) }.disabled(busy)
                                            Button("Remove", role: .destructive) {
                                                removingDevice = dev
                                            }.disabled(busy)
                                        }
                                    }
                                    HStack(spacing: 16) {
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
                                    }
                                    .font(.caption)
                                }
                                .padding(10)
                                .detailSurface()
                            }
                        }

                        if !d.tailscale.peers.isEmpty {
                            Text("Discovered on Tailscale").font(.subheadline.bold()).padding(.top, 4)
                            ForEach(d.tailscale.peers) { peer in
                                HStack {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(peer.hostname) · \(peer.online ? "Online" : "Offline")\(peer.alreadyPaired ? " · Paired" : "")")
                                            .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                                        Text((peer.dnsName.isEmpty ? (peer.ips.first ?? "") : peer.dnsName) + (peer.os.isEmpty ? "" : " · \(peer.os)"))
                                            .font(.caption).foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if !peer.alreadyPaired {
                                        Button("Pre-fill") {
                                            devName = peer.hostname
                                            devHost = peer.dnsName.isEmpty ? (peer.ips.first ?? peer.hostname) : peer.dnsName
                                            if devUser.isEmpty { devUser = d.host.user }
                                            let lowerOs = peer.os.lowercased()
                                            devKind = lowerOs.contains("mac") ? "mac" : lowerOs.contains("win") ? "windows" : "linux"
                                            devNotes = peer.os.isEmpty ? "Tailscale peer" : "Tailscale peer (\(peer.os))"
                                            statusMessage = "Pre-filled \(peer.hostname) below."
                                        }
                                    }
                                }
                                .padding(8)
                                .detailSurface()
                            }
                        }

                        // Add form
                        VStack(alignment: .leading, spacing: 10) {
                            Text("Pair a remote machine").font(.subheadline.bold())
                            ScrollView(.horizontal, showsIndicators: false) {
                                SquareSegments(label: "Kind", selection: $devKind, options: [
                                    ("mac", "Mac"), ("linux", "Linux"), ("windows", "Windows"), ("server", "Server"), ("vps", "VPS"), ("other", "Other")
                                ])
                            }
                            HStack(spacing: 8) {
                                TextField("Name (e.g. MacBook Pro)", text: $devName)
                                TextField("Host or Tailscale DNS", text: $devHost)
                            }
                            HStack(spacing: 8) {
                                TextField("SSH username", text: $devUser)
                                TextField("Port (22)", text: $devPort).frame(width: 90)
                            }
                            HStack(spacing: 8) {
                                TextField("SSH key path (optional)", text: $devKeyPath)
                                TextField("Workspace path (optional)", text: $devWorkspace)
                            }
                            TextField("Notes (optional)", text: $devNotes)
                            HStack(spacing: 16) {
                                Toggle("Allow shell commands", isOn: $devAllowShell)
                                Toggle("Allow file operations", isOn: $devAllowFiles)
                            }.font(.caption)
                            Button("Pair remote machine") { addDevice() }
                                .disabled(busy || devName.trimmingCharacters(in: .whitespaces).isEmpty || devHost.trimmingCharacters(in: .whitespaces).isEmpty)
                        }
                        .padding(12)
                        .detailSurface()
                    }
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

                    // Sessions
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Signed-in sessions (\(d.sessions.count))").font(.headline)
                        ForEach(d.sessions) { s in
                            HStack {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text((s.label.isEmpty ? "Browser / App session" : s.label) + (s.current ? " (This session)" : ""))
                                        .font(.system(size: 12.5, weight: .medium, design: .monospaced))
                                    Text(Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened))
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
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
                                    }.disabled(busy)
                                }
                            }
                            .padding(8)
                            .detailSurface()
                        }
                    }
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
