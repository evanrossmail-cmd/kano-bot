import SwiftUI
import WebKit

#if os(iOS)
typealias MessageColor = UIColor
private typealias MessageRepresentable = UIViewRepresentable
#else
typealias MessageColor = NSColor
private typealias MessageRepresentable = NSViewRepresentable
#endif

// Complex Markdown uses an isolated typesetting view inside the native bubble.
struct RichMessage:View {
    let source:String
    let accent:MessageColor
    var obsidian:Bool = false
    var attachmentBase:URL? = nil
    var attachmentSession:URLSession = .shared
    var onWikilink:((String) -> Void)? = nil
    @Environment(\.colorScheme) private var colorScheme
    @State private var height:CGFloat
    init(source:String,accent:MessageColor,obsidian:Bool = false,attachmentBase:URL? = nil,attachmentSession:URLSession = .shared,onWikilink:((String) -> Void)? = nil) {
        self.source = source; self.accent = accent; self.obsidian = obsidian; self.attachmentBase = attachmentBase; self.attachmentSession = attachmentSession; self.onWikilink = onWikilink
        // The transcript is lazy, so scrolling recreates bubbles. Starting from the last measured height keeps
        // the list from jumping while the view renders again.
        _height = State(initialValue:RichMessageRuntime.height(for:source) ?? 28)
    }
    var body:some View {
        RichMessageSurface(
            source:source,
            accent:accent,
            dark:colorScheme == .dark,
            obsidian:obsidian,
            attachmentBase:attachmentBase,
            attachmentSession:attachmentSession,
            onWikilink:onWikilink,
            height:$height
        ).frame(height:height)
    }
}

/// What every rich message view shares. All of them run in one WebKit content process instead of one
/// process each (about 90 MB apiece), and the 5 MB diagram renderer is only injected into a view that
/// actually shows a diagram.
enum RichMessageRuntime {
    #if os(macOS)
    // Required for related views: WebKit refuses (and throws) when two related views use different pools.
    static let processPool = WKProcessPool()
    static let dataStore = WKWebsiteDataStore.nonPersistent()
    static let live = NSHashTable<WKWebView>.weakObjects()
    private static let relate = NSSelectorFromString("_setRelatedWebView:")
    #endif
    static let mermaidScript:String = Bundle.main.url(forResource:"message-mermaid",withExtension:"js").flatMap { try? String(contentsOf:$0,encoding:.utf8) } ?? ""
    private static var heights:[Int:CGFloat] = [:]

    private static func heightKey(for source:String) -> Int {
        var h = Hasher()
        h.combine(source.utf8.count)
        h.combine(source)
        return h.finalize()
    }

    static func configuration() -> WKWebViewConfiguration {
        let config = WKWebViewConfiguration()
        #if os(macOS)
        config.processPool = processPool
        config.websiteDataStore = dataStore
        // Join the process of a message view that is already open. If WebKit drops this hook, each
        // view simply gets its own process again, as before.
        if config.responds(to:relate), let peer = live.allObjects.first(where:{ $0.configuration.processPool === processPool }) {
            config.perform(relate, with:peer)
        }
        #else
        config.websiteDataStore = .nonPersistent()
        #endif
        return config
    }
    static func height(for source:String) -> CGFloat? { heights[heightKey(for:source)] }
    static func remember(_ height:CGFloat, for source:String) {
        if heights.count > 600 { heights.removeAll(keepingCapacity:true) }
        heights[heightKey(for:source)] = height
    }
}

