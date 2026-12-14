import SwiftUI

// MARK: - CharacterPortrait Views

struct CharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    var still = false
    var interactiveHover = false
    var header = false
    var responseLook: CGSize? = nil
    var externalHoverLook: CGSize? = nil
    var showMain = false

    /// Matches pixelScale in web/src/avatar/pixels.ts: each micro-pixel is a whole number of half-points.
    static func artSize(_ size: CGFloat) -> CGFloat { Avatar3DView.artSize(size) }

    var body: some View {
        if still && !header {
            StillCharacterPortrait(agent: agent, size: size, showMain: showMain, interactiveHover: interactiveHover)
        } else {
            LiveCharacterPortrait(agent: agent, size: size, still: still, header: header, responseLook: responseLook, externalHoverLook: externalHoverLook, showMain: showMain)
        }
    }
}

private struct StillCharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    let showMain: Bool
    let interactiveHover: Bool
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var hoverLook: CGSize = .zero
    @State private var hoverEyeLook: CGSize = .zero

    var body: some View {
        let yaw = interactiveHover && !reduced ? Double(hoverLook.width) * Avatar3DView.maxYaw : 0
        let pitch = interactiveHover && !reduced ? Double(hoverLook.height) * Avatar3DView.maxPitch : 0
        let eyeX = interactiveHover && !reduced ? Double(hoverEyeLook.width) : 0
        let eyeY = interactiveHover && !reduced ? Double(hoverEyeLook.height) : 0
        Avatar3DView(shape: agent.avatarShape, colorKey: agent.avatarColor, size: size, scheme: scheme, yaw: yaw, pitch: pitch, eyeX: eyeX, eyeY: eyeY)
            .frame(width: size, height: size)
            .contentShape(Rectangle())
            .onContinuousHover { event in
                guard interactiveHover, !reduced else { return }
                let next: CGSize
                switch event {
                case .active(let p):
                    next = CGSize(
                        width: max(-1, min(1, 2 * p.x / max(1, size) - 1)),
                        height: max(-1, min(1, 2 * p.y / max(1, size) - 1))
                    )
                case .ended:
                    next = .zero
                }
                if next != hoverEyeLook {
                    withAnimation(.easeOut(duration: 0.08)) { hoverEyeLook = next }
                }
                if next != hoverLook {
                    withAnimation(.easeOut(duration: 0.18)) { hoverLook = next }
                }
            }
            .overlay(alignment: .bottomTrailing) {
                if showMain && agent.isMain {
                    Image(systemName: "star.fill").font(.system(size: size * 0.17)).foregroundStyle(.yellow).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x: size * 0.1, y: size * 0.1)
                }
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

private struct LiveCharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    @EnvironmentObject var model: Model
    let still: Bool
    let header: Bool
    let responseLook: CGSize?
    let externalHoverLook: CGSize?
    @State private var pointerLook: CGSize?
    @State private var pointerEyeLook: CGSize?
    let showMain: Bool
    @Environment(\.scenePhase) private var phase
    @State private var eyeScale: Double = 1.0
    @State private var bob = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var gaze = CGSize.zero
    @State private var eyeGaze = CGSize.zero

    var body: some View {
        // Avatars are still unless their agent is working, its reply is being written, or the pointer is over them.
        let activity = still && !header ? "idle" : model.mood(agent)
        let mood = still ? "idle" : activity
        let working = !["idle", "resting", "offline", "waiting", "paused", "queued", "success", "error"].contains(activity)
        let responsive = !reduced && phase == .active
        let hoverAllowed = !reduced && phase != .background
        let moving = responsive && working
        let activePointer = hoverAllowed ? (pointerLook ?? externalHoverLook) : nil
        let activeEyePointer = hoverAllowed ? (pointerEyeLook ?? externalHoverLook) : nil
        let look = activePointer ?? (responsive ? (responseLook ?? (moving ? gaze : .zero)) : .zero)
        let eyeLook = activeEyePointer ?? (responsive ? (responseLook ?? (moving ? eyeGaze : .zero)) : .zero)
        let hovered = activePointer != nil
        let bobbing = moving || hovered || (responsive && responseLook != nil)
        let art = CharacterPortrait.artSize(size)
        let normX = max(-1.0, min(1.0, Double(look.width) / 3.0))
        let normY = max(-1.0, min(1.0, Double(look.height) / 3.0))
        let eyeNormX = max(-1.0, min(1.0, Double(eyeLook.width) / 3.0))
        let eyeNormY = max(-1.0, min(1.0, Double(eyeLook.height) / 3.0))

        Avatar3DView(
            shape: agent.avatarShape,
            colorKey: agent.avatarColor,
            size: size,
            scheme: scheme,
            yaw: normX * Avatar3DView.maxYaw,
            pitch: normY * Avatar3DView.maxPitch,
            eyeX: eyeNormX,
            eyeY: eyeNormY,
            eyeScaleY: moving ? eyeScale : 1.0
        )
        // Look is at most 3. The body turns as a solid about its centre (no sideways slide) and floats smoothly while working or hovered.
        .offset(y: bob ? -art / 24 : 0)
        .opacity(mood == "offline" ? 0.48 : 1)
        .frame(width: size, height: size)
        .overlay(alignment: .bottomTrailing) {
            if let symbol = ["waiting": "exclamationmark", "paused": "pause.fill", "error": "exclamationmark.triangle", "offline": "wifi.slash", "queued": "clock"][mood] {
                Image(systemName: symbol).font(.system(size: size * 0.18, weight: .semibold)).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).accessibilityLabel(mood).offset(x: size * 0.1, y: size * 0.1)
            } else if showMain && agent.isMain {
                Image(systemName: "star.fill").font(.system(size: size * 0.17)).foregroundStyle(.yellow).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x: size * 0.1, y: size * 0.1)
            }
        }
        .frame(width: size, height: size)
        .contentShape(Rectangle())
        .onContinuousHover { event in
            guard hoverAllowed, !still || header else { return }
            let next: CGSize?
            switch event {
            case .active(let p):
                next = CGSize(
                    width: max(-1, min(1, 2 * p.x / max(1, size) - 1)) * 3.0,
                    height: max(-1, min(1, 2 * p.y / max(1, size) - 1)) * 3.0
                )
            case .ended:
                next = nil
            }
            if next != pointerEyeLook {
                withAnimation(.easeOut(duration: 0.08)) { pointerEyeLook = next }
            }
            if next != pointerLook {
                withAnimation(.easeOut(duration: 0.18)) { pointerLook = next }
            }
        }
        .animation(hoverAllowed ? .easeOut(duration: 0.16) : nil, value: externalHoverLook)
        .animation(responsive ? .easeOut(duration: 0.16) : nil, value: responseLook)
        .task(id: bobbing ? (working || responseLook != nil ? "busy" : "hover") : "still") {
            // Smooth eased float while the agent works, replies, or is hovered.
            withAnimation(.easeOut(duration: 0.15)) { bob = false }
            guard bobbing else { return }
            let halfCycle = working || responseLook != nil ? 0.43 : 0.58
            while !Task.isCancelled {
                withAnimation(.easeInOut(duration: halfCycle)) { bob.toggle() }
                try? await Task.sleep(for: .milliseconds(Int(halfCycle * 1000)))
            }
            withAnimation(.easeOut(duration: 0.15)) { bob = false }
        }
        .task(id: moving ? activity : "still") {
            gaze = .zero
            eyeGaze = .zero
            eyeScale = 1.0
            guard moving else { return }
            do {
                // Working agents dart their eyes first, then smoothly turn their 3D body to follow, with pixel-stepped blinks.
                try await Task.sleep(for: .milliseconds(agent.id.utf8.reduce(0) { ($0 + Int($1)) % 600 }))
                while !Task.isCancelled {
                    let leftTarget = activity == "listening" ? CGSize(width: 0, height: -2.4) : CGSize(width: -2.5, height: 0.25)
                    withAnimation(.easeOut(duration: 0.16)) { eyeGaze = leftTarget }
                    try await Task.sleep(for: .milliseconds(75))
                    withAnimation(.easeInOut(duration: 0.42)) { gaze = leftTarget }
                    try await Task.sleep(for: .milliseconds(1225))

                    let rightTarget = activity == "listening" ? CGSize(width: 0, height: -2.4) : activity == "speaking" ? CGSize(width: 0.8, height: 0) : CGSize(width: 2.5, height: -0.25)
                    withAnimation(.easeOut(duration: 0.16)) { eyeGaze = rightTarget }
                    try await Task.sleep(for: .milliseconds(75))
                    withAnimation(.easeInOut(duration: 0.42)) { gaze = rightTarget }
                    try await Task.sleep(for: .milliseconds(1225))

                    // Pixel-stepped blink (12u -> 6u -> 2u -> 6u -> 12u).
                    eyeScale = 0.5
                    try await Task.sleep(for: .milliseconds(45))
                    eyeScale = 0.167
                    try await Task.sleep(for: .milliseconds(85))
                    eyeScale = 0.5
                    try await Task.sleep(for: .milliseconds(45))
                    eyeScale = 1.0
                    try await Task.sleep(for: .milliseconds(480))
                }
            } catch {}
        }
        .accessibilityHidden(true)
    }
}

