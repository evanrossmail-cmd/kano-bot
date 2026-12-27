import SwiftUI

/// Code Mode on a scheduled routine: whether it has a script to reuse, and the script itself.
struct RoutineCode: View {
    let item: Item
    let discard: () -> Void
    @State private var expanded = false

    private var status: String {
        guard item.codeMode == true else { return item.codeMode == nil ? "" : "Code Mode off" }
        guard let script = item.script else { return "Code Mode on · a run can save a script to reuse" }
        if script.outdated { return "Code Mode on · instructions changed, so the next run writes a new script" }
        if script.runs == 0 { return "Code Mode on · script saved, used from the next run" }
        return "Code Mode on · script used " + (script.runs == 1 ? "once" : "\(script.runs) times")
    }

    var body: some View {
        // A service from before Code Mode does not send it.
        if !status.isEmpty { Text(status).font(.caption).foregroundStyle(.secondary) }
        if item.codeMode == true, let script = item.script {
            if script.lastOk == false, let error = script.lastError {
                Text("The saved script failed: " + error).font(.caption).foregroundStyle(.red)
            }
            DisclosureGroup("Saved script", isExpanded: $expanded) {
                VStack(alignment: .leading, spacing: 8) {
                    ScrollView {
                        Text(script.code).font(.caption.monospaced()).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(10)
                    }
                    .frame(maxHeight: 260).background(Color.canvas).border(Color.primary.opacity(0.1))
                    Button("Discard script", action: discard)
                }
            }
        }
    }
}

struct RoutineHistory:View {
    let item:Item
    @ChatModel var model: ChatStore
    @State private var expanded = false
    @State private var runs:[Value] = []
    var body:some View {
        DisclosureGroup("Execution history",isExpanded:$expanded) {
            if runs.isEmpty { Text("No finished runs recorded yet.").foregroundStyle(.secondary) }
            ForEach(runs,id:\.identifier) { run in
                VStack(alignment:.leading) { Text(run.string("status").capitalized).bold(); Text(run.string("summary")).textSelection(.enabled) }
            }
        }.task(id:expanded) {
            guard expanded, let owner = item.agentId else { return }
            do { runs = try await model.request("routines/\(item.id)/runs?agentId=\(owner)") }
            catch { if !Task.isCancelled { model.error = error.localizedDescription } }
        }
    }
}
