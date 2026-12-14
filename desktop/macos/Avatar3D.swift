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
        let seed: Int32?
        let field: String?
        /// Darker lines on the front and back (the leaf's vein): [x1, y1, x2, y2, half width] in frame units.
        let veins: [[Double]]
        /// Each eye's pixel-notched outline on the surface: 20 points (x, y, z) about the centre, clockwise from the top-left notch.
        let eyes: [[Double]]
    }
    let maxYaw, maxPitch: Double
    let eyeLeadX, eyeLeadY: Double?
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
    let seed: Int32

    init(_ name: String, _ s: SolidData.Shape, _ data: SolidData) {
        self.s = s
        g = data.grid
        if let provided = s.seed {
            seed = provided
        } else {
            var h: Int32 = 7
            for byte in name.utf8 { h = (h &* 31) &+ Int32(byte) }
            seed = h
        }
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

    @inline(__always) private func hash3(_ ix: Int32, _ iy: Int32, _ iz: Int32, _ seed: Int32) -> Double {
        var h = UInt32(bitPattern:
            (ix &* 374761393) &+ (iy &* 668265263) &+ (iz &* 2147483647) &+ (seed &* 1597334677)
        )
        h = (h ^ (h >> 13)) &* 1274126177
        return Double(h ^ (h >> 16)) / 4294967296.0
    }

    @inline(__always) private func surfaceBlock3D(
        _ x: Double, _ y: Double, _ z: Double,
        _ nx: Double, _ ny: Double, _ nz: Double
    ) -> (key: Int32, nudge: Double, sz: Int) {
        let ax = abs(nx), ay = abs(ny), az = abs(nz)
        let u: Double, v: Double, faceId: Int32
        if az >= ax && az >= ay { u = x; v = y; faceId = nz >= 0 ? 1 : 2 }
        else if ax >= ay { u = z; v = y; faceId = nx >= 0 ? 3 : 4 }
        else { u = x; v = z; faceId = ny >= 0 ? 5 : 6 }

        let u8 = Int32(floor((u + 40.0) / 8.0)), v8 = Int32(floor((v + 40.0) / 8.0))
        if hash3(u8, v8, faceId, seed &+ 11) < 0.28 {
            return ((faceId << 20) | ((u8 + 32) << 10) | (v8 + 32) | (1 << 24), (hash3(u8, v8, faceId, seed &+ 91) - 0.5) * 0.24, 8)
        }
        let u6 = Int32(floor((u + 40.0) / 6.0)), v6 = Int32(floor((v + 40.0) / 6.0))
        if hash3(u6, v6, faceId, seed &+ 22) < 0.42 {
            return ((faceId << 20) | ((u6 + 32) << 10) | (v6 + 32) | (2 << 24), (hash3(u6, v6, faceId, seed &+ 92) - 0.5) * 0.24, 6)
        }
        let u4 = Int32(floor((u + 40.0) / 4.0)), v4 = Int32(floor((v + 40.0) / 4.0))
        if hash3(u4, v4, faceId, seed &+ 33) < 0.62 {
            return ((faceId << 20) | ((u4 + 32) << 10) | (v4 + 32) | (3 << 24), (hash3(u4, v4, faceId, seed &+ 93) - 0.5) * 0.22, 4)
        }
        let u2 = Int32(floor((u + 40.0) / 2.0)), v2 = Int32(floor((v + 40.0) / 2.0))
        return ((faceId << 20) | ((u2 + 32) << 10) | (v2 + 32) | (4 << 24), (hash3(u2, v2, faceId, seed &+ 94) - 0.5) * 0.20, 2)
    }

    private struct BlockStat {
        var sumL: Double = 0
        var sumVz: Double = 0
        var count: Int = 0
        let nudge: Double
        let sz: Int
    }

    /// Tone index per pixel (-1 for none) with the solid turned by yaw (towards the right) and pitch (looking down).
    func render(yaw: Double, pitch: Double, px: Double, data d: SolidData) -> [Int8] {
        let n = Int(d.rasterSpan / px)
        var tone = [Int8](repeating: -1, count: n * n)
        var blockKeys = [Int32](repeating: 0, count: n * n)
        var blockStats: [Int32: BlockStat] = [:]
        blockStats.reserveCapacity(192)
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
                let idx = j * n + i
                let x = ox + dx * t, y = oy + dy * t, z = oz + dz * t
                let a = distance(x + e, y - e, z - e), b = distance(x - e, y - e, z + e)
                let c = distance(x - e, y + e, z - e), dd = distance(x + e, y + e, z + e)
                var nx = a - b - c + dd, ny = -a - b + c + dd, nz = -a + b - c + dd
                let len = max((nx * nx + ny * ny + nz * nz).squareRoot(), 1e-9)
                nx /= len; ny /= len; nz /= len
                if !s.veins.isEmpty && abs(nz) > 0.2 && onVein(x + s.cx, y + s.cy) { tone[idx] = darkTone; continue }
                let vx = nx * cyw + nz * syw, zz = -nx * syw + nz * cyw
                let vy = ny * cp + zz * sp, vz = -ny * sp + zz * cp
                let light = vx * L[0] + vy * L[1] + vz * L[2]
                let blk = surfaceBlock3D(x, y, z, nx, ny, nz)
                blockKeys[idx] = blk.key
                if var st = blockStats[blk.key] {
                    st.sumL += light
                    st.sumVz += vz
                    st.count += 1
                    blockStats[blk.key] = st
                } else {
                    blockStats[blk.key] = BlockStat(sumL: light, sumVz: vz, count: 1, nudge: blk.nudge, sz: blk.sz)
                }
            }
        }
        var blockTone: [Int32: Int8] = [:]
        blockTone.reserveCapacity(blockStats.count)
        for (key, st) in blockStats {
            let avgL = st.sumL / Double(st.count) + st.nudge
            let avgVz = st.sumVz / Double(st.count)
            let canShine = shiny && st.sz <= 6
            if canShine && avgL > shine[0] { blockTone[key] = 0; continue }
            if canShine && avgL > shine[1] { blockTone[key] = 1; continue }
            let away = 1 - max(avgVz, 0)
            let lit = avgL - d.rim * away * away * away
            blockTone[key] = lit > steps[0] ? 2 : lit > steps[1] ? 3 : lit > steps[2] ? 4 : lit > steps[3] ? 5 : lit > steps[4] ? 6 : 7
        }
        for idx in 0..<(n * n) {
            let k = blockKeys[idx]
            if k != 0, let bt = blockTone[k] { tone[idx] = bt }
        }
        return tone
    }

    /// Both eyes turned with the solid plus optional gaze lead, in frame units.
    func eyes(yaw: Double, pitch: Double, eyeX: Double, eyeY: Double, data d: SolidData) -> [[CGPoint]] {
        let cyw = cos(yaw), syw = sin(yaw), cp = cos(pitch), sp = sin(pitch)
        let leadX = eyeX * (d.eyeLeadX ?? 2.8)
        let leadY = eyeY * (d.eyeLeadY ?? 1.8)
        return s.eyes.map { p in
            stride(from: 0, to: p.count - 2, by: 3).map { k in
                let x = p[k], y = p[k + 1], z = p[k + 2]
                let zz = -x * syw + z * cyw
                return CGPoint(x: s.cx + x * cyw + z * syw + leadX, y: s.cy + y * cp + zz * sp + leadY)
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
        return Dictionary(uniqueKeysWithValues: data.shapes.map { ($0.key, AvatarSolid($0.key, $0.value, data)) })
    }()
    /// Turns drawn at 81 × 81 steps across the range are remembered, so a repeated pose costs nothing.
    private final class Frame {
        let tones: [Int8]
        init(_ tones: [Int8]) { self.tones = tones }
    }

    private static let frames: NSCache<NSString, Frame> = {
        let cache = NSCache<NSString, Frame>()
        cache.countLimit = 512
        return cache
    }()
    static let poseSteps = 40.0

    static func solid(_ name: String) -> AvatarSolid? { solids[name] ?? solids["orb"] }

    static func tones(_ name: String, yaw: Double, pitch: Double, px: Double) -> [Int8] {
        guard let data, let solid = solid(name) else { return [] }
        let qy = (max(-1, min(1, yaw / data.maxYaw)) * poseSteps).rounded()
        let qp = (max(-1, min(1, pitch / data.maxPitch)) * poseSteps).rounded()
        let key = "\(name):\(px):\(qy):\(qp)" as NSString
        if let hit = frames.object(forKey: key) { return hit.tones }
        let tone = solid.render(yaw: qy / poseSteps * data.maxYaw, pitch: qp / poseSteps * data.maxPitch, px: px, data: data)
        frames.setObject(Frame(tone), forKey: key)
        return tone
    }
}

// MARK: - The avatar view

extension Color {
    init(hex24 n: Int) { self.init(red: Double(n >> 16) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255) }
}

struct Avatar3DView: View, Animatable {
    // Decode the models and prepare the sidebar and full-size resting poses
    // before opening the drawer. Only immutable solids and NSCache are shared.
    static func preparePortraits() async {
        await Task.detached(priority: .utility) {
            guard let data = SolidStore.data else { return }
            for px in [2.0, 1.0] {
                for name in data.shapes.keys {
                    _ = SolidStore.tones(name, yaw: 0, pitch: 0, px: px)
                }
            }
        }.value
    }

    static let portraitColours = ["coral":0xC8745A,"amber":0xC79A45,"moss":0x8AA37B,"teal":0x6FA39C,"sky":0x7D9DBB,"indigo":0x8B8DBE,"plum":0xA688B0,"rose":0xC9919A,"clay":0xB08A6C,"slate":0x8791A0]
    static func artSize(_ size: CGFloat) -> CGFloat { max(2, ceil(size / 24 * 1.05 * 2)) / 2 * 24 }
    static var maxYaw: Double { SolidStore.data?.maxYaw ?? 0.58 }
    static var maxPitch: Double { SolidStore.data?.maxPitch ?? 0.4 }

    let shape: String
    let colorKey: String
    let size: CGFloat
    let scheme: ColorScheme
    var yaw: Double = 0
    var pitch: Double = 0
    var eyeX: Double = 0
    var eyeY: Double = 0
    var eyeScaleY: Double = 1

    var animatableData: AnimatablePair<AnimatablePair<Double, Double>, AnimatablePair<AnimatablePair<Double, Double>, Double>> {
        get { AnimatablePair(AnimatablePair(yaw, pitch), AnimatablePair(AnimatablePair(eyeX, eyeY), eyeScaleY)) }
        set {
            yaw = newValue.first.first
            pitch = newValue.first.second
            eyeX = newValue.second.first.first
            eyeY = newValue.second.first.second
            eyeScaleY = newValue.second.second
        }
    }

    private static func baseFillRGB(colorKey: String, scheme: ColorScheme) -> (Double, Double, Double) {
        let hex: Int
        if let custom = Self.portraitColours[colorKey] {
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
        let art = Self.artSize(size)
        // The drawing reaches 8 units beyond the 48-unit frame on every side, so a turning solid is never cut.
        let span = art * 64 / 48
        Canvas(rendersAsynchronously: true) { ctx, canvasSize in
            guard let data = SolidStore.data, let solid = SolidStore.solid(shape) else { return }
            let scale = Double(canvasSize.width) / data.rasterSpan
            let origin = -data.rasterLo
            let yAngle = max(-data.maxYaw, min(data.maxYaw, yaw))
            let pAngle = max(-data.maxPitch, min(data.maxPitch, pitch))
            let exNorm = max(-1.0, min(1.0, eyeX))
            let eyNorm = max(-1.0, min(1.0, eyeY))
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
                // The eyes ride on the surface with crisp 1px pixel-notched corners and lead the body's turn.
                var eyesPath = Path()
                let squash = max(0.12, min(1, eyeScaleY))
                for eye in solid.eyes(yaw: yAngle, pitch: pAngle, eyeX: exNorm, eyeY: eyNorm, data: data) where !eye.isEmpty {
                    let midY = eye.map(\.y).reduce(0, +) / Double(eye.count)
                    let pts = eye.map { CGPoint(x: ($0.x + origin) * scale, y: (midY + ($0.y - midY) * squash + origin) * scale) }
                    eyesPath.addLines(pts)
                    eyesPath.closeSubpath()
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
