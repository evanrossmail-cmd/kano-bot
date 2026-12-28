import SwiftUI

struct WorkEditor: View {
    @ChatModel var model: ChatStore
    @Environment(\.dismiss) private var dismiss
    let section:String
    let existing:Item?
    let saved:() async -> Void
    @State private var title:String
    @State private var detail:String
    @State private var schedule:String
    @State private var continuity:Bool
    @State private var agent:String
    @State private var approaches = ["",""]
    @State private var projects:[Value] = []
    @State private var project = ""
    @State private var check = ""
    @State private var kind:String
    @State private var busy = false
    init(section:String, existing:Item?, owner:String, saved:@escaping () async -> Void) {
        self.section = section; self.existing = existing; self.saved = saved
        _kind = State(initialValue:existing?.kind ?? "personal")
        _title = State(initialValue:existing?.title ?? existing?.name ?? "")
        _detail = State(initialValue:existing?.detail ?? existing?.prompt ?? existing?.goal ?? "")
        _schedule = State(initialValue:existing?.schedule ?? "0 8 * * *")
        _continuity = State(initialValue:existing?.continuity ?? false)
        _agent = State(initialValue:existing?.agentId ?? owner)
    }
    func save() async {
        let trimmedTitle = title.trimmingCharacters(in:.whitespacesAndNewlines)
        guard !trimmedTitle.isEmpty else { return }
        busy = true; defer { busy = false }
        let path = section.lowercased() + (existing.map { "/" + $0.id } ?? "")
        let fields:[String:Any]
        switch section {
        case "Goals": fields = ["title":trimmedTitle,"detail":detail,"agentId":agent,"kind":kind]
        case "Routines": fields = ["name":trimmedTitle,"prompt":detail,"schedule":schedule,"agentId":agent,"continuity":continuity]
        default: fields = ["title":trimmedTitle,"goal":detail,"agentId":agent,"projectId":project,"checkCommand":check,"approaches":approaches.enumerated().map { ["label":["A","B","C","D"][$0.offset],"approach":$0.element] }]
        }
        do {
            let _:Receipt = try await model.request(path + (existing != nil && section == "Routines" ? "?agentId=" + agent : ""),fields,method:existing == nil ? "POST" : "PATCH")
            await saved(); dismiss()
        } catch { model.report(error) }
    }
    var body: some View {
        Form {
            LabelledField(label:section == "Experiments" ? "Question" : "Name",text:$title)
            LabelledField(label:section == "Routines" ? "What should run?" : "Outcome",text:$detail,axis:.vertical)
            SquareChoices(label:"Responsible agent",selection:$agent,options:model.agentChoices()).disabled(existing != nil && section == "Routines")
            if section == "Goals" { SquareChoices(label:"Kind",selection:$kind,options:[("personal","Personal"),("work","Work")]) }
            if section == "Routines" {
                LabelledField(label:"Schedule (" + model.timezoneIdentifier + ")",text:$schedule,prompt:"0 8 * * 1-5 or every 2h").verbatimInput()
                Toggle("Continuity", isOn: $continuity)
                Text("Each run sees this schedule's previous output so the agent avoids repeating what it already covered.")
                    .font(.caption).foregroundStyle(.secondary)
            }
            if section == "Experiments" {
                SquareChoices(label:"Project",selection:$project,options:projects.map { ($0.identifier,$0.string("name")) })
                if projects.isEmpty { Text("Add a project with a git repository under Settings → Related.").foregroundStyle(.secondary) }
                ForEach(approaches.indices,id:\.self) { i in TextField("Approach " + ["A","B","C","D"][i],text:$approaches[i]) }
                if approaches.count < 4 { Button("Add another approach") { approaches.append("") } }
                LabelledField(label:"Check command",text:$check,prompt:"npm test").verbatimInput(code:true)
            }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Save") { Task { await save() } }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction)
                .disabled(busy || title.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty || (section == "Experiments" && (project.isEmpty || approaches[0].isEmpty || approaches[1].isEmpty)) || (section == "Routines" && (schedule.isEmpty || detail.isEmpty))) }
        }.formStyle(SquareForm()).settingsTypography().padding(24).background(Color.detailBody)
        #if os(macOS)
        .frame(width:600)
        #endif
        .task {
            guard section == "Experiments" else { return }
            do { let related:Value = try await model.request("related"); projects = related["projects"].elements.filter { !$0.string("repoPath").isEmpty }; project = projects.first?.identifier ?? "" }
            catch { model.report(error) }
        }
    }
}
struct AdoptReview: View {
    struct Diff:Decodable { let diff:String; let truncated:Bool }
    @ChatModel var model: ChatStore
    @Environment(\.dismiss) var dismiss
    let experiment:String, variant:Item.Variant, saved:() async -> Void
    @State var diff:Diff?
    @State var diffError = ""
    @State var busy = false
    func loadDiff() async {
        diffError = ""
        do { diff = try await model.request("experiments/" + experiment + "/variants/" + variant.id + "/diff") }
        catch { if !Task.isCancelled { diffError = error.localizedDescription } }
    }
    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            Text("Adopt " + variant.label + "?").font(.title2.bold()); Text(variant.approach).foregroundStyle(.secondary)
            if let diff {
                ScrollView { Text(diff.diff.isEmpty ? "No file changes reported." : diff.diff).font(.system(.caption,design:.monospaced)).textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading) }
                if diff.truncated { Text("Showing the first part of the diff.").font(.caption).foregroundStyle(.secondary) }
            } else if !diffError.isEmpty {
                Text(diffError).foregroundStyle(.secondary)
                Button("Retry") { Task { await loadDiff() } }
            } else { ProgressView("Loading diff…").controlSize(.small) }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Approve and apply") {
                busy = true; Task {
                    defer { busy = false }
                    do { let _:Receipt = try await model.request("experiments/" + experiment + "/merge",["variantId":variant.id]); await saved(); dismiss() } catch { model.report(error) }
                }
            }.buttonStyle(RoomControlStyle(primary:true)).disabled(busy || diff == nil) }
        }.settingsTypography().padding(22).background(Color.detailBody)
        #if os(macOS)
        .frame(width:700,height:480)
        #endif
        .task { await loadDiff() }
    }
}
struct DiscussItem:View {
    let section:String, id:String, agent:String?
    var intent = "discuss"
    var title:String?
    @ChatModel var model: ChatStore
    @State private var busy = false
    var body:some View {
        Button(title ?? (intent == "briefing" ? "Brief me" : "Discuss with agent")) {
            busy = true
            Task {
                defer { busy = false }
                do {
                    let result:Value = try await model.request("work-context",["kind":section,"id":id,"agentId":agent ?? "","intent":intent])
                    await model.syncWorkspace()
                    model.openConversation(result.string("chatId"))
                } catch { model.report(error) }
            }
        }.disabled(busy)
    }
}

