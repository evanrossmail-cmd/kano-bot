import SwiftUI

struct RoomPage<Actions:View,Content:View>:View {
    let title:String, subtitle:String, eyebrow:String, heading:String, introduction:String
    @ViewBuilder let actions:Actions
    @ViewBuilder let content:Content

    var body:some View {
        VStack(spacing:0) {
            HStack(spacing:12) {
                VStack(alignment:.leading,spacing:2) {
                    Text(title).font(.system(size:18,weight:.semibold))
                    if !subtitle.isEmpty {
                        Text(subtitle).font(.system(size:12)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
                Spacer(); actions.buttonStyle(RoomControlStyle())
            }.padding(.horizontal,24).padding(.top,14).padding(.bottom,10)
            Divider()
            ScrollView {
                VStack(alignment:.leading,spacing:18) {
                    if !heading.isEmpty || !introduction.isEmpty {
                        VStack(alignment:.leading,spacing:6) {
                            if !eyebrow.isEmpty { RoomEyebrow(text:eyebrow) }
                            if !heading.isEmpty { Text(heading).font(.system(size:22,weight:.semibold)).tracking(-0.4) }
                            if !introduction.isEmpty { Text(introduction).font(.system(size:14)).foregroundStyle(.secondary) }
                        }
                    }
                    content
                }.frame(maxWidth:1100,alignment:.leading).padding(.horizontal,24).padding(.top,16).padding(.bottom,40)
            }
        }.frame(maxWidth:.infinity,maxHeight:.infinity).background(Color.canvas)
    }
}
struct RoomEyebrow:View {
    let text:String
    var body:some View { Text(text.uppercased()).font(.system(size:11,weight:.medium,design:.monospaced)).tracking(0.7).foregroundStyle(.secondary) }
}
extension View {
    func roomCard(compact:Bool = false) -> some View {
        padding(compact ? 14 : 18).frame(maxWidth:.infinity,alignment:.leading)
            .background(Color.surface(0xEEEFEF,0x1F1F1F),in:RoundedRectangle(cornerRadius:0))
            .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.1)).allowsHitTesting(false) }
    }
}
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

struct RoomControlStyle:ButtonStyle {
    @Environment(\.isEnabled) private var enabled
    var primary = false
    func makeBody(configuration:Configuration) -> some View {
        configuration.label.font(.system(size:13,weight:.medium)).padding(.horizontal,11).padding(.vertical,7)
            .foregroundStyle(primary ? Color.surface(0xFFFFFF,0x222326) : Color.primary)
            .background(primary ? Color.surface(0x29292A,0xE5E6E7) : Color.floating,in:RoundedRectangle(cornerRadius:0))
            .overlay { Rectangle().strokeBorder(.primary.opacity(0.28)).allowsHitTesting(false) }
            .opacity(enabled ? (configuration.isPressed ? 0.6 : 1) : 0.48)
            .interfaceMotion(configuration.isPressed, duration: 0.10)
    }
}
