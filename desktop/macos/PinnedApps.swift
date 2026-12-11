import AppKit
import SwiftUI
import WebKit

/// The window.kano bridge for HTML artifacts. The page has no network (its CSP blocks every request) and cannot
/// navigate; window.kano can only reach a native handler that answers a fixed set of calls: saved state for a pinned
/// app, and a message to the agent when the owner allows it. The server checks every call again.
enum KanoAppDocument {
    static let csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none';"

    static func build(kind: String, content: String) -> String {
        let meta = "<meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
        let style = """
        <style>
          html, body { margin: 0; padding: 12px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; background: transparent; color: #181818; }
          @media (prefers-color-scheme: dark) { html, body { color: #e8e8e8; } }
          svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
        </style>
        """
        if kind != "svg", content.range(of: "<html[\\s>]", options: [.regularExpression, .caseInsensitive]) != nil {
            if let head = content.range(of: "<head[^>]*>", options: [.regularExpression, .caseInsensitive]) {
                return content.replacingCharacters(in: head, with: content[head] + meta)
            }
            if let html = content.range(of: "<html[^>]*>", options: [.regularExpression, .caseInsensitive]) {
                return content.replacingCharacters(in: html, with: content[html] + "<head>" + meta + "</head>")
            }
        }
        return "<!doctype html><html><head>\(meta)\(style)</head><body>\(content)</body></html>"
    }

    /// Runs in the page before its own scripts.
    static func bootstrap(pinned: Bool) -> String {
        """
        (function(){
          var h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.kano;
          function call(op, args) { return h ? h.postMessage({ op: op, args: args }) : Promise.reject(new Error('Unavailable')); }
          var kano = { pinned: \(pinned ? "true" : "false"),
            state: {
              get: function (k) { return call('state.get', { key: k == null ? '' : String(k) }); },
              set: function (k, v) { return call('state.set', { key: String(k), value: v === undefined ? null : JSON.parse(JSON.stringify(v)) }); },
              remove: function (k) { return call('state.set', { key: String(k), value: null }); }
            },
            ask: function (t) { return call('ask', { text: String(t == null ? '' : t) }); }
          };
          try { Object.defineProperty(window, 'kano', { value: Object.freeze(kano), writable: false, configurable: false }); } catch (_) { window.kano = kano; }
        })();
        """
    }
}

extension Value {
    /// The same value as Foundation objects, which WebKit can hand to the page.
    var foundation: Any {
        switch self {
        case .string(let s): return s
        case .number(let n): return n
        case .bool(let b): return b
        case .null: return NSNull()
        case .array(let a): return a.map(\.foundation)
        case .object(let o): return o.mapValues(\.foundation)
        }
    }
}

struct BridgeFailure: LocalizedError { let message: String; var errorDescription: String? { message } }

/// Answers window.kano calls from one web view.
@MainActor final class KanoBridgeHandler: NSObject, WKScriptMessageHandlerWithReply {
    var perform: (String, [String: Any]) async throws -> Any?
    init(perform: @escaping (String, [String: Any]) async throws -> Any?) { self.perform = perform }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard let body = message.body as? [String: Any], let op = body["op"] as? String else { replyHandler(nil, "Bad call"); return }
        let args = body["args"] as? [String: Any] ?? [:]
        let perform = self.perform
        Task { @MainActor in
            do { replyHandler(try await perform(op, args) ?? NSNull(), nil) }
            catch { replyHandler(nil, error.localizedDescription) }
        }
    }
}

/// A sandboxed web view for an HTML/SVG artifact, with window.kano wired to `handler`.
struct KanoAppWebView: NSViewRepresentable {
    let html: String
    let pinned: Bool
    let handler: KanoBridgeHandler

    final class Coordinator: NSObject, WKNavigationDelegate {
        var displayed: String?
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // Only the document itself loads; links and navigation never leave the sandbox.
            decisionHandler(navigationAction.navigationType == .other && navigationAction.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let config = RichMessageRuntime.configuration()
        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: KanoAppDocument.bootstrap(pinned: pinned), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addScriptMessageHandler(handler, contentWorld: .page, name: "kano")
        config.userContentController = content
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        view.setValue(false, forKey: "drawsBackground")
        return view
    }

    func updateNSView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.displayed != html else { return }
        context.coordinator.displayed = html
        webView.loadHTMLString(html, baseURL: nil)
    }

    static func dismantleNSView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "kano", contentWorld: .page)
    }
}

extension KanoBridgeHandler {
    /// In chat (not pinned): state lives only as long as the card is shown, and asking is refused.
    static func inMemory() -> KanoBridgeHandler {
        var store: [String: Any] = [:]
        return KanoBridgeHandler { op, args in
            let key = args["key"] as? String ?? ""
            switch op {
            case "state.get": return key.isEmpty ? store : (store[key] ?? NSNull())
            case "state.set": if args["value"] == nil || args["value"] is NSNull { store.removeValue(forKey: key) } else { store[key] = args["value"] }; return nil
            case "ask": throw BridgeFailure(message: "Pin this app to let it message its agent.")
            default: throw BridgeFailure(message: "Unknown call.")
            }
        }
    }

