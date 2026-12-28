import SwiftUI
import Charts

struct UsageDetails:View {
    let data:Value
    @Binding var days:Int
    let reload:() async -> Void
    @ChatModel var model: ChatStore
    @State private var breakdown = "byAgent"
    @State private var chartMode = "tokens"
    @State private var addBudgetOpen = false
    @State private var owner = ""
    @State private var period = "month"
    @State private var action = "warn"
    @State private var limit = ""
    @State private var removing:String?
    @State private var rates:[String:String] = [:]
    @State private var busy = false
    var report:Value { data["report"] }
    var totals:Value { report["totals"] }
    var currency:String { report["display"].string("currency") }
    var multiplier:Double { Double(report["display"]["usdToDisplay"].display) ?? 1 }
    func money(_ usd:Value) -> String {
        guard case .number(let price) = usd else { return "Unavailable" }
        return (price * multiplier).formatted(.currency(code:currency))
    }
    /// Budgets are set and counted in US dollars, whatever currency the report is shown in.
    func dollars(_ usd:Value) -> String { (Double(usd.display) ?? 0).formatted(.currency(code:"USD")) }
    /// Also accepts a decimal comma, which is what many iPhone keyboards type.
    func amount(_ text:String) -> Double? { Double(text.trimmingCharacters(in:.whitespaces).replacingOccurrences(of:",",with:".")) }
    func save(_ path:String,_ body:[String:Any],method:String = "POST") {
        busy = true
        Task { defer { busy = false }; do {
            let _:Receipt = try await model.request(path,body,method:method)
            if path == "usage/settings" { rates = [:] } else { limit = ""; addBudgetOpen = false }
            await reload()
        } catch { model.report(error) } }
    }
    func chart(keys:[String]) -> some View {
        Chart {
            ForEach(Array(report["series"].elements.enumerated()),id:\.offset) { _, point in
                ForEach(keys,id:\.self) { field in
                    let raw = Double(point[field].display) ?? 0
                    let category = field == "inputTokens" ? "Input" : field == "outputTokens" ? "Output" : currency
                    BarMark(x:.value("Day",point.string("bucket")),y:.value(category,raw * (field == "costUsd" ? multiplier : 1))).foregroundStyle(by:.value("Series",category))
                }
            }
        }.chartXAxis(.hidden).frame(height:110)
    }
    var body:some View {
        let hasCost = totals.string("costBasis") != "unavailable"
        VStack(alignment:.leading,spacing:12) {
            SquareSegments(label:"Period",selection:$days,options:[7,30,90].map { ($0,"\($0) days") })

            VStack(alignment:.leading,spacing:6) {
                LabeledContent("Recorded cost",value:hasCost ? money(totals["costUsd"]) : "Unavailable")
                LabeledContent("Runs",value:totals["runs"].display)
                LabeledContent("Input / output tokens",value:totals["inputTokens"].display + " / " + totals["outputTokens"].display)
                if totals["voiceSeconds"].display != "0" {
                    LabeledContent("Voice seconds",value:totals["voiceSeconds"].display)
                }
                if totals["computerSeconds"].display != "0" {
                    LabeledContent("Cloud computer seconds",value:totals["computerSeconds"].display)
                }
                ForEach(Array(report["notes"].elements.enumerated()),id:\.offset) { _, note in
                    Text(note.display).font(.caption).foregroundStyle(.secondary)
                }
            }.padding(14).detailSurface()

            VStack(alignment:.leading,spacing:10) {
                HStack {
                    Text(chartMode == "cost" && hasCost ? "# Daily cost (\(currency))" : "# Daily tokens")
                        .font(.systemLabel).foregroundStyle(.secondary)
                    Spacer()
                    if hasCost {
                        SquareSegments(label:"Chart metric",selection:$chartMode,options:[("tokens","Tokens"),("cost","Cost")])
                    }
                }
                chart(keys: chartMode == "cost" && hasCost ? ["costUsd"] : ["inputTokens","outputTokens"])
            }.padding(14).detailSurface()

            let orch = report["orchestrator"]
            let orchRuns = Int(Double(orch["runs"].display) ?? 0)
            let orchPlannerTurns = Int(Double(orch["planner"]["turns"].display) ?? 0)
            if orchRuns > 0 || orchPlannerTurns > 0 {
                let planIn = Int(Double(orch["planner"]["inputTokens"].display) ?? 0)
                let planOut = Int(Double(orch["planner"]["outputTokens"].display) ?? 0)
                let execIn = Int(Double(orch["executor"]["inputTokens"].display) ?? 0)
                let execOut = Int(Double(orch["executor"]["outputTokens"].display) ?? 0)
                let offload = Int(Double(orch["offloadPercent"].display) ?? 0)
                let savingsPct = Int(Double(orch["estimatedSavingsPercent"].display) ?? -1)
                VStack(alignment:.leading,spacing:6) {
                    Text("# Hard tasks, planned by a stronger model").font(.systemLabel).foregroundStyle(.secondary)
                    LabeledContent("Planned tasks",value:"\(orchRuns) (\(orchPlannerTurns) plans and reviews)")
                    LabeledContent("Done by the lighter model",value:"\(offload)% of their tokens")
                    LabeledContent("Planning tokens / cost",value:"\(planIn + planOut) · " + money(orch["planner"]["costUsd"]))
                    LabeledContent("Work tokens / cost",value:"\(execIn + execOut) · " + money(orch["executor"]["costUsd"]))
                    LabeledContent("Estimated savings",value:savingsPct >= 0 ? money(orch["estimatedSavingsUsd"]) + " (\(savingsPct)% vs the stronger model alone)" : "Unavailable")
                }.padding(14).detailSurface()
            }

            VStack(alignment:.leading,spacing:10) {
                ActionRow {
                    Text("# Breakdown").font(.systemLabel).foregroundStyle(.secondary)
                } actions: {
                    SquareSegments(label:"Breakdown",selection:$breakdown,options:[("byAgent","Agent"),("byModel","Model"),("byKind","Kind"),("byTask","Task")])
                }
                let rows = report[breakdown].elements
                if rows.isEmpty {
                    Text("No usage recorded in this window.").font(.caption).foregroundStyle(.secondary)
                } else {
                    ForEach(Array(rows.enumerated()),id:\.offset) { idx, row in
                        if idx > 0 { Divider() }
                        LabeledContent(row.string("label"),value:row["runs"].display + (row["runs"].display == "1" ? " run · " : " runs · ") + money(row["costUsd"]))
                    }
                }
            }.padding(14).detailSurface()

            VStack(alignment:.leading,spacing:10) {
                let budgets = report["budgets"].elements
                ActionRow {
                    Text("# Budgets (\(budgets.count))").font(.systemLabel).foregroundStyle(.secondary)
                } actions: {
                    Button(addBudgetOpen ? "Close" : "+ Add budget") { addBudgetOpen.toggle() }
                        .buttonStyle(RoomControlStyle(primary:!addBudgetOpen))
                }
                if addBudgetOpen {
                    VStack(alignment:.leading,spacing:8) {
                        SquareChoices(label:"For",selection:$owner,options:model.agentChoices("Everything"))
                        TextField("Limit in US dollars",text:$limit)
                        SquareChoices(label:"Period",selection:$period,options:[("month","Each month"),("day","Each day")])
                        SquareChoices(label:"At the limit",selection:$action,options:[("warn","Warn me"),("stop","Stop new work")])
                        Button("Save budget") { save("usage/budgets",["scope":owner.isEmpty ? "all" : "agent","agentId":owner,"limitUsd":amount(limit) ?? 0,"period":period,"action":action]) }
                            .buttonStyle(RoomControlStyle(primary:true))
                            .disabled((amount(limit) ?? 0) <= 0)
                    }.padding(12).background(Color.canvas).border(Color.primary.opacity(0.15))
                }
                if budgets.isEmpty {
                    Text("No spending budgets configured.").font(.caption).foregroundStyle(.secondary)
                } else {
                    ForEach(Array(budgets.enumerated()),id:\.element.identifier) { idx, row in
                        if idx > 0 { Divider() }
                        ActionRow {
                            Text(dollars(row["limitUsd"]) + " per " + row.string("period")).font(.system(size:13.5,weight:.medium))
                            Text(dollars(row["spentUsd"]) + " recorded · " + row.string("state")).font(.caption).foregroundStyle(.secondary)
                        } actions: {
                            Button("Remove") { removing = row.identifier }
                        }
                    }
                }
            }.padding(14).detailSurface()

            DisclosureGroup("Currency & unit rates") {
                VStack(alignment:.leading,spacing:8) {
                    ForEach(["usdToGbp","voiceUsdPerMinute","computerUsdPerHour"],id:\.self) { field in
                        let label = ["usdToGbp":"Pounds per US dollar","voiceUsdPerMinute":"Voice USD per minute","computerUsdPerHour":"Cloud computer USD per hour"][field]!
                        LabelledField(label:label,text:Binding(get:{
                            rates[field] ?? (data["settings"][field].display == "null" ? "" : data["settings"][field].display)
                        },set:{ rates[field] = $0 }))
                    }
                    Button("Save rates") {
                        var input:[String:Any] = [:]
                        for (field,value) in rates {
                            if value.isEmpty { input[field] = NSNull() }
                            else if let rate = amount(value), rate > 0 && rate.isFinite { input[field] = rate }
                            else { model.error = "Enter a positive rate or leave it empty."; return }
                        }
                        if input["usdToGbp"] is Double { input["rateBasis"] = "rate entered on " + Date.now.formatted(date:.abbreviated,time:.omitted) }
                        save("usage/settings",input,method:"PUT")
                    }.buttonStyle(RoomControlStyle(primary:true)).disabled(rates.isEmpty)
                }.padding(.top,8)
            }.padding(14).detailSurface()
        }.disabled(busy).confirmationDialog("Remove this budget?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { id in
            Button("Remove",role:.destructive) { save("usage/budgets/" + id,[:],method:"DELETE") }
        }
    }
}
