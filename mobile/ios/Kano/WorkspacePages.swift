import SwiftUI

struct PhonePage: Identifiable, Encodable {
    let page: String
    let chat: String?
    let sequence: Int?
    let tab: String?
    var id: String { "\(page)/\(chat ?? "")/\(sequence ?? 0)/\(tab ?? "")" }

    init(_ page: String, chat: String? = nil, sequence: Int? = nil, tab: String? = nil) {
        self.page = page
        self.chat = chat
        self.sequence = sequence
        self.tab = tab
    }
}

struct WorkspacePage: View {
    @Environment(WorkspaceStore.self) private var store
    let page: PhonePage
    @State private var failure = false
    @State private var signingOut = false
    @State private var ready = false
    @State private var attempt = 0

    var body: some View {
        ZStack {
            if failure {
                VStack(spacing: 16) {
                    Text("Couldn't open this part of Kano. Check your connection to the Mac.")
                    Button("Try again") { attempt += 1; ready = false; failure = false }.buttonStyle(TerminalButton())
                    if page.page == "settings" {
                        Button("Sign out on this iPhone") { signingOut = true }
                            .confirmationDialog("Sign out and clear local drafts?", isPresented: $signingOut, titleVisibility: .visible) {
                                Button("Sign out", role: .destructive) { Task { await store.signOut() } }
                            }
                    }
                }.padding(20)
            } else if let api = store.api {
                #if os(iOS)
                WorkspaceContent(api: api, store: store, page: page, ready: $ready, failure: $failure)
                    .id(attempt)
                if !ready { ProgressView("Opening \(page.page)…") }
                #else
                Text(page.page)
                #endif
            }
        }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas)
    }
}

#if os(iOS)
import WebKit
import AuthenticationServices
import CryptoKit

// Use the same one-use exchange as the Mac client. The system browser never
// gets the Kano cookie, and the verifier never appears in a redirect URL.
@MainActor final class PhoneSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    private var pending: CheckedContinuation<URL, Error>?

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? UIWindow()
    }

    private func finish(_ result: Result<URL, Error>) {
        pending?.resume(with: result)
        pending = nil
        session = nil
    }

    private func authorize(_ url: URL, host: String, parameter: String) async throws -> String {
        let callback = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<URL, Error>) in
            pending = continuation
            let login = ASWebAuthenticationSession(url: url, callbackURLScheme: "kanobot-auth") { url, error in
                Task { @MainActor in
                    if let url { self.finish(.success(url)) }
                    else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        self.finish(.failure(CancellationError()))
                    } else { self.finish(.failure(error ?? URLError(.cancelled))) }
                }
            }
            login.presentationContextProvider = self
            session = login
            if !login.start() { finish(.failure(URLError(.cannotConnectToHost))) }
        }
        guard callback.scheme == "kanobot-auth", callback.host == host,
              let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems,
              let token = items.first(where: { $0.name == parameter })?.value, !token.isEmpty else {
            throw ServerError(status: 0, message: "Google sign-in couldn't finish. Check the linked Google account and try again.")
        }
        return token
    }

    func login(_ api: WorkspaceAPI) async throws {
        let verifier = SymmetricKey(size: .bits256).withUnsafeBytes { $0.map { String(format: "%02x", $0) }.joined() }
        let challenge = SHA256.hash(data: Data(verifier.utf8)).map { String(format: "%02x", $0) }.joined()
        let endpoint = api.base.appending(path: "auth/google/start").appending(queryItems: [.init(name: "desktop", value: challenge)])
        let code = try await authorize(endpoint, host: "signin", parameter: "code")
        try await api.post(["auth", "desktop", "exchange"], ["code": .string(code), "verifier": .string(verifier)])
    }

    func link(_ url: URL, api: WorkspaceAPI) async throws {
        guard url.scheme == "https", url.host == "accounts.google.com" else { throw URLError(.badURL) }
        let receipt = try await authorize(url, host: "linked", parameter: "receipt")
        try await api.post(["auth", "desktop", "finish-link"], ["receipt": .string(receipt)])
    }
}