struct ExperimentComparison:View {
    let item:Item
    let onApply:(Item.Variant) -> Void
    let reload:() async -> Void
    @ChatModel private var model: ChatStore
    @State private var selected = ""
    @State private var check = ""
    @State private var minutes = 15
    @State private var tokens = 50000
    @State private var busy = false
    private func number(_ value:Binding<Int>) -> Binding<String> {
        Binding(get:{ value.wrappedValue == 0 ? "" : String(value.wrappedValue) },set:{ value.wrappedValue = Int($0.filter { $0.isASCII && $0.isNumber }) ?? 0 })
    }
    @ViewBuilder func alternative(_ v:Item.Variant) -> some View {
        VStack(alignment:.leading,spacing:10) {
            HStack { Text("Alternative " + v.label).font(.headline); Spacer(); Text(v.status.capitalized).font(.caption) }
            Text(v.approach)
            if let owner = model.workspace?.agents.first(where:{$0.id == item.agentId}) { HStack { CharacterPortrait(agent:owner,size:25,still:true); Text(owner.name).font(.caption) } }
            ForEach(Array(v.measurements.enumerated()),id:\.offset) { _, m in
                LabeledContent(m.string("name"),value:m["value"].display + " " + m.string("unit")); Text(m.string("how")).font(.caption)
            }
            if let stat = v.diffStat { Text(stat["files"].display + " files · +" + stat["insertions"].display + " / −" + stat["deletions"].display) }
            if let error = v.error { Text(error).foregroundStyle(.red) }
            DisclosureGroup("Technical details") {
                if let branch = v.branch { Text(branch).textSelection(.enabled) }
                if let n = v.tokens { Text(String(n) + " tokens") }
                if let exit = v.checkExitCode { Text("Check exit code " + String(exit)) }
                if let log = v.checkOutputTail { Text(log).font(.caption.monospaced()).textSelection(.enabled) }
                if let chat = v.chatId { Button("Open conversation") { model.openConversation(chat) } }
            }
            if item.status == "ready", v.status == "done" { Button("Review adoption") { onApply(v) } }
        }.padding(14).frame(maxWidth:.infinity,alignment:.topLeading).background(Color.floating).border(Color.primary.opacity(0.22))
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            DisclosureGroup("Criteria, configuration & resource limits") {
                Text("Starting branch · " + (item.baseBranch ?? "Recorded when started"))
                if item.status == "draft" {
                    LabelledField(label:"Check command",text:$check).verbatimInput(code:true)
                    LabelledField(label:"Minutes per alternative",text:number($minutes),prompt:"1 to 120")
                    LabelledField(label:"Tokens per alternative",text:number($tokens),prompt:"1000 to 5000000")
                    Button("Save criteria & limits") { busy = true; Task { defer { busy = false }; do {
                        let _:Receipt = try await model.request("experiments/" + item.id,["checkCommand":check,"limits":["maxMinutes":minutes,"maxTokens":tokens]],method:"PATCH"); await reload()
                    } catch { model.report(error) } } }.disabled(busy || !(1...120).contains(minutes) || !(1000...5000000).contains(tokens))
                } else {
                    if let cmd = item.checkCommand { Text(cmd).font(.caption.monospaced()) }
                    if let lim = item.limits { Text(lim["maxMinutes"].display + " minutes · " + lim["maxTokens"].display + " tokens per alternative") }
                }
            }
            let variants = item.variants ?? []
            ViewThatFits(in:.horizontal) {
                HStack(alignment:.top) { ForEach(variants) { v in alternative(v).frame(minWidth:205) } }
                VStack { SquareSegments(label:"Alternative",selection:$selected,options:variants.map { ($0.id,$0.label) })
                    if let v = variants.first(where:{$0.id == selected}) ?? variants.first { alternative(v) }
                }
            }
            if let note = item.mergeNote { Text(note) }
        }.onAppear {
            selected = item.variants?.first?.id ?? ""; check = item.checkCommand ?? ""
            if let lim = item.limits { minutes = Int(lim["maxMinutes"].display) ?? minutes; tokens = Int(lim["maxTokens"].display) ?? tokens }
        }
    }
}
