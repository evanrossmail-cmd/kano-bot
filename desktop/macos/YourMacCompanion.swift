import AppKit
import SwiftUI

// Your Mac: the agent's own character on the owner's screen. It flies to where it is about to act,
// says what it is doing in a terminal-style label, and goes away when the work is done. It never
// takes a click: the window ignores the mouse and is left out of every screenshot.

struct CompanionAgent: Equatable {
    let id: String
    let name: String
    let shape: String
    let color: String
}

@MainActor
final class CompanionState: ObservableObject {
    enum Mood: Equatable { case listening, thinking, working, pointing, done, problem, stopped }
    @Published var visible = false
    @Published var agent = CompanionAgent(id: "", name: "Kanto", shape: "circle", color: "slate")
    /// Where the character's target is, in the overlay's top-left coordinates.
    @Published var target: CGPoint = .zero
    @Published var mood: Mood = .thinking
    @Published var label = ""
    @Published var heading: Double = 0
    @Published var showReticle = false
}

private final class CompanionPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class YourMacCompanion {
    static let shared = YourMacCompanion()
    let state = CompanionState()
    private var panel: CompanionPanel?
    private var hideTask: Task<Void, Never>?
    private var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    var windowNumbers: [Int] { panel.map { [$0.windowNumber] } ?? [] }

    private func ensurePanel() -> CompanionPanel {
        let screen = NSScreen.screens.first { ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == CGMainDisplayID() } ?? NSScreen.main ?? NSScreen.screens[0]
        if let panel {
            if panel.frame != screen.frame { panel.setFrame(screen.frame, display: false) }
            return panel
        }
        let p = CompanionPanel(contentRect: screen.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.level = NSWindow.Level(rawValue: Int(CGWindowLevelForKey(.overlayWindow)))
        p.backgroundColor = .clear
        p.isOpaque = false
        p.hasShadow = false
        p.ignoresMouseEvents = true
        p.sharingType = .none
        p.isReleasedWhenClosed = false
        p.hidesOnDeactivate = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        p.contentView = NSHostingView(rootView: CompanionOverlay(state: state).ignoresSafeArea())
        p.setFrame(screen.frame, display: false)
        panel = p
        return p
    }

    /// A global Quartz point (top-left of the main display) in the overlay's coordinates.
    private func local(_ p: CGPoint) -> CGPoint {
        let b = CGDisplayBounds(CGMainDisplayID())
        return CGPoint(x: p.x - b.minX, y: p.y - b.minY)
    }

    private static var pointer: CGPoint { CGEvent(source: nil)?.location ?? .zero }

    func show(agent: CompanionAgent?, at point: CGPoint?, mood: CompanionState.Mood, label: String, reticle: Bool = false, hideAfter: Double? = nil) {
        let p = ensurePanel()
        hideTask?.cancel()
        if let agent { state.agent = agent }
        let next = local(point ?? Self.pointer)
        let wasVisible = state.visible
        let dx = next.x - state.target.x
        if wasVisible && !reduceMotion && abs(dx) > 4 {
            state.heading = dx > 0 ? 1 : -1
            withAnimation(.timingCurve(0.2, 0.7, 0.2, 1, duration: 0.32)) { state.target = next }
        } else {
            state.target = next
        }
        state.mood = mood
        state.label = label
        state.showReticle = reticle
        if !wasVisible {
            state.visible = true
            p.orderFrontRegardless()
        }
        if let hideAfter { hide(after: hideAfter) }
    }

    func say(_ label: String, mood: CompanionState.Mood, hideAfter: Double? = nil) {
        guard state.visible else { return }
        hideTask?.cancel()
        state.label = label
        state.mood = mood
        if let hideAfter { hide(after: hideAfter) }
    }

    func hide(after seconds: Double = 0) {
        hideTask?.cancel()
        hideTask = Task { [weak self] in
            if seconds > 0 { try? await Task.sleep(for: .seconds(seconds)) }
            guard let self, !Task.isCancelled else { return }
            self.state.visible = false
            self.state.showReticle = false
            self.panel?.orderOut(nil)
        }
    }

    /// Waits long enough for the flight to land, so the owner sees where it is going before it acts.
    func landing() async {
        try? await Task.sleep(for: .milliseconds(reduceMotion ? 120 : 380))
    }
}

private struct CompanionOverlay: View {
    @ObservedObject var state: CompanionState
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var bob = false

