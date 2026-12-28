import SwiftUI

/// Keep icon-labelled navigation visible by wrapping it when the strip is too wide.
/// Plain segments can scroll sideways, starting at the chosen segment.
struct SquareSegments<Value:Hashable>:View {
    let label:String
    @Binding var selection:Value
    let options:[(value:Value,title:String)]
    var icon: ((Value) -> ChoiceIcon)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var segmentHeight: CGFloat {
        #if os(iOS)
        icon == nil ? 28 : 44
        #else
        28
        #endif
    }
    private var strip:some View {
        HStack(spacing:0) {
            ForEach(options,id:\.value) { option in
                let on = option.value == selection
                Button { selection = option.value } label:{
                    HStack(spacing: 6) {
                        icon?(option.value)
                        Text(option.title).font(.system(size:12,weight:on ? .semibold : .regular,design:.monospaced)).lineLimit(1)
                    }
                        .fixedSize().padding(.horizontal,icon == nil ? 11 : 9).frame(height:segmentHeight)
                        .foregroundStyle(on ? Color.canvas : Color.primary)
                        .background(on ? Color.primary : Color.floating).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(option.title).accessibilityAddTraits(on ? .isSelected : []).id(option.value)
                if option.value != options.last?.value { Rectangle().fill(Color.primary.opacity(0.28)).frame(width:1,height:segmentHeight) }
            }
        }.overlay { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) }
    }
    var body:some View {
        ViewThatFits(in:.horizontal) {
            strip
            if let icon {
                SquareChoices(label:"", selection:$selection, options:options, icon:icon)
                    .accessibilityLabel(label)
            } else {
                ScrollViewReader { reader in
                    ScrollView(.horizontal,showsIndicators:false) { strip }
                        .onAppear { reader.scrollTo(selection,anchor:.center) }
                        .onChange(of:selection) { _,chosen in withAnimation(reduceMotion ? nil : .easeOut(duration:0.18)) { reader.scrollTo(chosen,anchor:.center) } }
                }
            }
        }.interfaceMotion(selection).accessibilityElement(children:.contain).accessibilityLabel(label).layoutPriority(1)
    }
}

/// One action in a panel. These are values rather than buttons, so a click, a key and a VoiceOver press all take the
/// same path: the panel closes, then the action runs. A custom button style cannot do that, because an accessibility
/// press runs the button's own action without going through the style.
struct PanelAction {
    let title:String
    var symbol:String?
    var shortcut:String?
    var role:ButtonRole?
    var off = false
    var separator = false
    let run:() -> Void
    init(_ title:String,symbol:String? = nil,shortcut:String? = nil,role:ButtonRole? = nil,run:@escaping () -> Void) {
        self.title = title; self.symbol = symbol; self.shortcut = shortcut; self.role = role; self.run = run
    }
    static var divider:PanelAction { var line = PanelAction("") {}; line.separator = true; return line }
    func disabled(_ off:Bool) -> PanelAction { var copy = self; copy.off = off; return copy }
}
@resultBuilder enum PanelActions {
    static func buildExpression(_ action:PanelAction) -> [PanelAction] { [action] }
    static func buildExpression(_ actions:[PanelAction]) -> [PanelAction] { actions }
    static func buildBlock(_ parts:[PanelAction]...) -> [PanelAction] { parts.flatMap { $0 } }
    static func buildOptional(_ part:[PanelAction]?) -> [PanelAction] { part ?? [] }
    static func buildEither(first part:[PanelAction]) -> [PanelAction] { part }
    static func buildEither(second part:[PanelAction]) -> [PanelAction] { part }
    static func buildArray(_ parts:[[PanelAction]]) -> [PanelAction] { parts.flatMap { $0 } }
}
private struct PanelRow:View {
    let action:PanelAction, choose:() -> Void
    @State private var over = false
    var body:some View {
        let fg: Color = over && !action.off ? (action.role == .destructive ? Color.white : Color.canvas) : action.role == .destructive ? Color.red : Color.primary
        Button(role:action.role,action:choose) {
            HStack(spacing:8) {
                if let symbol = action.symbol {
                    Image(systemName:symbol).font(.system(size:12)).frame(width:16).accessibilityHidden(true)
                }
                Text(action.title).font(.system(size:13,design:.monospaced)).lineLimit(1)
                if let shortcut = action.shortcut {
                    Spacer(minLength:8)
                    Text(shortcut).font(.system(size:11,design:.monospaced)).opacity(0.6).accessibilityHidden(true)
                }
            }
            .padding(.horizontal,12).frame(maxWidth:.infinity,minHeight:34,alignment:.leading)
            .foregroundStyle(fg)
            .background(over && !action.off ? (action.role == .destructive ? Color.red : Color.primary) : .clear).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(action.off).opacity(action.off ? 0.45 : 1).onHover { over = $0 }.accessibilityLabel(action.title)
    }
}
/// Flat square terminal action list anchored beneath its trigger button (no centered sheet, no system blue menu).
struct AnchoredActionList:View {
    let actions:[PanelAction]
    let close:() -> Void
    var width:CGFloat = 256
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:0) {
                ForEach(Array(actions.enumerated()),id:\.offset) { _,action in
                    if action.separator { Divider() }
                    else { PanelRow(action:action) { close(); action.run() } }
                }
            }
        }
        .frame(maxHeight:340).fixedSize(horizontal:false,vertical:true)
        .frame(width:width)
        .background(Color.floating)
        .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.32)).allowsHitTesting(false) }
        .fontDesign(.monospaced)
        .background { Button("") { close() }.keyboardShortcut(.cancelAction).opacity(0).frame(width:0,height:0) }
    }
}

