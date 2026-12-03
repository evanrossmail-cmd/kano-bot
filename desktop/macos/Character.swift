import SwiftUI

struct CharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    var still = false
    var header = false
    var responseLook: CGSize? = nil
    var showMain = false

    static let cache = NSCache<NSString, NSImage>()
    static func layer(_ name:String) -> Image {
        if let cached = Self.cache.object(forKey: name as NSString) { return Image(nsImage: cached) }
        if let url = Bundle.main.url(forResource: name, withExtension: "svg", subdirectory: "Characters"),
           let image = NSImage(contentsOf: url) {
            Self.cache.setObject(image, forKey: name as NSString)
            return Image(nsImage: image)
        }
        return Image(systemName: "person.crop.circle")
    }
    static let eyeHeight:[String:CGFloat] = ["orb":0.406,"pebble":0.469,"drop":0.490,"bloom":0.448,"shield":0.406,"spark":0.490,"cloud":0.490,"gem":0.490,"leaf":0.469,"tile":0.406,"moon":0.698,"peak":0.510]
    /// Matches pixelScale in web/src/avatar/pixels.ts: each micro-pixel is a whole number of half-points.
    static func artSize(_ size:CGFloat) -> CGFloat { max(2, ceil(size / 24 * 1.05 * 2)) / 2 * 24 }

    var body: some View {
        if still && !header {
            StillCharacterPortrait(agent: agent, size: size, showMain: showMain)
        } else {
            LiveCharacterPortrait(agent: agent, size: size, still: still, header: header, responseLook: responseLook, showMain: showMain)
        }
    }
}

private struct StillCharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    let showMain: Bool
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let theme = scheme == .dark ? "dark" : "light"
        let base = agent.avatarShape + "-" + agent.avatarColor + "-" + theme
        let art = CharacterPortrait.artSize(size)
        ZStack {
            CharacterPortrait.layer(base).resizable().interpolation(.none)
            CharacterPortrait.layer(base + "-eyes").resizable().interpolation(.none)
                .blendMode(scheme == .dark ? .destinationOut : .normal)
        }.frame(width:art,height:art).compositingGroup()
        .frame(width:size,height:size)
        .overlay(alignment:.bottomTrailing) {
            if showMain && agent.isMain {
                Image(systemName:"star.fill").font(.system(size:size*0.17)).foregroundStyle(.yellow).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x:size*0.1,y:size*0.1)
            }
        }.frame(width:size,height:size)
        .accessibilityHidden(true)
    }
}

private struct LiveCharacterPortrait: View {
    let agent: Agent
    let size: CGFloat
    @EnvironmentObject var model:Model
    let still: Bool
    let header: Bool
    let responseLook: CGSize?
    @State private var pointerLook: CGSize?
    let showMain: Bool
    @Environment(\.scenePhase) private var phase
    @State private var blink = false
    @State private var bob = false
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var gaze = CGSize.zero

    var theme:String { scheme == .dark ? "dark" : "light" }
    var base:String { agent.avatarShape + "-" + agent.avatarColor + "-" + theme }

