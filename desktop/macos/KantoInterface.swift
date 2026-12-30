import SwiftUI
#if os(iOS)
import UIKit
#endif

// Shared visual primitives for the desktop and phone targets.
extension Color {
    static func surface(_ light: Int, _ dark: Int) -> Color {
        #if os(iOS)
        Color(uiColor: UIColor { traits in
            let n = traits.userInterfaceStyle == .dark ? dark : light
            return UIColor(red: CGFloat(n >> 16) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
        })
        #else
        Color(nsColor: NSColor(name: nil) { a in
            let n = a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light
            return NSColor(srgbRed: CGFloat(n >> 16) / 255, green: CGFloat(n >> 8 & 255) / 255, blue: CGFloat(n & 255) / 255, alpha: 1)
        })
        #endif
    }
    static let controlFocus = surface(0x727272, 0x969696)
    static let canvas = surface(0xE8E9EA, 0x121212)
    static let sidebar = surface(0xF2F2F0, 0x0E0E0E)
    static let floating = surface(0xFFFFFE, 0x212121)
}

private struct InterfaceMotion<Value: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let value: Value
    let duration: Double

    func body(content: Content) -> some View {
        content.animation(reduceMotion ? nil : .easeOut(duration: duration), value: value)
    }
}

extension View {
    func interfaceMotion<Value: Equatable>(_ value: Value, duration: Double = 0.14) -> some View {
        modifier(InterfaceMotion(value: value, duration: duration))
    }
}

// Shared by the settings column and the agent inspector, not the chat canvas.
struct DetailField: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration.textFieldStyle(.plain).font(.system(size:14)).padding(.horizontal,11).padding(.vertical,8)
            .background(Color.floating)
            .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.2)).allowsHitTesting(false) }
    }
}

extension View {
    /// For addresses, names and codes. The iPhone keyboard would otherwise capitalise or correct them, and turn
    /// straight quotes into curly ones, which breaks `code`.
    func verbatimInput(code:Bool = false) -> some View {
        #if os(iOS)
        autocorrectionDisabled().textInputAutocapitalization(.never).keyboardType(code ? .asciiCapable : .default)
        #else
        autocorrectionDisabled()
        #endif
    }
}

protocol KantoAgentAppearance {
    var avatarColor: String { get }
}

private enum Palette {
    static let actionColours = ["coral":0xA4553D,"amber":0x8C681F,"moss":0x56744B,"teal":0x3F756E,"sky":0x4A6F90,"indigo":0x5C5F97,"plum":0x775A85,"rose":0x9C5C67,"clay":0x84603F,"slate":0x57626F]
}

extension KantoAgentAppearance {
    static var actionColours: [String: Int] { Palette.actionColours }
    static var portraitColours: [String: Int] { Avatar3DView.portraitColours }
    var hasCustomAccent: Bool { Self.actionColours[avatarColor] != nil }
    var adaptiveAccent: Color {
        Color.surface(Self.actionColours[avatarColor] ?? 0x33302B, Self.portraitColours[avatarColor] ?? 0xD9D4C8)
    }
    var actionColor: Color {
        Self.actionColours[avatarColor].map(Color.init(hex24:)) ?? .surface(0x33302B,0x4A463F)
    }
}

struct SidebarTile<Portrait: View>: View {
    let title: String
    let pinned, isAgent, selected, unread: Bool
    let preview: String?
    let tileAccent: Color
    let hasCustomAccent: Bool
    @ViewBuilder let portrait: () -> Portrait

