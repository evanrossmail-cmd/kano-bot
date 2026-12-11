import SwiftUI

// MARK: - Avatar solids (the same solids as web/src/avatar/solid.ts, read from Characters/models.json)

/// Every avatar is a closed 3D object described by a signed distance function. It is drawn by casting a ray
/// through each pixel, so turning it is a rigid rotation about its centre: nearer parts hide farther ones and the
/// sphere's outline never changes. The light comes from the top left and swings part of the way round with the
/// solid, so the shading and the shine glide across a turning sphere while flat faces still brighten and darken.
private struct SolidData: Decodable {
    struct Grid: Decodable { let n: Int; let step: Double; let pad: Double; let quant: Double }
    struct Shape: Decodable {
        let op: String
        let cx, cy, a, b, bound: Double
        let field: String?
        /// Darker lines on the front and back (the leaf's vein): [x1, y1, x2, y2, half width] in frame units.
        let veins: [[Double]]
        /// Each eye's outline on the surface: 12 points (x, y, z) about the centre, clockwise from the top left.
        let eyes: [[Double]]
    }
    let maxYaw, maxPitch: Double
    let light, tones, steps, shine: [Double]
    let follow, rim, darkOpacity: Double
    let rasterLo, rasterSpan: Double
    let grid: Grid
    let cell: Double
    let sprite: Int
    let shapes: [String: Shape]
}

/// One avatar's solid, ready to draw.
private final class AvatarSolid {
    let s: SolidData.Shape
    let g: SolidData.Grid
    let field: [Int16]

    init(_ s: SolidData.Shape, _ data: SolidData) {
        self.s = s
        g = data.grid
        if let b64 = s.field, let bytes = Data(base64Encoded: b64) {
            field = bytes.withUnsafeBytes { raw in Array(raw.bindMemory(to: Int16.self)).map { Int16(littleEndian: $0) } }
        } else {
            field = []
        }
    }