#if os(macOS)
final class AnchorBox {
    weak var view: NSView?
}

struct AnchorProbe: NSViewRepresentable {
    let box: AnchorBox
    final class ProbeView: NSView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }
    func makeNSView(context: Context) -> ProbeView {
        let view = ProbeView()
        view.setAccessibilityElement(false)
        box.view = view
        return view
    }
    func updateNSView(_ nsView: ProbeView, context: Context) {
        box.view = nsView
    }
}

enum DropdownAnchor {
    case view(NSView)
    case windowPoint(NSPoint, NSWindow?)
    case center
}

@MainActor
final class KantoDropdownController: ObservableObject {
    static let shared = KantoDropdownController()
    struct Active {
        let id: UUID
        let title: String
        let anchor: DropdownAnchor
        let alignTrailing: Bool
        let actions: [PanelAction]
        let onClose: () -> Void
    }
    @Published private(set) var active: Active?

    func show(id: UUID = UUID(), title: String, anchor: DropdownAnchor, alignTrailing: Bool = false, actions: [PanelAction], onClose: @escaping () -> Void = {}) {
        if let prev = active, prev.id != id {
            prev.onClose()
        }
        active = Active(id: id, title: title, anchor: anchor, alignTrailing: alignTrailing, actions: actions, onClose: onClose)
    }

    func dismiss(id: UUID? = nil) {
        guard let current = active else { return }
        if let id, current.id != id { return }
        active = nil
        current.onClose()
    }
}

private struct DropdownHeightKey: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        let next = nextValue()
        if next > 0 { value = next }
    }
}

/// Root-level overlay that renders anchored Kanto dropdowns beneath their trigger buttons or at the right-click cursor.
struct KantoDropdownHost: View {
    @ObservedObject private var controller = KantoDropdownController.shared
    @State private var hostBox = AnchorBox()
    @State private var measuredHeight: CGFloat = 0

    /// Every window that can show a dropdown has its own host (the main window, and sheets that hold menus).
    /// A host shows only the dropdowns that belong to its window; otherwise a menu opened inside a sheet would
    /// appear in the main window, hidden behind the modal sheet.
    private func owns(_ anchor: DropdownAnchor) -> Bool {
        guard let window = hostBox.view?.window else { return false }
        switch anchor {
        case .view(let trigger): return trigger.window === window
        case .windowPoint(_, let win): return win.map { $0 === window } ?? window.isKeyWindow
        case .center: return window.isKeyWindow || (NSApp.keyWindow == nil && window.sheetParent == nil)
        }
    }

