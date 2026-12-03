import SwiftUI
import Charts

struct UsageDetails:View {
    let data:Value
    @Binding var days:Int
    let reload:() async -> Void
    @EnvironmentObject var model:Model
    @State private var breakdown = "byAgent"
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
    func save(_ path:String,_ body:[String:Any],method:String = "POST") {
        busy = true
        Task { defer { busy = false }; do {
            let _:Receipt = try await model.request(path,body,method:method)
            if path == "usage/settings" { rates = [:] } else { limit = "" }
            await reload()
        } catch { model.report(error) } }
    }
    func chart(title:String,keys:[String]) -> some View {
        VStack(alignment:.leading) {
            Text(title).font(.headline)
            Chart {
                ForEach(Array(report["series"].elements.enumerated()),id:\.offset) { _, point in
                    ForEach(keys,id:\.self) { field in
                        let raw = Double(point[field].display) ?? 0
                        let category = field == "inputTokens" ? "Input" : field == "outputTokens" ? "Output" : currency
                        BarMark(x:.value("Day",point.string("bucket")),y:.value(category,raw * (field == "costUsd" ? multiplier : 1))).foregroundStyle(by:.value("Series",category))
                    }
                }
            }.chartXAxis(.hidden).frame(height:110)
        }.roomCard()
    }
    var body:some View {
        VStack(alignment:.leading,spacing:14) {
            SquareSegments(label:"Period",selection:$days,options:[7,30,90].map { ($0,"\($0) days") })
            LabeledContent("Recorded cost",value:totals.string("costBasis") == "unavailable" ? "Unavailable" : money(totals["costUsd"]))
            LabeledContent("Runs",value:totals["runs"].display)
            LabeledContent("Input / output tokens",value:totals["inputTokens"].display + " / " + totals["outputTokens"].display)
            LabeledContent("Voice seconds",value:totals["voiceSeconds"].display)
            LabeledContent("Cloud computer seconds",value:totals["computerSeconds"].display)
            ForEach(Array(report["notes"].elements.enumerated()),id:\.offset) { _, note in Text(note.display).font(.caption) }
            chart(title:"Tokens per day",keys:["inputTokens","outputTokens"])
            if totals.string("costBasis") != "unavailable" { chart(title:"Cost per day · " + currency,keys:["costUsd"]) }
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
                    Text("Two-Model Orchestrator").font(.headline)
                    LabeledContent("Orchestrated runs",value:"\(orchRuns) (\(orchPlannerTurns) planner/review)")
                    LabeledContent("Executor offload",value:"\(offload)% of orchestrated tokens")
                    LabeledContent("Planner tokens / cost",value:"\(planIn + planOut) · " + money(orch["planner"]["costUsd"]))
                    LabeledContent("Executor tokens / cost",value:"\(execIn + execOut) · " + money(orch["executor"]["costUsd"]))
                    LabeledContent("Estimated savings",value:savingsPct >= 0 ? money(orch["estimatedSavingsUsd"]) + " (\(savingsPct)% vs planner-only)" : "Unavailable")
                }.roomCard()
            }
            SquareChoices(label:"Breakdown",selection:$breakdown,options:[("byAgent","Agent"),("byModel","Model"),("byKind","Kind"),("byTask","Task")])
            ForEach(Array(report[breakdown].elements.enumerated()),id:\.offset) { _, row in LabeledContent(row.string("label"),value:row["runs"].display + " runs · " + money(row["costUsd"])) }
            DisclosureGroup("Budgets") {
                VStack(alignment:.leading) {
                    ForEach(report["budgets"].elements,id:\.identifier) { row in
                        Text(row["limitUsd"].display + " USD per " + row.string("period"))
                        Text(row["spentUsd"].display + " USD recorded · " + row.string("state")).font(.caption)
                        Button("Remove budget") { removing = row.identifier }
                    }
                    SquareChoices(label:"For",selection:$owner,options:model.agentChoices("Everything"))
                    TextField("Limit in US dollars",text:$limit)
                    SquareChoices(label:"Period",selection:$period,options:[("month","Each month"),("day","Each day")])
                    SquareChoices(label:"At the limit",selection:$action,options:[("warn","Warn me"),("stop","Stop new work")])
                    Button("Add budget") { save("usage/budgets",["scope":owner.isEmpty ? "all" : "agent","agentId":owner,"limitUsd":Double(limit) ?? 0,"period":period,"action":action]) }.disabled((Double(limit) ?? 0) <= 0)
                }
            }
            DisclosureGroup("Rates") {
                VStack(alignment:.leading) {
                    ForEach(["usdToGbp","voiceUsdPerMinute","computerUsdPerHour"],id:\.self) { field in
                        let label = ["usdToGbp":"Pounds per US dollar","voiceUsdPerMinute":"Voice USD per minute","computerUsdPerHour":"Cloud computer USD per hour"][field]!
                        LabeledContent(label) { TextField(label,text:Binding(get:{
                            rates[field] ?? (data["settings"][field].display == "null" ? "" : data["settings"][field].display)
                        },set:{ rates[field] = $0 })) }
                    }
                    Button("Save rates") {
                        var input:[String:Any] = [:]
                        for (field,value) in rates {
                            if value.isEmpty { input[field] = NSNull() }
                            else if let rate = Double(value), rate > 0 && rate.isFinite { input[field] = rate }
                            else { model.error = "Enter a positive rate or leave it empty."; return }
                        }
                        if input["usdToGbp"] is Double { input["rateBasis"] = "rate entered on " + Date.now.formatted(date:.abbreviated,time:.omitted) }
                        save("usage/settings",input,method:"PUT")
                    }.disabled(rates.isEmpty)
                }
            }
        }.disabled(busy).confirmationDialog("Remove this budget?",isPresented:Binding(get:{removing != nil},set:{if !$0 { removing = nil }}),presenting:removing) { id in
            Button("Remove",role:.destructive) { save("usage/budgets/" + id,[:],method:"DELETE") }
        }
    }
}
