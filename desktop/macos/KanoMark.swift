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

enum KanoMarkState: String, Equatable {
    case idle
    case thinking
    case working
    case needsYou = "needs_you"
    case done
    case error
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

struct KanoPixelMark: View {
    let state: KanoMarkState
    var size: CGFloat = 52

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var stateStartedAt: Date = Date()
    @State private var settled = false

    private static let washOrders: [Double] = [0.14, 0.36, 0.48, 0.30, 0.56]
    private static let fleckOrders: [Double] = [0.18, 0.34, 0.32, 0.52, 0.58]
    private static let sparkOrders: [Double] = [0.58, 0.64, 0.46]

    private enum Role { case wash, spine, armUp, armDn, fleck, anchor, spark }
    private enum Pigment { case blue, yellow, green, red, ink, deep }

    private struct PixelDef {
        let x, y, w, h: Double
        let pigment: Pigment
        let o: Double
        let role: Role
        let idx: Int
    }

    private static let pixels: [PixelDef] = [
        // Atmospheric color washes (5)
        PixelDef(x: 10, y: 9, w: 14, h: 14, pigment: .blue, o: 0.58, role: .wash, idx: 0),
        PixelDef(x: 11, y: 34, w: 15, h: 15, pigment: .yellow, o: 0.72, role: .wash, idx: 1),
        PixelDef(x: 35, y: 10, w: 14, h: 14, pigment: .green, o: 0.60, role: .wash, idx: 2),
        PixelDef(x: 28, y: 21, w: 11, h: 11, pigment: .blue, o: 0.34, role: .wash, idx: 3),
        PixelDef(x: 37, y: 40, w: 15, h: 15, pigment: .red, o: 0.62, role: .wash, idx: 4),

        // Core K spine ink blocks (7)
        PixelDef(x: 15, y: 8, w: 8, h: 8, pigment: .ink, o: 0.86, role: .spine, idx: 0),
        PixelDef(x: 13, y: 14, w: 9, h: 9, pigment: .ink, o: 0.76, role: .spine, idx: 1),
        PixelDef(x: 15, y: 21, w: 8, h: 8, pigment: .ink, o: 0.84, role: .spine, idx: 2),
        PixelDef(x: 13, y: 27, w: 10, h: 10, pigment: .ink, o: 0.80, role: .spine, idx: 3),
        PixelDef(x: 14, y: 35, w: 10, h: 10, pigment: .ink, o: 0.82, role: .spine, idx: 4),
        PixelDef(x: 13, y: 44, w: 11, h: 11, pigment: .ink, o: 0.86, role: .spine, idx: 5),
        PixelDef(x: 10, y: 49, w: 5, h: 5, pigment: .ink, o: 0.42, role: .spine, idx: 6),

        // Upper diagonal arm (5)
        PixelDef(x: 23, y: 26, w: 8, h: 8, pigment: .ink, o: 0.80, role: .armUp, idx: 0),
        PixelDef(x: 29, y: 20, w: 8, h: 8, pigment: .ink, o: 0.82, role: .armUp, idx: 1),
        PixelDef(x: 36, y: 15, w: 7, h: 7, pigment: .ink, o: 0.84, role: .armUp, idx: 2),
        PixelDef(x: 42, y: 10, w: 9, h: 9, pigment: .ink, o: 0.76, role: .armUp, idx: 3),
        PixelDef(x: 49, y: 9, w: 4, h: 4, pigment: .ink, o: 0.88, role: .armUp, idx: 4),

        // Lower diagonal leg (3)
        PixelDef(x: 26, y: 33, w: 9, h: 9, pigment: .ink, o: 0.82, role: .armDn, idx: 0),
        PixelDef(x: 33, y: 38, w: 9, h: 9, pigment: .ink, o: 0.84, role: .armDn, idx: 1),
        PixelDef(x: 41, y: 45, w: 10, h: 10, pigment: .ink, o: 0.80, role: .armDn, idx: 2),

        // Mid-layer pigment flecks (5)
        PixelDef(x: 19, y: 13, w: 6, h: 6, pigment: .blue, o: 0.78, role: .fleck, idx: 0),
        PixelDef(x: 11, y: 32, w: 5, h: 5, pigment: .green, o: 0.84, role: .fleck, idx: 1),
        PixelDef(x: 27, y: 28, w: 5, h: 5, pigment: .yellow, o: 0.90, role: .fleck, idx: 2),
        PixelDef(x: 40, y: 12, w: 6, h: 6, pigment: .green, o: 0.78, role: .fleck, idx: 3),
        PixelDef(x: 43, y: 44, w: 9, h: 9, pigment: .red, o: 0.84, role: .fleck, idx: 4),

        // Deep crisp anchors (5)
        PixelDef(x: 16, y: 10, w: 3, h: 3, pigment: .deep, o: 1.00, role: .anchor, idx: 0),
        PixelDef(x: 15, y: 38, w: 5, h: 5, pigment: .deep, o: 1.00, role: .anchor, idx: 1),
        PixelDef(x: 32, y: 22, w: 3, h: 3, pigment: .deep, o: 1.00, role: .anchor, idx: 2),
        PixelDef(x: 46, y: 12, w: 3, h: 3, pigment: .deep, o: 1.00, role: .anchor, idx: 3),
        PixelDef(x: 48, y: 49, w: 4, h: 4, pigment: .deep, o: 1.00, role: .anchor, idx: 4),

        // Satellite colored sparks (3)
        PixelDef(x: 52, y: 15, w: 3, h: 3, pigment: .green, o: 0.85, role: .spark, idx: 0),
        PixelDef(x: 53, y: 45, w: 2, h: 2, pigment: .red, o: 1.00, role: .spark, idx: 1),
        PixelDef(x: 24, y: 49, w: 3, h: 3, pigment: .yellow, o: 0.96, role: .spark, idx: 2),
    ]

