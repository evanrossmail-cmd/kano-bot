import SwiftUI

struct EmailDraft:Decodable {
    let to,cc:[String]
    let subject,body:String
}
struct NativeEmail:View {
    let id:String, hash:String, version:Int, status:String
    let draft:EmailDraft
    @ChatModel var model: ChatStore
    @State private var review = false
    @State private var problem = ""
    @State private var busy = false
    @State private var route = ""
    @State private var to = ""
    @State private var cc = ""
    @State private var subject = ""
    @State private var message = ""
    private var editable:Bool { status == "draft" || status == "failed" }
    func list(_ text:String) -> [String] { text.split(separator:",").map { $0.trimmingCharacters(in:.whitespaces) }.filter { !$0.isEmpty } }
    var dirty:Bool { list(to) != draft.to || list(cc) != draft.cc || subject != draft.subject || message != draft.body }
    func run(_ action:@escaping () async throws -> Void) { busy = true; problem = ""; Task { defer { busy = false }; do { try await action() } catch { model.report(error) } } }
    var body:some View {
        VStack(alignment:.leading,spacing:10) {
            Text("Email draft · " + status.capitalized).font(.headline)
            Group {
                LabelledField(label:"To",text:$to)
                LabelledField(label:"Cc",text:$cc)
                LabelledField(label:"Subject",text:$subject)
                LabelledField(label:"Message",text:$message,axis:.vertical)
            }.disabled(!editable || busy || review)
            if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            if editable {
                if review {
                    Text("Send this email to " + (draft.to + draft.cc).joined(separator:", ") + " using " + route + "?")
                    HStack {
                        Button("Send now") { run { let _:Receipt = try await model.request("drafts/" + id + "/send",["payloadHash":hash]); review = false } }
                        Button("Not yet") { review = false }
                    }
                } else {
                    Button(dirty ? "Save changes" : "Review before sending") {
                        run {
                            if dirty {
                                let _:Receipt = try await model.request("drafts/" + id,["draft":["to":list(to),"cc":list(cc),"subject":subject,"body":message],"version":version],method:"PUT")
                            } else {
                                let preview:Value = try await model.request("drafts/" + id + "/preview")
                                guard preview.string("problem").isEmpty, preview.string("payloadHash") == hash else {
                                    problem = preview.string("problem").isEmpty ? "This draft changed. Review the latest version." : preview.string("problem"); return
                                }
                                route = preview["route"].string("detail"); review = true
                            }
                        }
                    }
                }
            }
        }.disabled(busy).onAppear { to = draft.to.joined(separator:", "); cc = draft.cc.joined(separator:", "); subject = draft.subject; message = draft.body }
    }
}