private final class VaultAttachmentSchemeHandler:NSObject, WKURLSchemeHandler {
    let base:URL
    let session:URLSession
    private var tasks:[ObjectIdentifier:URLSessionDataTask] = [:]
    init(base:URL,session:URLSession) { self.base = base; self.session = session }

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
        let dataTask = session.dataTask(with:req) { [weak self] data, response, error in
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

private struct RichMessageSurface:MessageRepresentable {
    let source:String
    let accent:MessageColor
    let dark:Bool
    let obsidian:Bool
    let attachmentBase:URL?
    let attachmentSession:URLSession
    let onWikilink:((String) -> Void)?
    @Binding var height:CGFloat
    static let script = resource("js")
    static let style = resource("css")
    static let userScript = WKUserScript(source:script,injectionTime:.atDocumentEnd,forMainFrameOnly:true)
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
            #if os(iOS)
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            parent.accent.getRed(&r, green: &g, blue: &b, alpha: &a)
            let rgb = String(format: "#%02x%02x%02x", Int(r*255), Int(g*255), Int(b*255))
            #else
            let color = parent.accent.usingColorSpace(.sRGB) ?? .gray
            let rgb = String(format:"#%02x%02x%02x",Int(color.redComponent*255),Int(color.greenComponent*255),Int(color.blueComponent*255))
            #endif
            let theme = parent.dark ? "dark" : "light"
            let attachBase = parent.attachmentBase != nil ? "kano-vault://attachments" : ""
            let key = "\(theme)|\(rgb)|\(parent.obsidian ? 1 : 0)|\(attachBase)|\(parent.source)"
            guard displayed != key else { return }
            displayed = key
            view.callAsyncJavaScript(
                "document.documentElement.dataset.theme=theme;document.documentElement.style.setProperty('--accent',accent);window.showMessage(source,{obsidian:obsidian,attachmentBase:attachmentBase||undefined})",
                arguments:["source":parent.source,"accent":rgb,"theme":theme,"obsidian":parent.obsidian,"attachmentBase":attachBase],
                in:nil,
                in:.page,
                completionHandler:nil
            )
        }
        var mermaidInjected = false
        func webView(_ view:WKWebView,didFinish navigation:WKNavigation!) { ready = true; render(view) }
        func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage) {
            guard message.frameInfo.isMainFrame else { return }
            if message.name == "copy" {
                // The copy button on a code block or diagram: the page cannot reach the clipboard itself.
                guard let text = message.body as? String else { return }
                #if os(iOS)
                UIPasteboard.general.string = text
                #else
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(text, forType:.string)
                #endif
                return
            }
            if message.name == "mermaid" {
                guard !mermaidInjected, let view = message.webView else { return }
                mermaidInjected = true
                view.evaluateJavaScript(RichMessageRuntime.mermaidScript, completionHandler:nil)
                return
            }
            if let value = message.body as? Double, value.isFinite, value > 0 {
                let measured = ceil(value)
                RichMessageRuntime.remember(measured, for:parent.source)
                if parent.height != measured {
                    parent.height = measured
                    #if os(macOS)
                    if let view = message.webView {
                        TranscriptScrollAnchor.notifyContentHeightChanged(from: view)
                    }
                    #endif
                }
            }
        }
        /// Message views share one content process, so if it ever ends, each view loads itself again.
        func webViewWebContentProcessDidTerminate(_ view:WKWebView) {
            ready = false; displayed = nil; mermaidInjected = false
            view.loadHTMLString(RichMessageSurface.document,baseURL:nil)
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
                if ["https","http","mailto"].contains(scheme) {
                    #if os(iOS)
                    UIApplication.shared.open(url)
                    #else
                    NSWorkspace.shared.open(url)
                    #endif
                }
            }
            decisionHandler(action.navigationType == .other && action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator()->Coordinator { Coordinator(self) }
    private func makeView(_ context:Context)->WKWebView {
        let config = RichMessageRuntime.configuration()
        if let base = attachmentBase {
            config.setURLSchemeHandler(VaultAttachmentSchemeHandler(base:base,session:attachmentSession), forURLScheme:"kano-vault")
        }
        config.userContentController.add(context.coordinator,name:"height")
        config.userContentController.add(context.coordinator,name:"mermaid")
        config.userContentController.add(context.coordinator,name:"copy")
        config.userContentController.addUserScript(Self.userScript)
        let view = WKWebView(frame:.zero,configuration:config)
        #if os(iOS)
        view.isOpaque = false
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        #else
        view.setValue(false,forKey:"drawsBackground")
        view.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        RichMessageRuntime.live.add(view)
        #endif
        view.navigationDelegate = context.coordinator
        view.loadHTMLString(Self.document,baseURL:nil)
        return view
    }
    static let document = "<meta name='viewport' content='width=device-width, initial-scale=1'><meta http-equiv='Content-Security-Policy' content=\"default-src 'none'; style-src 'unsafe-inline'; img-src blob: data: kano-vault:; font-src data:; base-uri 'none'; form-action 'none'\"><style>"+style+css+"</style><div id='message'></div>"
    static let css = """
        *,*::before,*::after{box-sizing:border-box}
        :root{color-scheme:light dark;--edge-soft:rgba(50,51,53,0.18);--edge:rgba(50,51,53,0.28);--edge-strong:rgba(50,51,53,0.42);--surface-code:rgba(50,51,53,0.08);--surface-pre:rgba(50,51,53,0.05);--text-muted:rgba(36,34,30,0.72)}
        :root[data-theme='dark']{color-scheme:dark;--edge-soft:rgba(244,241,234,0.14);--edge:rgba(244,241,234,0.24);--edge-strong:rgba(244,241,234,0.38);--surface-code:rgba(255,255,255,0.10);--surface-pre:rgba(255,255,255,0.05);--text-muted:rgba(244,241,234,0.72)}
        :root[data-theme='light']{color-scheme:light}
        html,body{-webkit-text-size-adjust:100%;overflow-y:clip;margin:0;padding:0}
        body{font:400 14px/1.6 "SF Mono",ui-monospace,Menlo,monospace;color:CanvasText;overflow-wrap:anywhere;font-synthesis:weight style;-webkit-font-smoothing:antialiased}
        #message{display:flow-root}
        .md>*{margin:0}
        .md>*+*{margin-top:10px}
        .md>:first-child{margin-top:0}
        .md>:last-child{margin-bottom:0}
        strong,b{font-weight:700}
        em,i{font-style:italic}
        del,s{text-decoration:line-through;opacity:0.72}
        h1,h2,h3,h4,h5,h6{font-weight:700;line-height:1.3;margin-top:14px}
        h1{font-size:1.35em;line-height:1.25;padding-bottom:4px;border-bottom:1px solid color-mix(in srgb, var(--accent, var(--edge)) 30%, var(--edge))}
        h2{font-size:1.2em}
        h3{font-size:1.08em}
        h4{font-size:1em}
        h5{font-size:0.94em}
        h6{font-size:0.9em;color:var(--text-muted)}
        ul{margin:0;padding-left:1.9em;list-style-type:disc;list-style-position:outside}
        ul ul{list-style-type:circle}
        ul ul ul{list-style-type:square}
        ol{margin:0;padding-left:2.8em;list-style-type:decimal;list-style-position:outside}
        ol ol{list-style-type:lower-alpha}
        ol ol ol{list-style-type:lower-roman}
        li+li{margin-top:4px}
        li>p{margin:0}
        li>p+p{margin-top:6px}
        li>ul,li>ol{margin-top:4px;margin-bottom:2px}
        ul.contains-task-list{padding-left:0;list-style:none}
        li.task-list-item{list-style:none}
        li.task-list-item input[type='checkbox']{margin:0 7px 0 0;vertical-align:-1px;accent-color:currentColor}
        blockquote{margin:0;padding:4px 12px;border-left:3px solid color-mix(in srgb, var(--accent, var(--edge-strong)) 65%, transparent);background:var(--surface-pre);color:var(--text-muted)}
        blockquote>*{margin:0}
        blockquote>*+*{margin-top:6px}
        code{font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:0.92em;background:var(--surface-code);border:1px solid var(--edge-soft);padding:1px 5px}
        pre{margin:0;padding:10px 12px;background:var(--surface-pre);border:1px solid var(--edge);overflow-x:auto;line-height:1.55;font-size:13px}
        pre code{background:none;border:0;padding:0;font-size:inherit}
        .md-table{overflow-x:auto;max-width:100%}
        table{border-collapse:collapse;width:100%;font-size:13.5px;line-height:1.5;border:1px solid var(--edge)}
        th,td{padding:6px 10px;border:1px solid var(--edge-soft);vertical-align:top}
        :where(th,td){text-align:left}
        thead th{font-weight:700;background:var(--surface-pre);border-bottom:1px solid var(--edge-strong)}
        a{color:var(--accent);text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
        .md a.md-wikilink{display:inline-block;padding:0 5px;border:1px solid var(--edge-strong);background:var(--surface-code);color:CanvasText;text-decoration:none;font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:.92em}
        .md a.md-wikilink:hover{background:CanvasText;color:Canvas}
        img{max-width:100%;height:auto}
        hr{border:0;border-top:1px solid color-mix(in srgb, var(--accent, var(--edge-strong)) 26%, var(--edge-strong));margin:12px 0}
        """
    #if os(iOS)
    func makeUIView(context: Context) -> WKWebView { makeView(context) }
    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
        context.coordinator.render(view)
    }
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) { tearDown(view) }
    #else
    func makeNSView(context: Context) -> WKWebView { makeView(context) }
    func updateNSView(_ view:WKWebView,context:Context) {
        let targetAppearanceName: NSAppearance.Name = dark ? .darkAqua : .aqua
        if view.appearance?.name != targetAppearanceName {
            view.appearance = NSAppearance(named: targetAppearanceName)
        }
        context.coordinator.parent = self
        context.coordinator.render(view)
    }
    static func dismantleNSView(_ view:WKWebView,coordinator:Coordinator) {
        RichMessageRuntime.live.remove(view)
        tearDown(view)
    }
    #endif
    private static func tearDown(_ view: WKWebView) {
        view.navigationDelegate = nil
        view.stopLoading()
        view.configuration.userContentController.removeScriptMessageHandler(forName:"height")
        view.configuration.userContentController.removeScriptMessageHandler(forName:"mermaid")
        view.configuration.userContentController.removeScriptMessageHandler(forName:"copy")
    }
}

