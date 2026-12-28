import AppKit
import SwiftUI

struct ChatEvent: Decodable {
    let type: String
    let chatId: String?
    let rows: [Line]?
}

struct QueueEvent: Decodable {
    let type: String
    let chatId: String
    let items: [QueuedPromptItem]
}

struct DeviceActionEventDTO: Decodable {
    let type: String
    let action: DeviceActionPayload
}

struct UiEventDTO: Decodable {
    let type: String
    let ui: [String: Value]?
}

struct Activity: Decodable, Equatable {
    struct Detail: Decodable, Equatable { let kind, text: String }
    let chatId, agentId: String
    let state: String?
    let runId: String?
    let startedAt: Double?
    let queued: Int?
    let activity: Detail?
}

struct RosterEvent: Decodable {
    let type: String
    let paused: Bool?
    let what: String?
}

private enum SSEEvent: Decodable {
    case rows(chatId: String, rows: [Line])
    case queue(chatId: String, items: [QueuedPromptItem])
    case deviceAction(DeviceActionPayload)
    case yourMac(deviceId: String, request: YourMacRequestDTO)
    case ui([String: Value]?)
    case live(Activity)
    case pause(Bool)
    case notification(LiveNotificationPayload)
    case changed(what: String?)
    case refresh
    case ignored

    private enum CodingKeys: String, CodingKey {
        case type, chatId, rows, items, action, ui, state, paused, notification, what, deviceId, request
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let type = try c.decode(String.self, forKey: .type)
        switch type {
        case "rows":
            if let chatId = try c.decodeIfPresent(String.self, forKey: .chatId),
               let rows = try c.decodeIfPresent([Line].self, forKey: .rows) {
                self = .rows(chatId: chatId, rows: rows)
            } else {
                self = .ignored
            }
        case "queue":
            let chatId = try c.decode(String.self, forKey: .chatId)
            let items = try c.decode([QueuedPromptItem].self, forKey: .items)
            self = .queue(chatId: chatId, items: items)
        case "device_action":
            let action = try c.decode(DeviceActionPayload.self, forKey: .action)
            self = .deviceAction(action)
        case "your_mac":
            self = .yourMac(deviceId: try c.decode(String.self, forKey: .deviceId), request: try c.decode(YourMacRequestDTO.self, forKey: .request))
        case "ui":
            let ui = try c.decodeIfPresent([String: Value].self, forKey: .ui)
            self = .ui(ui)
        case "live":
            let state = try c.decode(Activity.self, forKey: .state)
            self = .live(state)
        case "pause":
            let paused = try c.decodeIfPresent(Bool.self, forKey: .paused) ?? false
            self = .pause(paused)
        case "notification":
            let notification = try c.decode(LiveNotificationPayload.self, forKey: .notification)
            self = .notification(notification)
        case "changed":
            let what = try c.decodeIfPresent(String.self, forKey: .what)
            self = .changed(what: what)
        case "hello", "roster", "chats", "chat", "agent":
            self = .refresh
        default:
            self = .ignored
        }
    }
}

private let kanoSSESession: URLSession = {
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = .infinity
    config.timeoutIntervalForResource = .infinity
    config.waitsForConnectivity = true
    config.urlCache = nil
    config.requestCachePolicy = .reloadIgnoringLocalCacheData
    config.httpCookieStorage = URLSession.shared.configuration.httpCookieStorage
    config.httpShouldSetCookies = true
    return URLSession(configuration: config)
}()

extension Model {
    func mood(_ agent:Agent) -> String {
        if !online || ["needs_model","provisioning"].contains(agent.status) { return "offline" }
        if agent.status == "error" { return "error" }
        if let voice = voiceActivity[agent.id] { return voice }
        let active = live.filter { $0.agentId == agent.id }
        if active.contains(where:{$0.state == "waiting"}) { return "waiting" }
        if let run = active.first(where:{$0.state == "running"}) {
            if run.activity?.text == "Reconnecting to Hermes" { return "offline" }
            return run.activity?.kind == "speaking" ? "working" : run.activity?.kind ?? "thinking"
        }
        if paused || active.contains(where:{$0.state == "paused"}) { return "paused" }
        if active.contains(where:{$0.state == "queued"}) { return "queued" }
        return reaction[agent.id] ?? "idle"
    }

    func updateActivity(_ next:Activity) {
        let index = live.firstIndex { $0.agentId == next.agentId && $0.chatId == next.chatId }
        let previous = index.map { live[$0] }
        if previous == next { return }
        if let index {
            live[index] = next
        } else {
            live.append(next)
        }
        let id = next.agentId
        if ["running","queued"].contains(next.state ?? "") {
            reactionTimers.removeValue(forKey:id)?.cancel()
            if reaction[id] != nil { reaction[id] = nil }
            return
        }
        guard ["running","waiting"].contains(previous?.state ?? "") else { return }
        if next.state == "completed" {
            reactionTimers[id]?.cancel(); reaction[id] = "success"
            reactionTimers[id] = Task { [weak self] in
                do { try await Task.sleep(for:.milliseconds(1800)); self?.reaction[id] = nil; self?.reactionTimers[id] = nil } catch {}
            }
        } else if ["failed","interrupted"].contains(next.state ?? "") {
            reactionTimers.removeValue(forKey:id)?.cancel(); reaction[id] = "error"
        }
    }

