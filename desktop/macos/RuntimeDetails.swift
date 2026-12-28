import SwiftUI

struct RuntimeDetails:View {
    let report:Value
    let reload:() async -> Void
    @ChatModel var model: ChatStore
    @State private var existing:Value?
    @State private var updateInfo:Value?
    @State private var logs:String?
    @State private var source = "kano"
    @State private var tab = "status"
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
    @ViewBuilder
    private func agentRow(_ agent:Value) -> some View {
        let ok = agent["reachable"].display == "true"
        let modelLine = "\(agent.string("provider")) / \(agent.string("model"))"
        let bridgeLine = agent["bridgeEnabled"].display == "true" ? "Kanto tools connected" : "Kanto tools unavailable"
        let errLine = agent.string("error")
        DisclosureGroup {
            VStack(alignment:.leading,spacing:4) {
                HStack(spacing:6) {
                    if !agent.string("provider").isEmpty { ServiceMark(id:agent.string("provider"), kind:.provider, size:16) }
                    Text(modelLine).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
                Text(bridgeLine).font(.caption).foregroundStyle(.secondary)
                if !errLine.isEmpty { Text(errLine).font(.caption).foregroundStyle(.red) }
            }.padding(.top,4)
        } label: {
            HStack(spacing:8) {
                VStack(alignment:.leading,spacing:2) {
                    Text(agent.string("name")).font(.system(size:13,weight:.medium))
                    Text(agent.string("profile")).font(.caption).foregroundStyle(.secondary)
                }.multilineTextAlignment(.leading)
                Spacer(minLength:8)
                Text(ok ? "Reachable" : "Unreachable").font(.caption.monospaced()).foregroundStyle(ok ? Color.secondary : Color.red).lineLimit(1).fixedSize()
            }
        }.padding(.horizontal,14).padding(.vertical,10)
    }

    @ViewBuilder
    private var statusTab:some View {
        let runtime = report["hermes"]
        let agents = report["agents"].elements
        let pinMatches = runtime["pinMatches"].display == "true"
        let pinLine = (pinMatches ? "Matches pinned " : "Expected ") + runtime.string("pinnedTag")
        let commitText = runtime.string("commit")

        VStack(alignment:.leading,spacing:8) {
            ActionRow {
                    Text("# Hermes gateway").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                    HStack(spacing:8) {
                        Text(runtime.string("version").isEmpty ? "Hermes" : runtime.string("version")).font(.system(size:14,weight:.semibold,design:.monospaced))
                        Text(runtime.string("gateway")).font(.caption).foregroundStyle(.secondary)
                    }
            } actions: {
                Button("Restart gateway") { confirm = "restart" }.buttonStyle(RoomControlStyle())
            }
            Text(pinLine).font(.caption).foregroundStyle(.secondary)
            if !commitText.isEmpty {
                Text(commitText).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
            }
        }.padding(14).detailSurface()

        VStack(alignment:.leading,spacing:0) {
            Text("# Agents (\(agents.count))").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                .padding(.horizontal,14).padding(.top,12).padding(.bottom,8)
            if agents.isEmpty {
                Text("No agents registered.").font(.caption).foregroundStyle(.secondary).padding(.horizontal,14).padding(.bottom,12)
            } else {
                ForEach(Array(agents.enumerated()),id:\.offset) { index, agent in
                    if index > 0 { Divider() }
                    agentRow(agent)
                }
            }
        }.detailSurface()

        DisclosureGroup("Kanto Bot installation") {
            VStack(alignment:.leading,spacing:6) {
                LabeledContent("Version",value:report["kano"].string("version"))
                LabeledContent("Timezone",value:report["kano"].string("timezone"))
                let sec = report["secrets"]
                if !sec.string("backend").isEmpty {
                    let secValue = "\(sec.string("backend")) (\(sec["encryptedCount"].display) keys)"
                    LabeledContent("Secret storage",value:secValue)
                }
                Text(report["kano"].string("home")).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                ForEach(report["integrations"].elements,id:\.identifier) { row in
                    LabeledContent {
                        Text(row.string("health"))
                    } label: {
                        HStack(spacing:6) {
                            ServiceMark(id:row.string("id"), size:16)
                            Text(row.string("name"))
                        }
                    }
                }
            }.padding(.top,6)
        }.padding(14).detailSurface()

        if let existing {
            DisclosureGroup("Another Hermes on this Mac") {
                VStack(alignment:.leading,spacing:8) {
                    Text(existing.string("note")).font(.caption).foregroundStyle(.secondary)
                    Text(existing.string("home")).font(.caption.monospaced()).textSelection(.enabled)
                    if !existing["memoryFiles"].elements.isEmpty {
                        Button("Back up and import memory notes") { confirm = "import" }.buttonStyle(RoomControlStyle())
                    }
                }.padding(.top,6)
            }.padding(14).detailSurface()
        }
    }

    @ViewBuilder
    private var updatesTab:some View {
        if let u = updateInfo {
            let branch = u.string("branch")
            let commit = u.string("commit")
            let remote = u.string("remoteUrl")
            let behind = Int(Double(u["behindCount"].display) ?? 0)
            let dirty = u["dirty"].display == "true"
            let branchCommit = "\(branch.isEmpty ? "–" : branch) · \(commit.isEmpty ? "–" : commit)"
            let statusValue = behind > 0 ? "\(behind) \(behind == 1 ? "update" : "updates") ready (\(u.string("latestCommit")))" : (remote.isEmpty ? "Local repo" : "Up to date")
            VStack(alignment:.leading,spacing:8) {
                Text("# Server updates (GitHub)").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
                LabeledContent("Branch / commit",value:branchCommit)
                LabeledContent("Remote",value:remote.isEmpty ? "Not connected" : remote)
                LabeledContent("Status",value:statusValue)
                if dirty { Text("Server has uncommitted local edits.").font(.caption).foregroundStyle(.orange) }
                Text("Updates only pull code & rebuild; your API keys, Connected Apps, chats, and Vault in ~/.kanobot are never touched.").font(.caption).foregroundStyle(.secondary)
                FlowLayout(spacing:8) {
                    Button("Check for updates") {
                        run {
                            let fresh:Value = try await model.request("runtime/update/check",[:])
                            updateInfo = fresh
                            let b = Int(Double(fresh["behindCount"].display) ?? 0)
                            note = b > 0 ? "\(b) \(b == 1 ? "update" : "updates") ready on GitHub (\(fresh.string("latestCommit")))." : "Server is up to date (\(fresh.string("commit")))."
                        }
                    }.buttonStyle(RoomControlStyle()).disabled(remote.isEmpty)
                    Button(behind > 0 ? "Update & restart (\(behind) new)" : "Pull, rebuild & restart") {
                        confirm = "update"
                    }.buttonStyle(RoomControlStyle(primary:behind > 0)).disabled(remote.isEmpty || dirty || u["updating"].display == "true")
                }
            }.padding(14).detailSurface()
        }

        VStack(alignment:.leading,spacing:10) {
            Text("# Logs").font(.system(size:11,weight:.medium,design:.monospaced)).foregroundStyle(.secondary)
            ActionRow {
                SquareSegments(label:"Log source",selection:$source,options:[("kano","Kanto Bot"),("gateway","Hermes gateway")])
                    .onChange(of:source) { _,_ in logs = nil }
            } actions: {
                Button("Read recent log") { run {
                    let r:Value = try await model.request("runtime/logs?which=" + source)
                    logs = r.string("text").isEmpty ? "No log entries." : r.string("text")
                } }.buttonStyle(RoomControlStyle())
            }
            if let logs {
                Text(logs).font(.caption.monospaced()).textSelection(.enabled)
                    .frame(maxWidth:.infinity,alignment:.leading)
                    .padding(10).background(Color.canvas).border(Color.primary.opacity(0.18))
            }
        }.padding(14).detailSurface()
    }

    var body:some View {
        let behindCount = Int(Double(updateInfo?["behindCount"].display ?? "0") ?? 0)
        let updatesLabel = behindCount > 0 ? "Updates (\(behindCount)) & Logs" : "Updates & Logs"
        VStack(alignment:.leading,spacing:12) {
            SquareSegments(label:"Runtime view",selection:$tab,options:[
                ("status","Status & Agents"),
                ("updates",updatesLabel)
            ])

            if !note.isEmpty {
                Text(note).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }

            if tab == "status" {
                statusTab
            } else {
                updatesTab
            }
        }.disabled(busy).task {
            do { existing = try await model.request("runtime/existing-hermes") } catch { if !Task.isCancelled { note = error.localizedDescription } }
            updateInfo = try? await model.request("runtime/update")
        }
        .confirmationDialog(
            confirm == "import" ? "Back up this installation and import its memory notes?"
            : confirm == "interrupt" ? "Interrupt working agents and restart Hermes?"
            : confirm == "update-force" ? "Agents are working. Pull from GitHub, rebuild, and restart the Kanto server anyway?"
            : confirm == "update" ? "Pull latest code from GitHub, rebuild, and restart the Kanto server?"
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