#if os(macOS)
// Keeps a conversation scroll view anchored to the live bottom sentinel view on
// open, send, streaming, and async RichMessage / image height growth, while
// immediately yielding control when the user scrolls upward.
//
// Important: SwiftUI's macOS LazyVStack frequently overestimates `documentView.frame.height`
// beyond the actual bottom item, so scrolling to `documentView.frame.maxY` pushes
// messages far too high up with blank void below. Anchoring to the actual mounted
// `"transcript-bottom"` sentinel view keeps the latest message flush above the composer.
final class TranscriptScrollController: ObservableObject {
    @Published private(set) var away = false
    private(set) var pinned = true

    private weak var scrollView: NSScrollView?
    private weak var observedDocument: NSView?
    private weak var bottomView: NSView?
    private var observers: [NSObjectProtocol] = []
    private var docObserver: NSObjectProtocol?
    private var bottomObserver: NSObjectProtocol?
    private var inLiveScroll = false
    private var handlingWheel = false
    private var programmaticScroll = false
    private var pendingBottomSync = false
    private var lastOriginY: CGFloat = 0
    private var savedReadingTopOffset: CGFloat?

    deinit {
        detachObservers()
    }

    var hasLiveBottomSentinel: Bool {
        guard let scroll = scrollView, let doc = scroll.documentView,
              let bv = bottomView, bv.window != nil, bv.isDescendant(of: doc) else {
            return false
        }
        return true
    }

