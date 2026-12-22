import SwiftUI

struct Notice: Decodable, Identifiable {
    let id, text:String
    let title, priority:String?
    let agentId, chatId:String?
    let metadata:Value?
    var read:Bool
    let createdAt:Double
}

struct PendingApproval: Decodable, Identifiable {
    let id, title, detail, agentId, chatId:String
    let payload:Value?
}

struct AttentionView:View {
    @EnvironmentObject private var model:Model
    @Environment(\.dismiss) private var dismiss
    let agent:Agent
    @State private var marking = false
    func open(_ chatId:String) { model.destination = chatId; dismiss() }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack { Text(agent.name + " · Notices").font(.title2.bold()); Spacer(); Button("Done") { dismiss() }.keyboardShortcut(.cancelAction) }
            if let space = model.workspace {
                let approvals = space.pendingApprovals.filter { $0.agentId == agent.id }
                let notices = space.notifications.filter { $0.agentId == agent.id || ($0.agentId == nil && agent.isMain) }
                ScrollView {
                    VStack(alignment:.leading,spacing:14) {
                        if !approvals.isEmpty { Text("Approvals").font(.headline) }
                        ForEach(approvals) { item in
                            VStack(alignment:.leading,spacing:6) {
                                Text(item.title).bold(); Text(item.detail).textSelection(.enabled)
                                ApprovalActions(id:item.id,choices:["once","deny"],payload:item.payload)
                                Button("See it in the chat") { open(item.chatId) }
                            }.roomCard()
                        }
                        let unread = notices.filter { !$0.read }
                        HStack { Text("Notices").font(.headline); Spacer()
                            if !unread.isEmpty { Button("Mark all read") {
                                marking = true
                                Task {
                                    defer { marking = false }
                                    do { let _:Receipt = try await model.request("notifications/read",["ids":unread.map(\.id)]); await model.connect() }
                                    catch { model.error = error.localizedDescription }
                                }
                            }.disabled(marking) }
                        }
                        ForEach(notices) { notice in
                            VStack(alignment:.leading,spacing:5) {
                                if let title = notice.title, !title.isEmpty {
                                    Label(title, systemImage: notice.read ? "bell" : "bell.badge").fontWeight(.semibold)
                                    Text(notice.text).font(.callout).foregroundStyle(.secondary)
                                } else {
                                    Label(notice.text,systemImage:notice.read ? "bell" : "bell.badge").fontWeight(notice.read ? .regular : .semibold)
                                }
                                Text(Date(timeIntervalSince1970:notice.createdAt/1000),style:.relative).font(.caption).foregroundStyle(.secondary)
                                if let id = notice.chatId, space.chats.values.joined().contains(where:{ $0.id == id && !$0.archived }) { Button("Open conversation") { open(id) } }
                            }.roomCard()
                        }
                        if notices.isEmpty && approvals.isEmpty { Text("Nothing needs you. Approvals and notices from your agents show up here.").foregroundStyle(.secondary) }
                    }
                }
            }
        }.settingsTypography().padding(24).frame(width:640,height:500).background(Color.canvas)
    }
}