// Load only the app's own compiled views. A private data store is scoped to
// this presentation. The workspace session stays in the HTTP-only cookie jar.
private struct WorkspaceContent: UIViewRepresentable {
    let api: WorkspaceAPI
    let store: WorkspaceStore
    let page: PhonePage
    @Binding var ready: Bool
    @Binding var failure: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.userContentController.add(context.coordinator, name: "kano")
        config.userContentController.addScriptMessageHandler(context.coordinator, contentWorld: .page, name: "kanoLink")
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.isOpaque = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        context.coordinator.start(web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        coordinator.loading?.cancel()
        web.configuration.userContentController.removeScriptMessageHandler(forName: "kano")
        web.configuration.userContentController.removeScriptMessageHandler(forName: "kanoLink", contentWorld: .page)
        web.stopLoading()
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    @MainActor final class Coordinator: NSObject, WKScriptMessageHandler, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
        let host: WorkspaceContent
        var loading: Task<Void, Never>?
        init(_ host: WorkspaceContent) { self.host = host }

        private static let resources = Task.detached(priority: .userInitiated) {
            guard let script = Bundle.main.url(forResource: "KanoViews", withExtension: "js"),
                  let style = Bundle.main.url(forResource: "KanoViews", withExtension: "css") else {
                throw CocoaError(.fileNoSuchFile)
            }
            return try (String(contentsOf: script, encoding: .utf8), String(contentsOf: style, encoding: .utf8))
        }

        func start(_ web: WKWebView) {
            loading = Task { [weak web, host] in
                do {
                    let api = host.api
                    let origin = api.base.deletingLastPathComponent()
                    guard let cookie = api.session.configuration.httpCookieStorage?.cookies(for: api.base)?
                        .first(where: { $0.name == "kano_session" && $0.isHTTPOnly && $0.isSecure }) else { throw URLError(.userAuthenticationRequired) }
                    await web?.configuration.websiteDataStore.httpCookieStore.setCookie(cookie)
                    let (script, style) = try await Self.resources.value
                    let args = String(decoding: try JSONEncoder().encode(host.page), as: UTF8.self)
                        .replacingOccurrences(of: "<", with: "\\u003c")
                    let device = String(decoding: try JSONEncoder().encode(api.deviceID), as: UTF8.self)
                        .replacingOccurrences(of: "<", with: "\\u003c")
                    let nonce = UUID().uuidString
                    let socket = origin.absoluteString.replacingOccurrences(of: "https://", with: "wss://")
                    let html = """
                    <!doctype html><html><head><meta charset="utf-8">
                    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
                    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-\(nonce)'; style-src 'unsafe-inline'; font-src data:; img-src 'self' data: blob: https:; connect-src 'self' \(socket) wss://api.x.ai wss://api.openai.com blob:; media-src 'self' data: blob:; frame-src 'self' blob:; worker-src blob:; base-uri 'none'">
                    <style>\(style)</style></head><body><div id="root"></div>
                    <script nonce="\(nonce)">window.kanoLaunch={...\(args),device:\(device)};
                    window.addEventListener('error',()=>{if(!document.querySelector('#root > *'))window.webkit.messageHandlers.kano.postMessage({type:'failed'})});</script>
                    <script type="module" nonce="\(nonce)">\(script)</script></body></html>
                    """
                    try Task.checkCancellation()
                    web?.loadHTMLString(html, baseURL: origin)
                    try await Task.sleep(for: .seconds(35))
                    if !host.ready { host.failure = true }
                } catch { if !Task.isCancelled { host.failure = true } }
            }
        }

        private func valid(_ message: WKScriptMessage) -> Bool {
            let origin = message.frameInfo.securityOrigin
            let base = host.api.base
            return message.frameInfo.isMainFrame && origin.protocol == "https" && origin.host == base.host
                && (origin.port == 0 ? 443 : origin.port) == (base.port ?? 443) && host.api === host.store.api
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                                   replyHandler: @escaping (Any?, String?) -> Void) {
            guard valid(message), message.name == "kanoLink", let address = message.body as? String,
                  let url = URL(string: address) else { return replyHandler(nil, "Link unavailable") }
            Task {
                do {
                    try await PhoneSignIn().link(url, api: host.api)
                    replyHandler(true, nil)
                } catch { replyHandler(nil, "Google account linking did not finish.") }
            }
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard valid(message), let body = message.body as? [String: Any],
                  let type = body["type"] as? String else { return }
            let store = host.store
            let id = body["id"] as? String
            switch type {
            case "ready": host.ready = true
            case "failed": host.failure = true
            case "expired": store.disconnect()
            case "connect":
                if let address = body["url"] as? String, let url = URL(string: address),
                   url.scheme == "https", url.user == nil, url.password == nil {
                    UIApplication.shared.open(url)
                }
            case "session":
                let api = host.api
                let jar = message.webView?.configuration.websiteDataStore.httpCookieStore
                Task {
                    guard let cookie = await jar?.allCookies().first(where: { $0.name == "kano_session" && $0.isHTTPOnly && $0.isSecure }),
                          api === store.api else { return }
                    api.session.configuration.httpCookieStorage?.setCookie(cookie)
                    await store.sync()
                }
            case "missing", "close":
                store.page = nil
                Task { await store.sync() }
            case "room":
                if let room = WorkspaceRoom.allCases.first(where: { $0.id == id }) { store.showRoom(room) }
            case "chat":
                guard let id else { return }
                Task {
                    if store.workspace?.chat(id) == nil { await store.sync() }
                    if host.api === store.api, store.workspace?.chat(id) != nil { store.showChat(id) }
                }
            default: break
            }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            guard let url = action.request.url else { return .cancel }
            let base = host.api.base
            let sameOrigin = url.scheme == "https" && url.host == base.host && (url.port ?? 443) == (base.port ?? 443)
            if action.targetFrame?.isMainFrame == false {
                return sameOrigin || ["about", "blob"].contains(url.scheme) ? .allow : .cancel
            }
            if action.targetFrame != nil && action.navigationType == .other && sameOrigin && url.path == "/" {
                return .allow
            }
            if (action.navigationType == .linkActivated || action.targetFrame == nil) && ["https", "http", "mailto"].contains(url.scheme) {
                await UIApplication.shared.open(url)
            }
            return .cancel
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { host.failure = true }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            if (error as? URLError)?.code != .cancelled { host.failure = true }
        }
    }
}
#endif
