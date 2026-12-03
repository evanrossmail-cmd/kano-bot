import SwiftUI

/// Receives events only while the owner holds input control. The VNC relay
/// independently checks ownership for every event before it reaches the VM.
struct DesktopInput: NSViewRepresentable {
    let screen:DesktopScreen
    let report:(String)->Void
    func makeNSView(context:Context) -> Surface { Surface() }
    func updateNSView(_ view:Surface,context:Context) { view.screen = screen; view.report = report }
    final class Surface:NSView {
        weak var screen:DesktopScreen?
        var report:((String)->Void)?
        private var buttons:UInt8 = 0
        private var held:[UInt16:UInt32] = [:]
        private var tail:Task<Void,Never>?
        private var pendingMove:(x:CGFloat,y:CGFloat,mask:UInt8)?
        private var moveTask:Task<Void,Never>?
        private var tracking:NSTrackingArea?
        override var isFlipped:Bool { true }
        override var acceptsFirstResponder:Bool { screen?.controlling == true }
        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            if let tracking { removeTrackingArea(tracking) }
            let next = NSTrackingArea(rect:.zero,options:[.inVisibleRect,.activeInKeyWindow,.mouseMoved],owner:self,userInfo:nil)
            addTrackingArea(next); tracking = next
        }
        func enqueue(_ action:@escaping (DesktopScreen) async throws -> Void) {
            guard let screen,screen.controlling else { return }
            let prev = tail
            tail = Task { [weak self] in
                await prev?.value
                guard screen.controlling else { return }
                do { try await action(screen) } catch { self?.report?(error.localizedDescription) }
            }
        }
        func pointer(_ event:NSEvent,_ wheel:UInt8 = 0,coalesce:Bool = false) {
            guard bounds.width > 0,bounds.height > 0 else { return }
            let p = convert(event.locationInWindow,from:nil)
            let x = p.x/bounds.width,y = p.y/bounds.height,mask = buttons
            if coalesce && wheel == 0 {
                guard let screen, screen.controlling else { return }
                pendingMove = (x,y,mask)
                guard moveTask == nil else { return }
                moveTask = Task { [weak self] in
                    defer { self?.moveTask = nil }
                    while let self, let move = self.pendingMove {
                        self.pendingMove = nil
                        await self.tail?.value
                        guard let s = self.screen, s.controlling else { return }
                        do { try await s.pointer(move.x,move.y,buttons:move.mask) }
                        catch { self.report?(error.localizedDescription); return }
                    }
                }
                return
            }
            pendingMove = nil
            enqueue { s in
                try await s.pointer(x,y,buttons:mask | wheel)
                if wheel != 0 { try await s.pointer(x,y,buttons:mask) }
            }
        }
        override func mouseDown(with e:NSEvent) { window?.makeFirstResponder(self); buttons |= 1; pointer(e) }
        override func mouseUp(with e:NSEvent) { buttons &= ~1; pointer(e) }
        override func rightMouseDown(with e:NSEvent) { buttons |= 4; pointer(e) }
        override func rightMouseUp(with e:NSEvent) { buttons &= ~4; pointer(e) }
        override func otherMouseDown(with e:NSEvent) { buttons |= 2; pointer(e) }
        override func otherMouseUp(with e:NSEvent) { buttons &= ~2; pointer(e) }
        override func mouseDragged(with e:NSEvent) { pointer(e,coalesce:true) }
        override func rightMouseDragged(with e:NSEvent) { pointer(e,coalesce:true) }
        override func otherMouseDragged(with e:NSEvent) { pointer(e,coalesce:true) }
        override func mouseMoved(with e:NSEvent) { pointer(e,coalesce:true) }
        override func scrollWheel(with e:NSEvent) {
            if e.scrollingDeltaY != 0 { pointer(e,e.scrollingDeltaY > 0 ? 8 : 16) }
        }
        static let special:[UInt16:UInt32] = [36:0xff0d,48:0xff09,51:0xff08,53:0xff1b,117:0xffff,123:0xff51,124:0xff53,125:0xff54,126:0xff52,115:0xff50,119:0xff57,116:0xff55,121:0xff56]
        override func keyDown(with e:NSEvent) {
            let scalar = e.charactersIgnoringModifiers?.unicodeScalars.first?.value
            guard let key = Self.special[e.keyCode] ?? scalar.map({ $0 > 255 ? $0 | 0x01000000 : $0 }) else { return }
            held[e.keyCode] = key
            enqueue { try await $0.key(key,down:true) }
        }
        override func keyUp(with e:NSEvent) {
            guard let key = held.removeValue(forKey:e.keyCode) else { return }
            enqueue { try await $0.key(key,down:false) }
        }
        override func flagsChanged(with e:NSEvent) {
            let modifiers:[UInt16:(NSEvent.ModifierFlags,UInt32)] = [56:(.shift,0xffe1),60:(.shift,0xffe2),59:(.control,0xffe3),62:(.control,0xffe4),58:(.option,0xffe9),61:(.option,0xffea),55:(.command,0xffeb),54:(.command,0xffec)]
            guard let (flag,key) = modifiers[e.keyCode] else { return }
            let down = e.modifierFlags.contains(flag) && held[e.keyCode] == nil
            held[e.keyCode] = down ? key : nil
            enqueue { try await $0.key(key,down:down) }
        }
        override func resignFirstResponder() -> Bool {
            let keys = Array(held.values); held.removeAll()
            for key in keys { enqueue { try await $0.key(key,down:false) } }
            if buttons != 0 { buttons = 0; enqueue { try await $0.pointer(0,0,buttons:0) } }
            return super.resignFirstResponder()
        }
    }
}
