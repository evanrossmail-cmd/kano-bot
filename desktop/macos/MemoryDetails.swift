import SwiftUI

struct HonchoDetails:View {
    @EnvironmentObject var model:Model
    @State private var settings:Value?
    @State private var workspace = ""
    @State private var address = ""
    @State private var who = ""
    @State private var files:Value?
    @State private var conclusions:Value?
    @State private var confirm:String?
    @State private var installing = false
    @State private var result = ""
    func read() async throws {
        let r:Value = try await model.request("memory/honcho")
        settings = r; workspace = r.string("workspace"); address = r.string("baseUrl")
    }
    func details() async throws {
        files = nil; conclusions = nil
        guard !who.isEmpty else { return }
        let picked = who, f:Value = try await model.request("memory/files/" + who)
        guard !Task.isCancelled, picked == who else { return }
        files = f
        if settings?["enabled"].display == "true" {
            let c:Value = try await model.request("memory/honcho/conclusions/" + who)
            if !Task.isCancelled, picked == who { conclusions = c }
        }
    }
    func perform(_ action:@escaping () async throws -> Void) {
        installing = true
        Task { defer { installing = false }; do { try await action(); try await read(); try await details() } catch { result = error.localizedDescription } }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            if let settings {
                DisclosureGroup("Long-term memory with Honcho") {
                    VStack(alignment:.leading) {
                        Text("When enabled, Kano sends memory and conversations to the configured Honcho workspace.").font(.caption)
                        Toggle("Use Honcho",isOn:Binding(get:{settings["enabled"].display == "true"},set:{ enabled in
                            perform { let _:Receipt = try await model.request("memory/honcho",["enabled":enabled],method:"PUT") }
                        }))
                        LabeledContent("Workspace") { TextField("Workspace",text:$workspace) }
                        LabeledContent("Honcho address") { TextField("Server address",text:$address) }
                        Button("Save settings") { perform { let _:Receipt = try await model.request("memory/honcho",["workspace":workspace,"baseUrl":address],method:"PUT") } }
                        if settings["plugin"]["installed"].display != "true" { Button("Install Honcho plugin…") { confirm = "install" } }
                    }
                }
            }
            DisclosureGroup("What an agent is given") {
                VStack(alignment:.leading) {
                    SquareChoices(label:"Agent",selection:$who,options:model.agentChoices())
                    if let files {
                        ForEach(["user","memory"],id:\.self) { key in
                            Text(key == "user" ? "About you · USER.md" : "Agent notes · MEMORY.md").bold()
                            Text(files.string(key).isEmpty ? "(empty)" : files.string(key)).font(.caption.monospaced()).textSelection(.enabled)
                        }
                    }
                    if let conclusions {
                        Text("Honcho conclusions").bold()
                        if !conclusions.string("error").isEmpty { Text(conclusions.string("error")) }
                        ForEach(conclusions["items"].elements,id:\.identifier) { row in
                            Text(row.string("content")); Button("Delete from Honcho…") { confirm = row.identifier }
                        }
                    }
                }
            }
            if !result.isEmpty { Text(result).textSelection(.enabled) }
        }.disabled(installing)
        .task { do { try await read() } catch { if !Task.isCancelled { result = error.localizedDescription } } }
        .task(id:who) { do { try await details() } catch { if !Task.isCancelled { result = error.localizedDescription } } }
        .confirmationDialog(confirm == "install" ? "Install the third-party Honcho plugin for your agents?" : "Delete this conclusion from Honcho?",isPresented:Binding(get:{confirm != nil},set:{if !$0 { confirm = nil }}),presenting:confirm) { item in
            if item == "install" { Button("Download and install") { perform {
                let r:Value = try await model.request("memory/honcho/install-plugin",["confirm":true])
                result = r["ok"].display == "true" ? "Plugin installed." : r["results"].elements.filter{$0["ok"].display != "true"}.map{$0.string("output")}.joined(separator:"\n")
            } } } else { Button("Delete",role:.destructive) { perform { let _:Receipt = try await model.request("memory/honcho/conclusions/" + item,method:"DELETE") } } }
        }
    }
}
