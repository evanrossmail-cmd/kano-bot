import SwiftUI

struct ChatEvent: Decodable {
    let type: String
    let chatId: String?
    let rows: [Line]?
}

struct Activity: Decodable {
    struct Detail:Decodable { let kind,text:String }
    let chatId,agentId:String
    let state:String?
    let activity:Detail?
}

struct RosterEvent:Decodable {
    let type:String
    let paused:Bool?
    let what:String?
}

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
        let previous = live.first { $0.agentId == next.agentId && $0.chatId == next.chatId }
        live.removeAll { $0.agentId == next.agentId && $0.chatId == next.chatId }
        live.append(next)
        let id = next.agentId
        if ["running","queued"].contains(next.state ?? "") {
            reactionTimers.removeValue(forKey:id)?.cancel(); reaction[id] = nil; return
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
                var req = URLRequest(url: endpoint("events"))
                req.cachePolicy = .reloadIgnoringLocalCacheData
                let (stream, response) = try await URLSession.shared.bytes(for: req)
                let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                if status == 401 {
                    await connect()
                    return
                }
                guard status == 200 else {
                    online = false
                    wasDisconnected = true
                    try? await Task.sleep(for: .seconds(backoff))
                    backoff = min(30.0, backoff * 2)
                    continue
                }
                online = true
                backoff = 1.0
                if wasDisconnected {
                    wasDisconnected = false
                    notifyChatReconnect()
                    scheduleBootstrapRefresh()
                }
                for try await line in stream.lines where line.hasPrefix("data:") {
                    try Task.checkCancellation()
                    let bytes = Data(line.dropFirst(5).utf8)
                    guard let event = try? JSONDecoder().decode(RosterEvent.self, from: bytes) else { continue }
                    switch event.type {
                    case "rows":
                        if let chatEvent = try? JSONDecoder().decode(ChatEvent.self, from: bytes),
                           let chatId = chatEvent.chatId, let rows = chatEvent.rows {
                            dispatchChatRows(chatId, rows: rows)
                        }
                    case "live":
                        struct Live: Decodable { let state: Activity }
                        if let value = try? JSONDecoder().decode(Live.self, from: bytes).state {
                            updateActivity(value)
                        }
                    case "pause":
                        paused = event.paused ?? false
                    case "changed" where event.what == "brain" || event.what == "memory" || event.what == "vault":
                        brainTick += 1
                    case "changed" where event.what == "slash":
                        slashTick += 1
                    case "changed" where event.what == "autonomy" || event.what == "orchestrator":
                        slashTick += 1
                        scheduleBootstrapRefresh()
                    case "changed" where event.what == "notifications" || event.what == "rules",
                         "hello", "roster", "chats", "chat", "agent":
                        scheduleBootstrapRefresh()
                    default:
                        break
                    }
                }
            } catch {
                if Task.isCancelled { return }
            }
            online = false
            wasDisconnected = true
            try? await Task.sleep(for: .seconds(backoff))
            backoff = min(30.0, backoff * 2)
        }
    }
}