    /// The outline's signed distance at a frame point (bilinear; beyond the grid, the distance to it is added).
    @inline(__always) private func outline(_ x: Double, _ y: Double) -> Double {
        let n = g.n, last = Double(n) - 1.0001
        let X = (x + g.pad) / g.step - 0.5, Y = (y + g.pad) / g.step - 0.5
        let gx = min(max(X, 0), last), gy = min(max(Y, 0), last)
        let ix = Int(gx), iy = Int(gy), fx = gx - Double(ix), fy = gy - Double(iy), o = iy * n + ix
        let a = Double(field[o]), b = Double(field[o + 1]), c = Double(field[o + n]), d = Double(field[o + n + 1])
        let v = ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy) / g.quant
        return gx == X && gy == Y ? v : v + hypot(X - gx, Y - gy) * g.step
    }

    /// The solid's signed distance at a point about its centre (never overshoots).
    @inline(__always) func distance(_ x: Double, _ y: Double, _ z: Double) -> Double {
        let a = s.a, b = s.b
        switch s.op {
        case "sphere":
            return (x * x + y * y + z * z).squareRoot() - a
        case "box":
            let qx = abs(x) - a + b, qy = abs(y) - a + b, qz = abs(z) - a + b
            let mx = max(qx, 0), my = max(qy, 0), mz = max(qz, 0)
            return (mx * mx + my * my + mz * mz).squareRoot() + min(max(qx, qy, qz), 0) - b
        case "revolve":
            return outline(s.cx + (x * x + z * z).squareRoot(), s.cy + y)
        case "square":
            return outline(s.cx + max(abs(x), abs(z)), s.cy + y)
        case "octagon":
            let ax = abs(x), az = abs(z)
            return outline(s.cx + max(ax, az, (ax + az) * 0.5.squareRoot()), s.cy + y)
        default:
            let q = b == 0 ? 1 : b, k = min(q, 1)
            let p = outline(s.cx + x, s.cy + y) + a, zz = abs(z) / q, mp = max(p, 0)
            return ((mp * mp + zz * zz).squareRoot() + min(max(p, zz), 0) - a) * k
        }
    }

    @inline(__always) private func onVein(_ x: Double, _ y: Double) -> Bool {
        for v in s.veins where v.count == 5 {
            let ex = v[2] - v[0], ey = v[3] - v[1]
            let t = max(0, min(1, ((x - v[0]) * ex + (y - v[1]) * ey) / (ex * ex + ey * ey)))
            if hypot(x - v[0] - ex * t, y - v[1] - ey * t) < v[4] { return true }
        }
        return false
    }

    /// Tone index per pixel (-1 for none) with the solid turned by yaw (towards the right) and pitch (looking down).
    func render(yaw: Double, pitch: Double, px: Double, data d: SolidData) -> [Int8] {
        let n = Int(d.rasterSpan / px)
        var tone = [Int8](repeating: -1, count: n * n)
        let cyw = cos(yaw), syw = sin(yaw), cp = cos(pitch), sp = sin(pitch)
        let dx = cp * syw, dy = sp, dz = -cp * cyw
        let B = s.bound, e = 0.5
        let fit = s.op == "sphere" || s.op == "box" ? 1.0 : s.op == "inflate" ? 0.95 : 0.85
        let steps = d.steps, shine = d.shine, shiny = s.op != "box"
        let darkTone = Int8(d.tones.count)
        // The light swung part of the way round with the solid (lightFor in solid.ts).
        let L0 = d.light, f = d.follow
        let rx = L0[0] * cyw + L0[2] * syw, rz0 = -L0[0] * syw + L0[2] * cyw
        let ry = L0[1] * cp + rz0 * sp, rz = -L0[1] * sp + rz0 * cp
        let lx = L0[0] + (rx - L0[0]) * f, ly = L0[1] + (ry - L0[1]) * f, lz = L0[2] + (rz - L0[2]) * f
        let ll = max((lx * lx + ly * ly + lz * lz).squareRoot(), 1e-9)
        let L = [lx / ll, ly / ll, lz / ll]
        for j in 0..<n {
            let v = d.rasterLo + (Double(j) + 0.5) * px - s.cy
            for i in 0..<n {
                let u = d.rasterLo + (Double(i) + 0.5) * px - s.cx
                let rr = B * B - u * u - v * v
                if rr <= 0 { continue }
                let half = rr.squareRoot()
                let z1 = v * sp + half * cp
                let ox = u * cyw - z1 * syw, oy = v * cp - half * sp, oz = u * syw + z1 * cyw
                var t = 0.0, hit = false, k = 0
                while k < 96 && t < 2 * half {
                    let dist = distance(ox + dx * t, oy + dy * t, oz + dz * t)
                    if dist < 0.015 { hit = true; break }
                    t += dist * fit
                    k += 1
                }
                if !hit { continue }
                let x = ox + dx * t, y = oy + dy * t, z = oz + dz * t
                let a = distance(x + e, y - e, z - e), b = distance(x - e, y - e, z + e)
                let c = distance(x - e, y + e, z - e), dd = distance(x + e, y + e, z + e)
                var nx = a - b - c + dd, ny = -a - b + c + dd, nz = -a + b - c + dd
                let len = max((nx * nx + ny * ny + nz * nz).squareRoot(), 1e-9)
                nx /= len; ny /= len; nz /= len
                if !s.veins.isEmpty && abs(nz) > 0.2 && onVein(x + s.cx, y + s.cy) { tone[j * n + i] = darkTone; continue }
                let vx = nx * cyw + nz * syw, zz = -nx * syw + nz * cyw
                let vy = ny * cp + zz * sp, vz = -ny * sp + zz * cp
                let light = vx * L[0] + vy * L[1] + vz * L[2]
                // The shine's centre and glow (tones 0 and 1), then six light levels (tones 2...7).
                if shiny && light > shine[0] { tone[j * n + i] = 0; continue }
                if shiny && light > shine[1] { tone[j * n + i] = 1; continue }
                let away = 1 - max(vz, 0)
                let lit = light - d.rim * away * away * away
                tone[j * n + i] = lit > steps[0] ? 2 : lit > steps[1] ? 3 : lit > steps[2] ? 4 : lit > steps[3] ? 5 : lit > steps[4] ? 6 : 7
            }
        }
        return tone
    }

    /// Both eyes turned with the solid, in frame units.
    func eyes(yaw: Double, pitch: Double) -> [[CGPoint]] {
        let cyw = cos(yaw), syw = sin(yaw), cp = cos(pitch), sp = sin(pitch)
        return s.eyes.map { p in
            stride(from: 0, to: p.count - 2, by: 3).map { k in
                let x = p[k], y = p[k + 1], z = p[k + 2]
                let zz = -x * syw + z * cyw
                return CGPoint(x: s.cx + x * cyw + z * syw, y: s.cy + y * cp + zz * sp)
            }
        }
    }
}

