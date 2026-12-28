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
    @ChatModel private var model: ChatStore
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
    @State private var filterOpen = false
    private let kinds = [("","Everything"),("document","Documents"),("file","Files"),("task","Tasks"),("goal","Goals"),("fact","Memory"),("agent","Agents"),("rule","Rules"),("routine","Routines"),("external","Outside actions"),("link","Links")]
    private var activeKindLabel: String { kinds.first { $0.0 == kind }?.1 ?? "Everything" }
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
        } }.frame(maxWidth:.infinity,alignment:.leading) }; HStack { Button("Cancel") { previewSheet = nil }.keyboardShortcut(.cancelAction); Spacer(); Button("Put these back") { restore(rows) }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(!rows.contains{ $0.canRestore && included.contains($0.id) && (!$0.conflict || overwrite.contains($0.id)) }) } }.settingsTypography().padding(22).background(Color.detailBody).disabled(busy)
    }
    @ViewBuilder private func entry(_ row:Change) -> some View {
        VStack(alignment:.leading,spacing:5) {
            ActionRow(centered:false) {
                Toggle(isOn:membership(row.id,in:$picked)) {
                    VStack(alignment:.leading,spacing:2) {
                        Text(row.actor.name + " · " + row.action.capitalized + " · " + row.targetLabel).font(.system(size:13.5,weight:.medium))
                        Text(Date(timeIntervalSince1970:row.at/1000).formatted() + (row.reason.isEmpty ? "" : " · " + row.reason)).font(.caption).foregroundStyle(.secondary)
                    }.frame(maxWidth:.infinity,alignment:.leading)
                }.disabled(!row.restorable || row.undoneAt != nil).accessibilityLabel("Select " + row.targetLabel)
            } actions: {
                if row.hasDiff {
                    Button(diff?.id == row.id ? "Hide diff" : "Compare") {
                        if diff?.id == row.id { diff = nil } else { run { diff = try await model.request("history/" + row.id) } }
                    }
                }
            }
            if row.undoneAt != nil { Text("Already undone").font(.caption2.monospaced()).foregroundStyle(.secondary) }
            else if !row.restorable { Text(row.restoreNote ?? "Cannot be reversed").font(.caption2).foregroundStyle(.secondary) }
            if let diff, diff.id == row.id {
                VStack(alignment:.leading,spacing:4) {
                    Text("Before").font(.caption.bold())
                    Text(diff.before ?? "(did not exist)").font(.caption.monospaced()).textSelection(.enabled)
                    Text("After").font(.caption.bold())
                    Text(diff.after ?? "(removed)").font(.caption.monospaced()).textSelection(.enabled)
                }.padding(10).background(Color.canvas).border(Color.primary.opacity(0.15))
            }
        }.padding(.horizontal,14).padding(.vertical,10)
    }
    var body: some View {
        VStack(alignment:.leading,spacing:10) {
            ActionRow {
                FlowLayout(spacing:8) {
                Button(kind.isEmpty ? (filterOpen ? "Hide filter" : "Filter") : "Filter: \(activeKindLabel)") {
                    filterOpen.toggle()
                }.buttonStyle(RoomControlStyle(primary:!kind.isEmpty))
                if !kind.isEmpty {
                    Button("Clear") { kind = "" }
                }
                }
            } actions: {
                Button("Refresh") { run { await load() } }
            }
            if filterOpen {
                SquareChoices(label:"Kind of change",selection:$kind,options:kinds.map { ($0.0,$0.1) })
                    .padding(12).detailSurface()
            }
            if !results.isEmpty {
                VStack(alignment:.leading,spacing:4) {
                    Text("\(results.filter(\.ok).count) put back").bold()
                    ForEach(results.filter{!$0.ok}) { Text($0.message).font(.caption) }
                }.padding(12).detailSurface()
            }
            if !picked.isEmpty {
                ActionRow {
                    Text("\(picked.count) selected").font(.caption.monospaced())
                } actions: {
                    Button("Preview undo",action:review).buttonStyle(RoomControlStyle(primary:true))
                    Button("Clear") { picked = [] }
                }.padding(10).detailSurface()
            }
            if let changes {
                if changes.isEmpty {
                    EmptyStateCard(
                        symbol: "clock.arrow.circlepath",
                        title: "No changes recorded here yet",
                        detail: "Edits, deletions and restorations appear here so you can undo them.",
                        compact: true
                    )
                } else {
                    VStack(alignment:.leading,spacing:0) {
                        ForEach(Array(changes.enumerated()),id:\.element.id) { idx, row in
                            if idx > 0 { Divider() }
                            entry(row)
                        }
                    }.detailSurface()
                }
            }
            else if !loadError.isEmpty { Text(loadError).foregroundStyle(.secondary); Button("Retry") { Task { await load() } } }
            else { ProgressView() }
        }.disabled(busy).task(id:kind) { picked = []; results = []; diff = nil; previewSheet = nil; changes = nil; await load() }.sheet(item:$previewSheet) { reviewView($0.rows) }
    }
}