    var body: some View {
        let layout = pinned ? AnyLayout(VStackLayout(spacing:10)) : AnyLayout(HStackLayout(spacing:10))
        layout {
            portrait().overlay(alignment: .bottomTrailing) {
                if !isAgent { Image(systemName: !pinned ? "bubble.left.fill" : "pin.fill").font(.system(size:pinned ? 9 : 7)).frame(width:pinned ? 16 : 12,height:pinned ? 16 : 12).background(Color.floating).border(Color.primary.opacity(0.22)).offset(x:5,y:5) }
            }.overlay(alignment:.topTrailing) {
                if unread { Rectangle().fill(Color.red).frame(width:9,height:9).accessibilityLabel("Unread messages") }
            }
            VStack(alignment:pinned ? .center : .leading,spacing:3) {
                Text(isAgent ? title.uppercased() : title).font(.system(size:13,weight:.regular)).lineLimit(1).minimumScaleFactor(pinned ? 0.75 : 1).padding(.horizontal,pinned ? 4 : 0)
                if !pinned, let preview, !preview.isEmpty { Text(preview).font(.system(size:11)).foregroundStyle(.secondary).lineLimit(1) }
            }
            if !pinned { Spacer(minLength:0) }
        }.padding(.horizontal,pinned ? 0 : 8).frame(maxWidth: .infinity, minHeight:pinned ? 106 : 56)
          .background {
              if selected {
                  ZStack {
                      Color.floating
                      if hasCustomAccent { tileAccent.opacity(0.08) }
                  }
              }
          }
          .overlay {
              if selected {
                  Rectangle()
                      .strokeBorder(hasCustomAccent ? tileAccent.opacity(0.58) : Color.primary.opacity(0.85))
                      .allowsHitTesting(false)
              }
          }
          .overlay(alignment: .top) {
              if selected && pinned {
                  Rectangle().fill(tileAccent).frame(height: 2).allowsHitTesting(false)
              }
          }
          .overlay(alignment:.leading) {
              if selected && !pinned {
                  Rectangle().fill(tileAccent).frame(width: 3).allowsHitTesting(false)
              }
          }
          .contentShape(Rectangle())
          .interfaceMotion(selected)
    }
}

struct TranscriptSurface: View {
    let ownerMessage, message: Bool
    let accentColor: Color?
    private static let ownerBorderSurface = Color.surface(0xC5C7CA, 0x44464A)
    private static let assistantBorderSurface = Color.surface(0xC8C9CB, 0x353638)
    private static let ownerFillSurface = Color.surface(0xE2E3E4, 0x303133)
    private static let assistantFillSurface = Color.surface(0xFBFBFA, 0x202020)

    var body: some View {
        if message {
            ZStack {
                PixelBubbleShape(squareBottomRight: ownerMessage, inset: 0)
                    .fill(ownerMessage ? Self.ownerBorderSurface : Self.assistantBorderSurface)
                if let accentColor, !ownerMessage {
                    PixelBubbleShape(squareBottomRight: false, inset: 0)
                        .fill(accentColor.opacity(0.24))
                }
                PixelBubbleShape(squareBottomRight: ownerMessage, inset: 1)
                    .fill(ownerMessage ? Self.ownerFillSurface : Self.assistantFillSurface)
                if let accentColor, !ownerMessage {
                    PixelBubbleShape(squareBottomRight: false, inset: 1)
                        .fill(accentColor.opacity(0.045))
                }
            }
        } else {
            ZStack {
                Rectangle().fill(Self.assistantFillSurface)
                if let accentColor, !ownerMessage {
                    Rectangle().fill(accentColor.opacity(0.03))
                }
            }
        }
    }
}

/// 3px pixel-grid quarter-circle arc corners (12pt depth), keeping only the bottom anchor corner square.
private struct PixelBubbleShape: Shape {
    let squareBottomRight: Bool
    var step: CGFloat = 3
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let b = inset
        let s = min(step, floor(max(0, min(rect.width, rect.height) - b * 2) / 8))
        let u1 = s
        let u2 = s * 2
        let u4 = s * 4
        let arc: [(CGFloat, CGFloat)] = s > 0
            ? [(0, u4), (u1, u4), (u1, u2), (u2, u2), (u2, u1), (u4, u1), (u4, 0)]
            : [(0, 0)]

        var pts: [CGPoint] = []
        for (dx, dy) in arc {
            pts.append(CGPoint(x: rect.minX + dx + b, y: rect.minY + dy + b))
        }
        for (dx, dy) in arc.reversed() {
            pts.append(CGPoint(x: rect.maxX - dx - b, y: rect.minY + dy + b))
        }
        if squareBottomRight {
            pts.append(CGPoint(x: rect.maxX - b, y: rect.maxY - b))
        } else {
            for (dx, dy) in arc {
                pts.append(CGPoint(x: rect.maxX - dx - b, y: rect.maxY - dy - b))
            }
        }
        if !squareBottomRight {
            pts.append(CGPoint(x: rect.minX + b, y: rect.maxY - b))
        } else {
            for (dx, dy) in arc.reversed() {
                pts.append(CGPoint(x: rect.minX + dx + b, y: rect.maxY - dy - b))
            }
        }