private enum SolidStore {
    static let data: SolidData? = {
        guard let url = Bundle.main.url(forResource: "models", withExtension: "json", subdirectory: "Characters"),
              let bytes = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(SolidData.self, from: bytes)
    }()
    static let solids: [String: AvatarSolid] = {
        guard let data else { return [:] }
        return data.shapes.mapValues { AvatarSolid($0, data) }
    }()
    /// Turns drawn at 81 × 81 steps across the range are remembered, so a repeated pose costs nothing.
    private static let frames = NSCache<NSString, NSData>()
    static let poseSteps = 40.0

    static func solid(_ name: String) -> AvatarSolid? { solids[name] ?? solids["orb"] }

    static func tones(_ name: String, yaw: Double, pitch: Double, px: Double) -> [Int8] {
        guard let data, let solid = solid(name) else { return [] }
        let qy = (max(-1, min(1, yaw / data.maxYaw)) * poseSteps).rounded()
        let qp = (max(-1, min(1, pitch / data.maxPitch)) * poseSteps).rounded()
        let key = "\(name):\(px):\(qy):\(qp)" as NSString
        if let hit = frames.object(forKey: key) {
            return [Int8](unsafeUninitializedCapacity: hit.length) { buf, count in
                hit.getBytes(buf.baseAddress!, length: hit.length); count = hit.length
            }
        }
        let tone = solid.render(yaw: qy / poseSteps * data.maxYaw, pitch: qp / poseSteps * data.maxPitch, px: px, data: data)
        frames.setObject(tone.withUnsafeBytes { NSData(bytes: $0.baseAddress, length: $0.count) }, forKey: key)
        return tone
    }
}

// MARK: - The avatar view

struct Avatar3DView: View, Animatable {
    static var maxYaw: Double { SolidStore.data?.maxYaw ?? 0.58 }
    static var maxPitch: Double { SolidStore.data?.maxPitch ?? 0.4 }

    let shape: String
    let colorKey: String
    let size: CGFloat
    let scheme: ColorScheme
    var yaw: Double = 0
    var pitch: Double = 0
    var eyeScaleY: Double = 1

    var animatableData: AnimatablePair<AnimatablePair<Double, Double>, Double> {
        get { AnimatablePair(AnimatablePair(yaw, pitch), eyeScaleY) }
        set {
            yaw = newValue.first.first
            pitch = newValue.first.second
            eyeScaleY = newValue.second
        }
    }

    private static func baseFillRGB(colorKey: String, scheme: ColorScheme) -> (Double, Double, Double) {
        let hex: Int
        if let custom = Agent.portraitColours[colorKey] {
            hex = custom
        } else {
            hex = scheme == .dark ? 0xD9D4C8 : 0x33302B
        }
        return (Double((hex >> 16) & 0xFF) / 255.0, Double((hex >> 8) & 0xFF) / 255.0, Double(hex & 0xFF) / 255.0)
    }

    private static func shadedColor(base: (Double, Double, Double), shade: Double) -> Color {
        if shade >= 0 {
            let a = min(1.0, shade)
            return Color(red: base.0 + (1.0 - base.0) * a, green: base.1 + (1.0 - base.1) * a, blue: base.2 + (1.0 - base.2) * a)
        }
        let k = 1.0 - min(1.0, -shade)
        return Color(red: base.0 * k, green: base.1 * k, blue: base.2 * k)
    }

