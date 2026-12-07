import SwiftUI

// Use the same change IDs, previews and conflict policy as the web history view.
struct HistoryDetails: View {
    struct Change: Decodable, Identifiable {
        struct Actor: Decodable { let name: String }
        let id, action, targetLabel, reason: String
        let restorable, hasDiff: Bool
        let at: Double, undoneAt: Double?
        let actor: Actor, restoreNote: String?
    }
    struct Preview: Decodable, Identifiable { let change: Change, canRestore, conflict: Bool, note: String; var id: String { change.id } }
    struct Diff: Decodable { let id: String, before, after: String? }
    struct Result: Decodable, Identifiable { let id, message: String; let ok: Bool }
    @EnvironmentObject private var model: Model
    @State private var kind = ""
    @State private var picked = Set<String>()
    @State private var included = Set<String>()
    @State private var overwrite = Set<String>()
    @State private var changes: [Change]?
    private struct UndoPreviewSheet: Identifiable {
        let id = UUID()
        let rows: [Preview]
    }
    @State private var previewSheet: UndoPreviewSheet?
    @State private var results: [Result] = []
    @State private var diff: Diff?
    @State private var busy = false
    @State private var loadError = ""
    private let kinds = [("","Everything"),("document","Documents"),("file","Files"),("task","Tasks"),("goal","Goals"),("fact","Memory"),("agent","Agents"),("rule","Rules"),("routine","Routines"),("external","Outside actions"),("link","Links")]
    private func load() async {
        let selected = kind
        loadError = ""
        do { let fresh:[Change] = try await model.request("history?limit=150&targetType=" + selected); guard !Task.isCancelled && selected == kind else { return }; changes = fresh; picked.formIntersection(fresh.filter{$0.restorable && $0.undoneAt == nil}.map(\.id)) } catch { if !Task.isCancelled { loadError = error.localizedDescription; model.error = error.localizedDescription } }
    }
    private func run(_ op: @escaping () async throws -> Void) { guard !busy else { return }; busy = true; Task { defer { busy = false }; do { try await op() } catch { model.error = error.localizedDescription } } }
    private func membership(_ id:String,in set:Binding<Set<String>>) -> Binding<Bool> { Binding(get:{set.wrappedValue.contains(id)},set:{ on in var ids = set.wrappedValue; if on {ids.insert(id)} else {ids.remove(id)}; set.wrappedValue = ids }) }
    private func review() { run { let rows:[Preview] = try await model.request("history/preview-undo",["ids":(changes ?? []).map(\.id).filter{picked.contains($0)}]); included = Set(rows.filter(\.canRestore).map(\.id)); overwrite = []; results = []; previewSheet = UndoPreviewSheet(rows: rows) } }
    private func restore(_ rows:[Preview]) { run {
        let excluded = rows.filter { !included.contains($0.id) || ($0.conflict && !overwrite.contains($0.id)) }.map(\.id)
        results = try await model.request("history/undo",["ids":rows.map(\.id),"exclude":excluded,"overwriteLater":Array(overwrite.intersection(included))]); previewSheet = nil; picked = []; diff = nil; await load()
    } }
    private func reviewView(_ rows:[Preview]) -> some View {
        VStack(alignment:.leading,spacing:12) { Text("Review undo").font(.title2.bold()); ScrollView { VStack(alignment:.leading,spacing:10) { ForEach(rows) { row in
            Text(row.change.targetLabel).bold(); Text(row.note); if row.canRestore { Toggle("Include",isOn:membership(row.id,in:$included)); if row.conflict && included.contains(row.id) { Toggle("Discard the later edit and restore this version",isOn:membership(row.id,in:$overwrite)) } }; Divider()
        } }.frame(maxWidth:.infinity,alignment:.leading) }; HStack { Button("Cancel") { previewSheet = nil }.keyboardShortcut(.cancelAction); Spacer(); Button("Put these back") { restore(rows) }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(!rows.contains{ $0.canRestore && included.contains($0.id) && (!$0.conflict || overwrite.contains($0.id)) }) } }.settingsTypography().padding(22).background(Color.detailBody).frame(minWidth:520,idealWidth:620,minHeight:360,idealHeight:460).disabled(busy)
    }
    @ViewBuilder private func entry(_ row:Change) -> some View {
        VStack(alignment:.leading,spacing:5) {
            Toggle(isOn:membership(row.id,in:$picked)) { Text(row.actor.name + " · " + row.action.capitalized + " · " + row.targetLabel).font(.headline) }.disabled(!row.restorable || row.undoneAt != nil).accessibilityLabel("Select " + row.targetLabel)
            Text(Date(timeIntervalSince1970:row.at/1000).formatted() + (row.reason.isEmpty ? "" : " · " + row.reason)).font(.caption).foregroundStyle(.secondary)
            if row.undoneAt != nil { Text("Already undone").font(.caption) } else if !row.restorable { Text(row.restoreNote ?? "Cannot be reversed").font(.caption) }
            if row.hasDiff { Button(diff?.id == row.id ? "Hide comparison" : "Compare") { if diff?.id == row.id { diff = nil } else { run { diff = try await model.request("history/" + row.id) } } } }
            if let diff, diff.id == row.id { Text("Before").bold(); Text(diff.before ?? "(did not exist)").textSelection(.enabled); Text("After").bold(); Text(diff.after ?? "(removed)").textSelection(.enabled) }
        }; Divider()
    }
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            VStack(alignment:.leading) { SquareChoices(label:"Kind of change",selection:$kind,options:kinds.map { ($0.0,$0.1) }); Button("Refresh") { run { await load() } } }
            if !results.isEmpty { Text("\(results.filter(\.ok).count) put back").bold(); ForEach(results.filter{!$0.ok}) { Text($0.message) } }
            if !picked.isEmpty { HStack { Text("\(picked.count) selected"); Button("Preview undo",action:review); Button("Clear") { picked = [] } } }
            if let changes { if changes.isEmpty { Text("No changes recorded here yet.").foregroundStyle(.secondary) }; ForEach(changes) { entry($0) } }
            else if !loadError.isEmpty { Text(loadError).foregroundStyle(.secondary); Button("Retry") { Task { await load() } } }
            else { ProgressView() }
        }.disabled(busy).task(id:kind) { picked = []; results = []; diff = nil; previewSheet = nil; changes = nil; await load() }.sheet(item:$previewSheet) { reviewView($0.rows) }
    }
}