    private static func color(for pigment: Pigment, dark: Bool) -> Color {
        switch pigment {
        case .blue: return Color(red: 111/255, green: 143/255, blue: 168/255)
        case .yellow: return dark
            ? Color(red: 216/255, green: 184/255, blue: 102/255)
            : Color(red: 196/255, green: 150/255, blue: 44/255)
        case .green: return Color(red: 126/255, green: 155/255, blue: 114/255)
        case .red: return Color(red: 201/255, green: 94/255, blue: 60/255)
        case .ink: return dark
            ? Color(red: 236/255, green: 232/255, blue: 223/255)
            : Color(red: 24/255, green: 24/255, blue: 24/255)
        case .deep: return dark
            ? Color.white
            : Color(red: 17/255, green: 17/255, blue: 17/255)
        }
    }

    private var shouldAnimate: Bool {
        state != .idle && !settled && !reducedMotion && scenePhase == .active
    }

    var body: some View {
        let isDark = colorScheme == .dark
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: !shouldAnimate)) { timeline in
            Canvas { context, canvasSize in
                // Tight 50x50 crop centered on the K glyph (origin 8, 6) with room for motion.
                let scale = min(canvasSize.width, canvasSize.height) / 50.0

                let now = timeline.date
                let t = now.timeIntervalSinceReferenceDate
                let elapsed = max(0, now.timeIntervalSince(stateStartedAt))

                for p in Self.pixels {
                    var dx = 0.0
                    var dy = 0.0
                    var dw = 0.0
                    var dh = 0.0
                    var op = p.o
                    let isColor = p.role == .wash || p.role == .fleck || p.role == .spark

                    switch state {
                    case .idle:
                        break
                    case .thinking:
                        if p.pigment == .blue {
                            if reducedMotion {
                                op = min(0.95, p.o + 0.28)
                            } else {
                                let ph = t * 2.2 + Double(p.idx) * 1.45
                                let swell = sin(ph) > 0.15 ? 2.0 : 0.0
                                dx = (sin(ph) * 2.1).rounded() - (swell > 0 ? 1.0 : 0.0)
                                dy = (cos(ph * 0.9) * 2.1).rounded() - (swell > 0 ? 1.0 : 0.0)
                                dw = swell
                                dh = swell
                                op = min(0.96, p.o + 0.26 + 0.14 * sin(ph))
                            }
                        } else if isColor {
                            op = p.o * 0.74
                        }
                    case .working:
                        if !reducedMotion {
                            let phase = t.truncatingRemainder(dividingBy: 1.6) / 1.6
                            let positivePhase = phase < 0 ? phase + 1.0 : phase
                            let pulseAt: (Double, Double) -> Double = { pos, width in
                                let d = abs(positivePhase - pos)
                                return d < width ? cos((d / width) * .pi * 0.5) : 0.0
                            }
                            switch p.role {
                            case .spine:
                                let hit = pulseAt(0.06 + (Double(p.idx) / 6.0) * 0.34, 0.14)
                                if hit > 0.35 {
                                    dx = 1.0
                                    op = min(1.0, p.o + hit * 0.16)
                                }
                            case .armUp:
                                let hit = pulseAt(0.28 + (Double(p.idx) / 4.0) * 0.32, 0.15)
                                if hit > 0.35 {
                                    dx = 1.0
                                    dy = -1.0
                                    op = min(1.0, p.o + hit * 0.18)
                                }
                            case .armDn:
                                let hit = pulseAt(0.34 + (Double(p.idx) / 2.0) * 0.28, 0.16)
                                if hit > 0.35 {
                                    dx = 1.0
                                    dy = 1.0
                                    op = min(1.0, p.o + hit * 0.18)
                                }
                            case .wash:
                                let order = p.idx < Self.washOrders.count ? Self.washOrders[p.idx] : 0.3
                                let hit = pulseAt(order, 0.22)
                                let swell = hit > 0.5 ? 2.0 : 0.0
                                dw = swell
                                dh = swell
                                dx = swell > 0 ? -1.0 : 0.0
                                dy = swell > 0 ? -1.0 : 0.0
                                op = min(0.84, p.o + hit * 0.22)
                            case .fleck:
                                let order = p.idx < Self.fleckOrders.count ? Self.fleckOrders[p.idx] : 0.35
                                let hit = pulseAt(order, 0.18)
                                if hit > 0.45 {
                                    dx = 1.0
                                    dy = p.idx < 3 ? -1.0 : 1.0
                                    op = min(0.96, p.o + hit * 0.22)
                                }
                            case .spark:
                                let order = p.idx < Self.sparkOrders.count ? Self.sparkOrders[p.idx] : 0.55
                                let hit = pulseAt(order, 0.16)
                                if hit > 0.4 {
                                    dx = 1.0
                                    dy = p.idx == 0 ? -1.0 : 1.0
                                    op = 1.0
                                } else {
                                    op = p.o * 0.8
                                }
                            case .anchor:
                                break
                            }
                        }
                    case .needsYou:
                        let rawBeat = t.truncatingRemainder(dividingBy: 1.45) / 1.45
                        let beatCycle = rawBeat < 0 ? rawBeat + 1.0 : rawBeat
                        let beat: Double
                        if reducedMotion {
                            beat = 0.0
                        } else if beatCycle > 0.05 && beatCycle < 0.18 {
                            beat = 1.0
                        } else if beatCycle > 0.24 && beatCycle < 0.37 {
                            beat = 0.8
                        } else {
                            beat = 0.0
                        }
                        if p.pigment == .yellow {
                            let swell = beat > 0.5 ? 2.0 : 0.0
                            dw = swell
                            dh = swell
                            dx = (beat > 0.5 ? 1.0 : 0.0) - (swell > 0 ? 1.0 : 0.0)
                            dy = (beat > 0.5 ? -2.0 : 0.0) - (swell > 0 ? 1.0 : 0.0)
                            op = beat > 0 ? 0.98 : min(0.86, p.o + 0.2)
                        } else if isColor {
                            op = p.o * 0.74
                        } else if p.role == .armUp && p.idx <= 1 && beat > 0.5 {
                            dx = 2.0
                            dy = -1.0
                        }
                    case .done:
                        let k = (!reducedMotion && elapsed < 0.65) ? sin((elapsed / 0.65) * .pi) : 0.0
                        if p.pigment == .green {
                            let swell = k > 0.25 ? 2.0 : 0.0
                            dw = swell
                            dh = swell
                            dx = (k * 2.5).rounded() - (swell > 0 ? 1.0 : 0.0)
                            dy = (-k * 2.5).rounded() - (swell > 0 ? 1.0 : 0.0)
                            op = k > 0 ? 0.98 : min(0.88, p.o + 0.22)
                        } else if isColor {
                            op = p.o * 0.76
                        } else if k > 0 && (p.role == .armUp || p.role == .armDn) {
                            dx = (k * 1.2).rounded()
                        }
                    case .error:
                        let fault = !reducedMotion && (elapsed < 0.14 || (elapsed > 0.22 && elapsed < 0.34))
                        if p.pigment == .red {
                            op = fault ? 1.0 : min(0.9, p.o + 0.22)
                            dw = fault ? 2.0 : 1.0
                            dh = fault ? 2.0 : 1.0
                            dx = fault ? 1.0 : 0.0
                            dy = fault ? -1.0 : 0.0
                        } else if isColor {
                            op = p.o * 0.72
                        } else if p.role == .armUp {
                            dx = fault ? 3.0 : 2.0
                            dy = fault ? -1.0 : 0.0
                        } else if p.role == .armDn {
                            dx = fault ? -3.0 : -1.0
                            dy = fault ? 1.0 : 1.0
                        } else if p.role == .spine && p.idx % 2 == 1 && fault {
                            dx = -2.0
                        }
                    }

                    let rect = CGRect(
                        x: (p.x + dx - 8.0) * scale,
                        y: (p.y + dy - 6.0) * scale,
                        width: (p.w + dw) * scale,
                        height: (p.h + dh) * scale
                    )
                    let finalOp = (isDark && p.role == .wash) ? min(0.95, op * 1.15) : op
                    context.fill(Path(rect), with: .color(Self.color(for: p.pigment, dark: isDark).opacity(finalOp)))
                }
            }
        }
        .frame(width: size, height: size)
        .clipped()
        .task(id: state) {
            stateStartedAt = Date()
            settled = false
            let settleDelay: Duration? = switch state {
            case .done: .milliseconds(720)
            case .error: .milliseconds(420)
            default: nil
            }
            if let settleDelay {
                try? await Task.sleep(for: settleDelay)
                if !Task.isCancelled { settled = true }
            }
        }
        .accessibilityHidden(true)
    }
}