        var path = Path()
        if let first = pts.first {
            path.move(to: first)
            for p in pts.dropFirst() { path.addLine(to: p) }
            path.closeSubpath()
        }
        return path
    }
}

struct TranscriptEntry:Identifiable {
    var first:Line
    var steps:[Line] = []
    let divider:Bool
    /// True only on the first message with a model, or when the model changes from the previous reply by that sender.
    var showModel:Bool = false
    var id:Int { first.seq }
    private static func modelKey(_ line: Line) -> String? {
        guard line.kind == "message", line.body.interim != true,
              let used = line.body.model, !used.string("model").isEmpty else { return nil }
        return used.string("provider") + "/" + used.string("model")
    }
    private static func senderKey(_ line: Line) -> String {
        line.body.from?.string("kind") == "agent" ? line.body.from?.string("id") ?? "" : ""
    }
    private static func previousModelKey(before index: Int, sender: String, in entries: [Self]) -> String? {
        guard index > 0 else { return nil }
        for i in stride(from: index - 1, through: 0, by: -1) {
            if !entries[i].steps.isEmpty { continue }
            if senderKey(entries[i].first) == sender, let key = modelKey(entries[i].first) {
                return key
            }
        }
        return nil
    }
    static func entries(_ rows:[Line]) -> [Self] {
        var entries:[Self] = [], previous:Double?
        entries.reserveCapacity(rows.count)
        for row in rows {
            append(row, previousCreatedAt: previous, into: &entries)
            previous = row.createdAt
        }
        return entries
    }
    static func append(_ row: Line, previousCreatedAt: Double?, into entries: inout [Self]) {
        let divider = previousCreatedAt.map { row.createdAt - $0 > 45*60*1000 } ?? true
        let step = row.kind == "tool" || row.body.interim == true
        if step, !divider, entries.last?.steps.isEmpty == false {
            entries[entries.count - 1].steps.append(row)
        } else {
            let show = !step && (modelKey(row).map { $0 != previousModelKey(before: entries.count, sender: senderKey(row), in: entries) } ?? false)
            entries.append(Self(first: row, steps: step ? [row] : [], divider: divider, showModel: show))
        }
    }
    /// Returns true if updated in O(1), false if the row changed kind/step classification and needs a full rebuild.
    static func updateTail(_ row: Line, in entries: inout [Self]) -> Bool {
        guard !entries.isEmpty else { return false }
        let idx = entries.count - 1
        let isStep = row.kind == "tool" || row.body.interim == true
        if entries[idx].steps.isEmpty {
            guard !isStep, entries[idx].first.seq == row.seq else { return false }
            entries[idx].first = row
            entries[idx].showModel = modelKey(row).map { $0 != previousModelKey(before: idx, sender: senderKey(row), in: entries) } ?? false
            return true
        } else {
            guard isStep, let lastStepIdx = entries[idx].steps.indices.last, entries[idx].steps[lastStepIdx].seq == row.seq else {
                return false
            }
            entries[idx].steps[lastStepIdx] = row
            if lastStepIdx == 0 { entries[idx].first = row }
            return true
        }
    }
}
struct TranscriptSteps:View {
    private static let detailSurface = Color.surface(0xFBFBFA, 0x1A1A1A)
    let rows:[Line]
    let focused:Int?
    @State private var expanded = false
    private var leadTool: Line? {
        rows.first { $0.kind == "tool" && ["running", "awaiting-approval"].contains($0.body.status ?? "") }
            ?? rows.first { $0.kind == "tool" }
    }
    private var title:String {
        let active = rows.first { ["running","awaiting-approval"].contains($0.body.status ?? "") }
        return active?.body.label ?? (String(rows.count) + (rows.count == 1 ? " step" : " steps") + (rows.first?.body.label.map { " · " + $0 } ?? ""))
    }
    private func formattedDuration(_ ms: Double) -> String {
        ms < 1000 ? "\(Int(ms.rounded()))ms" : String(format: "%.1fs", ms / 1000)
    }
    var body:some View {
        VStack(alignment:.center,spacing:6) {
            Button { expanded.toggle() } label: {
                HStack(spacing:5) {
                    Image(systemName:"chevron.right")
                        .rotationEffect(.degrees(expanded ? 90 : 0))
                        .font(.system(size:9,weight:.medium))
                        .accessibilityHidden(true)
                    if let leadTool {
                        ToolMark(name: leadTool.body.name ?? leadTool.body.tool ?? "", payload: leadTool.body.payload, size: 13)
                    }
                    Text(title)
                        .font(.system(size:12,design:.monospaced))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal,8)
                .padding(.vertical,3)
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if expanded {
                VStack(alignment:.leading,spacing:8) {
                    ForEach(rows) { row in
                        VStack(alignment:.leading,spacing:3) {
                            HStack(spacing: 6) {
                                if row.kind == "tool" {
                                    ToolMark(name: row.body.name ?? row.body.tool ?? "", payload: row.body.payload, size: 14)
                                } else {
                                    Image(systemName: "text.bubble").font(.system(size: 11)).frame(width: 14).accessibilityHidden(true)
                                }
                                Text(row.body.label ?? row.body.text ?? "").font(.system(size:12,weight:.medium,design:.monospaced)).foregroundStyle(Color.primary)
                            }
                            let meta = [
                                row.body.status.map { $0.replacingOccurrences(of: "-", with: " ").capitalized },
                                row.body.durationMs.map(formattedDuration),
                                row.kind == "tool" ? (row.body.name ?? row.body.tool) : nil,
                            ].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                            if !meta.isEmpty { Text(meta).font(.caption.monospaced()) }
                            if let preview = row.body.preview { Text(preview).font(.caption.monospaced()) }
                            if let summary = row.body.summary { Text(summary).font(.caption) }
                        }.textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                    }
                }
                .foregroundStyle(.secondary)
                .padding(10)
                .frame(maxWidth:560,alignment:.leading)
                .background(Self.detailSurface)
                .border(Color.primary.opacity(0.12))
            }
        }
        .frame(maxWidth:.infinity,alignment:.center)
        .interfaceMotion(expanded, duration: 0.18)
        .onChange(of:focused,initial:true) { _,seq in if rows.contains(where:{$0.seq == seq}) { expanded = true } }
    }
}

struct RoomPage<Actions:View,Content:View>:View {
    let title:String, subtitle:String, eyebrow:String, heading:String, introduction:String
    @ViewBuilder let actions:Actions
    @ViewBuilder let content:Content

