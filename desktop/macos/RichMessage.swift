import SwiftUI
import WebKit

// Complex Markdown uses an isolated typesetting view inside the native bubble.
struct RichMessage:View {
    let source:String
    let accent:NSColor
    @State private var height:CGFloat = 28
    var body:some View {
        RichMessageSurface(source:source,accent:accent,height:$height).frame(height:height)
    }
}
private struct RichMessageSurface:NSViewRepresentable {
    let source:String
    let accent:NSColor
    @Binding var height:CGFloat
    static let script = resource("js")
    static let style = resource("css")
    static func resource(_ ext:String)->String {
        Bundle.main.url(forResource:"message",withExtension:ext).flatMap { try? String(contentsOf:$0,encoding:.utf8) } ?? ""
    }
    final class Coordinator:NSObject, WKScriptMessageHandler, WKNavigationDelegate {
        var parent:RichMessageSurface
        var ready = false
        var displayed:String?
        init(_ parent:RichMessageSurface) { self.parent = parent }
        func render(_ view:WKWebView) {
            guard ready else { return }
            let color = parent.accent.usingColorSpace(.sRGB) ?? .gray
            let rgb = String(format:"#%02x%02x%02x",Int(color.redComponent*255),Int(color.greenComponent*255),Int(color.blueComponent*255))
            let key = rgb + parent.source
            guard displayed != key else { return }
            displayed = key
            view.callAsyncJavaScript("document.documentElement.style.setProperty('--accent',accent);window.showMessage(source)",arguments:["source":parent.source,"accent":rgb],in:nil,in:.page,completionHandler:nil)
        }
        func webView(_ view:WKWebView,didFinish navigation:WKNavigation!) { ready = true; render(view) }
        func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
            if let value = message.body as? Double, value.isFinite, value > 0, parent.height != ceil(value) { parent.height = ceil(value) }
        }
        func webView(_ view:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
            if action.navigationType == .linkActivated, let url = action.request.url, ["https","http","mailto"].contains(url.scheme?.lowercased()) { NSWorkspace.shared.open(url) }
            decisionHandler(action.navigationType == .other && action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator()->Coordinator { Coordinator(self) }
    func makeNSView(context:Context)->WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(context.coordinator,name:"height")
        config.userContentController.addUserScript(WKUserScript(source:Self.script,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
        let view = WKWebView(frame:.zero,configuration:config)
        view.setValue(false,forKey:"drawsBackground")
        view.navigationDelegate = context.coordinator
        let css = """
        :root{color-scheme:light dark}html,body{overflow-y:clip}body{margin:0;font:400 14px/1.6 ui-monospace,Menlo,monospace;color:CanvasText;overflow-wrap:anywhere}#message{display:flow-root}.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}strong,b,th,h1,h2,h3,h4{font-weight:500}h1,h2,h3{line-height:1.2}h1{font-size:1.55em}h2{font-size:1.28em}h3{font-size:1.12em}pre{padding:10px;background:#8882;overflow:auto}code{font-family:ui-monospace,monospace}blockquote{margin-left:0;padding-left:12px;border-left:3px solid #8888}ul,ol{padding-left:24px}.md-table{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:6px;text-align:left;border-bottom:1px solid #8884}a{color:var(--accent)}img{max-width:100%}hr{border:0;border-top:1px solid #8885}
        """
        view.loadHTMLString("<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src data:; base-uri 'none'; form-action 'none'\"><style>"+Self.style+css+"</style><div id='message'></div>",baseURL:nil)
        return view
    }
    func updateNSView(_ view:WKWebView,context:Context) { context.coordinator.parent = self; context.coordinator.render(view) }
    static func dismantleNSView(_ view:WKWebView,coordinator:Coordinator) { view.configuration.userContentController.removeScriptMessageHandler(forName:"height") }
}

// Mark the conversation's actual scroll view. Embedded WebKit and selectable
// text can own additional scroll views between the hit view and this one.
struct TranscriptScrollAnchor:NSViewRepresentable {
    final class Anchor:NSView {
        static let anchors = NSHashTable<Anchor>.weakObjects()
        static let monitor = NSEvent.addLocalMonitorForEvents(matching:.scrollWheel) { event in
            guard abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX),
                  let window = event.window, let root = window.contentView,
                  let hit = root.hitTest(root.superview?.convert(event.locationInWindow,from:nil) ?? event.locationInWindow)
            else { return event }
            guard let scroll = target(for:hit) else { return event }
            scrollTranscript(scroll,event:event)
            return nil
        }
        static func scrollTranscript(_ scroll:NSScrollView,event:NSEvent) {
            let clip = scroll.contentView
            let step = event.hasPreciseScrollingDeltas ? CGFloat(1) : max(1,scroll.verticalLineScroll)
            let dy = event.scrollingDeltaY * step * (clip.isFlipped ? -1 : 1)
            let proposed = clip.bounds.offsetBy(dx:0,dy:dy)
            clip.scroll(to:clip.constrainBoundsRect(proposed).origin)
            scroll.reflectScrolledClipView(clip)
        }
        static func target(for hit:NSView)->NSScrollView? {
            let owners = anchors.allObjects.compactMap { $0.enclosingScrollView }
            var next:NSView? = hit
            while let view = next {
                if let owner = owners.first(where:{ $0 === view }) { return owner }
                next = view.superview
            }
            return nil
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil { Self.anchors.add(self); _ = Self.monitor }
            else { Self.anchors.remove(self) }
        }
        override func hitTest(_ point:NSPoint)->NSView? { nil }
    }
    func makeNSView(context:Context)->Anchor { Anchor() }
    func updateNSView(_ view:Anchor,context:Context) {}
}
