import SwiftUI
#if os(iOS)
import UIKit
#endif

extension Workspace.Agent: KantoAgentAppearance {}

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
            .tint(Color.controlFocus).buttonStyle(.plain).textFieldStyle(.plain).toggleStyle(TerminalToggle())
            .disclosureGroupStyle(LeadingDisclosure())
    }

    /// `insideSafeArea`: the view already sits between the status bar and the home indicator, so its content must not add those insets again.
    @ViewBuilder func accessibilityRegion(hidden: Bool, identifier: String? = nil, insideSafeArea: Bool = false, onEscape: (() -> Void)? = nil) -> some View {
        #if os(iOS)
        AccessibilityRegion(hidden: hidden, identifier: identifier, insideSafeArea: insideSafeArea, onEscape: onEscape) { self }
        #else
        self
            .accessibilityElement(children: hidden ? .ignore : .contain)
            .accessibilityIdentifier(hidden ? "" : (identifier ?? ""))
            .accessibilityHidden(hidden)
        #endif
    }
}

#if os(iOS)
/// SwiftUI's own fixed-size font. The protocol is the way to reach it past the one below, which has the same name.
private protocol FixedSystemFont { static func system(size: CGFloat, weight: Font.Weight, design: Font.Design) -> Self }
extension Font: FixedSystemFont {
    private static func fixed<F: FixedSystemFont>(_: F.Type, _ size: CGFloat, _ weight: Font.Weight, _ design: Font.Design) -> F {
        F.system(size: size, weight: weight, design: design)
    }

    /// Text with a set size grows with the iPhone's text size, as captions do. Without this a caption
    /// under a button ends up larger than the button.
    static func system(size: CGFloat, weight: Font.Weight? = nil, design: Font.Design? = nil) -> Font {
        fixed(Font.self, size * growth(size), weight ?? .regular, design ?? .default)
    }

    static func system(size: CGFloat, weight: Font.Weight, growingAtMost limit: CGFloat) -> Font {
        fixed(Font.self, size * min(growth(size), limit), weight, .default)
    }

    private static func growth(_ size: CGFloat) -> CGFloat {
        let chosen = UITraitCollection.current.preferredContentSizeCategory
        guard chosen > .large else { return 1 }
        let style: UIFont.TextStyle = size <= 12.5 ? .caption1 : size <= 14 ? .footnote : size <= 17 ? .body : .title3
        let traits = UITraitCollection(preferredContentSizeCategory: min(chosen, .extraExtraExtraLarge))
        return UIFontMetrics(forTextStyle: style).scaledValue(for: 100, compatibleWith: traits) / 100
    }
}
#endif

/// The iPhone's own disclosure group centres whatever it reveals. This lines the content up with its title.
struct LeadingDisclosure: DisclosureGroupStyle {
    func makeBody(configuration: Configuration) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { withAnimation(.easeOut(duration: 0.18)) { configuration.isExpanded.toggle() } } label: {
                HStack(spacing: 8) {
                    configuration.label.multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold))
                        .rotationEffect(.degrees(configuration.isExpanded ? 90 : 0)).accessibilityHidden(true)
                }.frame(minHeight: 36).contentShape(Rectangle())
            }.buttonStyle(.plain).accessibilityValue(configuration.isExpanded ? "Expanded" : "Collapsed")
            // A style does not reach groups inside its own content.
            if configuration.isExpanded { configuration.content.frame(maxWidth: .infinity, alignment: .leading).disclosureGroupStyle(self) }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}

#if os(iOS)
private struct AccessibilityRegionContent<Content: View>: View {
    let store: WorkspaceStore
    let content: Content
    var body: some View {
        content.kanoStyle().environment(store)
    }
}

private final class AccessibilityGateView: UIView {
    var isHiddenFromAccessibility = false {
        didSet {
            accessibilityElementsHidden = isHiddenFromAccessibility
            if oldValue != isHiddenFromAccessibility {
                UIAccessibility.post(notification: .layoutChanged, argument: nil)
            }
        }
    }

