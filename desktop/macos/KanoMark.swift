import AppKit
import SwiftUI

enum KanoDockIcon {
    static func apply(dark: Bool) {
        let name = dark ? "Kano-dark" : "Kano-light"
        guard let url = Bundle.main.url(forResource: name, withExtension: "png"),
              let image = NSImage(contentsOf: url) else { return }
        NSApplication.shared.applicationIconImage = image
    }
}

struct GlobalKanoStatus: Equatable {
    let state: KanoMarkState
    let label: String
    let agentId: String?
    let chatId: String?
    let needsApproval: Bool
}

extension Model {
    func globalKanoStatus() -> GlobalKanoStatus {
        let agents = workspace?.agents ?? []
        let approvals = workspace?.pendingApprovals ?? []
        let nameOf: (String?) -> String? = { id in
            guard let id else { return nil }
            return agents.first(where: { $0.id == id })?.name
        }

        // 1. Error
        if let errored = agents.first(where: { $0.status == "error" }) {
            return GlobalKanoStatus(
                state: .error,
                label: "Kano · \(errored.name): Needs attention",
                agentId: errored.id,
                chatId: nil,
                needsApproval: false
            )
        }
        if let pair = reaction.first(where: { $0.value == "error" }) {
            return GlobalKanoStatus(
                state: .error,
                label: "Kano · \(nameOf(pair.key) ?? "Run") needs attention",
                agentId: pair.key,
                chatId: nil,
                needsApproval: false
            )
        }

        // 2. Needs you (approvals, waiting runs, or unconfigured model)
        if let first = approvals.first {
            let label = approvals.count == 1
                ? "Kano · Needs approval (\(nameOf(first.agentId) ?? "agent"))"
                : "Kano · \(approvals.count) approvals waiting"
            return GlobalKanoStatus(
                state: .needsYou,
                label: label,
                agentId: first.agentId,
                chatId: first.chatId,
                needsApproval: true
            )
        }
        if let waiting = live.first(where: { $0.state == "waiting" }) {
            let text = waiting.activity?.text ?? "Waiting for you"
            return GlobalKanoStatus(
                state: .needsYou,
                label: "Kano · \(nameOf(waiting.agentId) ?? "Agent"): \(text)",
                agentId: waiting.agentId,
                chatId: waiting.chatId,
                needsApproval: false
            )
        }
        if let needsModel = agents.first(where: { $0.status == "needs_model" }) {
            return GlobalKanoStatus(
                state: .needsYou,
                label: "Kano · \(needsModel.name) needs a model",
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
            return GlobalKanoStatus(
                state: .working,
                label: who.map { "Kano · \($0): \(what)" } ?? "Kano · \(what)",
                agentId: working.agentId,
                chatId: working.chatId,
                needsApproval: false
            )
        }
        if let first = running.first {
            let who = nameOf(first.agentId)
            let what = first.activity?.text ?? "Thinking"
            return GlobalKanoStatus(
                state: .thinking,
                label: who.map { "Kano · \($0): \(what)" } ?? "Kano · \(what)",
                agentId: first.agentId,
                chatId: first.chatId,
                needsApproval: false
            )
        }

        // 5. Done (transient settle after completion)
        if let pair = reaction.first(where: { $0.value == "success" }) {
            return GlobalKanoStatus(
                state: .done,
                label: "Kano · \(nameOf(pair.key) ?? "Run") finished",
                agentId: pair.key,
                chatId: nil,
                needsApproval: false
            )
        }

        // 6. Idle
        if !online {
            return GlobalKanoStatus(state: .idle, label: "Kano · Reconnecting…", agentId: nil, chatId: nil, needsApproval: false)
        }
        if paused {
            return GlobalKanoStatus(state: .idle, label: "Kano · Paused", agentId: nil, chatId: nil, needsApproval: false)
        }
        return GlobalKanoStatus(state: .idle, label: "Kano · Ready", agentId: nil, chatId: nil, needsApproval: false)
    }
}