    static func bottomOriginY(in scroll: NSScrollView) -> CGFloat {
        guard let doc = scroll.documentView else { return 0 }
        let clip = scroll.contentView
        let insets = scroll.contentInsets
        let rawY = clip.isFlipped
            ? doc.frame.maxY + insets.bottom - clip.bounds.height
            : doc.frame.minY - insets.bottom
        let proposed = NSRect(x: clip.bounds.origin.x, y: rawY, width: clip.bounds.width, height: clip.bounds.height)
        return clip.constrainBoundsRect(proposed).origin.y
    }

    static func distanceFromBottom(in scroll: NSScrollView) -> CGFloat {
        let clip = scroll.contentView
        let bottomY = bottomOriginY(in: scroll)
        return clip.isFlipped
            ? max(0, bottomY - clip.bounds.origin.y)
            : max(0, clip.bounds.origin.y - bottomY)
    }

    func bottomOriginY(in scroll: NSScrollView) -> CGFloat {
        guard let doc = scroll.documentView else { return 0 }
        let clip = scroll.contentView
        let insets = scroll.contentInsets
        let rawY: CGFloat
        if let bv = bottomView, bv.window != nil, bv.isDescendant(of: doc) {
            let rect = bv.convert(bv.bounds, to: doc)
            rawY = clip.isFlipped
                ? rect.maxY + insets.bottom - clip.bounds.height
                : rect.minY - insets.bottom
        } else {
            rawY = clip.isFlipped
                ? doc.frame.maxY + insets.bottom - clip.bounds.height
                : doc.frame.minY - insets.bottom
        }
        let proposed = NSRect(x: clip.bounds.origin.x, y: rawY, width: clip.bounds.width, height: clip.bounds.height)
        return clip.constrainBoundsRect(proposed).origin.y
    }