struct ChatPortrait: View {
    let chat: Chat, agent: Agent, size: CGFloat
    var showMain = false
    var still = false
    var interactiveHover = false
    var header = false
    var responseLook: CGSize? = nil
    var externalHoverLook: CGSize? = nil
    var body: some View {
        if !showMain && ["group", "team"].contains(chat.kind) {
            GroupChatPortrait(chat: chat, agent: agent, size: size, still: still)
        } else {
            CharacterPortrait(agent: agent, size: size, still: still, interactiveHover: interactiveHover, header: header, responseLook: responseLook, externalHoverLook: externalHoverLook, showMain: showMain)
        }
    }
}

private struct GroupChatPortrait: View {
    let chat: Chat, agent: Agent, size: CGFloat, still: Bool
    @EnvironmentObject private var model: Model
    var body: some View {
        let ids = [agent.id] + chat.memberIds + [chat.peerAgentId].compactMap { $0 }
        let agents = ids.reduce(into: [Agent]()) { list, id in
            if list.count < 4, !list.contains(where: { $0.id == id }), let a = model.workspace?.agents.first(where: { $0.id == id }) { list.append(a) }
        }
        GroupPortrait(members: agents, size: size) { member, extent in
            CharacterPortrait(agent: member, size: extent, still: still)
        }
    }
}

struct HoverTrackBox<Content: View>: View {
    @ViewBuilder let content: (CGSize?) -> Content
    @State private var boxSize: CGSize = .zero
    @State private var hoverLook: CGSize? = nil

    var body: some View {
        content(hoverLook)
            .background(
                GeometryReader { geo in
                    Color.clear
                        .onAppear { boxSize = geo.size }
                        .onChange(of: geo.size) { _, newSize in boxSize = newSize }
                }
            )
            .onContinuousHover { event in
                let next: CGSize?
                switch event {
                case .active(let p):
                    let w = max(1, boxSize.width)
                    let h = max(1, boxSize.height)
                    next = CGSize(
                        width: max(-1, min(1, 2 * p.x / w - 1)) * 3.0,
                        height: max(-1, min(1, 2 * p.y / h - 1)) * 3.0
                    )
                case .ended:
                    next = nil
                }
                if next != hoverLook {
                    withAnimation(.easeOut(duration: 0.14)) { hoverLook = next }
                }
            }
    }
}
