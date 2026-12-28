import SwiftUI

enum WorkspaceHost {
    static let key = "kano.remoteWorkspaceOrigin"
    static func api(_ address:String) -> URL? {
        guard var parts = URLComponents(string:address.trimmingCharacters(in:.whitespacesAndNewlines)),
              parts.scheme?.lowercased() == "https", let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil, parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/" else { return nil }
        parts.path = "/api/"; return parts.url
    }
}

struct WorkspaceHostSettings: View {
    @State private var address = UserDefaults.standard.string(forKey:WorkspaceHost.key) ?? ""
    @State private var local = (UserDefaults.standard.string(forKey:WorkspaceHost.key) ?? "").isEmpty
    @State private var note = ""
    @State private var testing = false

    private func testConnection() {
        let target: URL
        if local {
            target = URL(string: "http://localhost:8787/api/health")!
        } else if let apiUrl = WorkspaceHost.api(address) {
            target = apiUrl.appendingPathComponent("health")
        } else {
            note = "Enter an HTTPS address without a path or sign-in details."
            return
        }
        testing = true
        note = "Testing \(target.absoluteString)…"
        Task {
            defer { testing = false }
            do {
                var req = URLRequest(url: target)
                req.timeoutInterval = 8
                let (_, res) = try await URLSession.shared.data(for: req)
                let code = (res as? HTTPURLResponse)?.statusCode ?? 0
                if (200..<300).contains(code) {
                    note = "Connected! Server answered OK (\(code))."
                } else {
                    note = "Server responded with HTTP \(code)."
                }
            } catch {
                note = "Could not reach server: \(error.localizedDescription)"
            }
        }
    }

    var body: some View {
        VStack(alignment:.leading,spacing:14) {
            Text("Workspace connection").font(.title2.bold())
            SquareSegments(label:"Workspace",selection:$local,options:[(true,"This Mac"),(false,"Another Mac")])
            if local { Text("Use the Kanto service installed on this Mac.") }
            else { Text("Enter your Mac mini’s private HTTPS address. You’ll sign in to the workspace on that Mac."); TextField("https://mac-mini.example.ts.net",text:$address) }
            HStack(spacing: 8) {
                Button("Test connection") { testConnection() }.disabled(testing)
                Button("Save connection") {
                    if local { UserDefaults.standard.removeObject(forKey:WorkspaceHost.key) }
                    else if let url = WorkspaceHost.api(address) { UserDefaults.standard.set(url.deletingLastPathComponent().absoluteString,forKey:WorkspaceHost.key) }
                    else { note = "Enter an HTTPS address without a path or sign-in details."; return }
                    note = "Saved. Quit and reopen Kanto Bot to use this connection."
                }
            }
            if !note.isEmpty { Text(note).foregroundStyle(.secondary) }
        }.padding(24).frame(width:440)
    }
}