    func followRoster() async {
        var backoff: Double = 1.0
        var wasDisconnected = false
        while !Task.isCancelled, workspace != nil {
            do {
                var components = URLComponents(url: endpoint("events"), resolvingAgainstBaseURL: true)
                components?.queryItems = [
                    URLQueryItem(name: "deviceId", value: ClientDeviceIdentity.id),
                    URLQueryItem(name: "deviceName", value: ClientDeviceIdentity.name),
                    URLQueryItem(name: "platform", value: ClientDeviceIdentity.platform),
                ]
                var req = URLRequest(url: components?.url ?? endpoint("events"))
                req.cachePolicy = .reloadIgnoringLocalCacheData
                let (stream, response) = try await kanoSSESession.bytes(for: req)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if status == 401 {
                    await connect()
                    return
                }
                guard status == 200 else {
                    if online { online = false }
                    wasDisconnected = true
                    try? await Task.sleep(for: .seconds(backoff))
                    backoff = min(30.0, backoff * 2)
                    continue
                }
                if !online { online = true }
                backoff = 1.0
                if wasDisconnected {
                    wasDisconnected = false
                    notifyChatReconnect()
                    scheduleBootstrapRefresh()
                }
                for try await line in stream.lines where line.hasPrefix("data:") {
                    try Task.checkCancellation()
                    let bytes = Data(line.dropFirst(5).utf8)
                    guard let event = try? Self.jsonDecoder.decode(SSEEvent.self, from: bytes) else { continue }
                    switch event {
                    case .rows(let chatId, let rows):
                        dispatchChatRows(chatId, rows: rows)
                        if rows.contains(where: { ["email", "approval", "staged_action", "followup"].contains($0.body.card ?? "") }) {
                            KantoQuickBar.shared.refreshReadyStatus()
                        }
                    case .queue(let chatId, let items):
                        queues[chatId] = items
                    case .deviceAction(let act):
                        if act.targetDeviceId == nil || act.targetDeviceId == ClientDeviceIdentity.id {
                            handoffNotice = act
                            if act.action == "clipboard", let clip = act.text, !clip.isEmpty {
                                NSPasteboard.general.clearContents()
                                NSPasteboard.general.setString(clip, forType: .string)
                            } else if act.action == "open_url", let raw = act.url, let url = URL(string: raw),
                                      ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                                NSWorkspace.shared.open(url)
                            } else if act.action == "notify" {
                                NSSound.beep()
                            }
                        }
                    case .yourMac(let deviceId, let request):
                        if deviceId == ClientDeviceIdentity.id { YourMac.shared.handle(request) }
                    case .ui(let ui):
                        if let theme = ui?["theme"]?.display.lowercased(),
                           ["system", "light", "dark"].contains(theme) {
                            UserDefaults.standard.set(theme.capitalized, forKey: "nativeAppearance")
                        }
                    case .live(let value):
                        updateActivity(value)
                    case .pause(let value):
                        if paused != value { paused = value }
                    case .notification(let notification):
                        KantoNotificationCenter.shared.deliver(notification)
                        KantoQuickBar.shared.refreshReadyStatus()
                        scheduleBootstrapRefresh()
                    case .changed(let what):
                        switch what {
                        case "devices", "macos_native":
                            deviceTick += 1
                        case "mcp_hub":
                            mcpTick += 1
                            contextTick += 1
                        case "apps":
                            appsTick += 1
                        case "context", "skills":
                            contextTick += 1
                        case "playbooks":
                            playbookTick += 1
                        case "brain", "memory", "vault":
                            brainTick += 1
                            if what == "memory" { contextTick += 1 }
                        case "slash":
                            slashTick += 1
                        case "autonomy", "auto-models":
                            slashTick += 1
                            scheduleBootstrapRefresh()
                        case "goals", "tasks", "routines", "watchers", "experiments", "feed":
                            workTick += 1
                            if what == "tasks" { KantoQuickBar.shared.refreshReadyStatus() }
                        case "proactive":
                            KantoQuickBar.shared.refreshReadyStatus()
                        case "notifications", "rules":
                            KantoQuickBar.shared.refreshReadyStatus()
                            scheduleBootstrapRefresh()
                        default:
                            break
                        }
                    case .refresh:
                        KantoQuickBar.shared.refreshReadyStatus()
                        scheduleBootstrapRefresh()
                    case .ignored:
                        break
                    }
                }
            } catch {
                if Task.isCancelled { return }
            }
            if online { online = false }
            wasDisconnected = true
            try? await Task.sleep(for: .seconds(backoff))
            backoff = min(30.0, backoff * 2)
        }
    }
}