    func distanceFromBottom(in scroll: NSScrollView) -> CGFloat {
        let clip = scroll.contentView
        let bottomY = bottomOriginY(in: scroll)
        return clip.isFlipped
            ? max(0, bottomY - clip.bounds.origin.y)
            : max(0, clip.bounds.origin.y - bottomY)
    }

    func clampedOriginY(_ y: CGFloat, in scroll: NSScrollView) -> CGFloat {
        guard hasLiveBottomSentinel else { return y }
        let limit = bottomOriginY(in: scroll)
        return scroll.contentView.isFlipped ? min(y, limit) : max(y, limit)
    }

    private func topOffset(in scroll: NSScrollView) -> CGFloat {
        let clip = scroll.contentView
        guard let doc = scroll.documentView else { return clip.bounds.origin.y }
        return clip.isFlipped
            ? clip.bounds.origin.y
            : max(0, doc.frame.height - clip.bounds.height - clip.bounds.origin.y)
    }

    private func originY(forTopOffset offset: CGFloat, in scroll: NSScrollView) -> CGFloat {
        let clip = scroll.contentView
        guard let doc = scroll.documentView else { return offset }
        let rawY = clip.isFlipped
            ? offset
            : (doc.frame.height - clip.bounds.height - offset)
        let proposed = NSRect(x: clip.bounds.origin.x, y: rawY, width: clip.bounds.width, height: clip.bounds.height)
        return clip.constrainBoundsRect(proposed).origin.y
    }

