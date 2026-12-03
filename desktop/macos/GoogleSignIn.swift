import AuthenticationServices
import CryptoKit
import SwiftUI

@MainActor
final class GoogleSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?
    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        NSApplication.shared.keyWindow ?? NSApplication.shared.windows.first ?? ASPresentationAnchor()
    }
    func run(model: Model) async throws {
        let verifier = SymmetricKey(size: .bits256).withUnsafeBytes { $0.map { String(format:"%02x", $0) }.joined() }
        let challenge = SHA256.hash(data: Data(verifier.utf8)).map { String(format:"%02x", $0) }.joined()
        let result = try await authorize(model.endpoint("auth/google/start?desktop=" + challenge))
        if let reason = URLComponents(url:result,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "error"})?.value { throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:"Google sign-in could not finish (" + reason + ")."]) }
        guard result.host == "signin", let code = URLComponents(url:result,resolvingAgainstBaseURL:false)?.queryItems?.first(where: { $0.name == "code" })?.value else { throw URLError(.badServerResponse) }
        let _: Receipt = try await model.request("auth/desktop/exchange",["code":code,"verifier":verifier])
        await model.connect()
    }
    func link(model:Model,passphrase:String) async throws {
        struct Start:Decodable { let url:URL }
        let start:Start = try await model.request("signin/google/link",["passphrase":passphrase,"desktop":true])
        let result = try await authorize(start.url)
        guard result.host == "linked", let receipt = URLComponents(url:result,resolvingAgainstBaseURL:false)?.queryItems?.first(where:{$0.name == "receipt"})?.value else { throw URLError(.badServerResponse) }
        let _:Receipt = try await model.request("auth/desktop/finish-link",["receipt":receipt])
    }
    private func authorize(_ url:URL) async throws -> URL {
        defer { session = nil }
        return try await withCheckedThrowingContinuation { continuation in
            let lock = NSLock()
            var resumed = false
            func finish(_ result: Result<URL, Error>) {
                lock.lock()
                guard !resumed else { lock.unlock(); return }
                resumed = true
                lock.unlock()
                continuation.resume(with: result)
            }
            let auth = ASWebAuthenticationSession(url:url, callbackURLScheme:"kanobot-auth") { url, error in
                if let url { finish(.success(url)) }
                else { finish(.failure(error ?? URLError(.cancelled))) }
            }
            auth.presentationContextProvider = self
            session = auth
            if !auth.start() { finish(.failure(URLError(.cannotConnectToHost))) }
        }

    }
}

struct GoogleAccountPanel:View {
    @EnvironmentObject private var model:Model
    @State private var status:Value?
    @State private var editing = false
    @State private var action = ""
    @State private var pass = ""
    @State private var client = ""
    @State private var secret = ""
    @State private var busy = false
    func load() async {
        do { let response:Value = try await model.request("signin"); status = response["google"]; client = response["google"].string("clientId") }
        catch { if !Task.isCancelled { model.report(error) } }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:9) {
            Text("Ways to sign in").font(.headline)
            Text("Signed in as " + (model.workspace?.owner.name ?? "") + ". Signing in to Kano Bot does not give agents access to your connected apps.").foregroundStyle(.secondary)
            if let status {
                let linked = status["linked"].display != "null", configured = status["configured"].display == "true"
                HStack { Text("G").font(.system(size:17,weight:.semibold)).frame(width:32,height:32).background(Color.sidebar,in:RoundedRectangle(cornerRadius:0)); Text("Sign in with Google").fontWeight(.medium); Spacer(); Text(linked ? "On" : "Off").font(.caption.weight(.medium)).padding(.horizontal,8).padding(.vertical,4).background(Color.sidebar,in:RoundedRectangle(cornerRadius:0)) }.padding(10).detailSurface()
                Text(linked ? status["linked"].string("email") : configured ? "Choose the Google account that can sign in." : "Your passphrase is the current sign-in method.").foregroundStyle(.secondary)
                if editing {
                    Link("Google Cloud · OAuth clients",destination:URL(string:"https://console.cloud.google.com/auth/clients")!)
                    Text("Use a Web application client with these authorised redirect URIs.")
                    ForEach(Array(status["redirectUris"].elements.enumerated()),id:\.offset) { _, uri in Text(uri.display).textSelection(.enabled).font(.caption.monospaced()) }
                    TextField("Client ID",text:$client); SecureField("Client secret",text:$secret)
                    Button("Save Google client") { action = "save" }.disabled(client.isEmpty || (!configured && secret.isEmpty))
                    Button("Cancel editing") { editing = false; secret = "" }
                } else if !configured { Button("Set up Google sign-in") { editing = true } } else {
                    Button("Edit Google client") { editing = true }
                    Button(linked ? "Switch off Google sign-in" : "Link Google account") { action = linked ? "unlink" : "link" }
                    Button("Remove Google client") { action = "remove" }
                }
                if !action.isEmpty {
                    SecureField("Confirm your Kano Bot passphrase",text:$pass)
                    HStack { Button("Cancel") { pass = ""; action = "" }; Button("Continue") { Task { await confirm() } }.disabled(pass.isEmpty) }
                }
            } else { ProgressView() }
        }.disabled(busy).task { await load() }
    }
    func confirm() async {
        busy = true; defer { busy = false; pass = "" }
        do {
            switch action {
            case "save": let _:Receipt = try await model.request("signin/google",["clientId":client,"clientSecret":secret,"passphrase":pass],method:"PUT"); secret = ""
            case "link": try await model.googleAuth.link(model:model,passphrase:pass)
            case "remove","unlink": let _:Receipt = try await model.request("signin/google/" + action,["passphrase":pass])
            default: return
            }
            action = ""; editing = false; await load()
        } catch { model.report(error) }
    }
}
