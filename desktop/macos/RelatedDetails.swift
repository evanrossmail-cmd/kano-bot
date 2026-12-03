import SwiftUI

struct RelatedDetails: View {
    @EnvironmentObject private var model: Model
    let data: Value
    let reload: () async -> Void
    @State private var focus = ""
    @State private var from = ""
    @State private var to = ""
    @State private var relation = "related to"
    @State private var reason = ""
    @State private var project = ""
    @State private var about = ""
    @State private var repo = ""
    @State private var decision = ""
    @State private var detail = ""
    @State private var projectID = ""
    @State private var removing = ""
    @State private var busy = false
    private var entities: [Value] { data["entities"].elements }
    private func key(_ item: Value) -> String { item.string("type") + ":" + item.identifier }
    private func ref(_ value: String) -> [String:String] { let parts = value.split(separator:":",maxSplits:1); return parts.count == 2 ? ["type":String(parts[0]),"id":String(parts[1])] : [:] }
    private func save(_ path: String, _ fields: [String:Any] = [:], _ method: String = "POST", then: @escaping () -> Void = {}) {
        guard !busy else { return }; busy = true
        Task { defer { busy = false }; do { let _:Receipt = try await model.request(path,fields,method:method); then(); await reload() } catch { model.error = error.localizedDescription } }
    }
    private func choices(_ title:String,_ selection:Binding<String>,empty:String,excluding:String = "") -> some View {
        SquareChoices(label:title,selection:selection,options:[(value:"",title:empty)] + entities.filter { key($0) != excluding }.map { (value:key($0),title:$0.string("type").capitalized + ": " + $0.string("label")) })
    }
    private var links: some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Links").font(.headline); choices("Show links for",$focus,empty:"Everything")
            let rows = data["links"].elements.filter { focus.isEmpty || key($0["from"]) == focus || key($0["to"]) == focus }
            if rows.isEmpty { Text("Nothing is linked here yet.").foregroundStyle(.secondary) }
            ForEach(rows,id:\.identifier) { row in
                VStack(alignment:.leading,spacing:4) { Text(row["from"].string("label") + " " + row.string("relation") + " " + row["to"].string("label")).bold(); Text(row.string("reason")); let source = row["source"]
                    Text(source.string("kind") == "owner" ? "Added by you" : source.string("kind") == "agent" ? "Suggested by " + (model.workspace?.agents.first(where:{$0.id == source.string("agentId")})?.name ?? "an agent") : "Added by Kano Bot").font(.caption).foregroundStyle(.secondary)
                    HStack { if row.string("status") == "suggested" { Button("Confirm link") { save("links/" + row.identifier,["status":"confirmed"],"PATCH") } }; if !source.string("chatId").isEmpty { Button("Where it came from") { model.destination = source.string("chatId") } }; Button("Remove link…") { removing = "links/" + row.identifier } }
                }; Divider()
            }
            DisclosureGroup("Link two items") { VStack(alignment:.leading) { choices("From",$from,empty:"Choose an item"); TextField("Relation",text:$relation); choices("To",$to,empty:"Choose another item",excluding:from); TextField("Why (optional)",text:$reason); Button("Create link") { save("links",["from":ref(from),"to":ref(to),"relation":relation,"reason":reason]) { from = ""; to = ""; relation = "related to"; reason = "" } }.disabled(from.isEmpty || to.isEmpty || from == to) }.padding(.top,4) }.onChange(of:from) { _,selected in if selected == to { to = "" } }
        }.roomCard()
    }
    private var projects: some View {
        VStack(alignment:.leading,spacing:8) {
            Text("Projects").font(.headline)
            if data["projects"].elements.isEmpty { Text("No projects yet.").foregroundStyle(.secondary) }
            ForEach(data["projects"].elements,id:\.identifier) { p in Text(p.string("name")).bold(); Text([p.string("description"),p.string("repoPath")].filter{!$0.isEmpty}.joined(separator:" · ")).textSelection(.enabled); HStack { Button("Show links") { focus = "project:" + p.identifier }; Button("Delete project…") { removing = "projects/" + p.identifier } }; Divider() }
            TextField("Project name",text:$project); TextField("Description (optional)",text:$about); TextField("Local git repository (optional)",text:$repo)
            Button("Create project") { save("projects",["name":project,"description":about,"repoPath":repo]) { project = ""; about = ""; repo = "" } }.disabled(project.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
        }.roomCard()
    }
    private var decisions: some View {
        VStack(alignment:.leading,spacing:8) {
            Text("Decisions").font(.headline)
            if data["decisions"].elements.isEmpty { Text("No decisions recorded yet.").foregroundStyle(.secondary) }
            ForEach(data["decisions"].elements,id:\.identifier) { row in Text(row.string("title")).bold(); Text(row.string("detail")); if let project = data["projects"].elements.first(where:{$0.identifier == row.string("projectId")}) { Text(project.string("name")).font(.caption) }; HStack { Button("Show links") { focus = "decision:" + row.identifier }; Button("Delete decision…") { removing = "decisions/" + row.identifier } }; Divider() }
            TextField("What was decided",text:$decision); TextField("Reason (optional)",text:$detail); SquareChoices(label:"Project",selection:$projectID,options:[(value:"",title:"No project")] + data["projects"].elements.map { (value:$0.identifier,title:$0.string("name")) })
            Button("Record decision") { save("decisions",["title":decision,"detail":detail,"projectId":projectID]) { decision = ""; detail = ""; projectID = "" } }.disabled(decision.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
        }.roomCard()
    }
    var body: some View { VStack(alignment:.leading,spacing:12) { links; projects; decisions }.disabled(busy).confirmationDialog("Remove this item?",isPresented:Binding(get:{!removing.isEmpty},set:{if !$0 { removing = "" }}),presenting:removing) { path in Button("Remove",role:.destructive) { save(path,[:],"DELETE") { if let id = path.split(separator:"/").last { if focus.hasSuffix(":" + id) { focus = "" }; if projectID == id { projectID = "" } } } } } }
}
