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
    @State private var filterOpen = false
    @State private var addLinkOpen = false
    @State private var addProjectOpen = false
    @State private var addDecisionOpen = false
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
        let rows = data["links"].elements.filter { focus.isEmpty || key($0["from"]) == focus || key($0["to"]) == focus }
        return VStack(alignment:.leading,spacing:10) {
            HStack {
                Text("# Links (\(rows.count))").font(.systemLabel).foregroundStyle(.secondary)
                Spacer()
                if !focus.isEmpty {
                    Button("Clear filter") { focus = "" }
                }
                Button(filterOpen ? "Hide filter" : "Filter") { filterOpen.toggle() }
                Button(addLinkOpen ? "Close" : "+ New link") { addLinkOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!addLinkOpen))
            }
            if filterOpen {
                choices("Show links for",$focus,empty:"Everything")
            }
            if addLinkOpen {
                VStack(alignment:.leading,spacing:8) {
                    choices("From",$from,empty:"Choose an item")
                    TextField("Relation",text:$relation)
                    choices("To",$to,empty:"Choose another item",excluding:from)
                    TextField("Why (optional)",text:$reason)
                    Button("Create link") { save("links",["from":ref(from),"to":ref(to),"relation":relation,"reason":reason]) { from = ""; to = ""; relation = "related to"; reason = ""; addLinkOpen = false } }
                        .buttonStyle(RoomControlStyle(primary:true))
                        .disabled(from.isEmpty || to.isEmpty || from == to)
                }
                .padding(12)
                .background(Color.canvas)
                .border(Color.primary.opacity(0.15))
                .onChange(of:from) { _,selected in if selected == to { to = "" } }
            }
            if rows.isEmpty {
                Text("Nothing is linked here yet.").font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(Array(rows.enumerated()),id:\.element.identifier) { idx, row in
                    if idx > 0 { Divider() }
                    VStack(alignment:.leading,spacing:4) {
                        HStack(alignment:.top,spacing:8) {
                            VStack(alignment:.leading,spacing:2) {
                                Text(row["from"].string("label") + " " + row.string("relation") + " " + row["to"].string("label")).font(.system(size:13.5,weight:.semibold))
                                if !row.string("reason").isEmpty { Text(row.string("reason")).font(.caption).foregroundStyle(.secondary) }
                                let source = row["source"]
                                Text(source.string("kind") == "owner" ? "Added by you" : source.string("kind") == "agent" ? "Suggested by " + (model.workspace?.agents.first(where:{$0.id == source.string("agentId")})?.name ?? "an agent") : "Added by Kano Bot")
                                    .font(.caption2).foregroundStyle(.secondary)
                            }
                            Spacer()
                            HStack(spacing:6) {
                                if row.string("status") == "suggested" { Button("Confirm") { save("links/" + row.identifier,["status":"confirmed"],"PATCH") } }
                                if !row["source"].string("chatId").isEmpty { Button("Source") { model.destination = row["source"].string("chatId") } }
                                Button("Remove") { removing = "links/" + row.identifier }
                            }
                        }
                    }
                }
            }
        }.padding(14).detailSurface()
    }
    private var projects: some View {
        let items = data["projects"].elements
        return VStack(alignment:.leading,spacing:10) {
            HStack {
                Text("# Projects (\(items.count))").font(.systemLabel).foregroundStyle(.secondary)
                Spacer()
                Button(addProjectOpen ? "Close" : "+ New project") { addProjectOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!addProjectOpen))
            }
            if addProjectOpen {
                VStack(alignment:.leading,spacing:8) {
                    TextField("Project name",text:$project)
                    TextField("Description (optional)",text:$about)
                    TextField("Local git repository (optional)",text:$repo)
                    Button("Create project") { save("projects",["name":project,"description":about,"repoPath":repo]) { project = ""; about = ""; repo = ""; addProjectOpen = false } }
                        .buttonStyle(RoomControlStyle(primary:true))
                        .disabled(project.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                }.padding(12).background(Color.canvas).border(Color.primary.opacity(0.15))
            }
            if items.isEmpty {
                Text("No projects yet.").font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(Array(items.enumerated()),id:\.element.identifier) { idx, p in
                    if idx > 0 { Divider() }
                    HStack(alignment:.top,spacing:8) {
                        VStack(alignment:.leading,spacing:2) {
                            Text(p.string("name")).font(.system(size:13.5,weight:.semibold))
                            let meta = [p.string("description"),p.string("repoPath")].filter{!$0.isEmpty}.joined(separator:" · ")
                            if !meta.isEmpty { Text(meta).font(.caption).foregroundStyle(.secondary).textSelection(.enabled) }
                        }
                        Spacer()
                        Button("Links") { focus = "project:" + p.identifier }
                        Button("Delete") { removing = "projects/" + p.identifier }
                    }
                }
            }
        }.padding(14).detailSurface()
    }
    private var decisions: some View {
        let items = data["decisions"].elements
        return VStack(alignment:.leading,spacing:10) {
            HStack {
                Text("# Decisions (\(items.count))").font(.systemLabel).foregroundStyle(.secondary)
                Spacer()
                Button(addDecisionOpen ? "Close" : "+ Record decision") { addDecisionOpen.toggle() }
                    .buttonStyle(RoomControlStyle(primary:!addDecisionOpen))
            }
            if addDecisionOpen {
                VStack(alignment:.leading,spacing:8) {
                    TextField("What was decided",text:$decision)
                    TextField("Reason (optional)",text:$detail)
                    SquareChoices(label:"Project",selection:$projectID,options:[(value:"",title:"No project")] + data["projects"].elements.map { (value:$0.identifier,title:$0.string("name")) })
                    Button("Record decision") { save("decisions",["title":decision,"detail":detail,"projectId":projectID]) { decision = ""; detail = ""; projectID = ""; addDecisionOpen = false } }
                        .buttonStyle(RoomControlStyle(primary:true))
                        .disabled(decision.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty)
                }.padding(12).background(Color.canvas).border(Color.primary.opacity(0.15))
            }
            if items.isEmpty {
                Text("No decisions recorded yet.").font(.caption).foregroundStyle(.secondary)
            } else {
                ForEach(Array(items.enumerated()),id:\.element.identifier) { idx, row in
                    if idx > 0 { Divider() }
                    HStack(alignment:.top,spacing:8) {
                        VStack(alignment:.leading,spacing:2) {
                            Text(row.string("title")).font(.system(size:13.5,weight:.semibold))
                            if !row.string("detail").isEmpty { Text(row.string("detail")).font(.caption).foregroundStyle(.secondary) }
                            if let project = data["projects"].elements.first(where:{$0.identifier == row.string("projectId")}) {
                                Text(project.string("name")).font(.caption2.monospaced()).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Button("Links") { focus = "decision:" + row.identifier }
                        Button("Delete") { removing = "decisions/" + row.identifier }
                    }
                }
            }
        }.padding(14).detailSurface()
    }
    var body: some View { VStack(alignment:.leading,spacing:12) { links; projects; decisions }.disabled(busy).confirmationDialog("Remove this item?",isPresented:Binding(get:{!removing.isEmpty},set:{if !$0 { removing = "" }}),presenting:removing) { path in Button("Remove",role:.destructive) { save(path,[:],"DELETE") { if let id = path.split(separator:"/").last { if focus.hasSuffix(":" + id) { focus = "" }; if projectID == id { projectID = "" } } } } } }
}
