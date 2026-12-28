import SwiftUI
import WebKit

/// The window.kano bridge for HTML artifacts. The page has no network (its CSP blocks every request) and cannot
/// navigate; window.kano can only reach a native handler that answers a fixed set of calls: saved state for a pinned
/// app, and a message to the agent when the owner allows it. The server checks every call again.
enum KantoAppDocument {
    static let csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none';"

    static func build(kind: String, content: String) -> String {
        let meta = "<meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta http-equiv=\"Content-Security-Policy\" content=\"\(csp)\">"
        let style = """
        <style>
          html, body { margin: 0; padding: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; background: transparent; color: #181818; }
          @media (prefers-color-scheme: dark) { html, body { color: #e8e8e8; } }
          body { padding: 8px; }
          svg { max-width: 100%; height: auto; display: block; margin: 0 auto; }
        </style>
        """
        // Apply the policy before any untrusted bytes, including markup before a supplied <head>.
        let prefix = "<!doctype html>" + meta
        if kind == "html", content.range(of: "<(?:html|head|body)[\\s>]", options: [.regularExpression, .caseInsensitive]) != nil {
            return prefix + content
        }
        return prefix + style + "<body>\(content)</body>"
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

struct BridgeFailure: LocalizedError { let message: String; var errorDescription: String? { message } }

/// Answers window.kano calls from one web view.
@MainActor final class KantoBridgeHandler: NSObject, WKScriptMessageHandlerWithReply {
    let perform: (String, [String: Any]) async throws -> Any?
    init(perform: @escaping (String, [String: Any]) async throws -> Any?) { self.perform = perform }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, let body = message.body as? [String: Any], let op = body["op"] as? String else { replyHandler(nil, "Bad call"); return }
        let args = body["args"] as? [String: Any] ?? [:]
        let perform = self.perform
        Task { @MainActor in
            do { replyHandler(try await perform(op, args) ?? NSNull(), nil) }
            catch { replyHandler(nil, error.localizedDescription) }
        }
    }
}

#if os(iOS)
private typealias AppViewRepresentable = UIViewRepresentable
#else
private typealias AppViewRepresentable = NSViewRepresentable
#endif

/// A sandboxed web view for an HTML/SVG artifact, with window.kano wired to `handler`.
struct KantoAppWebView: AppViewRepresentable {
    let html: String
    let pinned: Bool
    let handler: KantoBridgeHandler

    final class Coordinator: NSObject, WKNavigationDelegate {
        var displayed: String?
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            if let displayed { webView.loadHTMLString(displayed, baseURL: nil) }
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            // Only the document itself loads; links and navigation never leave the sandbox.
            decisionHandler(navigationAction.navigationType == .other && navigationAction.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    private func makeView(_ context: Context) -> WKWebView {
        // This is separate from the signed-in workspace and Markdown views.
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let content = WKUserContentController()
        content.addUserScript(WKUserScript(source: KantoAppDocument.bootstrap(pinned: pinned), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addScriptMessageHandler(handler, contentWorld: .page, name: "kano")
        config.userContentController = content
        let view = WKWebView(frame: .zero, configuration: config)
        view.navigationDelegate = context.coordinator
        #if os(iOS)
        view.isOpaque = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.scrollView.bounces = false
        #else
        view.setValue(false, forKey: "drawsBackground")
        #endif
        return view
    }

    private func updateView(_ webView: WKWebView, _ context: Context) {
        guard context.coordinator.displayed != html else { return }
        context.coordinator.displayed = html
        webView.loadHTMLString(html, baseURL: nil)
    }

    #if os(iOS)
    func makeUIView(context: Context) -> WKWebView { makeView(context) }
    func updateUIView(_ view: WKWebView, context: Context) { updateView(view, context) }
    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) { tearDown(view) }
    #else
    func makeNSView(context: Context) -> WKWebView { makeView(context) }
    func updateNSView(_ view: WKWebView, context: Context) { updateView(view, context) }
    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) { tearDown(view) }
    #endif

    private static func tearDown(_ webView: WKWebView) {
        webView.navigationDelegate = nil
        webView.stopLoading()
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "kano", contentWorld: .page)
    }
}

extension KantoBridgeHandler {
    /// In chat (not pinned): state lives only as long as the card is shown, and asking is refused.
    static func inMemory() -> KantoBridgeHandler {
        var store: [String: Any] = [:]
        return KantoBridgeHandler { op, args in
            let key = args["key"] as? String ?? ""
            switch op {
            case "state.get": return key.isEmpty ? store : (store[key] ?? NSNull())
            case "state.set": if args["value"] == nil || args["value"] is NSNull { store.removeValue(forKey: key) } else { store[key] = args["value"] }; return nil
            case "ask": throw BridgeFailure(message: "Pin this app to let it message its agent.")
            default: throw BridgeFailure(message: "Unknown call.")
            }
        }
    }
}
