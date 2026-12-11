import AppKit

/// A terminal-style block cursor for every editable field. macOS only draws a thin bar, so this follows whichever
/// text view is being edited (including the editor shared by single-line fields) and draws the block itself.
@MainActor final class BlockCaret {
    static let shared = BlockCaret()
    private let block = CaretView()
    private weak var editor: NSTextView?
    private var started = false
    private var previousColour: NSColor?
    private var lastResponder: ObjectIdentifier?
    private var lastRange: NSRange?
    private var lastBoundsSize: CGSize = .zero
    private var lastKeyWindow = false

    func start() {
        guard !started else { return }
        started = true
        for name in [NSTextView.didChangeSelectionNotification, NSText.didChangeNotification, NSText.didBeginEditingNotification,
                     NSText.didEndEditingNotification, NSWindow.didUpdateNotification, NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            NotificationCenter.default.addObserver(forName:name,object:nil,queue:.main) { note in
                let typed = note.name != NSWindow.didUpdateNotification
                MainActor.assumeIsolated { BlockCaret.shared.refresh(restartBlink:typed) }
            }
        }
    }

    /// Where the block is and which field it is in, for tests.
    var placement: (field:NSTextView, frame:NSRect)? { (block.superview as? NSTextView).map { ($0,block.frame) } }

    private func release() {
        guard editor != nil || block.superview != nil || lastResponder != nil else { return }
        block.removeFromSuperview()
        if let editor, let previousColour { editor.insertionPointColor = previousColour }
        editor = nil; previousColour = nil
        lastResponder = nil; lastRange = nil; lastBoundsSize = .zero; lastKeyWindow = false
    }

    func refresh(restartBlink:Bool) {
        if !restartBlink && editor == nil && !(NSApp.keyWindow?.firstResponder is NSTextView) {
            return
        }
        // Prefer the window in front, but keep showing a (hollow) block where typing would resume in the others.
        let candidates = [NSApp.keyWindow,editor?.window].compactMap { $0 } + NSApp.windows.filter(\.isVisible)
        let found = candidates.lazy.compactMap { $0.firstResponder as? NSTextView }.first { $0.isEditable && $0.window != nil }
        guard let view = found, let window = view.window, !view.hasMarkedText(),
              view.selectedRange().length == 0 else { release(); return }
        let responderID = ObjectIdentifier(view)
        let range = view.selectedRange()
        let boundsSize = view.bounds.size
        let isKey = window.isKeyWindow
        if !restartBlink && responderID == lastResponder && range == lastRange && boundsSize == lastBoundsSize && isKey == lastKeyWindow && block.superview === view {
            return
        }
        let screen = view.firstRect(forCharacterRange:range,actualRange:nil)
        let local = view.convert(window.convertFromScreen(screen),from:nil)
        // If the system cannot place the cursor, leave its own one visible rather than hide both.
        guard local.height >= 6, local.height < 200, local.minX.isFinite, local.minY.isFinite else { release(); return }
        if editor !== view { release(); editor = view; previousColour = view.insertionPointColor }
        if view.insertionPointColor != .clear { view.insertionPointColor = .clear }
        if block.superview !== view { view.addSubview(block) }
        let font = view.font ?? .systemFont(ofSize:14)
        let width = max(7,(("0" as NSString).size(withAttributes:[.font:font]).width).rounded())
        let target = NSRect(x:local.minX,y:local.minY,width:width,height:local.height).integral
        let moved = block.frame != target
        if moved { block.frame = target }
        block.active = isKey
        lastResponder = responderID; lastRange = range; lastBoundsSize = boundsSize; lastKeyWindow = isKey
        if moved || restartBlink { block.restartBlink() }
    }
}

private final class CaretView: NSView {
    /// Like a terminal, the block is filled while its window is active and hollow while it is not.
    var active = true { didSet { if active != oldValue { paint() } } }
    override init(frame:NSRect) { super.init(frame:frame); wantsLayer = true; setAccessibilityElement(false); paint() }
    required init?(coder:NSCoder) { nil }
    override func hitTest(_ point:NSPoint) -> NSView? { nil }
    override func viewDidChangeEffectiveAppearance() { super.viewDidChangeEffectiveAppearance(); paint() }
    private func paint() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            let colour = NSColor.labelColor.withAlphaComponent(0.6).cgColor
            layer?.backgroundColor = active ? colour : NSColor.clear.cgColor
            layer?.borderColor = colour
            layer?.borderWidth = active ? 0 : 1
        }
        restartBlink()
    }
    func restartBlink() {
        layer?.removeAnimation(forKey:"blink")
        guard active, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion else { return }
        let blink = CAKeyframeAnimation(keyPath:"opacity")
        blink.values = [1,0]; blink.keyTimes = [0,0.55,1]; blink.calculationMode = .discrete
        blink.duration = 1.1; blink.repeatCount = .infinity
        layer?.add(blink,forKey:"blink")
    }
}
