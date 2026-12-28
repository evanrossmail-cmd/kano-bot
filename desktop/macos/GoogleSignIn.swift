import SwiftUI

struct GoogleAccountPanel:View {
    @ChatModel private var model: ChatStore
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
            Text("Signed in as " + (model.workspace?.owner.name ?? "") + ". Signing in to Kanto Bot does not give agents access to your connected apps.").foregroundStyle(.secondary)
            if let status {
                let linked = status["linked"].display != "null", configured = status["configured"].display == "true"
                HStack { ServiceMark(id: "google", size: 22); Text("Sign in with Google").fontWeight(.medium); Spacer(); Text(linked ? "On" : "Off").font(.caption.weight(.medium)).padding(.horizontal,8).padding(.vertical,4).background(Color.sidebar,in:RoundedRectangle(cornerRadius:0)) }.padding(10).detailSurface()
                Text(linked ? status["linked"].string("email") : configured ? "Choose the Google account that can sign in." : "Your passphrase is the current sign-in method.").foregroundStyle(.secondary)
                if editing {
                    Link("Google Cloud · OAuth clients",destination:URL(string:"https://console.cloud.google.com/auth/clients")!)
                    Text("Use a Web application client with these authorised redirect URIs.")
                    ForEach(Array(status["redirectUris"].elements.enumerated()),id:\.offset) { _, uri in Text(uri.display).textSelection(.enabled).font(.caption.monospaced()) }
                    TextField("Client ID",text:$client).verbatimInput(); SecureField("Client secret",text:$secret)
                    FlowLayout(spacing:8) {
                        Button("Save Google client") { action = "save" }.disabled(client.isEmpty || (!configured && secret.isEmpty))
                        Button("Cancel editing") { editing = false; secret = "" }
                    }
                } else if !configured { Button("Set up Google sign-in") { editing = true } } else {
                    FlowLayout(spacing:8) {
                        Button("Edit Google client") { editing = true }
                        Button(linked ? "Switch off Google sign-in" : "Link Google account") { action = linked ? "unlink" : "link" }
                        Button("Remove Google client") { action = "remove" }
                    }
                }
                if !action.isEmpty {
                    SecureField("Confirm your Kanto Bot passphrase",text:$pass)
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
            case "link": try await model.linkGoogleAccount(passphrase: pass)
            case "remove","unlink": let _:Receipt = try await model.request("signin/google/" + action,["passphrase":pass])
            default: return
            }
            action = ""; editing = false; await load()
        } catch { model.report(error) }
    }
}