    private func resolveAnchor(_ anchor: DropdownAnchor, in size: CGSize) -> CGRect {
        if let hostView = hostBox.view {
            switch anchor {
            case .view(let trigger):
                if trigger.window != nil, trigger.window === hostView.window {
                    let raw = trigger.convert(trigger.bounds, to: hostView)
                    let y = hostView.isFlipped ? raw.minY : hostView.bounds.height - raw.maxY
                    return CGRect(x: raw.minX, y: y, width: raw.width, height: raw.height)
                }
            case .windowPoint(let pt, let win):
                if win == nil || win === hostView.window {
                    let raw = hostView.convert(pt, from: nil)
                    let y = hostView.isFlipped ? raw.y : hostView.bounds.height - raw.y
                    return CGRect(x: raw.x, y: y, width: 1, height: 1)
                }
            case .center:
                break
            }
        }
        return CGRect(x: size.width / 2, y: size.height / 2, width: 1, height: 1)
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                AnchorProbe(box: hostBox)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .allowsHitTesting(false)

                if let item = controller.active, owns(item.anchor) {
                    let width: CGFloat = min(296, max(220, geo.size.width - 16))
                    let estHeight = min(340, CGFloat(item.actions.reduce(0) { $0 + ($1.separator ? 1 : 34) }) + 4)
                    let height = measuredHeight > 0 ? measuredHeight : estHeight
                    let rect = resolveAnchor(item.anchor, in: geo.size)
                    let margin: CGFloat = 8
                    let useTrailing = item.alignTrailing || (rect.minX + width > geo.size.width - margin)
                    let rawX = useTrailing ? (rect.maxX - width) : rect.minX
                    let x = max(margin, min(rawX, geo.size.width - width - margin))
                    let belowY = rect.maxY + 4
                    let y = belowY + height <= geo.size.height - margin
                        ? belowY
                        : max(margin, rect.minY - height - 4)

                    Color.black.opacity(0.001)
                        .contentShape(Rectangle())
                        .onTapGesture { controller.dismiss() }
                        .accessibilityHidden(true)

                    AnchoredActionList(
                        actions: item.actions,
                        close: { controller.dismiss() },
                        width: width
                    )
                    .shadow(color: Color.black.opacity(0.28), radius: 14, x: 0, y: 6)
                    .background(
                        GeometryReader { g in
                            Color.clear.preference(key: DropdownHeightKey.self, value: g.size.height)
                        }
                    )
                    .onPreferenceChange(DropdownHeightKey.self) { h in
                        if h > 0 { measuredHeight = h }
                    }
                    .offset(x: x, y: y)
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(item.title)
                    .id(item.id)
                }
            }
            .onChange(of: controller.active?.id) { _, _ in
                measuredHeight = 0
            }
        }
        .allowsHitTesting(controller.active.map { owns($0.anchor) } ?? false)
    }
}

private struct ActionPanel:ViewModifier {
    let title:String
    @Binding var open:Bool
    var alignTrailing:Bool = false
    let actions:() -> [PanelAction]
    @State private var box = AnchorBox()
    @State private var panelID = UUID()

    private func sync(_ isOpen: Bool) {
        if isOpen {
            let anchor: DropdownAnchor = box.view.map { .view($0) } ?? .center
            KantoDropdownController.shared.show(
                id: panelID,
                title: title,
                anchor: anchor,
                alignTrailing: alignTrailing,
                actions: actions(),
                onClose: { open = false }
            )
        } else {
            KantoDropdownController.shared.dismiss(id: panelID)
        }
    }

