import SwiftUI
import WebKit

// Complex Markdown uses an isolated typesetting view inside the native bubble.
struct RichMessage:View {
    let source:String
    let accent:NSColor
    var obsidian:Bool = false
    var attachmentBase:URL? = nil
    var onWikilink:((String) -> Void)? = nil
    @State private var height:CGFloat = 28
    var body:some View {
        RichMessageSurface(
            source:source,
            accent:accent,
            obsidian:obsidian,
            attachmentBase:attachmentBase,
            onWikilink:onWikilink,
            height:$height
        ).frame(height:height)
    }
}

private final class VaultAttachmentSchemeHandler:NSObject, WKURLSchemeHandler {
    let base:URL
    private var tasks:[ObjectIdentifier:URLSessionDataTask] = [:]
    init(base:URL) { self.base = base }

    func webView(_ webView:WKWebView, start urlSchemeTask:any WKURLSchemeTask) {
        guard let origUrl = urlSchemeTask.request.url,
              let comps = URLComponents(url:origUrl, resolvingAgainstBaseURL:false) else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        let encodedName = comps.percentEncodedPath.trimmingCharacters(in:CharacterSet(charactersIn:"/"))
        guard !encodedName.isEmpty, !encodedName.contains("/"), !encodedName.contains(".."),
              let remoteUrl = URL(string:"brain/vault/attachments/" + encodedName, relativeTo:base)?.absoluteURL else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }
        var req = URLRequest(url:remoteUrl)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        let dataTask = URLSession.shared.dataTask(with:req) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self, self.tasks.removeValue(forKey:key) != nil else { return }
                if let error {
                    urlSchemeTask.didFailWithError(error)
                    return
                }
                guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode), let data else {
                    urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
                    return
                }
                let mime = http.mimeType ?? "application/octet-stream"
                let wrapped = URLResponse(url:origUrl, mimeType:mime, expectedContentLength:data.count, textEncodingName:http.textEncodingName)
                urlSchemeTask.didReceive(wrapped)
                urlSchemeTask.didReceive(data)
                urlSchemeTask.didFinish()
            }
        }
        tasks[key] = dataTask
        dataTask.resume()
    }

    func webView(_ webView:WKWebView, stop urlSchemeTask:any WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask as AnyObject)
        tasks.removeValue(forKey:key)?.cancel()
    }
}

private struct RichMessageSurface:NSViewRepresentable {
    let source:String
    let accent:NSColor
    let obsidian:Bool
    let attachmentBase:URL?
    let onWikilink:((String) -> Void)?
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
            let attachBase = parent.attachmentBase != nil ? "kano-vault://attachments" : ""
            let key = "\(rgb)|\(parent.obsidian ? 1 : 0)|\(attachBase)|\(parent.source)"
            guard displayed != key else { return }
            displayed = key
            view.callAsyncJavaScript(
                "document.documentElement.style.setProperty('--accent',accent);window.showMessage(source,{obsidian:obsidian,attachmentBase:attachmentBase||undefined})",
                arguments:["source":parent.source,"accent":rgb,"obsidian":parent.obsidian,"attachmentBase":attachBase],
                in:nil,
                in:.page,
                completionHandler:nil
            )
        }
        func webView(_ view:WKWebView,didFinish navigation:WKNavigation!) { ready = true; render(view) }
        func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
            if let value = message.body as? Double, value.isFinite, value > 0, parent.height != ceil(value) { parent.height = ceil(value) }
        }
        func webView(_ view:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping(WKNavigationActionPolicy)->Void) {
            if action.navigationType == .linkActivated, let url = action.request.url {
                let scheme = url.scheme?.lowercased() ?? ""
                if scheme == "kano-wikilink" {
                    let raw = url.absoluteString
                        .replacingOccurrences(of:"kano-wikilink://open/", with:"", options:.caseInsensitive)
                        .replacingOccurrences(of:"kano-wikilink://", with:"", options:.caseInsensitive)
                        .replacingOccurrences(of:"kano-wikilink:", with:"", options:.caseInsensitive)
                    let target = raw.removingPercentEncoding ?? raw
                    if !target.isEmpty { parent.onWikilink?(target) }
                    decisionHandler(.cancel)
                    return
                }
                if ["https","http","mailto"].contains(scheme) { NSWorkspace.shared.open(url) }
            }
            decisionHandler(action.navigationType == .other && action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator()->Coordinator { Coordinator(self) }
    func makeNSView(context:Context)->WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        if let base = attachmentBase {
            config.setURLSchemeHandler(VaultAttachmentSchemeHandler(base:base), forURLScheme:"kano-vault")
        }
        config.userContentController.add(context.coordinator,name:"height")
        config.userContentController.addUserScript(WKUserScript(source:Self.script,injectionTime:.atDocumentEnd,forMainFrameOnly:true))
        let view = WKWebView(frame:.zero,configuration:config)
        view.setValue(false,forKey:"drawsBackground")
        view.navigationDelegate = context.coordinator
        let css = """
        :root{color-scheme:light dark}html,body{overflow-y:clip}body{margin:0;font:400 14px/1.6 ui-monospace,Menlo,monospace;color:CanvasText;overflow-wrap:anywhere}#message{display:flow-root}.md>:first-child{margin-top:0}.md>:last-child{margin-bottom:0}strong,b,th,h1,h2,h3,h4{font-weight:500}h1,h2,h3{line-height:1.2}h1{font-size:1.55em}h2{font-size:1.28em}h3{font-size:1.12em}pre{padding:10px;background:#8882;overflow:auto}code{font-family:ui-monospace,monospace}blockquote{margin-left:0;padding-left:12px;border-left:3px solid #8888}ul,ol{padding-left:24px}.md-table{overflow:auto}table{border-collapse:collapse;width:100%}td,th{padding:6px;text-align:left;border-bottom:1px solid #8884}a{color:var(--accent)}.md a.md-wikilink{display:inline-block;padding:0 5px;border:1px solid #8885;background:#8882;color:CanvasText;text-decoration:none;font-family:ui-monospace,Menlo,monospace;font-size:.92em}.md a.md-wikilink:hover{background:CanvasText;color:Canvas}img{max-width:100%}hr{border:0;border-top:1px solid #8885}
        """
        view.loadHTMLString("<meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'; img-src blob: data: kano-vault:; font-src data:; base-uri 'none'; form-action 'none'\"><style>"+Self.style+css+"</style><div id='message'></div>",baseURL:nil)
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
            var check:NSView? = hit
            while let v = check {
                if let tv = v as? NSTextView, tv.isEditable { return event }
                check = v.superview
            }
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
