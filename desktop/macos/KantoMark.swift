import AppKit
import SwiftUI

enum KantoDockIcon {
    static func apply(dark: Bool) {
        let name = dark ? "Kanto-dark" : "Kanto-light"
        guard let url = Bundle.main.url(forResource: name, withExtension: "png"),
              let image = NSImage(contentsOf: url) else { return }
        NSApplication.shared.applicationIconImage = image
    }
}

struct GlobalKantoStatus: Equatable {
    let state: KantoMarkState
    let label: String
    let agentId: String?
    let chatId: String?
    let needsApproval: Bool
}

extension Model {
    func globalKantoStatus() -> GlobalKantoStatus {
        let agents = workspace?.agents ?? []
        let approvals = workspace?.pendingApprovals ?? []
        let nameOf: (String?) -> String? = { id in
            guard let id else { return nil }
            return agents.first(where: { $0.id == id })?.name
        }

        // 1. Error
        if let errored = agents.first(where: { $0.status == "error" }) {
            return GlobalKantoStatus(
                state: .error,
                label: "Kanto · \(errored.name): Needs attention",
                agentId: errored.id,
                chatId: nil,
                needsApproval: false
            )
        }
        if let pair = reaction.first(where: { $0.value == "error" }) {
            return GlobalKantoStatus(
                state: .error,
                label: "Kanto · \(nameOf(pair.key) ?? "Run") needs attention",
                agentId: pair.key,
                chatId: nil,
                needsApproval: false
            )
        }

        // 2. Needs you (approvals, waiting runs, or unconfigured model)
        if let first = approvals.first {
            let label = approvals.count == 1
                ? "Kanto · Needs approval (\(nameOf(first.agentId) ?? "agent"))"
                : "Kanto · \(approvals.count) approvals waiting"
            return GlobalKantoStatus(
                state: .needsYou,
                label: label,
                agentId: first.agentId,
                chatId: first.chatId,
                needsApproval: true
            )
        }
        if let waiting = live.first(where: { $0.state == "waiting" }) {
            let text = waiting.activity?.text ?? "Waiting for you"
            return GlobalKantoStatus(
                state: .needsYou,
                label: "Kanto · \(nameOf(waiting.agentId) ?? "Agent"): \(text)",
                agentId: waiting.agentId,
                chatId: waiting.chatId,
                needsApproval: false
            )
        }
        if let needsModel = agents.first(where: { $0.status == "needs_model" }) {
            return GlobalKantoStatus(
                state: .needsYou,
                label: "Kanto · \(needsModel.name) needs a model",
                agentId: needsModel.id,
                chatId: nil,
                needsApproval: false
            )
        }

        // 3. Working vs 4. Thinking
        let running = live.filter {
            $0.state == "running" && $0.activity?.text != "Reconnecting to Hermes"
        }
        if let working = running.first(where: {
            if let kind = $0.activity?.kind, !kind.isEmpty, kind != "thinking" { return true }
            return false
        }) {
            let who = nameOf(working.agentId)
            let what = working.activity?.text ?? "Working"
            return GlobalKantoStatus(
                state: .working,
                label: who.map { "Kanto · \($0): \(what)" } ?? "Kanto · \(what)",
                agentId: working.agentId,
                chatId: working.chatId,
                needsApproval: false
            )
        }
        if let first = running.first {
            let who = nameOf(first.agentId)
            let what = first.activity?.text ?? "Thinking"
            return GlobalKantoStatus(
                state: .thinking,
                label: who.map { "Kanto · \($0): \(what)" } ?? "Kanto · \(what)",
                agentId: first.agentId,
                chatId: first.chatId,
                needsApproval: false
            )
        }

        // 5. Done (transient settle after completion)
        if let pair = reaction.first(where: { $0.value == "success" }) {
            return GlobalKantoStatus(
                state: .done,
                label: "Kanto · \(nameOf(pair.key) ?? "Run") finished",
                agentId: pair.key,
                chatId: nil,
                needsApproval: false
            )
        }

        // 6. Idle
        if !online {
            return GlobalKantoStatus(state: .idle, label: "Kanto · Reconnecting…", agentId: nil, chatId: nil, needsApproval: false)
        }
        if paused {
            return GlobalKantoStatus(state: .idle, label: "Kanto · Paused", agentId: nil, chatId: nil, needsApproval: false)
        }
        return GlobalKantoStatus(state: .idle, label: "Kanto · Ready", agentId: nil, chatId: nil, needsApproval: false)
    }
}
