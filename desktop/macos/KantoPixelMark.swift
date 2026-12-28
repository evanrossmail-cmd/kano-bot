import SwiftUI

enum KantoMarkState: String, Equatable {
    case idle
    case thinking
    case working
    case needsYou = "needs_you"
    case done
    case error
}

struct KantoPixelMark: View {
    let state: KantoMarkState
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

    // A raised cosine has zero velocity at both ends of the pulse.
    private static func pulse(_ distance: Double, width: Double) -> Double {
        abs(distance) < width ? 0.5 + 0.5 * cos(.pi * distance / width) : 0
    }

    var body: some View {
        let isDark = colorScheme == .dark
        TimelineView(.animation(paused: !shouldAnimate)) { timeline in
            Canvas { context, canvasSize in
                // Tight 50x50 crop centered on the K glyph (origin 8, 6) with room for motion.
                let scale = min(canvasSize.width, canvasSize.height) / 50.0

                let elapsed = max(0, timeline.date.timeIntervalSince(stateStartedAt))
                let phase = elapsed.truncatingRemainder(dividingBy: 1.6) / 1.6
                func pulseAt(_ position: Double, _ width: Double) -> Double {
                    let distance = abs(phase - position)
                    return Self.pulse(min(distance, 1 - distance), width: width)
                }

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
                                let ph = elapsed * 2.2 + Double(p.idx) * 1.45
                                let swell = 1 + sin(ph)
                                dx = sin(ph) * 2.1 - swell / 2
                                dy = cos(ph * 0.9) * 2.1 - swell / 2
                                dw = swell
                                dh = swell
                                op = min(0.96, p.o + 0.26 + 0.14 * sin(ph))
                            }
                        } else if isColor {
                            op = p.o * 0.74
                        }
                    case .working:
                        if !reducedMotion {
                            switch p.role {
                            case .spine:
                                let hit = pulseAt(0.06 + (Double(p.idx) / 6.0) * 0.34, 0.14)
                                dx = hit
                                op = min(1, p.o + hit * 0.16)
                            case .armUp, .armDn:
                                let up = p.role == .armUp
                                let hit = up ? pulseAt(0.28 + Double(p.idx) * 0.08, 0.15)
                                             : pulseAt(0.34 + Double(p.idx) * 0.14, 0.16)
                                dx = hit
                                dy = up ? -hit : hit
                                op = min(1, p.o + hit * 0.18)
                            case .wash:
                                let hit = pulseAt(Self.washOrders[p.idx], 0.22)
                                dw = 2 * hit
                                dh = dw
                                dx = -hit
                                dy = -hit
                                op = min(0.84, p.o + hit * 0.22)
                            case .fleck:
                                let hit = pulseAt(Self.fleckOrders[p.idx], 0.18)
                                dx = hit
                                dy = p.idx < 3 ? -hit : hit
                                op = min(0.96, p.o + hit * 0.22)
                            case .spark:
                                let hit = pulseAt(Self.sparkOrders[p.idx], 0.16)
                                dx = hit
                                dy = p.idx == 0 ? -hit : hit
                                op = p.o * 0.8 * (1 - hit) + hit
                            case .anchor:
                                break
                            }
                        }
                    case .needsYou:
                        let cycle = elapsed.truncatingRemainder(dividingBy: 1.45) / 1.45
                        let beat = reducedMotion ? 0 : Self.pulse(cycle - 0.115, width: 0.085)
                            + 0.8 * Self.pulse(cycle - 0.305, width: 0.085)
                        if p.pigment == .yellow {
                            dw = 2 * beat
                            dh = dw
                            dy = -3 * beat
                            op = min(0.86, p.o + 0.2) * (1 - beat) + 0.98 * beat
                        } else if isColor {
                            op = p.o * 0.74
                        } else if p.role == .armUp && p.idx <= 1 {
                            dx = 2 * beat
                            dy = -beat
                        }
                    case .done:
                        let k = reducedMotion ? 0 : Self.pulse(elapsed - 0.325, width: 0.325)
                        if p.pigment == .green {
                            dw = 2 * k
                            dh = dw
                            dx = k * 1.5
                            dy = -k * 3.5
                            op = min(0.88, p.o + 0.22) * (1 - k) + 0.98 * k
                        } else if isColor {
                            op = p.o * 0.76
                        } else if p.role == .armUp || p.role == .armDn {
                            dx = k * 1.2
                        }
                    case .error:
                        let fault = reducedMotion ? 0 : Self.pulse(elapsed - 0.07, width: 0.07)
                            + Self.pulse(elapsed - 0.28, width: 0.07)
                        if p.pigment == .red {
                            op = min(0.9, p.o + 0.22) * (1 - fault) + fault
                            dw = 1 + fault
                            dh = dw
                            dx = fault
                            dy = -fault
                        } else if isColor {
                            op = p.o * 0.72
                        } else if p.role == .armUp {
                            dx = 2 + fault
                            dy = -fault
                        } else if p.role == .armDn {
                            dx = -1 - 2 * fault
                            dy = 1
                        } else if p.role == .spine && p.idx % 2 == 1 {
                            dx = -2 * fault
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