    var body: some View {
        let art = CharacterPortrait.artSize(size)
        // The drawing reaches 8 units beyond the 48-unit frame on every side, so a turning solid is never cut.
        let span = art * 64 / 48
        Canvas { ctx, canvasSize in
            guard let data = SolidStore.data, let solid = SolidStore.solid(shape) else { return }
            let scale = Double(canvasSize.width) / data.rasterSpan
            let origin = -data.rasterLo
            let yAngle = max(-data.maxYaw, min(data.maxYaw, yaw))
            let pAngle = max(-data.maxPitch, min(data.maxPitch, pitch))
            let isFlat = abs(yAngle) < 1e-4 && abs(pAngle) < 1e-4
            // Half a sprite pixel once a sprite pixel spans two points or more, a whole one below that.
            let px = Double(art) / Double(data.sprite) >= 2 ? 1.0 : 2.0
            let tone = SolidStore.tones(shape, yaw: yAngle, pitch: pAngle, px: px)
            let n = Int(data.rasterSpan / px)
            guard tone.count == n * n else { return }
            let base = Self.baseFillRGB(colorKey: colorKey, scheme: scheme)
            var paths = [Path](repeating: Path(), count: data.tones.count + 1)
            for j in 0..<n {
                var i = 0
                while i < n {
                    let t = tone[j * n + i]
                    if t < 0 { i += 1; continue }
                    var k = i + 1
                    while k < n && tone[j * n + k] == t { k += 1 }
                    paths[Int(t)].addRect(CGRect(x: Double(i) * px * scale, y: Double(j) * px * scale, width: Double(k - i) * px * scale, height: px * scale))
                    i = k
                }
            }
            var bodyPath = Path()
            for path in paths { bodyPath.addPath(path) }
            ctx.drawLayer { layer in
                for (index, path) in paths.enumerated() where !path.isEmpty {
                    let shade = index < data.tones.count ? data.tones[index] : -data.darkOpacity
                    layer.fill(path, with: .color(Self.shadedColor(base: base, shade: shade)))
                }
                // The eyes ride on the surface; at rest they are exact rectangles.
                var eyesPath = Path()
                let squash = max(0.12, min(1, eyeScaleY))
                for eye in solid.eyes(yaw: yAngle, pitch: pAngle) where !eye.isEmpty {
                    let midY = eye.map(\.y).reduce(0, +) / Double(eye.count)
                    let pts = eye.map { CGPoint(x: ($0.x + origin) * scale, y: (midY + ($0.y - midY) * squash + origin) * scale) }
                    if isFlat, let first = pts.first, let opposite = pts.dropFirst(6).first {
                        eyesPath.addRect(CGRect(x: first.x, y: first.y, width: opposite.x - first.x, height: opposite.y - first.y))
                    } else {
                        eyesPath.addLines(pts)
                        eyesPath.closeSubpath()
                    }
                }
                // The eyes are paint on the surface, so they never show beyond the body's outline.
                layer.clip(to: bodyPath)
                if scheme == .dark {
                    layer.blendMode = .destinationOut
                    layer.fill(eyesPath, with: .color(.black))
                } else {
                    layer.fill(eyesPath, with: .color(Color(hex24: 0xF8F8F6)))
                }
            }
        }
        .frame(width: span, height: span)
        .frame(width: art, height: art)
    }
}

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
    static func artSize(_ size: CGFloat) -> CGFloat { max(2, ceil(size / 24 * 1.05 * 2)) / 2 * 24 }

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

    var body: some View {
        let yaw = interactiveHover && !reduced ? Double(hoverLook.width) * Avatar3DView.maxYaw : 0
        let pitch = interactiveHover && !reduced ? Double(hoverLook.height) * Avatar3DView.maxPitch : 0
        Avatar3DView(shape: agent.avatarShape, colorKey: agent.avatarColor, size: size, scheme: scheme, yaw: yaw, pitch: pitch)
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
                if next != hoverLook {
                    withAnimation(.easeOut(duration: 0.14)) { hoverLook = next }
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
    let showMain: Bool
    @Environment(\.scenePhase) private var phase
    @State private var blink = false
    @State private var bob = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var gaze = CGSize.zero

    var body: some View {
        // Avatars are still unless their agent is working, its reply is being written, or the pointer is over them.
        let activity = still && !header ? "idle" : model.mood(agent)
        let mood = still ? "idle" : activity
        let working = !["idle", "resting", "offline", "waiting", "paused", "queued", "success", "error"].contains(activity)
        let responsive = !reduced && phase == .active
        let hoverAllowed = !reduced && phase != .background
        let moving = responsive && working
        let activePointer = hoverAllowed ? (pointerLook ?? externalHoverLook) : nil
        let look = activePointer ?? (responsive ? (responseLook ?? (moving ? gaze : .zero)) : .zero)
        let hovered = activePointer != nil
        let bobbing = moving || hovered || (responsive && responseLook != nil)
        let art = CharacterPortrait.artSize(size)
        let normX = max(-1.0, min(1.0, Double(look.width) / 3.0))
        let normY = max(-1.0, min(1.0, Double(look.height) / 3.0))

        Avatar3DView(
            shape: agent.avatarShape,
            colorKey: agent.avatarColor,
            size: size,
            scheme: scheme,
            yaw: normX * Avatar3DView.maxYaw,
            pitch: normY * Avatar3DView.maxPitch,
            eyeScaleY: moving && blink ? 0.14 : 1.0
        )
        // Look is at most 3. The body turns as a solid about its centre (no sideways slide) and bobs while working or hovered.
        .offset(y: bob ? art / 24 : 0)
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
            if next != pointerLook {
                withAnimation(.easeOut(duration: 0.14)) { pointerLook = next }
            }
        }
        .animation(hoverAllowed ? .easeOut(duration: 0.14) : nil, value: externalHoverLook)
        .animation(responsive ? .easeOut(duration: 0.15) : nil, value: responseLook)
        .task(id: bobbing ? (working || responseLook != nil ? "busy" : "hover") : "still") {
            // A two-frame bob, quicker while the agent works or its reply is being written.
            bob = false
            guard bobbing else { return }
            let beat = working || responseLook != nil ? 320 : 450
            while !Task.isCancelled {
                withAnimation(.linear(duration: 0.06)) { bob.toggle() }
                try? await Task.sleep(for: .milliseconds(beat))
            }
            bob = false
        }
        .task(id: moving ? activity : "still") {
            gaze = .zero
            blink = false
            guard moving else { return }
            do {
                // Working agents turn their 3D head smoothly from side to side and blink, each starting at a different moment.
                try await Task.sleep(for: .milliseconds(agent.id.utf8.reduce(0) { ($0 + Int($1)) % 600 }))
                while !Task.isCancelled {
                    withAnimation(.easeInOut(duration: 0.38)) { gaze = activity == "listening" ? CGSize(width: 0, height: -2.4) : CGSize(width: -2.6, height: 0.25) }
                    try await Task.sleep(for: .milliseconds(1300))
                    withAnimation(.easeInOut(duration: 0.38)) { gaze = activity == "listening" ? CGSize(width: 0, height: -2.4) : activity == "speaking" ? CGSize(width: 0.8, height: 0) : CGSize(width: 2.6, height: -0.25) }
                    try await Task.sleep(for: .milliseconds(1300))
                    withAnimation(.easeInOut(duration: 0.08)) { blink = true }
                    try await Task.sleep(for: .milliseconds(90))
                    withAnimation(.easeOut(duration: 0.09)) { blink = false }
                    try await Task.sleep(for: .milliseconds(500))
                }
            } catch {}
        }
        .accessibilityHidden(true)
    }
}