    private let size: CGFloat = 40

    var body: some View {
        GeometryReader { geo in
            if state.visible {
                let flip = state.target.x + 360 > geo.size.width
                let below = state.target.y + 120 > geo.size.height
                let gap: CGFloat = 12
                ZStack(alignment: .topLeading) {
                    if state.showReticle {
                        Reticle(color: accent)
                            .frame(width: 14, height: 14)
                            .position(state.target)
                    }
                    HStack(alignment: .top, spacing: 8) {
                        if flip { bubble }
                        Avatar3DView(shape: state.agent.shape, colorKey: state.agent.color, size: size, scheme: scheme,
                                     yaw: awake ? state.heading * Avatar3DView.maxYaw * 0.6 : 0,
                                     pitch: awake ? Avatar3DView.maxPitch * 0.35 : 0,
                                     eyeX: awake ? state.heading * 0.5 : 0, eyeY: 0.2)
                            .frame(width: size, height: size)
                            .offset(y: awake && bob && !reduced ? -2 : 0)
                        if !flip { bubble }
                    }
                    .fixedSize()
                    .frame(width: flip ? max(1, state.target.x - gap) : max(1, geo.size.width - state.target.x - gap),
                           height: below ? max(1, state.target.y - gap) : max(1, geo.size.height - state.target.y - gap),
                           alignment: Alignment(horizontal: flip ? .trailing : .leading, vertical: below ? .bottom : .top))
                    .offset(x: flip ? 0 : state.target.x + gap, y: below ? 0 : state.target.y + gap)
                }
                .frame(width: geo.size.width, height: geo.size.height, alignment: .topLeading)
                .transition(.opacity)
            }
        }
        .allowsHitTesting(false)
        .onAppear { startBob() }
        .onChange(of: state.mood) { _, _ in startBob() }
    }

    private var awake: Bool { [.working, .thinking, .listening, .pointing].contains(state.mood) }

    private func startBob() {
        guard !reduced else { bob = false; return }
        withAnimation(awake ? .easeInOut(duration: 0.45).repeatForever(autoreverses: true) : .default) { bob = awake }
    }

    private var accent: Color {
        Color(hex24: Avatar3DView.portraitColours[state.agent.color] ?? 0x8791A0)
    }

    private var mark: String {
        switch state.mood {
        case .listening: return "●"
        case .thinking: return "…"
        case .working: return ">"
        case .pointing: return "→"
        case .done: return "✓"
        case .problem: return "!"
        case .stopped: return "■"
        }
    }

    private var bubble: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text("~/" + state.agent.name.lowercased())
                .font(.system(size: 10, weight: .medium, design: .monospaced))
                .foregroundStyle(.secondary)
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(mark).foregroundStyle(accent).accessibilityHidden(true)
                Text(state.label.isEmpty ? "working" : state.label)
                    .lineLimit(4)
                    .frame(maxWidth: 260, alignment: .leading)
            }
            .font(.system(size: 12, design: .monospaced))
            if [.working, .pointing, .thinking].contains(state.mood) {
                Text("esc esc to stop")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(.tertiary)
            }
        }
        .padding(.horizontal, 9).padding(.vertical, 6)
        .background(Color.floating)
        .overlay(Rectangle().strokeBorder(state.mood == .problem ? Color.red.opacity(0.6) : Color.primary.opacity(0.25), lineWidth: 1))
        .frame(maxWidth: 300, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A square crosshair in the agent's colour on the exact spot it will act.
private struct Reticle: View {
    let color: Color
    var body: some View {
        ZStack {
            Rectangle().strokeBorder(color, lineWidth: 2)
            Rectangle().fill(color).frame(width: 4, height: 4)
        }
    }
}