    var body:some View {
        #if os(iOS)
        let horizontalPadding: CGFloat = 16
        #else
        let horizontalPadding: CGFloat = 24
        #endif
        return VStack(spacing:0) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing:12) {
                    VStack(alignment:.leading,spacing:2) {
                        Text(title).font(.system(size:18,weight:.semibold))
                        if !subtitle.isEmpty {
                            Text(subtitle).font(.system(size:12)).foregroundStyle(.secondary).lineLimit(1)
                        }
                    }
                    Spacer(minLength: 8)
                    HStack(spacing: 8) { actions.buttonStyle(RoomControlStyle()) }.fixedSize()
                }
                VStack(alignment:.leading,spacing:8) {
                    VStack(alignment:.leading,spacing:2) {
                        Text(title).font(.system(size:18,weight:.semibold))
                        if !subtitle.isEmpty {
                            Text(subtitle).font(.system(size:12)).foregroundStyle(.secondary)
                        }
                    }
                    FlowLayout(spacing: 8) { actions.buttonStyle(RoomControlStyle()) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }.padding(.horizontal,horizontalPadding).padding(.top,12).padding(.bottom,10)
            Divider()
            ScrollView {
                VStack(alignment:.leading,spacing:18) {
                    if !heading.isEmpty || !introduction.isEmpty {
                        VStack(alignment:.leading,spacing:6) {
                            if !eyebrow.isEmpty { RoomEyebrow(text:eyebrow) }
                            if !heading.isEmpty { Text(heading).font(.system(size:22,weight:.semibold)).tracking(-0.4) }
                            if !introduction.isEmpty { Text(introduction).font(.system(size:14)).foregroundStyle(.secondary) }
                        }
                    }
                    content
                }.frame(maxWidth:1100,alignment:.leading).padding(.horizontal,horizontalPadding).padding(.top,16).padding(.bottom,40)
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Color.canvas)
    }
}
struct RoomEyebrow:View {
    let text:String
    var body:some View { Text(text.uppercased()).font(.system(size:11,weight:.medium,design:.monospaced)).tracking(0.7).foregroundStyle(.secondary) }
}
extension View {
    func roomCard(compact:Bool = false) -> some View {
        padding(compact ? 14 : 18).frame(maxWidth:.infinity,alignment:.leading)
            .background(Color.surface(0xEEEFEF,0x1F1F1F),in:RoundedRectangle(cornerRadius:0))
            .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.1)).allowsHitTesting(false) }
    }
}
struct RoomControlStyle:ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    var primary = false
    func makeBody(configuration:Configuration) -> some View {
        // A disabled button loses its fill. Fading a filled one leaves grey text on grey.
        let filled = primary && enabled
        ButtonLabelLayout { HStack(spacing:6) { configuration.label } }
            .font(.system(size:13,weight:.medium)).padding(.horizontal,11).padding(.vertical,7)
            .foregroundStyle(filled ? Color.surface(0xFFFFFF,0x222326) : Color.primary.opacity(enabled ? 1 : 0.55))
            .background(filled ? Color.surface(0x29292A,0xE5E6E7) : Color.floating,in:RoundedRectangle(cornerRadius:0))
            .overlay { Rectangle().strokeBorder(.primary.opacity(enabled ? 0.28 : 0.16)).allowsHitTesting(false) }
            .opacity(configuration.isPressed ? 0.6 : 1)
            .interfaceMotion(configuration.isPressed, duration: 0.10)
    }
}

