import SwiftUI

/// A square segmented control. The system one is always rounded.
struct SquareSegments<Value:Hashable>:View {
    let label:String
    @Binding var selection:Value
    let options:[(value:Value,title:String)]
    var body:some View {
        HStack(spacing:0) {
            ForEach(options,id:\.value) { option in
                let on = option.value == selection
                Button { selection = option.value } label:{
                    Text(option.title).font(.system(size:12,weight:on ? .semibold : .regular,design:.monospaced)).lineLimit(1).fixedSize()
                        .padding(.horizontal,11).frame(height:28)
                        .foregroundStyle(on ? Color.canvas : Color.primary)
                        .background(on ? Color.primary : Color.floating).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
                if option.value != options.last?.value { Rectangle().fill(Color.primary.opacity(0.28)).frame(width:1,height:28) }
            }
        }.overlay { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) }
            .interfaceMotion(selection).accessibilityElement(children:.contain).accessibilityLabel(label)
    }
}

/// A switch drawn as a terminal checkbox. The drawn control is the accessible one, so its label and press always match.
struct TerminalToggle:ToggleStyle {
    var trailing = false
    func makeBody(configuration:Configuration) -> some View {
        Button { configuration.isOn.toggle() } label:{
            HStack(spacing:8) {
                if trailing { configuration.label; Spacer(minLength:0) }
                Text(configuration.isOn ? "[x]" : "[ ]").font(.system(size:13,weight:configuration.isOn ? .bold : .regular,design:.monospaced))
                    .foregroundStyle(configuration.isOn ? Color.primary : Color.secondary).accessibilityHidden(true)
                if !trailing { configuration.label }
            }.contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(.isToggle).accessibilityValue(configuration.isOn ? "On" : "Off")
    }
}

/// Lays its views out in rows, wrapping like text.
struct FlowLayout:Layout {
    var spacing:CGFloat = 4
    private func rows(_ subviews:Subviews,_ width:CGFloat) -> (points:[CGPoint],size:CGSize) {
        var points:[CGPoint] = [], x:CGFloat = 0, y:CGFloat = 0, row:CGFloat = 0, widest:CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width:width,height:nil))
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            points.append(CGPoint(x:x,y:y))
            x += size.width + spacing; row = max(row,size.height); widest = max(widest,x - spacing)
        }
        return (points,CGSize(width:widest,height:y + row))
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize { rows(subviews,proposal.width ?? .infinity).size }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        for (view,point) in zip(subviews,rows(subviews,bounds.width).points) {
            view.place(at:CGPoint(x:bounds.minX + point.x,y:bounds.minY + point.y),proposal:ProposedViewSize(width:bounds.width,height:nil))
        }
    }
}

/// Every choice is visible: there are no dropdown menus. A few options wrap side by side; a longer list scrolls in
/// place and can be searched. Use this instead of Picker.
struct SquareChoices<Value:Hashable>:View {
    let label:String
    @Binding var selection:Value
    let options:[(value:Value,title:String)]
    var unavailable:Set<Value> = []
    @State private var query = ""
    private typealias Row = (offset:Int,element:(value:Value,title:String))
    private var rows:[Row] { Array(options.enumerated()) }
    private var shown:[Row] { query.isEmpty ? rows : rows.filter { $0.element.title.localizedCaseInsensitiveContains(query) } }
    /// Two options can share a value. Only the first of them is the one chosen.
    private var chosen:Int? { options.firstIndex { $0.value == selection } }
    private var long:Bool { options.count > 12 || options.reduce(0) { $0 + $1.title.count } > 240 }
    private func choice(_ row:Row,fill:Bool) -> some View {
        let option = row.element, on = row.offset == chosen
        return Button { if option.value != selection { selection = option.value } } label:{
            Text(option.title).font(.system(size:12,weight:on ? .semibold : .regular,design:.monospaced)).multilineTextAlignment(.leading)
                .padding(.horizontal,9).padding(.vertical,fill ? 0 : 6).frame(maxWidth:fill ? .infinity : nil,minHeight:fill ? 28 : nil,alignment:.leading)
                .foregroundStyle(on ? Color.canvas : Color.primary).background(on ? Color.primary : Color.floating)
                .overlay { if !fill { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) } }
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(unavailable.contains(option.value)).opacity(unavailable.contains(option.value) ? 0.5 : 1)
            .accessibilityAddTraits(on ? .isSelected : [])
    }
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            if !label.isEmpty { Text(label).font(.system(size:13,weight:.medium)).accessibilityHidden(true) }
            if options.isEmpty { Text("Nothing to choose from yet").foregroundStyle(.secondary) }
            else if !long { FlowLayout { ForEach(rows,id:\.offset) { choice($0,fill:false) } } }
            else {
                VStack(spacing:0) {
                    if options.count > 12 {
                        TextField("Search \(options.count) options",text:$query).textFieldStyle(.plain).padding(8).accessibilityLabel("Search " + label)
                        Divider()
                    }
                    ScrollViewReader { reader in
                        ScrollView { LazyVStack(spacing:0) { ForEach(shown,id:\.offset) { choice($0,fill:true) } } }
                            .frame(height:168).onAppear { if let chosen { reader.scrollTo(chosen,anchor:chosen < 3 ? .top : .center) } }
                    }
                }.background(Color.floating).border(Color.primary.opacity(0.28))
            }
        }.frame(maxWidth:.infinity,alignment:.leading).accessibilityElement(children:.contain).accessibilityLabel(label)
    }
}