    private func restoreReadingPosition(in scroll: NSScrollView) {
        guard !pinned, let saved = savedReadingTopOffset else { return }
        let clip = scroll.contentView
        let targetY = originY(forTopOffset: saved, in: scroll)
        if abs(clip.bounds.origin.y - targetY) > 1 {
            programmaticScroll = true
            clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: targetY))
            scroll.reflectScrolledClipView(clip)
            lastOriginY = clip.bounds.origin.y
            programmaticScroll = false
        }
        syncAwayState()
    }

    func resetForChat(pinned: Bool) {
        self.pinned = pinned
        savedReadingTopOffset = nil
        if pinned {
            setAway(false)
            scheduleScrollToBottom()
        } else {
            syncAwayState()
        }
    }

    func pinToBottom() {
        pinned = true
        savedReadingTopOffset = nil
        setAway(false)
        scrollToBottomNow()
        scheduleScrollToBottom()
    }

    func unpin() {
        pinned = false
        savedReadingTopOffset = nil
        syncAwayState()
    }

    func attach(anchor: TranscriptScrollAnchor.Anchor) {
        guard let scroll = anchor.enclosingScrollView else { return }
        if scrollView === scroll {
            if observedDocument !== scroll.documentView {
                attachDocumentObserver(for: scroll)
            }
            return
        }
        detachObservers()
        scrollView = scroll
        let clip = scroll.contentView
        clip.postsBoundsChangedNotifications = true
        clip.postsFrameChangedNotifications = true
        lastOriginY = clip.bounds.origin.y

        let nc = NotificationCenter.default
        observers = [
            nc.addObserver(forName: NSView.boundsDidChangeNotification, object: clip, queue: .main) { [weak self] _ in
                self?.handleClipBoundsChanged()
            },
            nc.addObserver(forName: NSView.frameDidChangeNotification, object: clip, queue: .main) { [weak self] _ in
                self?.handleContentOrViewportResize()
            },
            nc.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: scroll, queue: .main) { [weak self] _ in
                self?.inLiveScroll = true
            },
            nc.addObserver(forName: NSScrollView.didEndLiveScrollNotification, object: scroll, queue: .main) { [weak self] _ in
                self?.inLiveScroll = false
                self?.syncAwayState()
            },
        ]
        attachDocumentObserver(for: scroll)
        if pinned {
            scheduleScrollToBottom()
        }
    }

    func detach(anchor: TranscriptScrollAnchor.Anchor) {
        if let scroll = anchor.enclosingScrollView, scroll !== scrollView { return }
        detachObservers()
        scrollView = nil
        observedDocument = nil
    }

    func attachBottom(_ view: NSView) {
        if bottomView === view { return }
        if let bottomObserver {
            NotificationCenter.default.removeObserver(bottomObserver)
            self.bottomObserver = nil
        }
        bottomView = view
        view.postsFrameChangedNotifications = true
        bottomObserver = NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: view, queue: .main) { [weak self] _ in
            self?.handleContentOrViewportResize()
        }
        if pinned {
            scrollToBottomNow()
            scheduleScrollToBottom()
        } else {
            syncAwayState()
        }
    }

    func detachBottom(_ view: NSView) {
        guard bottomView === view else { return }
        if let bottomObserver {
            NotificationCenter.default.removeObserver(bottomObserver)
            self.bottomObserver = nil
        }
        bottomView = nil
        if !pinned {
            syncAwayState()
        }
    }

    func handleAnchorResize() {
        if let scroll = scrollView, observedDocument !== scroll.documentView {
            attachDocumentObserver(for: scroll)
        }
        if pinned {
            scheduleScrollToBottom()
        } else {
            syncAwayState()
        }
    }

    func handleContentGrowth() {
        if pinned {
            scheduleScrollToBottom()
        } else {
            syncAwayState()
        }
    }

    func willUserWheelScroll() {
        handlingWheel = true
    }

    func didUserWheelScroll(in scroll: NSScrollView, deltaY: CGFloat) {
        handlingWheel = false
        guard scroll === scrollView else { return }
        let clip = scroll.contentView
        lastOriginY = clip.bounds.origin.y
        let movedUp = clip.isFlipped ? deltaY < -0.5 : deltaY > 0.5
        let dist = distanceFromBottom(in: scroll)
        if movedUp && (dist > 4 || !hasLiveBottomSentinel) {
            pinned = false
            savedReadingTopOffset = topOffset(in: scroll)
        } else if !movedUp && hasLiveBottomSentinel && dist <= 20 {
            pinned = true
            savedReadingTopOffset = nil
        } else if !pinned {
            savedReadingTopOffset = topOffset(in: scroll)
        }
        syncAwayState()
    }

    func scrollToBottomNow() {
        guard pinned, let scroll = scrollView else { return }
        if observedDocument !== scroll.documentView {
            attachDocumentObserver(for: scroll)
        }
        let clip = scroll.contentView
        let targetY = bottomOriginY(in: scroll)
        if abs(clip.bounds.origin.y - targetY) > 0.5 {
            programmaticScroll = true
            clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: targetY))
            scroll.reflectScrolledClipView(clip)
            lastOriginY = clip.bounds.origin.y
            programmaticScroll = false
        }
        setAway(false)
    }

    func scheduleScrollToBottom() {
        guard pinned, !pendingBottomSync else { return }
        pendingBottomSync = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.pendingBottomSync = false
            self.scrollToBottomNow()
        }
    }

    private func attachDocumentObserver(for scroll: NSScrollView) {
        if let docObserver {
            NotificationCenter.default.removeObserver(docObserver)
            self.docObserver = nil
        }
        observedDocument = scroll.documentView
        guard let doc = observedDocument else { return }
        doc.postsFrameChangedNotifications = true
        docObserver = NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: doc, queue: .main) { [weak self] _ in
            self?.handleContentOrViewportResize()
        }
    }

    private func detachObservers() {
        let nc = NotificationCenter.default
        for o in observers { nc.removeObserver(o) }
        observers.removeAll()
        if let docObserver {
            nc.removeObserver(docObserver)
            self.docObserver = nil
        }
        if let bottomObserver {
            nc.removeObserver(bottomObserver)
            self.bottomObserver = nil
        }
    }

    func handleContentOrViewportResize() {
        if pinned {
            scrollToBottomNow()
            scheduleScrollToBottom()
        } else if let scroll = scrollView, savedReadingTopOffset != nil, hasLiveBottomSentinel, distanceFromBottom(in: scroll) <= 20 {
            restoreReadingPosition(in: scroll)
        } else {
            syncAwayState()
        }
    }

    private func handleClipBoundsChanged() {
        guard !programmaticScroll, !handlingWheel, let scroll = scrollView else { return }
        let clip = scroll.contentView
        let currentY = clip.bounds.origin.y
        let movedUp = clip.isFlipped ? (currentY < lastOriginY - 1) : (currentY > lastOriginY + 1)
        let movedDown = clip.isFlipped ? (currentY > lastOriginY + 1) : (currentY < lastOriginY - 1)
        lastOriginY = currentY
        let targetY = bottomOriginY(in: scroll)
        let dist = distanceFromBottom(in: scroll)

        let userDriven = isUserScrollInteraction(in: scroll)
        if !pinned {
            if userDriven {
                if movedDown && hasLiveBottomSentinel && dist <= 20 {
                    pinned = true
                    savedReadingTopOffset = nil
                    setAway(false)
                    if abs(currentY - targetY) > 1 {
                        scheduleScrollToBottom()
                    }
                } else {
                    savedReadingTopOffset = topOffset(in: scroll)
                    syncAwayState()
                }
            } else if movedDown && hasLiveBottomSentinel && dist <= 20 && savedReadingTopOffset != nil {
                // SwiftUI's .defaultScrollAnchor(.bottom) can yank the scroll view back to the
                // bottom when new messages arrive while the user is scrolled up reading.
                restoreReadingPosition(in: scroll)
            } else {
                syncAwayState()
            }
            return
        }

        if movedUp && userDriven {
            if dist > 4 || !hasLiveBottomSentinel {
                pinned = false
                savedReadingTopOffset = topOffset(in: scroll)
                syncAwayState()
            }
        } else if !userDriven && abs(currentY - targetY) > 1 {
            scheduleScrollToBottom()
        }
    }

    private func isUserScrollInteraction(in scroll: NSScrollView) -> Bool {
        if inLiveScroll { return true }
        guard let event = NSApp.currentEvent,
              event.window === scroll.window,
              ProcessInfo.processInfo.systemUptime - event.timestamp < 0.25 else {
            return false
        }
        switch event.type {
        case .scrollWheel:
            let pt = scroll.convert(event.locationInWindow, from: nil)
            return scroll.bounds.contains(pt)
        case .leftMouseDown:
            if let scroller = scroll.verticalScroller {
                let pt = scroller.convert(event.locationInWindow, from: nil)
                if scroller.bounds.contains(pt) { return true }
            }
            return false
        case .leftMouseDragged:
            if let scroller = scroll.verticalScroller {
                let pt = scroller.convert(event.locationInWindow, from: nil)
                if abs(pt.x - scroller.bounds.midX) <= 120 { return true }
            }
            return false
        case .keyDown:
            if let tv = scroll.window?.firstResponder as? NSTextView, tv.isEditable { return false }
            return [115, 116, 126].contains(event.keyCode)
        default:
            return false
        }
    }

    private func computeAway() -> Bool {
        guard !pinned, let scroll = scrollView else { return false }
        if !hasLiveBottomSentinel { return true }
        return distanceFromBottom(in: scroll) > 80
    }

    private func syncAwayState() {
        setAway(computeAway())
    }

    private func setAway(_ next: Bool) {
        guard away != next else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            let resolved = self.computeAway()
            if self.away != resolved { self.away = resolved }
        }
    }
}