enum ConversationIntro {
    static func description(kind: String, name: String) -> String {
        switch kind {
        case "main": return "It is always here. Start other chats from \(name)’s workspace for separate pieces of work; they share \(name)’s memory but keep their own conversation."
        case "group": return "Mention an agent with @ to choose who answers."
        case "team": return "When these two agents ask each other for help, the whole exchange appears here."
        default: return "A separate conversation with the same \(name)."
        }
    }
}

struct ChatStarters: View {
    static let general = ["What can you help me with?","What do you remember about me?","Start my LifeOS review.", "Check the weather for today."]
    /// A specialist's own first questions.
    var questions: [String]?
    let start: (String) -> Void
    var body: some View {
        ForEach(questions?.isEmpty == false ? questions! : Self.general,id:\.self) { text in
            Button { start(text) } label: {
                Text(text).padding(7).background(Color.floating).border(Color.primary.opacity(0.22)).contentShape(Rectangle())
            }.buttonStyle(.plain)
        }
    }
}

extension View {
    func kanoComposer(accent agentAccent: Color, composing: Bool, droppingFiles: Bool = false, maxWidth: CGFloat = .infinity) -> some View {
        self.fixedSize(horizontal:false,vertical:true).layoutPriority(1).buttonStyle(.plain).textFieldStyle(.plain).padding(.horizontal,8).padding(.vertical,7).background(Color.floating)
             .overlay {
                 let borderColor = droppingFiles
                     ? agentAccent.opacity(0.95)
                     : (composing ? agentAccent.opacity(0.65) : Color.primary.opacity(0.3))
                 Rectangle().strokeBorder(borderColor, lineWidth: droppingFiles ? 1.5 : 1).allowsHitTesting(false)
             }
             .overlay(alignment: .leading) {
                 if composing && !droppingFiles {
                     Rectangle().fill(agentAccent).frame(width: 2).allowsHitTesting(false)
                 }
             }
             .frame(maxWidth: maxWidth).padding(.horizontal, 16).padding(.bottom, 12).padding(.top, 6)
             .frame(maxWidth: .infinity, alignment: .center)
    }
}

struct TranscriptBlock<Content: View>: View {
    let item: TranscriptEntry
    let focus: Int?
    @ViewBuilder let content: () -> Content

