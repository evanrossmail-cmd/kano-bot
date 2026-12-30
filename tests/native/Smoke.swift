import Foundation
import SwiftUI
import WebKit

@main struct Smoke {
    @MainActor static func views<T:NSView>(_ type:T.Type,in view:NSView) -> [T] {
        (view as? T).map { [$0] } ?? view.subviews.flatMap { views(type,in:$0) }
    }
    @MainActor static func find(label:String,in element:NSObject,depth:Int = 0) -> NSObject? {
        for name in ["accessibilityLabel","accessibilityTitle","accessibilityValue"] {
            let selector = NSSelectorFromString(name)
            if element.responds(to:selector), element.perform(selector)?.takeUnretainedValue() as? String == label { return element }
        }
        let children = NSSelectorFromString("accessibilityChildren")
        guard depth < 30, element.responds(to:children), let nodes = element.perform(children)?.takeUnretainedValue() as? [NSObject] else { return nil }
        for child in nodes { if let match = find(label:label,in:child,depth:depth+1) { return match } }
        return nil
    }
    @MainActor static func press(_ name:String,in window:NSWindow) async throws {
        print("Opening " + name)
        for _ in 0..<25 {
            if let button = find(label:name,in:window) {
                let selector = NSSelectorFromString("accessibilityPerformPress")
                if button.responds(to:selector) {
                    let press = unsafeBitCast(button.method(for:selector),to:(@convention(c)(AnyObject,Selector)->Bool).self)
                    if press(button,selector) { try await Task.sleep(for:.milliseconds(ProcessInfo.processInfo.environment["KANO_NATIVE_FRAMES"] == nil ? 250 : 580)); return }
                }
            }
            try await Task.sleep(for:.milliseconds(100))
        }
        fatalError("Could not activate " + name)
    }
    @MainActor static func capture(_ view:NSView,name:String) throws {
        guard let directory = ProcessInfo.processInfo.environment["KANO_NATIVE_SCREENSHOTS"],
              let bitmap = view.bitmapImageRepForCachingDisplay(in:view.bounds) else { return }
        view.layoutSubtreeIfNeeded(); view.cacheDisplay(in:view.bounds,to:bitmap)
        let url = URL(fileURLWithPath:directory).appendingPathComponent(name + ".png")
        try bitmap.representation(using:.png,properties:[:])!.write(to:url)
    }
    @MainActor static func main() async throws {
        let marks = ServiceMarks.shared
        precondition(marks.lookup("OpenAI-API", kind:.provider)?.name == "openai")
        precondition(marks.lookup("Google", kind:.provider)?.name == "gemini")
        precondition(marks.lookup("Google", kind:.service)?.name == "google")
        precondition(marks.lookup("OPENAI_API_KEY", kind:.key)?.template == true)
        precondition(marks.lookup(".www.github.com", kind:.site)?.name == "github")
        precondition(marks.lookup("github.com.example.org", kind:.site) == nil)
        precondition(marks.lookup("Google Calendar", kind:.service)?.name == "googlecalendar")
        precondition(marks.toolTarget(name: "gmail_send_email") == .service("gmail"))
        precondition(marks.toolTarget(name: "mcp_linear_create_issue") == .service("linear"))
        precondition(marks.toolTarget(name: "terminal") == .symbol("terminal"))
        for (name, symbol) in [("list_tasks", "checklist"), ("mac_reminders_list", "calendar"), ("list_routines", "calendar.badge.clock"), ("run_code", "chevron.left.forwardslash.chevron.right"),
                               ("computer_screenshot", "desktopcomputer"), ("computer_shell", "terminal"), ("list_agents", "person.2"), ("apps_run", "powerplug"), ("process", "terminal")] {
            precondition(marks.toolTarget(name: name) == .symbol(symbol), name)
        }
        precondition(marks.toolTarget(name: "x_position", fallback: "exclamationmark.shield") == .symbol("exclamationmark.shield"))
        precondition(marks.watcherSiteHost(kind: "web", target: "https://github.com/owner/repo") == "github.com")
        precondition(marks.watcherSiteHost(kind: "web", target: "https://intranet.example") == nil)
        precondition(marks.eventTriggerService(triggerType: "composio_event", webhookProvider: nil, filter: ["source": "gmail_new_email"]) == "gmail")
        precondition(ServiceMarks.fileSymbol(name: "budget.xlsx") == "tablecells")
        precondition(ServiceMarks.fileSymbol(name: "main.swift") == "chevron.left.forwardslash.chevron.right")
        precondition(Bundle.main.url(forResource:"github", withExtension:"png", subdirectory:"Brands") != nil)
        print("PASS shared provider, connector and saved-site logos are bundled and matched locally")
        // The model name shows on a sender's first reply and when it changes, not under every message.
        func reply(_ seq:Int,_ used:String?,from:String? = nil,interim:Bool = false) throws -> Line {
            var body:[String:Any] = ["text":"Hi","role":used == nil ? "user" : "assistant"]
            if let used { body["model"] = ["provider":"p","model":used] }
            if let from { body["from"] = ["kind":"agent","id":from] }
            if interim { body["interim"] = true }
            return try JSONDecoder().decode(Line.self,from:JSONSerialization.data(withJSONObject:["createdAt":seq,"updatedSeq":seq,"seq":seq,"kind":"message","body":body]))
        }
        var labelled = TranscriptEntry.entries([try reply(1,nil),try reply(2,"a"),try reply(3,nil),try reply(4,"a"),try reply(5,"b",interim:true),try reply(6,"b"),try reply(7,"a",from:"x"),try reply(8,"b"),try reply(9,"a")])
        precondition(labelled.map(\.showModel) == [false,true,false,false,false,true,true,false,true])
        let switched = try reply(9,"b")
        precondition(TranscriptEntry.updateTail(switched,in:&labelled) && labelled.last?.showModel == false)
        let model = Model(base:URL(string:"http://127.0.0.1:18864/api/")!)
        let _: Receipt = try await model.request("auth/login",["passphrase":"correct horse battery staple"])
        let _:Receipt = try await model.request("ui",["theme":"light"],method:"PUT")
        await model.connect()
        guard let workspace = model.workspace, let owner = workspace.agents.first else { fatalError("Native session could not load workspace") }
        let chat:Chat = try await model.request("agents/" + owner.id + "/chats",["title":"Native smoke"])
        let _:Receipt = try await model.request("chats/" + chat.id + "/pin",["action":"pin"])
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".txt")
        try Data("Kanto native attachment test".utf8).write(to:file)
        defer { try? FileManager.default.removeItem(at:file) }
        let files:[FileAttachment] = try await model.upload("chats/" + chat.id + "/attachments",file:file,limit:20*1024*1024)
        let _:Receipt = try await model.request("chats/" + chat.id + "/messages",["text":"Hello from native","attachmentIds":files.map(\.id)])
        var replied = false
        for _ in 0..<90 {
            let transcript:ChatSnapshot = try await model.request("chats/" + chat.id)
            if transcript.rows.contains(where:{ $0.body.role == "assistant" && !($0.body.text ?? "").isEmpty }) {
                precondition(transcript.rows.contains { $0.body.attachments?.first?.id == files.first?.id })
                replied = true; break
            }
            try await Task.sleep(for:.seconds(1))
        }
        precondition(replied,"Hermes did not reply")
        await model.connect()
        precondition(model.workspace?.chats[owner.id]?.first(where:{$0.id == chat.id})?.pinPosition != nil)
        let _:AppDirectory = try await model.request("apps")
        let _:NativeComputer.Snapshot = try await model.request("computer")
        let _:RoutinesSnapshot = try await model.request("routines")
        let _:News = try await model.request("news")
        let _:Item = try await model.request("goals",["title":"Prepare a briefing","agentId":owner.id])
        let screen = DesktopScreen()
        let viewer = Task { await screen.connect(owner,Model(base:URL(string:"http://127.0.0.1:18866/api/")!)) }
        for _ in 0..<100 where screen.image == nil { try await Task.sleep(for:.milliseconds(50)) }
        guard let desktop = screen.image, desktop.size == NSSize(width:2,height:1),
              let tiff = desktop.tiffRepresentation, let bitmap = NSBitmapImageRep(data:tiff) else { fatalError("Missing test desktop frame: " + screen.status) }
        precondition(bitmap.colorAt(x:0,y:0)!.redComponent > 0.9 && bitmap.colorAt(x:1,y:0)!.greenComponent > 0.9)
        try await screen.pointer(0,0,buttons:1) // read-only: the server must receive nothing.
        screen.controlling = true
        try await screen.pointer(0.75,0.5,buttons:1); try await screen.pointer(0.75,0.5,buttons:0)
        try await screen.key(0xff51,down:true); try await screen.key(0xff51,down:false)
        screen.disconnect(); await viewer.value
        print("PASS native VNC frame decoding, colour channels, read-only mode and owner input")
        ProcessInfo.processInfo.disableAutomaticTermination("Native integration checks")
        let windows = NSApplication.shared
        windows.setActivationPolicy(.accessory)
        windows.finishLaunching()
        let setAX = NSSelectorFromString("accessibilitySetValue:forAttribute:")
        if windows.responds(to:setAX) { _ = windows.perform(setAX,with:NSNumber(value:true),with:"AXEnhancedUserInterface"); _ = windows.perform(setAX,with:NSNumber(value:true),with:"AXManualAccessibility") }
        let window = NSWindow(contentRect:NSRect(x:0,y:0,width:1120,height:760),styleMask:[.titled,.closable,.resizable],backing:.buffered,defer:false)
        window.appearance = NSAppearance(named:.aqua)
        window.isReleasedWhenClosed = false
        let primary = workspace.chats[owner.id]!.first { $0.kind == "main" }!
        let note:Value = try await model.request("documents",["agentId":owner.id,"kind":"note","title":"Hand-off notes","content":"First version"])
        let docID = note.string("id")
        let _:Receipt = try await model.request("documents/" + docID,["title":"Hand-off notes","content":"Second version","baseVersion":1],method:"PUT")
        let savedTabs:[[String:String]] = [["id":"main","kind":"main"],["id":"doc:" + docID,"kind":"doc","docId":docID,"title":"Hand-off notes"]]
        let _:Receipt = try await model.request("ui",["workspaces":[owner.id:["tabs":savedTabs,"active":"doc:" + docID,"open":true]]],method:"PUT")
        await model.connect()
        let hostRoot = Root(model:model,selection:"agent:" + primary.id)
        let rootHost = NSHostingView(rootView:hostRoot)
        window.contentView = rootHost; window.orderBack(nil)
        try await Task.sleep(for:.seconds(1))
        let recorder = Task { @MainActor in
            guard ProcessInfo.processInfo.environment["KANO_NATIVE_FRAMES"] != nil else { return }
            for index in 0..<180 { if Task.isCancelled { break }; try? capture(rootHost,name:"frames/" + String(format:"%03d",index)); try? await Task.sleep(for:.milliseconds(125)) }
        }
        try await press("Edit",in:window)
        try await press("Cancel",in:window)
        try await press("Version history",in:window)
        try await press("Version 1",in:window)
        try await press("Restore this version",in:window)
        let restored:Value = try await model.request("documents/" + docID)
        precondition(restored.string("content") == "First version" && restored["version"].display == "3")
        print("PASS native saved website workspace, document history and version restoration")
        precondition(find(label:"Workspace width",in:window) == nil,"Medium windows use a drawer")
        window.setContentSize(NSSize(width:1450,height:760)); try await Task.sleep(for:.milliseconds(400))
        func workspaceDivider() -> NSView? {
            func visit(_ view:NSView) -> NSView? {
                if view.accessibilityLabel() == "Workspace width" { return view }
                return view.subviews.lazy.compactMap(visit).first
            }
            return visit(rootHost)
        }
        precondition(workspaceDivider()?.accessibilityValue() as? String == "700 points","An open document gets the wider reading layout")
        try await press("Main workspace tab",in:window)
        guard let handle = workspaceDivider() else { fatalError("Missing adjustable workspace divider") }
        let increase = NSSelectorFromString("accessibilityPerformIncrement")
        precondition(handle.responds(to:increase)); _ = handle.perform(increase)
        try await Task.sleep(for:.milliseconds(450))
        let resized:Workspace = try await model.request("bootstrap")
        precondition(resized.ui["panelWidth"].display == "424", "Keyboard/VoiceOver workspace width must persist")
        window.setContentSize(NSSize(width:1120,height:760)); try await Task.sleep(for:.milliseconds(300))
        print("PASS native drawer, wide workspace, accessible resize and persisted width")
        try await press("Main workspace tab",in:window)
        try capture(rootHost,name:"Workspace")
        try await press(chat.title,in:window)
        precondition(model.activeWorkspaceChat == chat.id,"Specialist navigation opened a different chat")
        try await press("Close workspace",in:window)
        precondition(model.activeWorkspaceChat == nil)
        print("PASS native agent workspace, exact specialist conversation and close")
        for room in ["Feed","Goals","Routines","Experiments"] {
            try await press(room,in:window)
            // Only the Feed still has a room heading; the others lead straight with their content.
            if let title = ["Feed":"Your briefing"][room] { precondition(find(label:title,in:window) != nil,"Missing room heading " + title) }
        }
        recorder.cancel(); await recorder.value
        print("PASS native sidebar navigation through accessibility controls")
        // Instructions & memory beside the chat, and a pinned app with its native window.kano bridge.
        let contextHost = NSHostingView(rootView:AgentContextView(agent:owner).environmentObject(model))
        window.contentView = contextHost
        var instructionsShown = false
        for _ in 0..<80 {
            if views(NSTextView.self,in:contextHost).contains(where:{ $0.string.contains("You are " + owner.name) }) { instructionsShown = true; break }
            try await Task.sleep(for:.milliseconds(100))
        }
        precondition(instructionsShown,"The Context tab shows the agent's instructions in an editor")
        try await press("Show files",in:window)
        if let view = window.contentView { try capture(view,name:"Context") }
        let directive = "[[tool:show_artifact {\"title\":\"Native app\",\"kind\":\"html\",\"content\":\"<p id=p>ready</p>\"}]]"
        let _:Receipt = try await model.request("chats/" + chat.id + "/messages",["text":directive])
        var artifactSeq:Int?
        for _ in 0..<90 {
            let transcript:ChatSnapshot = try await model.request("chats/" + chat.id)
            if let row = transcript.rows.last(where:{ $0.body.card == "artifact" && $0.body.title == "Native app" }) { artifactSeq = row.seq; break }
            try await Task.sleep(for:.seconds(1))
        }
        guard let artifactSeq else { fatalError("The scripted model did not show the artifact") }
        let pinnedApp:Value = try await model.request("chats/" + chat.id + "/rows/" + String(artifactSeq) + "/pin",[:])
        let appHost = NSHostingView(rootView:PinnedAppView(appId:pinnedApp.identifier).environmentObject(model))
        window.contentView = appHost
        var appView:WKWebView?
        for _ in 0..<100 {
            if let view = views(WKWebView.self,in:appHost).first, (try? await view.evaluateJavaScript("document.getElementById('p') ? document.getElementById('p').textContent : ''")) as? String == "ready" { appView = view; break }
            try await Task.sleep(for:.milliseconds(100))
        }
        guard let appView else { fatalError("The pinned app did not load") }
        let stored = try await appView.callAsyncJavaScript("await kano.state.set('n', 5); return await kano.state.get('n')",arguments:[:],in:nil,contentWorld:.page)
        precondition((stored as? NSNumber)?.intValue == 5,"window.kano keeps state")
        let saved:Value = try await model.request("pinned-apps/" + pinnedApp.identifier + "/state?key=n")
        precondition(saved["value"].display == "5","The app's state is kept on the server")
        let network = try await appView.callAsyncJavaScript("try { await fetch('https://example.com'); return 'fetched' } catch (e) { return 'blocked' }",arguments:[:],in:nil,contentWorld:.page)
        precondition(network as? String == "blocked","A pinned app has no network")
        let asked = try await appView.callAsyncJavaScript("try { await kano.ask('hi'); return 'asked' } catch (e) { return String(e.message || e) }",arguments:[:],in:nil,contentWorld:.page)
        precondition((asked as? String)?.contains("not allowed") == true,"An app can message its agent only once the owner allows it")
        if let view = window.contentView { try capture(view,name:"Pinned-app") }
        print("PASS native Context tab, pinned app, window.kano state, no network, ask gate"); fflush(stdout)
        let markdown = MessageText.formatted("## Heading\n\n1. **First**\n2. Second\n\nA [link](https://example.com)")
        precondition(markdown.string.contains("1. First") && markdown.string.contains("2. Second") && markdown.string.contains("Heading\n"))
        let layout = NSLayoutManager(), storage = NSTextStorage(string:"A long reply with words that wrap, then a line break.\nEnd",attributes:[.font:NSFont.systemFont(ofSize:15)])
        let container = NSTextContainer(); storage.addLayoutManager(layout); layout.addTextContainer(container)
        let writing = MessageText.MessageView(frame:.zero,textContainer:container)
        let narrow = writing.measured(width:120), wide = writing.measured(width:400)
        precondition(narrow.end!.x < 60 && wide.end!.x < 60 && narrow.end!.y > wide.end!.y)
        print("PASS native Markdown and streaming endpoint after wrapping and resize")
        let draftHost = NSHostingView(rootView:ChatView(chat:chat,compact:true,open:{ _ in }).environmentObject(model))
        window.contentView = draftHost
        // The window still has the size the last page left it at, which can be too narrow to type in.
        window.setContentSize(NSSize(width:640,height:760))
        try await Task.sleep(for:.milliseconds(350))
        guard let editor = views(NSTextView.self,in:draftHost).first(where:{ $0.isEditable }),
              let editorScroll = editor.enclosingScrollView else { fatalError("Missing draft editor") }
        window.makeFirstResponder(editor)
        BlockCaret.shared.start()
        BlockCaret.shared.refresh(restartBlink:true)
        guard let empty = BlockCaret.shared.placement else { fatalError("The message box has no block cursor") }
        precondition(empty.field === editor && empty.frame.width >= 7 && empty.frame.height >= 12 && editor.insertionPointColor == .clear,"The block must replace the thin system cursor")
        editor.insertText("hello",replacementRange:editor.selectedRange())
        try await Task.sleep(for:.milliseconds(80))
        guard let typed = BlockCaret.shared.placement else { fatalError("The block cursor vanished while typing") }
        precondition(typed.frame.minX > empty.frame.minX + 25,"The block must follow the text")
        try capture(draftHost,name:"Cursor")
        editor.selectAll(nil)
        try await Task.sleep(for:.milliseconds(80))
        precondition(BlockCaret.shared.placement == nil,"Selected text shows its highlight, not a cursor")
        editor.deleteBackward(nil)
        try await Task.sleep(for:.milliseconds(120))
        print("PASS block cursor replaces the system bar, follows typing and yields to a selection")
        func editorFrame() -> CGRect { editorScroll.convert(editorScroll.bounds,to:nil) }
        let single = editorFrame()
        let word = "abcdefghijklmnop "
        for _ in 0..<50 {
            editor.insertText(word,replacementRange:editor.selectedRange())
            try await Task.sleep(for:.milliseconds(18))
            if editorFrame().height > single.height + 8 { break }
        }
        let wrapped = editorFrame()
        precondition(wrapped.height > single.height + 8 && abs(wrapped.minY - single.minY) <= 1 && editor.visibleRect.minY <= 1,"Live wrap must lift the top edge, keep the bottom anchored and keep line one visible")
        editor.insertText(String(repeating:word,count:180),replacementRange:editor.selectedRange())
        try await Task.sleep(for:.milliseconds(180))
        precondition(editorFrame().height < single.height + 130)
        editor.selectAll(nil); editor.deleteBackward(nil)
        try await Task.sleep(for:.milliseconds(180))
        precondition(abs(editorFrame().height - single.height) <= 1)
        print("PASS focused composer expands upwards on soft wrap, caps and shrinks after deletion")
        // Measured from real frames: still at rest, moving while working, still again once finished.
        let portraitHost = NSHostingView(rootView:CharacterPortrait(agent:owner,size:72).padding(40).environmentObject(model).environment(\.scenePhase,.active))
        window.contentView = portraitHost
        func frame() -> (picture:Data, left:Int, top:Int) {
            portraitHost.layoutSubtreeIfNeeded()
            let bitmap = portraitHost.bitmapImageRepForCachingDisplay(in:portraitHost.bounds)!
            portraitHost.cacheDisplay(in:portraitHost.bounds,to:bitmap)
            var left = Int.max, top = Int.max
            for y in 0..<bitmap.pixelsHigh { for x in 0..<bitmap.pixelsWide {
                if let c = bitmap.colorAt(x:x,y:y), c.alphaComponent > 0.9, c.saturationComponent > 0.04 || c.brightnessComponent < 0.8 { left = min(left,x); top = min(top,y) }
            } }
            return (bitmap.tiffRepresentation!,left,top)
        }
        func watch(_ count:Int) async throws -> (pictures:Set<Data>, lefts:Set<Int>, tops:Set<Int>) {
            var pictures = Set<Data>(), lefts = Set<Int>(), tops = Set<Int>()
            for _ in 0..<count {
                let now = frame(); pictures.insert(now.picture); lefts.insert(now.left); tops.insert(now.top)
                try await Task.sleep(for:.milliseconds(130))
            }
            return (pictures,lefts,tops)
        }
        func activity(_ state:String) throws -> Activity {
            try JSONDecoder().decode(Activity.self,from:JSONSerialization.data(withJSONObject:["chatId":"movement-test","agentId":owner.id,"state":state,"activity":["kind":"writing","text":"Writing"]]))
        }
        window.setContentSize(NSSize(width:160,height:160))
        // Let the resize finish first, or the whole picture shifts and looks like movement.
        try await Task.sleep(for:.milliseconds(700))
        let measuredBounds = portraitHost.bounds
        precondition(model.mood(owner) == "idle","Movement must be measured from an idle agent, not " + model.mood(owner))
        let resting = try await watch(45)
        precondition(resting.pictures.count == 1,"An idle avatar must be completely still, but \(resting.pictures.count) different frames were drawn")
        try capture(portraitHost,name:"Portrait-" + owner.avatarShape)
        model.updateActivity(try activity("running"))
        let working = try await watch(45)
        precondition(working.tops.max()! - working.tops.min()! >= 2,"A working avatar must bob: \(working.tops)")
        precondition(working.lefts.max()! - working.lefts.min()! >= 4,"A working avatar must lean: \(working.lefts)")
        model.updateActivity(try activity("completed"))
        precondition(model.mood(owner) == "success","The finished state must be covered too")
        try await Task.sleep(for:.milliseconds(700))
        let finished = try await watch(20)
        precondition(finished.lefts == resting.lefts && finished.tops == resting.tops,"A finished avatar must return to rest without moving: \(finished.lefts) \(finished.tops)")
        try await Task.sleep(for:.milliseconds(2000))
        let settledAgain = try await watch(10)
        precondition(settledAgain.pictures == resting.pictures,"The avatar must settle exactly where it started")
        model.live.removeAll { $0.chatId == "movement-test" }
        precondition(portraitHost.bounds == measuredBounds,"The window must not resize while movement is measured")
        print("PASS \(owner.avatarShape) is still at rest, bobs \(working.tops.max()! - working.tops.min()!)px and leans \(working.lefts.max()! - working.lefts.min()!)px while working, then settles")
        window.setContentSize(NSSize(width:1120,height:760))
        let scrollHost = NSHostingView(rootView:ScrollView {
            VStack {
                MessageText(source:"Selectable reply",tracksEnd:false,endpoint:.constant(nil))
                RichMessage(source:"**Rich reply**",accent:.labelColor)
                Color.clear.frame(height:1600)
            }.background(TranscriptScrollAnchor())
        })
        window.contentView = scrollHost
        try await Task.sleep(for:.milliseconds(400))
        let anchor = views(TranscriptScrollAnchor.Anchor.self,in:scrollHost).first!
        guard let outer = anchor.enclosingScrollView else { fatalError("Transcript anchor missing scroll owner") }
        for bubble:NSView in [views(MessageText.MessageView.self,in:scrollHost).first!,views(WKWebView.self,in:scrollHost).first!] {
            outer.contentView.scroll(to:.zero)
            outer.reflectScrolledClipView(outer.contentView)
            try await Task.sleep(for:.milliseconds(150))
            let point = bubble.convert(NSPoint(x:5,y:5),to:scrollHost.superview)
            guard let hit = scrollHost.hitTest(point), let target = TranscriptScrollAnchor.Anchor.target(for:hit), target === outer else { fatalError("Bubble wheel missed transcript at " + String(describing:point) + " in " + String(describing:bubble) + ", hit " + String(describing:scrollHost.hitTest(point))) }
            let old = outer.contentView.bounds.origin.y
            let cg = CGEvent(scrollWheelEvent2Source:nil,units:.pixel,wheelCount:1,wheel1:-80,wheel2:0,wheel3:0)!
            TranscriptScrollAnchor.Anchor.scrollTranscript(target,event:NSEvent(cgEvent:cg)!)
            try await Task.sleep(for:.milliseconds(200))
            precondition(outer.contentView.bounds.origin.y > old,"Vertical wheel should move conversation")
        }
        final class PinProbeState: ObservableObject {
            @Published var loaded = false
            @Published var rows: [(Int, String, Bool)] = []
            @Published var scrollNonce = 0
            @Published var jumpTopNonce = 0
        }
        struct PinRowMarker: NSViewRepresentable {
            let seq: Int
            final class Box: NSView { var seq = 0 }
            func makeNSView(context: Context) -> Box { let b = Box(); b.seq = seq; return b }
            func updateNSView(_ v: Box, context: Context) { v.seq = seq }
        }
        struct PinProbeView: View {
            @ObservedObject var state: PinProbeState
            @ObservedObject var controller: TranscriptScrollController
            var body: some View {
                ScrollViewReader { reader in
                    let jump: () -> Void = {
                        if !controller.hasLiveBottomSentinel {
                            reader.scrollTo("transcript-bottom", anchor: .bottom)
                        }
                        controller.scrollToBottomNow()
                        controller.scheduleScrollToBottom()
                        DispatchQueue.main.async {
                            guard controller.pinned else { return }
                            if !controller.hasLiveBottomSentinel {
                                reader.scrollTo("transcript-bottom", anchor: .bottom)
                            }
                            controller.scrollToBottomNow()
                        }
                    }
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 12) {
                            if !state.loaded { ProgressView("Loading…") }
                            ForEach(state.rows, id: \.0) { seq, text, isRich in
                                VStack(alignment: .leading, spacing: 6) {
                                    if isRich {
                                        RichMessage(source: text, accent: .labelColor)
                                    } else {
                                        Text(text).font(.system(size: 14))
                                    }
                                }
                                .padding(12)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .overlay(PinRowMarker(seq: seq))
                                .id(seq)
                            }
                            Color.clear.frame(height: 12)
                                .background(TranscriptBottomAnchor(controller: controller))
                                .id("transcript-bottom")
                        }.frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 16).padding(.top, 12).background(TranscriptScrollAnchor(controller: controller))
                    }.defaultScrollAnchor(.bottom)
                        .onChange(of: state.rows.count) { _, _ in if state.loaded, controller.pinned { jump() } }
                        .onChange(of: state.scrollNonce) { _, _ in controller.pinToBottom(); jump() }
                        .onChange(of: state.jumpTopNonce) { _, _ in
                            controller.unpin()
                            if let first = state.rows.first?.0 {
                                reader.scrollTo(first, anchor: .top)
                            }
                        }
                }
            }
        }
        func assertPinnedFlushAtBottom(_ label: String, host: NSView, scroll: NSScrollView, controller: TranscriptScrollController, expectedSeq: Int) {
            let clip = scroll.contentView
            let clipWin = clip.convert(clip.bounds, to: nil)
            let sentinels = views(TranscriptBottomAnchor.Sentinel.self, in: host)
            guard let sentinel = sentinels.first(where: { $0.window != nil }) else {
                fatalError("\(label): bottom sentinel not mounted")
            }
            let botWin = sentinel.convert(sentinel.bounds, to: nil)
            let rowBoxes = views(PinRowMarker.Box.self, in: host)
            guard let lastBox = rowBoxes.first(where: { $0.seq == expectedSeq }) else {
                fatalError("\(label): last message seq=\(expectedSeq) not mounted (mounted=\(rowBoxes.map(\.seq)))")
            }
            let lastWin = lastBox.convert(lastBox.bounds, to: nil)
            let botDrift = abs(botWin.minY - clipWin.minY)
            // Spacer is 12pt tall + 12pt LazyVStack spacing = 24pt above viewport bottom.
            let msgDrift = abs(lastWin.minY - (clipWin.minY + 24))
            precondition(
                controller.pinned && !controller.away && botDrift <= 3 && msgDrift <= 3,
                "\(label): expected flush at bottom (botDrift=\(botDrift), msgDrift=\(msgDrift), clipWinY=[\(clipWin.minY)..\(clipWin.maxY)], botWinY=[\(botWin.minY)..\(botWin.maxY)], lastWinY=[\(lastWin.minY)..\(lastWin.maxY)], pinned=\(controller.pinned), away=\(controller.away))"
            )
        }
        let pinState = PinProbeState()
        let pinController = TranscriptScrollController()
        let pinHost = NSHostingView(rootView: PinProbeView(state: pinState, controller: pinController))
        window.contentView = pinHost
        try await Task.sleep(for: .milliseconds(250))
        // Simulate cold async snapshot load of 80 mixed plain & RichMessage rows after ProgressView laid out
        var coldRows: [(Int, String, Bool)] = []
        for i in 1...80 {
            if i % 2 == 1 {
                coldRows.append((i, "Smoke user question #\(i) with enough text to wrap across multiple lines in the conversation view.", false))
            } else {
                coldRows.append((i, "### Smoke Answer #\(i)\n\n1. First point with **bold** and `code_\(i)`.\n2. Second point with details.\n\n```swift\nlet v\(i) = \(i) * 2\nprint(v\(i))\n```\n\n- Alpha\n- Beta\n- Gamma", true))
            }
        }
        pinState.rows = coldRows
        pinState.loaded = true
        try await Task.sleep(for: .milliseconds(1000))
        let pinAnchor = views(TranscriptScrollAnchor.Anchor.self, in: pinHost).first!
        guard let pinScroll = pinAnchor.enclosingScrollView else { fatalError("Pin probe missing scroll owner") }
        assertPinnedFlushAtBottom("Initial cold open (80 mixed rows)", host: pinHost, scroll: pinScroll, controller: pinController, expectedSeq: 80)
        // Simulate sending / receiving a tall rich message (> viewport height)
        let tallMd = "### Tall Response\n\n" + (1...24).map { "- Bullet \($0) with **markdown** and `symbol_\($0)`" }.joined(separator: "\n")
        pinState.rows.append((81, tallMd, true))
        try await Task.sleep(for: .milliseconds(700))
        assertPinnedFlushAtBottom("After tall RichMessage append", host: pinHost, scroll: pinScroll, controller: pinController, expectedSeq: 81)
        // Downward wheel at bottom must NOT scroll past sentinel into LazyVStack phantom void
        let downCg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: -240, wheel2: 0, wheel3: 0)!
        TranscriptScrollAnchor.Anchor.scrollTranscript(pinScroll, event: NSEvent(cgEvent: downCg)!)
        try await Task.sleep(for: .milliseconds(150))
        assertPinnedFlushAtBottom("After downward wheel at bottom", host: pinHost, scroll: pinScroll, controller: pinController, expectedSeq: 81)
        // Simulate user scrolling upward with wheel
        let upCg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: 240, wheel2: 0, wheel3: 0)!
        TranscriptScrollAnchor.Anchor.scrollTranscript(pinScroll, event: NSEvent(cgEvent: upCg)!)
        try await Task.sleep(for: .milliseconds(250))
        let distAfterUp = pinController.distanceFromBottom(in: pinScroll)
        precondition(!pinController.pinned && pinController.away && distAfterUp > 120, "Upward wheel must unpin transcript (dist=\(distAfterUp), pinned=\(pinController.pinned), away=\(pinController.away))")
        // Appending another message while scrolled up must NOT yank user back to bottom
        pinState.rows.append((82, "Background message while scrolled up", false))
        try await Task.sleep(for: .milliseconds(350))
        let distStillUp = pinController.distanceFromBottom(in: pinScroll)
        precondition(!pinController.pinned && distStillUp > 150, "New message while scrolled up must preserve reading position (dist=\(distStillUp))")
        // Sending / jumping to latest while scrolled up returns flush to bottom
        pinState.scrollNonce += 1
        try await Task.sleep(for: .milliseconds(450))
        assertPinnedFlushAtBottom("After jump to latest from scrolled up", host: pinHost, scroll: pinScroll, controller: pinController, expectedSeq: 82)
        // Unpinning and jumping to message #1 must stay unpinned, away, and far above the bottom
        pinState.jumpTopNonce += 1
        try await Task.sleep(for: .milliseconds(400))
        let distAtTop = pinController.distanceFromBottom(in: pinScroll)
        let firstMounted = views(PinRowMarker.Box.self, in: pinHost).contains { $0.seq == 1 }
        precondition(!pinController.pinned && pinController.away && firstMounted && distAtTop > 1000, "Jumping to message #1 must stay unpinned and away at top (pinned=\(pinController.pinned), away=\(pinController.away), firstMounted=\(firstMounted), distAtTop=\(distAtTop))")
        // Jumping back to latest from message #1 (unmounted sentinel) must remount sentinel and land flush at bottom
        pinState.scrollNonce += 1
        try await Task.sleep(for: .milliseconds(500))
        assertPinnedFlushAtBottom("After jump to latest from top of history", host: pinHost, scroll: pinScroll, controller: pinController, expectedSeq: 82)
        print("PASS transcript bottom pinning on cold 80-row open, rich expansion, tall append, wheel clamp/unpin, top jump, and return")
        window.contentView = rootHost
        let openWindows = windows.windows.filter(\.isVisible).count
        model.expandedDesktop = DesktopPresentation(screen:screen,changeControl:{})
        try await press("Return to chat",in:window)
        precondition(model.expandedDesktop == nil && windows.windows.filter(\.isVisible).count == openWindows)
        print("PASS conversation scrolling over plain and rich messages, and in-window desktop return")
        for selection in ["agent:" + primary.id,chat.id,"Feed","Goals","Routines","Experiments","Settings","Connected apps"] {
            let host = NSHostingView(rootView:Root(model:model,selection:selection))
            window.contentView = host
            window.orderBack(nil)
            try await Task.sleep(for:.seconds(1))
            host.layoutSubtreeIfNeeded()
            guard let bitmap = host.bitmapImageRepForCachingDisplay(in:host.bounds) else { fatalError("Native window did not render") }
            host.cacheDisplay(in:host.bounds,to:bitmap)
            precondition(bitmap.pixelsWide >= 760 && bitmap.pixelsHigh >= 480)
            if let directory = ProcessInfo.processInfo.environment["KANO_NATIVE_SCREENSHOTS"] {
                let output = URL(fileURLWithPath:directory).appendingPathComponent((selection == chat.id ? "Conversation" : selection.hasPrefix("agent:") ? "Chat" : selection)+".png")
                try bitmap.representation(using:.png,properties:[:])!.write(to:output)
            }
            precondition(model.error.isEmpty,"Native view raised an error: " + model.error)
        }
        window.contentView = NSHostingView(rootView:Root(model:model,selection:"Settings"))
        try await Task.sleep(for:.milliseconds(500))
        let undoTitles = ["Review the outline", "Review the appendix"]
        for title in undoTitles { let _:Value = try await model.request("documents",["agentId":owner.id,"kind":"note","title":title,"content":"First draft"]) }
        // Settings are grouped: a group is opened first, then the page inside it.
        let pages = [
            ("Advanced","Computer & macOS"), ("Autonomy & Usage","Permissions & Autonomy"),
            ("Connections & Browser","Browser Sign-In"), ("Connections & Browser","Connected Apps"),
            ("Connections & Browser","MCP Servers"), ("Connections & Browser","Secrets Vault"),
            ("Autonomy & Usage","Usage"), ("Autonomy & Usage","History"), ("Autonomy & Usage","Related"),
            ("Models & AI","Model Providers & Auto"), ("Models & AI","Platform & Keys"), ("Advanced","Runtime")
        ]
        for (group,section) in pages {
            try await press(group,in:window)
            try await press(section,in:window)
            if let view = window.contentView { try capture(view,name:"Settings-" + section) }
            if section == "History" {
                for title in undoTitles { try await press("Select " + title,in:window) }
                try await press("Preview undo",in:window)
                guard let sheet = window.attachedSheet else { fatalError("Undo requires a review sheet") }
                try await press("Put these back",in:sheet)
                let latest:[Value] = try await model.request("history?targetType=document")
                for title in undoTitles { precondition(latest.contains { $0.string("targetLabel") == title && $0.string("action") == "create" && $0["undoneAt"].display != "null" },"Undo did not persist") }
                print("PASS native multi-select undo, review sheet and persisted changes")
            }
            if section == "Related" {
                try await press("+ New link",in:window)
                precondition(find(label:"Create link",in:window) != nil)
                try await press("+ Record decision",in:window)
                precondition(find(label:"Record decision",in:window) != nil)
            }
            precondition(model.error.isEmpty,"Native settings raised an error: " + model.error)
        }
        try await press("Account & Alerts",in:window)
        precondition(find(label:"Change passphrase",in:window) != nil && model.error.isEmpty)
        print("PASS native settings section navigation")
        // Specialists: made from the gallery without typing a name, then changed in the editor of an agent that exists.
        let presets:[AgentPreset] = try await model.request("agent-presets")
        precondition(presets.count >= 20 && presets.allSatisfy { $0.group != nil && $0.goodAt?.count == 3 && $0.avatarShape != nil })
        window.setContentSize(NSSize(width:920,height:680))
        var newest:Agent?
        let formHost = NSHostingView(rootView:NewNativeAgent(count:1) { newest = $0 }.environmentObject(model))
        window.contentView = formHost
        try await press("3D printing",in:window)
        try await press("Teacher",in:window)
        try capture(formHost,name:"New-agent-two-specialists")
        try await press("3D printing",in:window)
        try capture(formHost,name:"New-agent-Teacher")
        try await press("Create agent",in:window)
        for _ in 0..<100 { if newest != nil { break }; try await Task.sleep(for:.milliseconds(100)) }
        guard let teacher = newest else { fatalError("The specialist was not created") }
        precondition(teacher.name == "Teacher" && teacher.specialists == ["teacher"] && teacher.role == "Teacher" && teacher.avatarShape == "orb" && teacher.starters?.count == 4,"A specialist must bring its name, character and first questions")
        let teacherChat = model.workspace!.chats[teacher.id]!.first { $0.kind == "main" }!
        let startersHost = NSHostingView(rootView:ChatView(chat:teacherChat,compact:true,open:{ _ in }).environmentObject(model))
        window.contentView = startersHost; try await Task.sleep(for:.milliseconds(700))
        precondition(find(label:teacher.starters![0],in:window) != nil && find(label:ChatStarters.general[0],in:window) == nil,"An empty chat must offer the specialist's own questions")
        try capture(startersHost,name:"Specialist-chat")
        window.setContentSize(NSSize(width:780,height:680))
        let editorHost = NSHostingView(rootView:AgentEditor(agent:teacher).environmentObject(model))
        window.contentView = editorHost
        try await press("Choose specialists",in:window)
        guard let chooser = window.attachedSheet else { fatalError("Choosing specialists requires a sheet") }
        try capture(editorHost,name:"Specialist-editor")
        try await press("Video editor",in:chooser)
        if let view = chooser.contentView { try capture(view,name:"Specialist-chooser") }
        try await press("Set up without",in:chooser)
        for _ in 0..<60 { if window.attachedSheet == nil { break }; try await Task.sleep(for:.milliseconds(100)) }
        let changed = model.workspace!.agents.first { $0.id == teacher.id }!
        precondition(window.attachedSheet == nil && changed.specialists == ["teacher","video-editor"] && changed.execTarget == "remote" && changed.role == "Teacher, Video editor" && changed.avatarShape == "orb","Set up without must not grant Mac commands")
        precondition(changed.role == presets.chosen(["teacher","video-editor"]).role && changed.description == presets.chosen(["teacher","video-editor"]).purpose,"The form must fill in the same words as the server")
        try await Task.sleep(for:.milliseconds(400)); try capture(editorHost,name:"Specialist-editor-several")
        let everything:Agent = try await model.request("agents",["name":"","specialists":presets.map(\.id)])
        precondition(everything.role == presets.role && everything.description == presets.purpose && everything.name == presets[0].role,"Both must cut long lists at the same place")
        let _:Receipt = try await model.request("agents/" + everything.id,nil,method:"DELETE")
        precondition(model.error.isEmpty,"Specialists raised an error: " + model.error)
        let _:Receipt = try await model.request("agents/" + teacher.id,nil,method:"DELETE"); await model.connect()
        window.setContentSize(NSSize(width:1120,height:760))
        print("PASS native specialist gallery, first questions, and several specialists on an existing agent")
        let another:Chat = try await model.request("agents/" + owner.id + "/chats",["title":"Second pinned chat"])
        let _:Receipt = try await model.request("chats/" + another.id + "/pin",["action":"pin"]); await model.connect()
        try await model.reorderPin(SidebarPin.chat(another.id).token,onto:.chat(chat.id))
        let _:Receipt = try await model.request("chats/" + another.id,["title":"Renamed pinned chat"],method:"PATCH")
        let fresh = Model(base:model.base); await fresh.connect()
        let pins = fresh.workspace!.chats[owner.id]!.filter{$0.pinPosition != nil}.sorted{$0.pinPosition! < $1.pinPosition!}
        precondition(pins.map(\.id) == [another.id,chat.id] && pins[0].title == "Renamed pinned chat")
        let _:Receipt = try await model.request("chats/" + another.id + "/pin",["action":"unpin"])
        await fresh.connect(); precondition(fresh.workspace!.chats[owner.id]!.first(where:{$0.id == another.id})?.pinPosition == nil)
        print("PASS native pin reordering, rename, fresh client reload and unpin")
        let _:Receipt = try await model.request("ui",["theme":"dark"],method:"PUT"); await model.connect()
        window.appearance = NSAppearance(named:.darkAqua)
        window.setContentSize(NSSize(width:520,height:700))
        let compactHost = NSHostingView(rootView:Root(model:model,selection:"agent:" + primary.id))
        window.contentView = compactHost
        try await Task.sleep(for:.milliseconds(500))
        try await press("Agents and conversations",in:window)
        try await press("Goals",in:window)
        precondition(find(label:"Small steps towards something that matters",in:window) != nil)
        try capture(compactHost,name:"Goals-dark-compact")
        let settingsCompact = NSHostingView(rootView:Root(model:model,selection:"Settings"))
        window.contentView = settingsCompact; try await Task.sleep(for:.milliseconds(400))
        try capture(settingsCompact,name:"Settings-dark-compact")
        try await press("Connections & Browser",in:window)
        try await press("Secrets Vault",in:window)
        try await press("+ Add secret",in:window)
        precondition(find(label:"Store in Keychain",in:window) != nil)

        let _:Receipt = try await model.request("ui",["theme":"light","workspaces":[owner.id:["tabs":savedTabs,"active":"main","open":false]]],method:"PUT")
        print("PASS compact dark appearance, sidebar and section selection")
        window.setContentSize(NSSize(width:1120,height:760))
        window.appearance = NSAppearance(named:.aqua)
        let webDoc = NSHostingView(rootView:HTMLDocumentPreview(source:"<html><head><title>Native HTML preview</title></head><body><h1>Project brief</h1></body></html>"))
        window.contentView = webDoc
        for _ in 0..<50 {
            if views(WKWebView.self,in:webDoc).first?.title == "Native HTML preview" { break }
            try await Task.sleep(for:.milliseconds(100))
        }
        guard let htmlView = views(WKWebView.self,in:webDoc).first else { fatalError("Missing HTML document preview") }
        precondition(htmlView.title == "Native HTML preview" && !htmlView.configuration.defaultWebpagePreferences.allowsContentJavaScript)
        print("PASS isolated script-disabled HTML document preview")
        // Actions open as a panel, and what they lead to must still appear once the panel has closed.
        func sheet(containing label:String,other:NSWindow? = nil) async throws -> NSWindow {
            for _ in 0..<60 {
                if let sheet = window.attachedSheet, sheet !== other, find(label:label,in:sheet) != nil { return sheet }
                try await Task.sleep(for:.milliseconds(100))
            }
            fatalError("Nothing offering " + label + " appeared")
        }
        func closed() async throws {
            for _ in 0..<60 { if window.attachedSheet == nil { return }; try await Task.sleep(for:.milliseconds(100)) }
            fatalError("A panel did not close")
        }
        window.contentView = NSHostingView(rootView:Root(model:model,selection:chat.id))
        try await Task.sleep(for:.milliseconds(900))
        try await press("Conversation options",in:window)
        try await Task.sleep(for:.milliseconds(300))
        if let view = window.contentView { try capture(view,name:"Actions") }
        try await press("Rename conversation",in:window)
        let renaming = try await sheet(containing:"Save")
        // This is a system alert, so click its own button.
        guard let content = renaming.contentView, let cancel = views(NSButton.self,in:content).first(where:{ $0.title == "Cancel" }) else { fatalError("The rename window has no Cancel button") }
        cancel.performClick(nil)
        try await closed()
        try await press("Options for " + owner.name,in:window)
        try await Task.sleep(for:.milliseconds(300))
        try await press("Agent settings",in:window)
        let editor2 = try await sheet(containing:"Voice")
        for section in ["Model","Voice"] {
            try await press(section,in:editor2)
            try await Task.sleep(for:.milliseconds(1200))
            if let view = editor2.contentView { try capture(view,name:"Agent-" + section) }
        }
        try await press("Close",in:editor2)
        try await closed()
        print("PASS action panels open, close and lead on to rename and agent settings")
        let writingHost = NSHostingView(rootView:Root(model:model,selection:chat.id)); window.contentView = writingHost
        try await Task.sleep(for:.milliseconds(600))
        let streamRecording = Task { @MainActor in
            guard ProcessInfo.processInfo.environment["KANO_NATIVE_FRAMES"] != nil else { return }
            for index in 0..<100 {
                if Task.isCancelled { break }
                try? capture(writingHost,name:"streaming/" + String(format:"%03d",index))
                try? await Task.sleep(for:.milliseconds(125))
            }
        }
        let _:Receipt = try await model.request("chats/" + chat.id + "/messages",["text":"How does a long reply fit in this conversation?"])
        var watched = false, settled = false
        for _ in 0..<300 {
            let rendered = views(MessageText.MessageView.self,in:writingHost)
            if rendered.contains(where:{ $0.tracking && $0.lastReported != nil }) { watched = true }
            if rendered.contains(where:{ $0.cachedSource?.contains("Finished.") == true && !$0.tracking }) { settled = true; break }
            try await Task.sleep(for:.milliseconds(100))
        }
        try await Task.sleep(for:.milliseconds(400)); streamRecording.cancel(); await streamRecording.value
        precondition(watched && settled,"A streamed reply must expose its measured endpoint, then settle")
        print("PASS real streamed reply, measured gaze endpoint and return to rest")
        window.close()
        print("PASS native rendering for chat, feed, goals, routines, experiments and connected apps")
        let _:Receipt = try await model.request("auth/logout",[:])
        let state:Session = try await model.request("auth/state")
        precondition(!state.authenticated)
        if let marker = ProcessInfo.processInfo.environment["KANO_TEST_COMPLETED"] {
            try Data("complete".utf8).write(to:URL(fileURLWithPath:marker))
        }
        print("PASS native URLSession sign-in, workspace, conversation pin, file upload, Hermes reply, connected apps, computer state, logout")
    }
}
