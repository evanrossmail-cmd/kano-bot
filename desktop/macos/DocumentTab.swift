import SwiftUI

struct NativeDocumentTab: View {
    let id:String
    var onTitle:(String) -> Void = { _ in }
    var onClose:() -> Void
    @EnvironmentObject var model:Model
    @State private var document:Value?
    @State private var mode = "Read"
    @State private var version:Int?
    @State private var base = 0
    @State private var title = ""
    @State private var content = ""
    @State private var error = ""
    @State private var busy = false
    @State private var remove = false
    @State private var revision = 0
    @State private var conflict = false
    var path:String { "documents/" + id }
    private var draft:DocumentDraft? { mode == "Edit" ? DocumentDraft(title:title,content:content,base:base) : nil }
    func action(_ perform:@escaping () async throws -> Void) {
        busy = true
        Task { defer { busy = false }; do { try await perform(); error = ""; conflict = false } catch { self.error = error.localizedDescription; conflict = (error as NSError).code == 409 } }
    }
    /// `overNewer` puts this text on top of a version somebody else saved in the meantime; both stay in the history.
    private func save(overNewer:Bool = false) {
        action {
            var onto = base
            if overNewer { let latest:Value = try await model.request(path); onto = Int(latest["version"].display) ?? base }
            let _:Receipt = try await model.request(path,["title":title,"content":content,"baseVersion":onto],method:"PUT")
            mode = "Read"; version = nil; revision += 1
        }
    }
    @ViewBuilder func documentBody(_ row:Value) -> some View {
        let source = row.string("content")
        let html = row.string("mime") == "text/html" || source.range(of:#"^\s*(<!doctype html|<html[\s>])"#,options:[.regularExpression,.caseInsensitive]) != nil
        if html { HTMLDocumentPreview(source:source).frame(minHeight:160,maxHeight:.infinity) }
        else { ScrollView {
            if source.isEmpty { Text("This note is empty.").foregroundStyle(.secondary) }
            else { MessageText(source:source,tracksEnd:false,endpoint:.constant(nil)).frame(maxWidth:.infinity,alignment:.leading) }
        } }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            if let document {
                Text(document.string("title")).font(.title3.bold())
                if mode != "Edit" {
                    HStack {
                        Button("Read") { version = nil; mode = "Read" }.buttonStyle(RoomControlStyle(primary:mode == "Read"))
                        Button("Version history") { mode = "History" }.buttonStyle(RoomControlStyle(primary:mode == "History"))
                    }
                }
                if mode == "History" {
                    ScrollView { VStack(alignment:.leading,spacing:8) { ForEach(Array(document["versions"].elements.enumerated()),id:\.offset) { _, row in
                        Button { version = Int(row["version"].display); mode = "Read" } label:{
                            VStack(alignment:.leading,spacing:2) { Text("Version " + row["version"].display).fontWeight(.medium); Text(row.string("actor") + " · " + row.string("reason")).font(.caption).foregroundStyle(.secondary) }
                                .frame(maxWidth:.infinity,alignment:.leading).padding(.vertical,4).contentShape(Rectangle())
                        }.buttonStyle(.plain).accessibilityLabel("Version " + row["version"].display)
                    } } }
                    Button("Delete document",role:.destructive) { remove = true }
                } else if mode == "Edit" {
                    TextField("Title",text:$title).textFieldStyle(DetailField())
                    TextEditor(text:$content).scrollContentBackground(.hidden).padding(8).background(Color.floating).border(Color.primary.opacity(0.22))
                    HStack {
                        Button("Cancel") { mode = "Read"; error = ""; conflict = false }.buttonStyle(RoomControlStyle())
                        Spacer()
                        Button("Save as a new version") { save() }.buttonStyle(RoomControlStyle(primary:true)).disabled(title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                    }
                } else {
                    if document["version"].display != document["shownVersion"].display {
                        Text("Viewing version " + document["shownVersion"].display)
                        HStack {
                            Button("Current version") { version = nil }
                            Button("Restore this version") { action {
                                let _:Receipt = try await model.request(path + "/restore",["version":Int(document["shownVersion"].display) ?? 0,"expectedCurrent":Int(document["version"].display) ?? 0]); version = nil
                            } }
                        }
                    } else {
                        Button("Edit") {
                            title = document.string("title"); content = document.string("content"); base = Int(document["version"].display) ?? 0; error = ""; conflict = false; mode = "Edit"
                        }
                    }
                    documentBody(document)
                }
            } else if error.isEmpty { ProgressView() }
            if !error.isEmpty {
                Text(error).textSelection(.enabled)
                if mode != "Edit" {
                    HStack { Button("Reload document") { mode = "Read"; version = nil; revision += 1 }; Button("Close") { onClose() } }
                } else if conflict {
                    Text("Your text is still here. Both versions stay in the history, whichever you choose.").font(.caption).foregroundStyle(.secondary)
                    HStack { Button("Keep mine as the newest") { save(overNewer:true) }; Button("Load the newer one") { mode = "Read"; version = nil; conflict = false; revision += 1 } }
                }
            }
        }.disabled(busy)
        .confirmationDialog("Delete this document?",isPresented:$remove) {
            Button("Delete",role:.destructive) { action { let _:Receipt = try await model.request(path,method:"DELETE"); onClose() } }
        } message:{ Text("You can restore it in Settings → History.") }
        .onChange(of:draft) { _,now in DocumentDraft.unsaved[id] = now }
        .task(id:"\(id)-\(version ?? 0)-\(revision)") {
            do {
                let data:Value = try await model.request(path + (version.map { "?version=" + String($0) } ?? ""))
                try Task.checkCancellation()
                document = data; error = ""; if version == nil { onTitle(data.string("title")) }
                if mode != "Edit", version == nil, let kept = DocumentDraft.unsaved[id] {
                    title = kept.title; content = kept.content; base = kept.base; mode = "Edit"
                }
            } catch { if !Task.isCancelled { self.error = error.localizedDescription } }
        }
    }
}

// Only an authored HTML document uses the system HTML renderer. It has no Kanto
// session, script handlers, local file access or navigation to application URLs.
import WebKit
struct HTMLDocumentPreview:NSViewRepresentable {
    let source:String
    final class Coordinator:NSObject,WKNavigationDelegate {
        var displayed:String?
        func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void) {
            let initial = action.navigationType == .other && action.targetFrame?.isMainFrame == true && action.request.url?.absoluteString == "about:blank"
            decisionHandler(initial ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }
    func makeNSView(context:Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.defaultWebpagePreferences.allowsContentJavaScript = false
        let view = WKWebView(frame:.zero,configuration:config)
        view.navigationDelegate = context.coordinator
        return view
    }
    func updateNSView(_ view:WKWebView,context:Context) {
        guard context.coordinator.displayed != source else { return }
        context.coordinator.displayed = source
        let policy = "default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; font-src data:; form-action 'none'; base-uri 'none'; frame-src 'none'"
        view.loadHTMLString("<meta http-equiv=\"Content-Security-Policy\" content=\""+policy+"\">" + source,baseURL:nil)
    }
}
