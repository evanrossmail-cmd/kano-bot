import SwiftUI

extension Workspace.Agent: KanoAgentAppearance {}

extension ColorScheme {
    var canvas: Color { .canvas }
    var surface: Color { .floating }
    var ink: Color { .primary }
    var accent: Color { .controlFocus }
    var attention: Color { Color.surface(0x9A432A, 0xECA487) }
    var rule: Color { .primary.opacity(0.22) }
}

extension View {
    func kanoStyle() -> some View {
        self.font(.system(size: 15, weight: .light)).fontDesign(.monospaced)
            .tint(Color.controlFocus).buttonStyle(.plain).textFieldStyle(.plain)
    }
}

struct SquareControl: View {
    let title, icon: String
    let action: () -> Void

    init(_ title: String, _ icon: String, action: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .frame(width: 34, height: 34).background(Color.floating).border(Color.primary.opacity(0.22))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel(title)
    }
}

struct SectionLabel: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        HStack(spacing: 6) {
            Text("#").accessibilityHidden(true)
            Text(text)
        }
        .font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary)
    }
}

struct TerminalButton: ButtonStyle {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.isEnabled) private var enabled
    var filled = false

    func makeBody(configuration: Configuration) -> some View {
        let inverted = filled != configuration.isPressed
        configuration.label.font(.system(size: 14, weight: filled ? .semibold : .regular))
            .padding(.horizontal, 12).frame(minHeight: 44)
            .foregroundStyle(inverted ? scheme.canvas : scheme.ink)
            .background(inverted ? scheme.ink : scheme.surface)
            .border(inverted ? scheme.ink : scheme.rule)
            .contentShape(Rectangle()).opacity(enabled ? 1 : 0.45)
    }
}

struct GlyphButton: View {
    let title, icon: String
    let action: () -> Void

    init(_ title: String, _ icon: String, action: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: icon).font(.body.weight(.medium))
                .frame(width: 44, height: 44).contentShape(Rectangle())
        }.accessibilityLabel(title)
    }
}

struct Portrait: View {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var phase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let agent: Workspace.Agent
    var size: CGFloat = 40
    var working = false

    @State private var started: Date?

    var body: some View {
        let moving = working && phase == .active && !reduceMotion
        TimelineView(.animation(paused: !moving)) { time in
            let t = moving ? max(0, time.date.timeIntervalSince(started ?? time.date)) : 0
            let cycle = t.truncatingRemainder(dividingBy: 4.2)
            let eyeScale: Double = !moving ? 1.0
                : (cycle > 3.74 && cycle < 3.82) ? 0.167
                : ((cycle > 3.70 && cycle <= 3.74) || (cycle >= 3.82 && cycle < 3.86)) ? 0.5
                : 1.0
            let bodyYaw = moving ? sin(t * 1.9) * 0.46 : 0
            let bodyPitch = moving ? sin(t * 1.35) * 0.12 : 0
            let eyeX = moving ? sin(t * 1.9 + 0.34) : 0
            let eyeY = moving ? sin(t * 1.35 + 0.28) * 0.45 : 0
            let bobOffset = moving ? (cos(t * 3.8) - 1) * max(0.8, size / 28) : 0
            Avatar3DView(shape: agent.avatarShape, colorKey: agent.avatarColor, size: size, scheme: scheme,
                         yaw: bodyYaw,
                         pitch: bodyPitch,
                         eyeX: eyeX,
                         eyeY: eyeY,
                         eyeScaleY: eyeScale)
                .offset(y: bobOffset)
                .animation(!moving && !reduceMotion && phase == .active ? .smooth(duration: 0.2) : nil, value: moving)
        }
        .onChange(of: moving, initial: true) { _, active in started = active ? Date() : nil }
        .frame(width: size, height: size).accessibilityHidden(true)
    }
}

struct ConnectionStatus: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        if store.offline || store.workspace?.pause.paused == true {
            Label(store.offline ? "Reconnecting to your Mac…" : "Agents paused on Mac",
                  systemImage: store.offline ? "wifi.slash" : "pause")
                .font(.caption.weight(.medium)).foregroundStyle(scheme.attention)
                .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                .background(scheme.attention.opacity(0.10))
        }
    }
}

struct TimeLabel: View {
    let milliseconds: Double
    var body: some View {
        let time = Date(timeIntervalSince1970: milliseconds / 1000)
        Text(time, format: Calendar.current.isDateInToday(time) ? .dateTime.hour().minute() : .dateTime.day().month(.abbreviated))
            .font(.caption2).foregroundStyle(.secondary)
    }
}

struct ChatPortrait: View {
    @Environment(WorkspaceStore.self) var store
    let chat: Workspace.Chat
    let agent: Workspace.Agent
    let size: CGFloat
    var working = false

    var body: some View {
        if chat.isGroup {
            let ids = [agent.id] + chat.memberIds + [chat.peerAgentId].compactMap { $0 }
            let members = ids.reduce(into: [Workspace.Agent]()) { result, id in
                if result.count < 4, !result.contains(where: { $0.id == id }), let member = store.workspace?.agent(id) {
                    result.append(member)
                }
            }
            GroupPortrait(members: members, size: size) { member, extent in
                Portrait(agent: member, size: extent)
            }
        } else {
            Portrait(agent: agent, size: size, working: working)
        }
    }
}