    /// A pinned app: state on the server, and asking (when allowed) as a turn in the app's own chat.
    static func pinned(appId: String, model: Model) -> KanoBridgeHandler {
        KanoBridgeHandler { op, args in
            let key = args["key"] as? String ?? ""
            switch op {
            case "state.get":
                let path = "pinned-apps/\(appId)/state" + (key.isEmpty ? "" : "?key=" + (key.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? key))
                let r: Value = try await model.request(path)
                return r["value"].foundation
            case "state.set":
                let _: Receipt = try await model.request("pinned-apps/\(appId)/state", ["key": key, "value": args["value"] ?? NSNull()], method: "PUT")
                return nil
            case "ask":
                let started: Value = try await model.request("pinned-apps/\(appId)/ask", ["text": args["text"] as? String ?? ""])
                let runId = started.string("runId")
                let until = Date().addingTimeInterval(600)
                while Date() < until {
                    try await Task.sleep(for: .milliseconds(1500))
                    let r: Value = try await model.request("pinned-apps/\(appId)/ask/\(runId)")
                    switch r.string("status") {
                    case "completed": return r.string("output")
                    case "failed", "cancelled", "interrupted": throw BridgeFailure(message: r.string("error").isEmpty ? "The agent’s turn \(r.string("status"))." : r.string("error"))
                    default: continue
                    }
                }
                throw BridgeFailure(message: "The agent did not answer within ten minutes.")
            default: throw BridgeFailure(message: "Unknown call.")
            }
        }
    }
}

/// A pinned app, as a workspace tab or in its own window.
struct PinnedAppView: View {
    let appId: String
    var inWindow = false
    var onUnpinned: () -> Void = {}
    @EnvironmentObject private var model: Model
    @State private var app: Value?
    @State private var gone = false
    @State private var loadError = ""
    @State private var busy = false
    @State private var confirmUnpin = false
    @State private var handler: KanoBridgeHandler?

    private var agentName: String { model.workspace?.agents.first(where: { $0.id == app?.string("agentId") })?.name ?? "its agent" }

    func load() async {
        do { app = try await model.request("pinned-apps/" + appId); gone = false; loadError = "" }
        catch {
            if Task.isCancelled { return }
            if (error as NSError).code == 404 { gone = true } else { loadError = error.localizedDescription }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if gone {
                Text("This app is no longer pinned").font(.headline)
                Text("It was unpinned, so its saved state is gone. The artifact is still in the chat it came from.").foregroundStyle(.secondary)
            } else if let app {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.string("title")).font(.system(size: 15, weight: .semibold)).lineLimit(2)
                        Text("Version \(app["version"].display)" + ((Int(app["stateBytes"].display) ?? 0) > 2 ? " · \(max(1, (Int(app["stateBytes"].display) ?? 0) / 1024)) KB saved" : "")).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if !inWindow { Button("Pop out") { PinnedAppWindows.shared.open(appId: appId, title: app.string("title"), model: model) }.buttonStyle(RoomControlStyle()) }
                    if confirmUnpin {
                        Button("Unpin and erase its data") { unpin() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Keep") { confirmUnpin = false }.buttonStyle(RoomControlStyle())
                    } else { Button("Unpin…") { confirmUnpin = true }.buttonStyle(RoomControlStyle()) }
                }
                Toggle(isOn: Binding(get: { app["allowAsk"].display == "true" }, set: { on in setAllow(on) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Can message \(agentName)")
                        Text(app["allowAsk"].display == "true" ? "Its messages start turns in its own chat, with \(agentName)’s usual permissions." : "Off: the app can only keep its own data. It never has network access.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }.toggleStyle(TerminalToggle()).disabled(busy)
                    .padding(8).background(Color.primary.opacity(0.03)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }
                if let handler {
                    KanoAppWebView(html: KanoAppDocument.build(kind: app.string("kind"), content: app.string("content")), pinned: true, handler: handler)
                        .id(app["version"].display)
                        .frame(maxWidth: .infinity, minHeight: 320, maxHeight: .infinity)
                        .background(Color.floating).border(Color.primary.opacity(0.22))
                }
            } else if !loadError.isEmpty { Text(loadError).foregroundStyle(.red) }
            else { ProgressView("Opening app…").controlSize(.small) }
        }
        .padding(inWindow ? 14 : 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: appId) { if handler == nil { handler = .pinned(appId: appId, model: model) }; await load() }
        .onChange(of: model.appsTick) { _, _ in Task { await load() } }
    }

    private func setAllow(_ on: Bool) {
        busy = true
        Task { defer { busy = false }; do { app = try await model.request("pinned-apps/" + appId, ["allowAsk": on], method: "PATCH") } catch { model.report(error) } }
    }
    private func unpin() {
        busy = true
        Task {
            defer { busy = false; confirmUnpin = false }
            do { let _: Receipt = try await model.request("pinned-apps/" + appId, method: "DELETE"); gone = true; PinnedAppWindows.shared.close(appId: appId); onUnpinned() }
            catch { model.report(error) }
        }
    }
}

/// Pinned apps popped out into windows of their own: one window per app.
@MainActor final class PinnedAppWindows: NSObject, NSWindowDelegate {
    static let shared = PinnedAppWindows()
    private var windows: [String: NSWindow] = [:]

    func open(appId: String, title: String, model: Model) {
        if let existing = windows[appId] { existing.makeKeyAndOrderFront(nil); NSApp.activate(); return }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 640), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = title
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: PinnedAppView(appId: appId, inWindow: true).environmentObject(model).background(Color.detailPanel))
        window.delegate = self
        window.setFrameAutosaveName("kano.app." + appId)
        if !window.setFrameUsingName("kano.app." + appId) { window.center() }
        windows[appId] = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    func close(appId: String) { windows.removeValue(forKey: appId)?.close() }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, let key = windows.first(where: { $0.value === window })?.key else { return }
        windows.removeValue(forKey: key)
    }
}