    override var accessibilityElements: [Any]? {
        get { isHiddenFromAccessibility ? [] : super.accessibilityElements }
        set { super.accessibilityElements = newValue }
    }

    override func accessibilityElementCount() -> Int {
        isHiddenFromAccessibility ? 0 : super.accessibilityElementCount()
    }
}

/// Hosts a SwiftUI subtree inside a plain UIView container so UIKit's
/// `accessibilityElementsHidden` and `accessibilityElements` gate reliably hide
/// covered layers (such as the closed drawer or the covered chat behind an open
/// drawer) from VoiceOver and UI tests.
private struct AccessibilityRegion<Content: View>: UIViewControllerRepresentable {
    @Environment(WorkspaceStore.self) private var store
    @Environment(\.colorScheme) private var scheme
    let hidden: Bool
    let identifier: String?
    let insideSafeArea: Bool
    let onEscape: (() -> Void)?
    @ViewBuilder let content: () -> Content

    final class Controller: UIViewController {
        let gate = AccessibilityGateView()
        let hosting: UIHostingController<AccessibilityRegionContent<Content>>
        var onEscape: (() -> Void)?

        init(rootView: AccessibilityRegionContent<Content>) {
            self.hosting = UIHostingController(rootView: rootView)
            super.init(nibName: nil, bundle: nil)
        }

        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        override func loadView() {
            gate.backgroundColor = .clear
            gate.clipsToBounds = false
            view = gate
        }

        override func viewDidLoad() {
            super.viewDidLoad()
            addChild(hosting)
            hosting.view.backgroundColor = .clear
            hosting.view.clipsToBounds = false
            hosting.view.frame = gate.bounds
            hosting.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            gate.addSubview(hosting.view)
            hosting.didMove(toParent: self)
        }

        override func accessibilityPerformEscape() -> Bool {
            guard !gate.isHiddenFromAccessibility, let onEscape else { return false }
            onEscape()
            return true
        }

        func apply(hidden: Bool, identifier: String?, scheme: ColorScheme) {
            gate.isHiddenFromAccessibility = hidden
            gate.accessibilityIdentifier = hidden ? nil : identifier
            hosting.view.accessibilityElementsHidden = hidden
            let style: UIUserInterfaceStyle = scheme == .dark ? .dark : .light
            overrideUserInterfaceStyle = style
            hosting.overrideUserInterfaceStyle = style
        }
    }

    func makeUIViewController(context: Context) -> Controller {
        let controller = Controller(rootView: AccessibilityRegionContent(store: store, content: content()))
        // UIKit can give the hosted view the home indicator's inset again after the drawer
        // moves, which lifts the composer. Keep following the keyboard.
        if insideSafeArea { controller.hosting.safeAreaRegions = .keyboard }
        controller.onEscape = onEscape
        controller.apply(hidden: hidden, identifier: identifier, scheme: scheme)
        return controller
    }

    func updateUIViewController(_ controller: Controller, context: Context) {
        controller.hosting.rootView = AccessibilityRegionContent(store: store, content: content())
        controller.onEscape = onEscape
        controller.apply(hidden: hidden, identifier: identifier, scheme: scheme)
    }
}
#endif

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
        // A disabled button loses its fill. Fading a filled one leaves grey text on grey.
        let inverted = enabled && filled != configuration.isPressed
        configuration.label.font(.system(size: 14, weight: filled ? .semibold : .regular))
            .padding(.horizontal, 12).frame(minHeight: 44)
            .foregroundStyle(inverted ? scheme.canvas : scheme.ink)
            .background(inverted ? scheme.ink : scheme.surface)
            .border(inverted ? scheme.ink : scheme.rule)
            .contentShape(Rectangle()).opacity(enabled ? 1 : 0.55)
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

struct CharacterPortrait: View {
    let agent: Workspace.Agent
    var size: CGFloat = 40
    var still = true
    var body: some View { Portrait(agent: agent, size: size, working: !still) }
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