    private var highlighted: Bool {
        guard let focus else { return false }
        return item.id == focus || item.steps.contains { $0.seq == focus }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:8) {
            if item.divider { Text(Date(timeIntervalSince1970:item.first.createdAt/1000).formatted(date:.abbreviated,time:.shortened)).font(.system(size:11,design:.monospaced)).foregroundStyle(.secondary).frame(maxWidth:.infinity) }
            if item.steps.isEmpty { content() }
            else { TranscriptSteps(rows:item.steps,focused:focus) }
        }
        .padding(highlighted ? 6 : 0)
        .background(highlighted ? Color.orange.opacity(0.12) : Color.clear)
        .overlay {
            if highlighted {
                Rectangle().strokeBorder(Color.orange.opacity(0.55), lineWidth: 1).allowsHitTesting(false)
            }
        }
        .frame(maxWidth:.infinity,alignment:.leading)
        .id(item.id)
    }
}

struct ChatHeading<Portrait: View>: View {
    let title: String
    let accent: Color
    @ViewBuilder let portrait: () -> Portrait

    var body: some View {
        HStack(spacing: 8) {
            portrait()
            HStack(spacing: 0) {
                Text("~/").foregroundStyle(accent.opacity(0.88)).accessibilityHidden(true)
                Text(title.uppercased())
                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    .lineLimit(1).truncationMode(.tail)
            }
        }
        .padding(.horizontal, 6).padding(.vertical, 4)
        .contentShape(Rectangle())
    }
}

struct WorkspaceLabel: View {
    let group, active: Bool
    let accent: Color
    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "sidebar.right")
                .font(.system(size: 11.5)).foregroundStyle(active ? accent : Color.primary)
            Text(group ? "Details" : "Workspace")
                .font(.system(size: 12, design: .monospaced))
        }
        .padding(.horizontal, 9).padding(.vertical, 5)
        .background {
            ZStack {
                Color.floating
                if active { accent.opacity(0.12) }
            }
        }
        .foregroundStyle(Color.primary)
        .border(active ? accent.opacity(0.58) : Color.primary.opacity(0.25))
        .contentShape(Rectangle())
    }
}

struct SidebarRoomIcon: View {
    let icon: String
    var selected = false

    var body: some View {
        Image(systemName: icon)
            .font(.system(size: 18))
            .frame(maxWidth: .infinity, minHeight: 44)
            .foregroundStyle(selected ? Color.sidebar : Color.primary)
            .background(selected ? Color.primary : Color.floating)
            .border(Color.primary.opacity(0.22))
            .contentShape(Rectangle())
    }
}

struct GroupPortrait<Agent: Identifiable, Portrait: View>: View {
    let members: [Agent]
    let size: CGFloat
    @ViewBuilder let portrait: (Agent, CGFloat) -> Portrait

    var body: some View {
        let points: [CGPoint] = members.count <= 2 ? [.init(x: 0, y: 0.04), .init(x: 0.38, y: 0.34)]
            : members.count == 3 ? [.init(x: 0.23, y: 0), .init(x: 0, y: 0.44), .init(x: 0.46, y: 0.44)]
            : [.zero, .init(x: 0.46, y: 0), .init(x: 0, y: 0.46), .init(x: 0.46, y: 0.46)]
        ZStack(alignment: .topLeading) {
            ForEach(Array(members.prefix(4).enumerated()), id: \.element.id) { index, member in
                portrait(member, size * (members.count <= 2 ? 0.62 : 0.54))
                    .offset(x: size * points[index].x, y: size * points[index].y)
            }
        }.frame(width: size, height: size, alignment: .topLeading)
    }
}

/// A switch drawn as a terminal checkbox. The drawn control is the accessible one, so its label and press always match.
struct TerminalToggle:ToggleStyle {
    var trailing = false
    func makeBody(configuration:Configuration) -> some View {
        // At an exact height, a label of two texts would cut the first one short.
        let label = configuration.label.fixedSize(horizontal:false,vertical:true)
        return Button { configuration.isOn.toggle() } label:{
            HStack(spacing:8) {
                if trailing { label; Spacer(minLength:0) }
                Text(configuration.isOn ? "[x]" : "[ ]").font(.system(size:13,weight:configuration.isOn ? .bold : .regular,design:.monospaced))
                    .foregroundStyle(configuration.isOn ? Color.primary : Color.secondary).accessibilityHidden(true)
                if !trailing { label }
            }
            #if os(iOS)
            .frame(minHeight:36)
            #endif
            .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(.isToggle).accessibilityValue(configuration.isOn ? "On" : "Off")
    }
}
