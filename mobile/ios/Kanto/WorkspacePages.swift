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

struct NativeSheetPage: View {
    @Environment(WorkspaceStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let page: PhonePage

    private var resolvedAgent: Workspace.Agent? {
        guard let workspace = store.workspace else { return nil }
        if let chatID = page.chat, let chat = workspace.chat(chatID), let agent = workspace.agent(chat.agentId) {
            return agent
        }
        if let dest = store.destination, let chat = workspace.chat(dest), let agent = workspace.agent(chat.agentId) {
            return agent
        }
        return workspace.agents.first(where: \.isMain) ?? workspace.agents.first
    }

    var body: some View {
        Group {
            switch page.page {
            case "apps":
                NativeSettings(initial: "Connected apps", showClose: true)
            case "agent-settings":
                if let agent = resolvedAgent {
                    AgentEditor(agent: agent, initial: page.tab ?? "Identity")
                } else {
                    VStack(spacing: 12) {
                        Text("Agent unavailable").foregroundStyle(.secondary)
                        Button("Done") { dismiss() }.buttonStyle(RoomControlStyle())
                    }.frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas)
                }
            default:
                NativeSettings(initial: page.tab ?? "Account", showClose: true)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas.ignoresSafeArea())
    }
}

struct NativeRoomPage: View {
    let room: WorkspaceRoom

    var body: some View {
        Group {
            switch room {
            case .feed: Briefing()
            case .goals: WorkList(section: "Goals")
            case .routines: WorkList(section: "Routines")
            case .experiments: WorkList(section: "Experiments")
            case .brain: BrainView()
            }
        }
        // The Mac sets these for its whole window. Without them every button in a room is bare text.
        .buttonStyle(RoomControlStyle()).textFieldStyle(DetailField())
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.canvas)
    }
}

#if os(iOS)
import AuthenticationServices
import CryptoKit

// Use the same one-use exchange as the Mac client. The system browser never
// gets the Kanto cookie, and the verifier never appears in a redirect URL.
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
#endif