// Tracks the live bottom sentinel view (`"transcript-bottom"`) inside the transcript
// LazyVStack so the scroll controller always pins to the real last message rather
// than LazyVStack's overestimated document frame.
struct TranscriptBottomAnchor: NSViewRepresentable {
    var controller: TranscriptScrollController? = nil

    final class Sentinel: NSView {
        weak var controller: TranscriptScrollController?
        override func viewDidMoveToSuperview() {
            super.viewDidMoveToSuperview()
            if window != nil { controller?.attachBottom(self) }
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                controller?.attachBottom(self)
            } else {
                controller?.detachBottom(self)
            }
        }
        override func setFrameOrigin(_ newOrigin: NSPoint) {
            let changed = abs(newOrigin.y - frame.origin.y) > 0.5
            super.setFrameOrigin(newOrigin)
            if changed { controller?.handleContentOrViewportResize() }
        }
        override func setFrameSize(_ newSize: NSSize) {
            let changed = abs(newSize.height - frame.size.height) > 0.5
            super.setFrameSize(newSize)
            if changed { controller?.handleContentOrViewportResize() }
        }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    func makeNSView(context: Context) -> Sentinel {
        let view = Sentinel()
        view.controller = controller
        return view
    }
    func updateNSView(_ view: Sentinel, context: Context) {
        view.controller = controller
        if view.window != nil { controller?.attachBottom(view) }
    }
}