extension Color {
    init(hex24 n: Int) { self.init(red: Double(n >> 16) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255) }
    static func surface(_ light: Int, _ dark: Int) -> Color {
        Color(nsColor: NSColor(name: nil) { a in
            let n = a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(n >> 16) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
        })
    }
    static let controlFocus = surface(0x727272, 0x969696)
    static let canvas = surface(0xE8E9EA, 0x121212)
    static let sidebar = surface(0xF2F2F0, 0x0E0E0E)
    static let floating = surface(0xFFFFFE, 0x212121)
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
        let points: [CGPoint] = agents.count <= 2 ? [.init(x: 0, y: 0.04), .init(x: 0.38, y: 0.34)] : agents.count == 3 ? [.init(x: 0.23, y: 0), .init(x: 0, y: 0.44), .init(x: 0.46, y: 0.44)] : [.zero, .init(x: 0.46, y: 0), .init(x: 0, y: 0.46), .init(x: 0.46, y: 0.46)]
        ZStack(alignment: .topLeading) {
            ForEach(Array(agents.enumerated()), id: \.element.id) { index, a in CharacterPortrait(agent: a, size: size * (agents.count <= 2 ? 0.62 : 0.54), still: still).offset(x: size * points[index].x, y: size * points[index].y) }
        }.frame(width: size, height: size, alignment: .topLeading)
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
