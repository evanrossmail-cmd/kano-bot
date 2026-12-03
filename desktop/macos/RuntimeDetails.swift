import SwiftUI

struct RuntimeDetails:View {
    let report:Value
    let reload:() async -> Void
    @EnvironmentObject var model:Model
    @State private var existing:Value?
    @State private var updateInfo:Value?
    @State private var logs:String?
    @State private var source = "kano"
    @State private var confirm:String?
    @State private var note = ""
    @State private var busy = false
    func run(_ action:@escaping () async throws -> Void) {
        busy = true
        Task { defer { busy = false }; do { try await action() } catch { note = error.localizedDescription } }
    }
    func restart(force:Bool) async {
        do {
            let r:Value = try await model.request("runtime/restart-gateway",["force":force])
            note = r["ok"].display == "true" ? "The Hermes gateway is answering." : "Hermes has not restarted. Check the gateway log."
            await reload()
        } catch { note = error.localizedDescription; if (error as NSError).code == 409 { confirm = "interrupt" } }
    }
    func applyUpdate(force:Bool) async {
        do {
            let r:Value = try await model.request("runtime/update/apply",["force":force])
            note = r.string("message").isEmpty ? "Updated and restarting server…" : r.string("message")
            try? await Task.sleep(for:.seconds(4))
            await reload()
            updateInfo = try? await model.request("runtime/update")
        } catch {
            note = error.localizedDescription
            if (error as NSError).code == 409 { confirm = "update-force" }
        }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:12) {
            let runtime = report["hermes"]
            LabeledContent("Hermes version",value:runtime.string("version"))
            Text(runtime["pinMatches"].display == "true" ? "Matches pinned " + runtime.string("pinnedTag") : "Expected " + runtime.string("pinnedTag")).font(.caption)
            Text(runtime.string("commit")).font(.caption.monospaced()).textSelection(.enabled)
            LabeledContent("Gateway",value:runtime.string("gateway"))
            Button("Restart Hermes gateway") { confirm = "restart" }
            if let u = updateInfo {
                VStack(alignment:.leading,spacing:8) {
                    Text("Server Updates (GitHub)").font(.headline)
                    let branch = u.string("branch")
                    let commit = u.string("commit")
                    let remote = u.string("remoteUrl")
                    let behind = Int(Double(u["behindCount"].display) ?? 0)
                    let dirty = u["dirty"].display == "true"
                    LabeledContent("Branch / commit",value:(branch.isEmpty ? "–" : branch) + " · " + (commit.isEmpty ? "–" : commit))
                    LabeledContent("Remote",value:remote.isEmpty ? "Not connected" : remote)
                    LabeledContent("Status",value:behind > 0 ? "\(behind) update(s) ready (\(u.string("latestCommit")))" : (remote.isEmpty ? "Local repo" : "Up to date"))
                    if dirty { Text("Server has uncommitted local edits.").font(.caption).foregroundStyle(.orange) }
                    Text("Updates only pull code & rebuild; your API keys, Connected Apps, chats, and Vault in ~/.kanobot are never touched.").font(.caption).foregroundStyle(.secondary)
                    HStack(spacing:8) {
                        Button("Check for updates") {
                            run {
                                let fresh:Value = try await model.request("runtime/update/check",[:])
                                updateInfo = fresh
                                let b = Int(Double(fresh["behindCount"].display) ?? 0)
                                note = b > 0 ? "\(b) update(s) ready on GitHub (\(fresh.string("latestCommit")))." : "Server is up to date (\(fresh.string("commit")))."
                            }
                        }.disabled(remote.isEmpty)
                        Button(behind > 0 ? "Update & restart (\(behind) new)" : "Pull, rebuild & restart") {
                            confirm = "update"
                        }.disabled(remote.isEmpty || dirty || u["updating"].display == "true")
                    }
                }.roomCard()
            }
            ForEach(Array(report["agents"].elements.enumerated()),id:\.offset) { _, agent in
                DisclosureGroup(agent.string("name") + " · " + agent.string("profile")) {
                    Text(agent.string("provider") + " / " + agent.string("model"))
                    Text(agent["reachable"].display == "true" ? "Reachable" : "Unreachable")
                    Text(agent["bridgeEnabled"].display == "true" ? "Kano tools connected" : "Kano tools unavailable")
                    if !agent.string("error").isEmpty { Text(agent.string("error")) }
                }
            }
            DisclosureGroup("Kano Bot") {
                LabeledContent("Version",value:report["kano"].string("version"))
                LabeledContent("Timezone",value:report["kano"].string("timezone"))
                let sec = report["secrets"]
                if !sec.string("backend").isEmpty {
                    LabeledContent("Secret storage",value:sec.string("backend") + " (" + sec["encryptedCount"].display + " keys)")
                }
                Text(report["kano"].string("home")).textSelection(.enabled)
                ForEach(report["integrations"].elements,id:\.identifier) { row in LabeledContent(row.string("name"),value:row.string("health")) }
            }
            DisclosureGroup("Logs") {
                SquareChoices(label:"Log",selection:$source,options:[("kano","Kano Bot"),("gateway","Hermes gateway")]).onChange(of:source) { _,_ in logs = nil }
                Button("Read recent log") { run {
                    let r:Value = try await model.request("runtime/logs?which=" + source)
                    logs = r.string("text").isEmpty ? "No log entries." : r.string("text")
                } }
                if let logs { Text(logs).font(.caption.monospaced()).textSelection(.enabled) }
            }
            if let existing {
                DisclosureGroup("Another Hermes on this Mac") {
                    Text(existing.string("note")); Text(existing.string("home")).textSelection(.enabled)
                    if !existing["memoryFiles"].elements.isEmpty { Button("Back up and import memory notes") { confirm = "import" } }
                }
            }
            if !note.isEmpty { Text(note).textSelection(.enabled) }
        }.disabled(busy).task {
            do { existing = try await model.request("runtime/existing-hermes") } catch { if !Task.isCancelled { note = error.localizedDescription } }
            updateInfo = try? await model.request("runtime/update")
        }
        .confirmationDialog(
            confirm == "import" ? "Back up this installation and import its memory notes?"
            : confirm == "interrupt" ? "Interrupt working agents and restart Hermes?"
            : confirm == "update-force" ? "Agents are working. Pull from GitHub, rebuild, and restart the Kano server anyway?"
            : confirm == "update" ? "Pull latest code from GitHub, rebuild, and restart the Kano server?"
            : "Restart the Hermes gateway?",
            isPresented:Binding(get:{confirm != nil},set:{if !$0 { confirm = nil }}),
            presenting:confirm
        ) { choice in
            if choice == "import" { Button("Back up and import") { run {
                let r:Value = try await model.request("runtime/existing-hermes/import",["confirm":true])
                note = r["imported"].display + " notes imported. Backup at " + r.string("backup")
                existing = try await model.request("runtime/existing-hermes")
            } } }
            else if choice == "update" || choice == "update-force" { Button("Update & restart",role:.destructive) { run { await applyUpdate(force:choice == "update-force") } } }
            else { Button(choice == "interrupt" ? "Interrupt and restart" : "Restart",role:.destructive) { run { await restart(force:choice == "interrupt") } } }
        }
    }
}
