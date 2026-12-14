import SwiftUI

struct RoutineHistory:View {
    let item:Item
    @EnvironmentObject var model:Model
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