    var body: some View {
        // Avatars are still unless their agent is working, its reply is being written, or the pointer is over them.
        let activity = still && !header ? "idle" : model.mood(agent)
        let mood = still ? "idle" : activity
        let working = !["idle","resting","offline","waiting","paused","queued","success","error"].contains(activity)
        let responsive = !reduced && phase == .active
        let moving = responsive && working
        let look = responsive ? pointerLook ?? responseLook ?? (moving ? gaze : .zero) : .zero
        let hovered = responsive && pointerLook != nil
        let bobbing = moving || hovered || (responsive && responseLook != nil)
        let art = CharacterPortrait.artSize(size)
        ZStack {
            CharacterPortrait.layer(base).resizable().interpolation(.none)
            CharacterPortrait.layer(base + "-eyes").resizable().interpolation(.none)
                .scaleEffect(x:1,y:moving && blink ? 0.12 : 1,anchor:UnitPoint(x:0.5,y:CharacterPortrait.eyeHeight[agent.avatarShape] ?? 0.45))
                .offset(x:look.width / 3 * art / 12,y:look.height / 3 * art / 12)
                .blendMode(scheme == .dark ? .destinationOut : .normal)
        }.frame(width:art,height:art).compositingGroup()
        // Look is at most 3. The eyes cross one whole sprite pixel of the face, and the whole body leans a pixel with them.
        .offset(x:look.width / 3 * art / 12,y:look.height / 3 * art / 24 + (bob ? art / 24 : 0))
        .opacity(mood == "offline" ? 0.48 : 1)
        .frame(width:size,height:size)
        .overlay(alignment:.bottomTrailing) {
            if let symbol = ["waiting":"exclamationmark","paused":"pause.fill","error":"exclamationmark.triangle","offline":"wifi.slash","queued":"clock"][mood] {
                Image(systemName:symbol).font(.system(size:size*0.18,weight:.semibold)).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).accessibilityLabel(mood).offset(x:size*0.1,y:size*0.1)
            } else if showMain && agent.isMain {
                Image(systemName:"star.fill").font(.system(size:size*0.17)).foregroundStyle(.yellow).padding(3).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x:size*0.1,y:size*0.1)
            }
        }.frame(width:size,height:size)
        .onContinuousHover { event in
            guard responsive, !still || header else { return }
            let next: CGSize?
            switch event {
            case .active(let p):
                next = CGSize(width:round(max(-1,min(1,2*p.x/size-1))*2)*1.5, height:round(max(-1,min(1,2*p.y/size-1))*2)*1.5)
            case .ended: next = nil
            }
            if next != pointerLook { withAnimation(.easeOut(duration:0.12)) { pointerLook = next } }
        }
        .animation(responsive ? .easeOut(duration:0.15) : nil,value:responseLook)
        .task(id:bobbing ? (working || responseLook != nil ? "busy" : "hover") : "still") {
            // A two-frame bob, quicker while the agent works or its reply is being written.
            bob = false
            guard bobbing else { return }
            let beat = working || responseLook != nil ? 320 : 450
            while !Task.isCancelled {
                withAnimation(.linear(duration:0.06)) { bob.toggle() }
                try? await Task.sleep(for:.milliseconds(beat))
            }
            bob = false
        }
        .task(id:moving ? activity : "still") {
            gaze = .zero
            blink = false
            guard moving else { return }
            do {
                // Working agents look from side to side and blink, each starting at a different moment.
                try await Task.sleep(for:.milliseconds(agent.id.utf8.reduce(0) { ($0 + Int($1)) % 600 }))
                while !Task.isCancelled {
                    withAnimation(.easeInOut(duration:0.3)) { gaze = activity == "listening" ? CGSize(width:0,height:-3) : CGSize(width:-3,height:0) }
                    try await Task.sleep(for:.milliseconds(1300))
                    withAnimation(.easeInOut(duration:0.3)) { gaze = activity == "listening" ? CGSize(width:0,height:-3) : activity == "speaking" ? .zero : CGSize(width:3,height:0) }
                    try await Task.sleep(for:.milliseconds(1300))
                    withAnimation(.easeInOut(duration:0.08)) { blink = true }
                    try await Task.sleep(for:.milliseconds(90))
                    withAnimation(.easeOut(duration:0.09)) { blink = false }
                    try await Task.sleep(for:.milliseconds(500))
                }
            } catch {}
        }.accessibilityHidden(true)
    }
}

extension Color {
    init(hex24 n: Int) { self.init(red:Double(n >> 16)/255, green:Double(n >> 8 & 255)/255, blue:Double(n & 255)/255) }
    static func surface(_ light: Int, _ dark: Int) -> Color {
        Color(nsColor: NSColor(name:nil) { a in
            let n = a.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed:CGFloat(n >> 16)/255, green:CGFloat(n >> 8 & 255)/255, blue:CGFloat(n & 255)/255, alpha:1)
        })
    }
    static let controlFocus = surface(0x727272,0x969696)
    static let canvas = surface(0xE8E9EA,0x121212)
    static let sidebar = surface(0xF2F2F0,0x0E0E0E)
    static let floating = surface(0xFFFFFE,0x212121)
}

struct ChatPortrait:View {
    let chat:Chat, agent:Agent, size:CGFloat
    var showMain = false
    var still = false
    var header = false
    var responseLook: CGSize? = nil
    var body:some View {
        if !showMain && ["group","team"].contains(chat.kind) {
            GroupChatPortrait(chat: chat, agent: agent, size: size, still: still)
        } else {
            CharacterPortrait(agent:agent,size:size,still:still,header:header,responseLook:responseLook,showMain:showMain)
        }
    }
}

private struct GroupChatPortrait: View {
    let chat: Chat, agent: Agent, size: CGFloat, still: Bool
    @EnvironmentObject private var model: Model
    var body: some View {
        let ids = [agent.id] + chat.memberIds + [chat.peerAgentId].compactMap { $0 }
        let agents = ids.reduce(into:[Agent]()) { list,id in
            if list.count < 4, !list.contains(where:{$0.id == id}), let a = model.workspace?.agents.first(where:{$0.id == id}) { list.append(a) }
        }
        let points:[CGPoint] = agents.count <= 2 ? [.init(x:0,y:0.04),.init(x:0.38,y:0.34)] : agents.count == 3 ? [.init(x:0.23,y:0),.init(x:0,y:0.44),.init(x:0.46,y:0.44)] : [.zero,.init(x:0.46,y:0),.init(x:0,y:0.46),.init(x:0.46,y:0.46)]
        ZStack(alignment:.topLeading) {
            ForEach(Array(agents.enumerated()),id:\.element.id) { index,a in CharacterPortrait(agent:a,size:size * (agents.count <= 2 ? 0.62 : 0.54),still:still).offset(x:size*points[index].x,y:size*points[index].y) }
        }.frame(width:size,height:size,alignment:.topLeading)
    }
}