    func body(content:Content) -> some View {
        content
            .background { AnchorProbe(box: box).allowsHitTesting(false) }
            .onChange(of: open) { _, isOpen in sync(isOpen) }
            .onDisappear { KantoDropdownController.shared.dismiss(id: panelID) }
    }
}
/// Catches only right-clicks and Control-clicks, and lets every other event through to the view underneath.
private struct SecondaryClick:NSViewRepresentable {
    let action:(NSPoint, NSWindow?) -> Void
    final class Catcher:NSView {
        var action:((NSPoint, NSWindow?) -> Void)?
        override func hitTest(_ point:NSPoint) -> NSView? {
            guard let event = NSApp.currentEvent, event.type == .rightMouseDown || (event.type == .leftMouseDown && event.modifierFlags.contains(.control)) else { return nil }
            return super.hitTest(point)
        }
        override func rightMouseDown(with event:NSEvent) { action?(event.locationInWindow, window) }
        override func mouseDown(with event:NSEvent) { action?(event.locationInWindow, window) }
    }
    func makeNSView(context:Context) -> Catcher { let view = Catcher(); view.action = action; view.setAccessibilityElement(false); return view }
    func updateNSView(_ view:Catcher,context:Context) { view.action = action }
}
extension View {
    /// Shows actions as an anchored Kanto dropdown beneath the trigger. Use this instead of Menu.
    func actionPanel(_ title:String,isPresented:Binding<Bool>,alignTrailing:Bool = false,@PanelActions actions:@escaping () -> [PanelAction]) -> some View {
        modifier(ActionPanel(title:title,open:isPresented,alignTrailing:alignTrailing,actions:actions))
    }
    /// Opens the same Kanto dropdown at the right-click cursor or from a VoiceOver action. Use this instead of contextMenu.
    func secondaryActions(_ title:String,@PanelActions actions:@escaping () -> [PanelAction]) -> some View { modifier(SecondaryActions(title:title,actions:actions)) }
    func onSecondaryClick(_ action:@escaping () -> Void) -> some View { overlay { SecondaryClick { _, _ in action() } } }
    func onSecondaryClickPoint(_ action:@escaping (NSPoint, NSWindow?) -> Void) -> some View { overlay { SecondaryClick(action:action) } }
}
private struct SecondaryActions:ViewModifier {
    let title:String, actions:() -> [PanelAction]
    @State private var box = AnchorBox()
    @State private var panelID = UUID()
    func body(content:Content) -> some View {
        content
            .background { AnchorProbe(box: box).allowsHitTesting(false) }
            .onSecondaryClickPoint { pt, win in
                KantoDropdownController.shared.show(id: panelID, title: title, anchor: .windowPoint(pt, win), actions: actions())
            }
            .accessibilityAction(named:"Show actions") {
                let anchor: DropdownAnchor = box.view.map { .view($0) } ?? .center
                KantoDropdownController.shared.show(id: panelID, title: title, anchor: anchor, actions: actions())
            }
            .onDisappear { KantoDropdownController.shared.dismiss(id: panelID) }
    }
}
#else
private struct ActionPanel: ViewModifier {
    let title: String
    @Binding var open: Bool
    let actions: () -> [PanelAction]

    func body(content: Content) -> some View {
        content.confirmationDialog(title, isPresented: $open, titleVisibility: .visible) {
            ForEach(Array(actions().enumerated()), id: \.offset) { _, action in
                if !action.separator {
                    Button(action.title, role: action.role) {
                        open = false
                        action.run()
                    }.disabled(action.off)
                }
            }
            Button("Cancel", role: .cancel) { open = false }
        }
    }
}

extension View {
    func actionPanel(_ title: String, isPresented: Binding<Bool>, alignTrailing: Bool = false, @PanelActions actions: @escaping () -> [PanelAction]) -> some View {
        modifier(ActionPanel(title: title, open: isPresented, actions: actions))
    }
}
#endif

/// A scrolling form with a square edge. The system's grouped form always draws rounded boxes.
struct SquareForm:FormStyle {
    func makeBody(configuration:Configuration) -> some View {
        ScrollView { VStack(alignment:.leading,spacing:16) { configuration.content }.padding(16).frame(maxWidth:.infinity,alignment:.leading) }
            .background(Color.detailPanel).border(Color.primary.opacity(0.22))
    }
}