// Mark the conversation's actual scroll view. Embedded WebKit and selectable
// text can own additional scroll views between the hit view and this one.
struct TranscriptScrollAnchor:NSViewRepresentable {
    var controller: TranscriptScrollController? = nil

    static func notifyContentHeightChanged(from view: NSView) {
        guard Anchor.anchors.count > 0,
              let scroll = Anchor.target(for: view),
              let anchor = Anchor.anchors.allObjects.first(where: { ($0.cachedScrollView ?? $0.enclosingScrollView) === scroll }) else {
            return
        }
        anchor.controller?.handleContentGrowth()
    }

    final class Anchor:NSView {
        weak var controller: TranscriptScrollController?
        weak var cachedScrollView: NSScrollView?
        static let anchors = NSHashTable<Anchor>.weakObjects()
        static let monitor = NSEvent.addLocalMonitorForEvents(matching:.scrollWheel) { event in
            guard anchors.count > 0,
                  abs(event.scrollingDeltaY) > abs(event.scrollingDeltaX),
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
            let anchor = anchors.allObjects.first(where: { ($0.cachedScrollView ?? $0.enclosingScrollView) === scroll })
            var targetOrigin = clip.constrainBoundsRect(proposed).origin
            if let controller = anchor?.controller {
                targetOrigin.y = controller.clampedOriginY(targetOrigin.y, in: scroll)
            }
            anchor?.controller?.willUserWheelScroll()
            clip.scroll(to:targetOrigin)
            scroll.reflectScrolledClipView(clip)
            anchor?.controller?.didUserWheelScroll(in: scroll, deltaY: dy)
        }
        static func target(for hit:NSView)->NSScrollView? {
            let all = anchors.allObjects
            guard !all.isEmpty else { return nil }
            let owners = all.compactMap { $0.cachedScrollView ?? $0.enclosingScrollView }
            guard !owners.isEmpty else { return nil }
            var next:NSView? = hit
            while let view = next {
                if let owner = owners.first(where:{ $0 === view }) { return owner }
                next = view.superview
            }
            return nil
        }
        override func viewDidMoveToSuperview() {
            super.viewDidMoveToSuperview()
            cachedScrollView = enclosingScrollView
            if superview != nil { controller?.attach(anchor: self) }
        }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            cachedScrollView = enclosingScrollView
            if window != nil {
                Self.anchors.add(self)
                _ = Self.monitor
                controller?.attach(anchor: self)
            } else {
                Self.anchors.remove(self)
                controller?.detach(anchor: self)
            }
        }
        override func setFrameSize(_ newSize: NSSize) {
            let changed = abs(newSize.height - frame.size.height) > 0.5 || abs(newSize.width - frame.size.width) > 0.5
            super.setFrameSize(newSize)
            if changed { controller?.handleAnchorResize() }
        }
        override func hitTest(_ point:NSPoint)->NSView? { nil }
    }
    func makeNSView(context:Context)->Anchor {
        let view = Anchor()
        view.controller = controller
        return view
    }
    func updateNSView(_ view:Anchor,context:Context) {
        view.controller = controller
        if view.window != nil { controller?.attach(anchor: view) }
    }
}
#else
struct TranscriptScrollAnchor: View {
    var body: some View { EmptyView() }
}
#endif