extension Model {
    /// Every agent as a choice, after an optional first choice such as "All agents".
    func agentChoices(_ first:String? = nil,firstValue:String = "",value:(Agent) -> String = { $0.id }) -> [(value:String,title:String)] {
        (first.map { [(value:firstValue,title:$0)] } ?? []) + (workspace?.agents ?? []).map { (value:value($0),title:$0.name) }
    }
}

/// One action in a panel. These are values rather than buttons, so a click, a key and a VoiceOver press all take the
/// same path: the panel closes, then the action runs. A custom button style cannot do that, because an accessibility
/// press runs the button's own action without going through the style.
struct PanelAction {
    let title:String
    var role:ButtonRole?
    var off = false
    var separator = false
    let run:() -> Void
    init(_ title:String,role:ButtonRole? = nil,run:@escaping () -> Void) { self.title = title; self.role = role; self.run = run }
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
        Button(role:action.role,action:choose) {
            Text(action.title).font(.system(size:13,design:.monospaced)).padding(.horizontal,12).frame(maxWidth:.infinity,minHeight:34,alignment:.leading)
                .foregroundStyle(over && !action.off ? (action.role == .destructive ? Color.white : Color.canvas) : action.role == .destructive ? Color.red : Color.primary)
                .background(over && !action.off ? (action.role == .destructive ? Color.red : Color.primary) : .clear).contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(action.off).opacity(action.off ? 0.45 : 1).onHover { over = $0 }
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
final class KanoDropdownController: ObservableObject {
    static let shared = KanoDropdownController()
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

/// Root-level overlay that renders anchored Kano dropdowns beneath their trigger buttons or at the right-click cursor.
struct KanoDropdownHost: View {
    @ObservedObject private var controller = KanoDropdownController.shared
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
                    let width: CGFloat = 260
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
            KanoDropdownController.shared.show(
                id: panelID,
                title: title,
                anchor: anchor,
                alignTrailing: alignTrailing,
                actions: actions(),
                onClose: { open = false }
            )
        } else {
            KanoDropdownController.shared.dismiss(id: panelID)
        }
    }

    func body(content:Content) -> some View {
        content
            .background { AnchorProbe(box: box).allowsHitTesting(false) }
            .onChange(of: open) { _, isOpen in sync(isOpen) }
            .onDisappear { KanoDropdownController.shared.dismiss(id: panelID) }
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
    /// Shows actions as an anchored Kano dropdown beneath the trigger. Use this instead of Menu.
    func actionPanel(_ title:String,isPresented:Binding<Bool>,alignTrailing:Bool = false,@PanelActions actions:@escaping () -> [PanelAction]) -> some View {
        modifier(ActionPanel(title:title,open:isPresented,alignTrailing:alignTrailing,actions:actions))
    }
    /// Opens the same Kano dropdown at the right-click cursor or from a VoiceOver action. Use this instead of contextMenu.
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
                KanoDropdownController.shared.show(id: panelID, title: title, anchor: .windowPoint(pt, win), actions: actions())
            }
            .accessibilityAction(named:"Show actions") {
                let anchor: DropdownAnchor = box.view.map { .view($0) } ?? .center
                KanoDropdownController.shared.show(id: panelID, title: title, anchor: anchor, actions: actions())
            }
            .onDisappear { KanoDropdownController.shared.dismiss(id: panelID) }
    }
}

/// A scrolling form with a square edge. The system's grouped form always draws rounded boxes.
struct SquareForm:FormStyle {
    func makeBody(configuration:Configuration) -> some View {
        ScrollView { VStack(alignment:.leading,spacing:16) { configuration.content }.padding(16).frame(maxWidth:.infinity,alignment:.leading) }
            .background(Color.detailPanel).border(Color.primary.opacity(0.22))
    }
}
/// A text field whose name stays visible once it has been filled in, which the grouped form used to do.
struct LabelledField:View {
    let label:String
    @Binding var text:String
    var axis:Axis = .horizontal
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            Text(label).font(.system(size:13,weight:.medium)).accessibilityHidden(true)
            TextField("",text:$text,axis:axis).accessibilityLabel(label)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}
