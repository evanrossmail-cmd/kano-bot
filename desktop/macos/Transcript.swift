import SwiftUI

struct TranscriptBubble: View {
    private static let detailSurface = Color.surface(0xFBFBFA, 0x1A1A1A)
    private static let ownerBorderSurface = Color.surface(0xC5C7CA, 0x44464A)
    private static let assistantBorderSurface = Color.surface(0xC8C9CB, 0x353638)
    private static let ownerFillSurface = Color.surface(0xE2E3E4, 0x303133)
    private static let assistantFillSurface = Color.surface(0xFBFBFA, 0x202020)
    private static let imageOnlyRegex = try! NSRegularExpression(
        pattern: #"^\s*(?:!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"\n]*")?\)\s*)+$"#
    )
    private static let richMarkdownRegex = try! NSRegularExpression(
        pattern: #"(?m)^\s*(?:#{1,6}\s|>|[-*+]\s|\d+[.)]\s|[|]|.*\|.*\n\s*[:|-]|```|~~~|(?:-{3,}|_{3,}|\*{3,})\s*$)|\$[^\s$][^\n$]*\$|\$\$|\\\(|\\\[|!\[[^\]]*\]\(|\[\^[^\]]+\]"#
    )
    private static func matches(_ regex: NSRegularExpression, _ text: String) -> Bool {
        let range = NSRange(text.startIndex..., in: text)
        return regex.firstMatch(in: text, range: range) != nil
    }

    @Environment(\.accessibilityReduceMotion) private var reduced
    @State private var textEnd: CGPoint?
    var watchesStream = false
    @EnvironmentObject var model: Model
    @State private var connecting = false
    let line:Line, chat:Chat
    @Environment(\.colorScheme) private var scheme
    private var senderAgent: Agent? {
        let sender = line.body.from
        let agentID = sender?.string("kind") == "agent" ? sender?.string("id") : chat.agentId
        let agents = model.workspace?.agents
        return agents?.first { $0.id == agentID } ?? agents?.first { $0.id == chat.agentId }
    }
    private var linkColour:NSColor {
        let key = senderAgent?.avatarColor ?? "ink"
        let rgb = scheme == .dark ? Agent.portraitColours[key] ?? 0xD9D4C8 : Agent.actionColours[key] ?? 0x33302B
        return NSColor(Color(hex24:rgb))
    }
    private var accentColor: Color {
        senderAgent?.adaptiveAccent ?? Color.surface(0x33302B, 0xD9D4C8)
    }
    @State private var exchange:Chat?
    @State private var showRequestDetails = false
    @State private var showCallTranscript = false
    private struct ExchangeResponse:Decodable { let chat:Chat }
    private var ownerMessage:Bool { line.body.role == "user" && line.body.from?.string("kind") != "agent" }
    private var ownerSections:[String] {
        guard ownerMessage, line.kind == "message", let text = line.body.text, text.count > 1200 else { return [] }
        let sections = text.replacingOccurrences(of:"\r\n",with:"\n").components(separatedBy:"\n\n").filter { !$0.isEmpty }
        return sections.count > 1 ? sections : []
    }
    func cardAction(_ action:String) {
        connecting = true
        Task { defer { connecting = false }
            do { let _:Receipt = try await model.request("apps/cards/\(chat.id)/\(line.seq)/" + action,[:]) }
            catch { model.report(error) }
        }
    }
    func briefingFacts(_ ids:[String],_ nodes:[Value]) -> [Int:[(String,String)]] {
        var out:[Int:[(String,String)]] = [:], section = -1
        func node(_ id:String)->Value { nodes.first{$0.identifier == id}?["component"] ?? .null }
        for id in ids {
            if node(id)["Text"].string("usageHint") == "h3" { section += 1 }
            for child in node(id)["Row"]["children"]["explicitList"].elements {
                let pair = node(child.display)["Column"]["children"]["explicitList"].elements
                if section >= 0 && pair.count == 2 { out[section,default:[]].append((node(pair[0].display)["Text"]["text"].string("literalString"),node(pair[1].display)["Text"]["text"].string("literalString"))) }
            }
        }
        return out
    }
    func forecast(_ day:Value) -> String {
        let temperature = day["minC"].display + "–" + day["maxC"].display + " °C"
        return [day.string("date"),day.string("condition"),temperature].joined(separator:" · ")
    }
    var body:some View {
        if line.body.card == "request", let team = line.body.teamChatId {
            let recipient = model.workspace?.agents.first { $0.id == line.body.toAgentId }
            let details = [line.body.summary, line.body.answer].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n\n")
            VStack(alignment:.center,spacing:6) {
                HStack(spacing:8) {
                    Button {
                        Task {
                            do { let result:ExchangeResponse = try await model.request("chats/" + team + "?limit=1"); exchange = result.chat }
                            catch { model.report(error) }
                        }
                    } label:{
                        HStack(spacing:5) {
                            Text("Messaged")
                            if let recipient { CharacterPortrait(agent:recipient,size:16,still:true) }
                            Text(recipient?.name.uppercased() ?? "agent")
                            Image(systemName:"chevron.right").font(.system(size:9,weight:.medium))
                        }.padding(.horizontal,6).padding(.vertical,3).contentShape(Rectangle())
                    }.buttonStyle(.plain).help("View their conversation")
                    Text("·").opacity(0.6)
                    Button { showRequestDetails.toggle() } label: {
                        HStack(spacing:4) {
                            Image(systemName:showRequestDetails ? "chevron.down" : "chevron.right").font(.system(size:9,weight:.medium))
                            Text(line.body.status?.capitalized ?? "Details")
                        }.padding(.horizontal,6).padding(.vertical,3).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                if showRequestDetails, !details.isEmpty {
                    Text(details)
                        .font(.system(size:12,design:.monospaced))
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .textSelection(.enabled)
                        .padding(10)
                        .frame(maxWidth:560,alignment:.leading)
                        .background(Self.detailSurface)
                        .border(Color.primary.opacity(0.12))
                }
            }.font(.system(size:12,design:.monospaced)).foregroundStyle(.secondary).frame(maxWidth:.infinity,alignment:.center)
             .sheet(item:$exchange) { thread in
                VStack {
                    HStack {
                        ForEach([line.body.fromAgentId,line.body.toAgentId].compactMap{$0},id:\.self) { id in
                            if let a = model.workspace?.agents.first(where:{$0.id == id}) { CharacterPortrait(agent:a,size:21,still:true); Text(a.name.uppercased()) }
                        }
                    }.padding(8).background(Color.floating).border(Color.primary.opacity(0.22)).padding(.top)
                    ChatView(chat:thread,compact:true,open:{ _ in })
                    Button("Close chat") { exchange = nil }.keyboardShortcut(.cancelAction).padding(.bottom)
                }.frame(minWidth:600,idealWidth:680,minHeight:420).background(Color.canvas)
                // A sheet is its own window, so it needs its own host for the messages' right-click menus.
                .overlay { KanoDropdownHost() }
             }
        } else if line.kind == "event" || line.kind == "notice" {
            let label = line.body.text ?? line.body.title ?? line.body.label ?? line.body.detail ?? line.kind.capitalized
            VStack(alignment:.center,spacing:6) {
                Text(label)
                    .multilineTextAlignment(.center)
                    .textSelection(.enabled)
                    .frame(maxWidth:560)
                if let detail = line.body.detail, line.body.title != nil, detail != label {
                    Text(detail)
                        .multilineTextAlignment(.center)
                        .textSelection(.enabled)
                        .frame(maxWidth:560)
                }
                if let origin = line.body.origin {
                    Button {
                        model.requestedItem = origin.string("id")
                        model.destination = origin.string("section").capitalized
                    } label: {
                        Text("Back to " + origin.string("section").capitalized + " ↗")
                            .padding(.horizontal,6).padding(.vertical,3).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                if let need = line.body.need {
                    Button {
                        model.destination = need == "composio" ? "Connected apps" : "Settings"
                    } label: {
                        Text("Open settings")
                            .padding(.horizontal,6).padding(.vertical,3).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
                if let call = line.body.call {
                    let entries = call["transcript"].elements
                    Button { showCallTranscript.toggle() } label: {
                        HStack(spacing:4) {
                            Image(systemName:showCallTranscript ? "chevron.down" : "chevron.right").font(.system(size:9,weight:.medium))
                            Text("Call transcript")
                        }.padding(.horizontal,6).padding(.vertical,3).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                    if showCallTranscript, !entries.isEmpty {
                        VStack(alignment:.leading,spacing:4) {
                            ForEach(Array(entries.enumerated()),id:\.offset) { _, entry in
                                Text(entry.string("role").capitalized + " · " + entry.string("text")).textSelection(.enabled)
                            }
                        }
                        .padding(10)
                        .frame(maxWidth:560,alignment:.leading)
                        .background(Self.detailSurface)
                        .border(Color.primary.opacity(0.12))
                    }
                }
            }.font(.system(size:12,design:.monospaced)).foregroundStyle(.secondary).padding(.vertical,2).frame(maxWidth:.infinity,alignment:.center)
        } else {
                        let sections = ownerSections
                        // Pictures stand on their own just above the message bubble; other files stay in it.
                        let allAttachments = line.body.attachments ?? []
                        let pictures = allAttachments.filter { $0.mime?.hasPrefix("image/") == true }
                        let audios = allAttachments.filter { $0.mime?.hasPrefix("audio/") == true }
                        let otherFiles = allAttachments.filter { $0.mime?.hasPrefix("image/") != true && $0.mime?.hasPrefix("audio/") != true }
                        let imageOnly = line.kind == "message" && line.body.role == "assistant" && line.body.streaming != true
                            && Self.matches(Self.imageOnlyRegex, line.body.text ?? "")
                        let needsBubble = line.kind != "message" || !otherFiles.isEmpty || line.body.streaming == true
                            || (!(line.body.text ?? "").trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && !imageOnly && !(line.body.voice == true && !audios.isEmpty))
                        VStack(alignment:ownerMessage ? .trailing : .leading,spacing:6) {
                        if !pictures.isEmpty { MessageImages(files:pictures,trailing:ownerMessage) }
                        if needsBubble {
                        VStack(alignment: .leading, spacing: 7) {
                            if let sender = line.body.from { Text(sender.string("name")).font(.caption.bold()).foregroundStyle(sender.string("kind") == "agent" ? accentColor : .primary) }
                            if line.kind != "message" && !["a2ui","artifact","staged_action","followup","elicitation","mcp_task","instructions_draft"].contains(line.body.card ?? "") {
                                let richLabel = ["product":"Products","flight":"Flights","hotel":"Hotels","event":"Calendar"][line.body.kind ?? ""] ?? "Cards"
                                Text(line.body.card == "items" ? (line.body.title ?? richLabel) : (line.body.card ?? line.kind).capitalized).font(.caption.bold()).foregroundStyle(.secondary)
                            }
                            if line.kind == "message", line.body.role == "assistant" {
                                if let text = line.body.text, line.body.streaming != true,
                                   Self.matches(Self.richMarkdownRegex, text) {
                                    RichMessage(source:text,accent:linkColour)
                                } else {
                                MessageText(source:line.body.text ?? "",tracksEnd:watchesStream && !reduced,endpoint:$textEnd,linkColour:linkColour,fillWidth:line.body.streaming == true)
                                    .overlay(alignment:.topLeading) {
                                        // The reply is typed out behind a block cursor.
                                        if watchesStream, let textEnd {
                                            Rectangle().fill(accentColor.opacity(0.78)).frame(width:8,height:16)
                                                .offset(x:textEnd.x + 3,y:textEnd.y - 8).allowsHitTesting(false).accessibilityHidden(true)
                                        }
                                    }
                                }
                            } else if line.body.card == "artifact" {
                                ArtifactCardView(card: line.body, chatId: chat.id, seq: line.seq)
                            } else if line.body.card == "elicitation" {
                                ElicitationCardView(chatId: chat.id, seq: line.seq, card: line.body).id(line.updatedSeq)
                            } else if line.body.card == "mcp_task" {
                                McpTaskCardView(chatId: chat.id, seq: line.seq, card: line.body)
                            } else if line.body.card == "instructions_draft" {
                                InstructionsDraftCardView(chatId: chat.id, seq: line.seq, card: line.body)
                            } else if line.body.card == "staged_action" {
                                StagedActionCardView(card: line.body)
                            } else if line.body.card == "followup" {
                                FollowupCardView(card: line.body)
                            } else if line.body.card == "a2ui", let messages = line.body.messages, messages.count == 2 {
                                let update = messages[0]["surfaceUpdate"], begin = messages[1]["beginRendering"]
                                let nodes = update["components"].elements
                                if update.string("surfaceId") == begin.string("surfaceId"), let root = nodes.first(where:{$0.identifier == begin.string("root")}) {
                                    let labels = root["component"]["Column"]["children"]["explicitList"].elements.compactMap { key in nodes.first(where:{$0.identifier == key.display})?["component"]["Text"] }
                                    let title = labels.first?["text"].string("literalString") ?? "Briefing"
                                    let sections = labels.indices.compactMap { i -> (String,String)? in
                                        guard labels[i].string("usageHint") == "h3", i+1 < labels.count else { return nil }
                                        return (labels[i]["text"].string("literalString"),labels[i+1]["text"].string("literalString"))
                                    }
                                    let ids = root["component"]["Column"]["children"]["explicitList"].elements.map(\.display)
                                    BriefingBoard(title:title,sections:sections,facts:briefingFacts(ids,nodes))
                                }
                            } else if !sections.isEmpty {
                                ForEach(sections.indices,id:\.self) { index in
                                    if index > 0 { Divider().padding(.vertical,3) }
                                    Text(sections[index]).font(.system(size:15,weight:.light)).lineSpacing(4).textSelection(.enabled)
                                }
                            } else { Text(line.body.text ?? line.body.title ?? line.body.label ?? line.body.detail ?? line.kind.capitalized).font(.system(size:15,weight:.light)).lineSpacing(4).textSelection(.enabled) }
                            if let detail = line.body.detail, line.body.title != nil, !["artifact","staged_action","followup","elicitation","mcp_task","instructions_draft"].contains(line.body.card ?? "") { Text(detail).textSelection(.enabled) }
                            if let draft = line.body.draft, let id = line.body.draftId, let version = line.body.version, let hash = line.body.payloadHash {
                                NativeEmail(id:id,hash:hash,version:version,status:line.body.status ?? "",draft:draft).id(hash + (line.body.status ?? ""))
                            }
                            if let location = line.body.location, let weather = line.body.current {
                                Text(location).font(.headline)
                                HStack(alignment:.firstTextBaseline,spacing:8) {
                                    Text(weather["tempC"].display + "°").font(.system(size:32,weight:.medium))
                                    Text(weather.string("condition")).foregroundStyle(.secondary)
                                }
                                ForEach(Array((line.body.days ?? []).enumerated()),id:\.offset) { _, day in
                                    Divider()
                                    HStack(spacing:10) {
                                        Text(day.string("date"))
                                        Text(day.string("condition")).foregroundStyle(.secondary)
                                        Spacer(minLength:6)
                                        Text(day["minC"].display + "–" + day["maxC"].display + " °C").monospacedDigit()
                                    }.font(.callout)
                                }
                            }
                            if line.body.card == "question" { QuestionCardView(chatId:chat.id,seq:line.seq,card:line.body) }
                            if line.body.card == "items", let items = line.body.items { RichCardsView(kind:line.body.kind ?? "",items:items) }
                            if !["question","artifact","staged_action","followup","elicitation","mcp_task","instructions_draft"].contains(line.body.card ?? ""), let subtitle = line.body.excerpt ?? line.body.answer ?? line.body.summary { Text(subtitle).textSelection(.enabled) }
                            if let preview = line.body.preview { DisclosureGroup("Arguments") { Text(preview).textSelection(.enabled) } }
                            if let reactions = line.body.reactions, !reactions.isEmpty { Text(reactions.map(\.emoji).joined(separator:" ")) }
                            if !otherFiles.isEmpty { ForEach(otherFiles) { AttachmentButton(file:$0) } }
                            if line.body.card == "approval", let id = line.body.approvalId {
                                if line.body.status == "pending" {
                                    ApprovalActions(id:id,choices:line.body.choices ?? [],payload:line.body.payload)
                                } else { Text((line.body.status ?? "").capitalized) }
                            }
                            if line.body.card == "connect", let toolkit = line.body.toolkit {
                                let name = line.body.toolkitName ?? toolkit
                                Text(line.body.reason ?? name)
                                if let error = line.body.resumeError { Text(error).foregroundStyle(.secondary) }
                                if line.body.status == "pending" {
                                    let requester = model.workspace?.agents.first { $0.id == chat.agentId }?.name ?? "this agent"
                                    Text("Connecting from this request gives " + requester + " access to " + name + ".").font(.caption)
                                    Button("Connect " + name) { connecting = true; Task {
                                        defer { connecting = false }
                                        do { try await model.connectApp(toolkit,chat:chat.id,seq:line.seq) }
                                        catch { model.report(error) }
                                    } }.disabled(connecting)
                                    Button("Not now") { cardAction("skip") }.disabled(connecting)
                                } else {
                                    Text((line.body.status ?? "").capitalized)
                                    if line.body.status == "connected", line.body.resumeRunId == nil {
                                        Button(line.body.granted == true ? "Resume task" : "Allow agent and resume") { cardAction("resume") }.disabled(connecting)
                                    }
                                }
                            }
                            if let origin = line.body.origin { Button("Back to " + origin.string("section").capitalized) { model.requestedItem = origin.string("id"); model.destination = origin.string("section").capitalized } }
                            if let task = line.body.taskId { NativeTaskCard(id:task,agent:chat.agentId) }
                            if let doc = line.body.documentId { DocumentCardLink(id:doc) }
                            if let id = line.body.experimentId { Button("Compare alternatives") { model.requestedItem = id; model.destination = "Experiments" } }
                            if let need = line.body.need { Button("Open settings") { model.destination = need == "composio" ? "Connected apps" : "Settings" } }
                            if let call = line.body.call { DisclosureGroup("Call transcript") { ForEach(Array(call["transcript"].elements.enumerated()),id:\.offset) { _,entry in Text(entry.string("role").capitalized + " · " + entry.string("text")) } } }

                        }.padding(.vertical,line.body.card == "a2ui" ? 0 : 11).padding(.horizontal,line.body.card == "a2ui" ? 0 : 15)
                         .foregroundStyle(Color.primary)
                         .background {
                             if line.body.card != "a2ui" {
                                 let tintAccent = !ownerMessage && senderAgent?.hasCustomAccent == true
                                 if line.kind == "message" {
                                     ZStack {
                                         PixelBubbleShape(squareBottomRight: ownerMessage, inset: 0)
                                             .fill(ownerMessage ? Self.ownerBorderSurface : Self.assistantBorderSurface)
                                         if tintAccent {
                                             PixelBubbleShape(squareBottomRight: false, inset: 0)
                                                 .fill(accentColor.opacity(0.24))
                                         }
                                         PixelBubbleShape(squareBottomRight: ownerMessage, inset: 1)
                                             .fill(ownerMessage ? Self.ownerFillSurface : Self.assistantFillSurface)
                                         if tintAccent {
                                             PixelBubbleShape(squareBottomRight: false, inset: 1)
                                                 .fill(accentColor.opacity(0.045))
                                         }
                                     }
                                 } else {
                                     ZStack {
                                         Rectangle().fill(Self.assistantFillSurface)
                                         if tintAccent {
                                             Rectangle().fill(accentColor.opacity(0.03))
                                         }
                                     }
                                 }
                             }
                         }
                         .modifier(MessageActions(enabled:line.kind == "message") {
                                 PanelAction("Copy") { NSPasteboard.general.clearContents(); NSPasteboard.general.setString(line.body.text ?? "",forType:.string) }
                                 for emoji in ["👍","❤️","😂","🎉","👀","✅"] { PanelAction(emoji) { Task {
                                     do { let _:Receipt = try await model.request("chats/\(chat.id)/rows/\(line.seq)/react",["emoji":emoji]) } catch { model.report(error) }
                                 } } }
                         })
                         .frame(maxWidth:680,alignment:ownerMessage ? .trailing : .leading)
                         .frame(maxWidth:.infinity,alignment:ownerMessage ? .trailing : .leading)
                        }
                        if imageOnly, let text = line.body.text { RichMessage(source:text,accent:linkColour).frame(maxWidth:480,alignment:.leading) }
                        ForEach(audios) { VoiceMemoView(file:$0,transcript:line.body.voice == true ? line.body.text : nil) }
                        }.frame(maxWidth:.infinity,alignment:ownerMessage ? .trailing : .leading)
        }
    }
}

/// 3px pixel-grid quarter-circle arc corners (12pt depth), keeping only the bottom anchor corner square.
private struct PixelBubbleShape: Shape {
    let squareBottomRight: Bool
    var step: CGFloat = 3
    var inset: CGFloat = 0

    func path(in rect: CGRect) -> Path {
        let b = inset
        let s = min(step, floor(max(0, min(rect.width, rect.height) - b * 2) / 8))
        let u1 = s
        let u2 = s * 2
        let u4 = s * 4
        let arc: [(CGFloat, CGFloat)] = s > 0
            ? [(0, u4), (u1, u4), (u1, u2), (u2, u2), (u2, u1), (u4, u1), (u4, 0)]
            : [(0, 0)]

        var pts: [CGPoint] = []
        for (dx, dy) in arc {
            pts.append(CGPoint(x: rect.minX + dx + b, y: rect.minY + dy + b))
        }
        for (dx, dy) in arc.reversed() {
            pts.append(CGPoint(x: rect.maxX - dx - b, y: rect.minY + dy + b))
        }
        if squareBottomRight {
            pts.append(CGPoint(x: rect.maxX - b, y: rect.maxY - b))
        } else {
            for (dx, dy) in arc {
                pts.append(CGPoint(x: rect.maxX - dx - b, y: rect.maxY - dy - b))
            }
        }
        if !squareBottomRight {
            pts.append(CGPoint(x: rect.minX + b, y: rect.maxY - b))
        } else {
            for (dx, dy) in arc.reversed() {
                pts.append(CGPoint(x: rect.minX + dx + b, y: rect.maxY - dy - b))
            }
        }

        var path = Path()
        if let first = pts.first {
            path.move(to: first)
            for p in pts.dropFirst() { path.addLine(to: p) }
            path.closeSubpath()
        }
        return path
    }
}

/// Right-clicking a message offers its actions. Cards and steps have none, so they leave the click alone.
private struct MessageActions:ViewModifier {
    let enabled:Bool
    @PanelActions let actions:() -> [PanelAction]
    func body(content:Content) -> some View { if enabled { content.secondaryActions("Message") { actions() } } else { content } }
}

struct NativeTaskCard:View {
    let id:String, agent:String
    @EnvironmentObject private var model:Model
    @State private var task:Value?
    @State private var loaded = false
    @State private var busy = false
    func update(_ state:String) {
        busy = true; Task { defer { busy = false }; do { task = try await model.request("tasks/" + id,["state":state],method:"PATCH") } catch { model.report(error) } }
    }
    var body:some View {
        VStack(alignment:.leading) {
            if let task {
                Text(task.string("title")).bold(); Text(task.string("note"))
                Text(task.string("state").replacingOccurrences(of:"_",with:" ").capitalized)
                if case .number(let progress) = task["progress"] { ProgressView(value:progress) }
                if ["done","cancelled","failed"].contains(task.string("state")) { Button("Reopen") { update("todo") } }
                else { HStack { Button("Mark done") { update("done") }; Button("Cancel task") { update("cancelled") } } }
            } else if loaded { Text("This task has been removed.") } else { ProgressView() }
        }.disabled(busy).task {
            do { let tasks:[Value] = try await model.request("tasks?agentId=" + agent); task = tasks.first { $0.identifier == id }; loaded = true }
            catch { model.report(error) }
        }
    }
}
struct DocumentCardLink:View {
    let id:String
    @EnvironmentObject private var model:Model
    @State private var showing = false
    var body:some View {
        Button("Open document") { showing = true }
            .sheet(isPresented:$showing) {
                VStack(alignment:.leading) {
                    NativeDocumentTab(id:id,onClose:{ showing = false })
                    Button("Close") { showing = false }.keyboardShortcut(.cancelAction)
                }.padding(24).frame(width:680,height:520)
            }
    }
}

struct TranscriptEntry:Identifiable {
    var first:Line
    var steps:[Line] = []
    let divider:Bool
    var id:Int { first.seq }
    static func entries(_ rows:[Line]) -> [Self] {
        var entries:[Self] = [], previous:Double?
        entries.reserveCapacity(rows.count)
        for row in rows {
            append(row, previousCreatedAt: previous, into: &entries)
            previous = row.createdAt
        }
        return entries
    }
    static func append(_ row: Line, previousCreatedAt: Double?, into entries: inout [Self]) {
        let divider = previousCreatedAt.map { row.createdAt - $0 > 45*60*1000 } ?? true
        let step = row.kind == "tool" || row.body.interim == true
        if step, !divider, entries.last?.steps.isEmpty == false {
            entries[entries.count - 1].steps.append(row)
        } else {
            entries.append(Self(first: row, steps: step ? [row] : [], divider: divider))
        }
    }
    /// Returns true if updated in O(1), false if the row changed kind/step classification and needs a full rebuild.
    static func updateTail(_ row: Line, in entries: inout [Self]) -> Bool {
        guard !entries.isEmpty else { return false }
        let idx = entries.count - 1
        let isStep = row.kind == "tool" || row.body.interim == true
        if entries[idx].steps.isEmpty {
            guard !isStep, entries[idx].first.seq == row.seq else { return false }
            entries[idx].first = row
            return true
        } else {
            guard isStep, let lastStepIdx = entries[idx].steps.indices.last, entries[idx].steps[lastStepIdx].seq == row.seq else {
                return false
            }
            entries[idx].steps[lastStepIdx] = row
            if lastStepIdx == 0 { entries[idx].first = row }
            return true
        }
    }
}
struct TranscriptSteps:View {
    private static let detailSurface = Color.surface(0xFBFBFA, 0x1A1A1A)
    let rows:[Line]
    let focused:Int?
    @State private var expanded = false
    private var title:String {
        let active = rows.first { ["running","awaiting-approval"].contains($0.body.status ?? "") }
        return active?.body.label ?? (String(rows.count) + (rows.count == 1 ? " step" : " steps") + (rows.first?.body.label.map { " · " + $0 } ?? ""))
    }
    var body:some View {
        VStack(alignment:.center,spacing:6) {
            Button { expanded.toggle() } label: {
                HStack(spacing:5) {
                    Image(systemName:expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size:9,weight:.medium))
                    Text(title)
                        .font(.system(size:12,design:.monospaced))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal,8)
                .padding(.vertical,3)
                .contentShape(Rectangle())
            }.buttonStyle(.plain)
            if expanded {
                VStack(alignment:.leading,spacing:8) {
                    ForEach(rows) { row in
                        VStack(alignment:.leading,spacing:3) {
                            Text(row.body.label ?? row.body.text ?? "").font(.system(size:12,weight:.medium,design:.monospaced))
                            if let status = row.body.status { Text(status.replacingOccurrences(of:"-",with:" ").capitalized).font(.caption) }
                            if let preview = row.body.preview { Text(preview).font(.caption.monospaced()) }
                            if let summary = row.body.summary { Text(summary).font(.caption) }
                        }.textSelection(.enabled).frame(maxWidth:.infinity,alignment:.leading)
                    }
                }
                .foregroundStyle(.secondary)
                .padding(10)
                .frame(maxWidth:560,alignment:.leading)
                .background(Self.detailSurface)
                .border(Color.primary.opacity(0.12))
            }
        }
        .frame(maxWidth:.infinity,alignment:.center)
        .onChange(of:focused,initial:true) { _,seq in if rows.contains(where:{$0.seq == seq}) { expanded = true } }
    }
}
struct TranscriptBottom:PreferenceKey {
    static let defaultValue = CGFloat.zero
    static func reduce(value:inout CGFloat,nextValue:()->CGFloat) { value = nextValue() }
}

private enum MessageImageCache {
    static let shared: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 80
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()
}

/// Pictures in a message, shown on their own at their natural size (never stretched), without a bubble.
/// Right-click, or the VoiceOver actions, offer Save and Copy.
struct MessageImages:View {
    let files:[FileAttachment]
    let trailing:Bool
    var body:some View {
        VStack(alignment:trailing ? .trailing : .leading,spacing:6) { ForEach(files) { MessageImage(file:$0) } }
    }
}
private struct MessageImage:View {
    let file:FileAttachment
    @EnvironmentObject private var model:Model
    @State private var image:NSImage?
    @State private var failed = false
    var body:some View {
        Group {
            if let image {
                Image(nsImage:image).resizable().interpolation(.high).aspectRatio(contentMode:.fit)
                    .frame(maxWidth:min(480,image.size.width),maxHeight:min(420,image.size.height))
            } else if failed {
                AttachmentButton(file:file)
            } else {
                Rectangle().fill(Color.primary.opacity(0.06)).frame(width:180,height:110)
            }
        }
        .accessibilityElement(children:.ignore).accessibilityLabel(file.name).accessibilityAddTraits(.isImage)
        .secondaryActions(file.name) {
            PanelAction("Save image…") { save() }.disabled(image == nil)
            PanelAction("Copy image") { if let image { NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects([image]) } }.disabled(image == nil)
        }
        .task(id:file.id) {
            let key = file.id as NSString
            if let cached = MessageImageCache.shared.object(forKey: key) {
                image = cached
                failed = false
                return
            }
            do {
                let (bytes,response) = try await URLSession.shared.data(from:model.endpoint("attachments/" + file.id))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { failed = true; return }
                let picture: NSImage? = await Task.detached(priority: .userInitiated) {
                    NSImage(data: bytes)
                }.value
                guard !Task.isCancelled else { return }
                guard let picture else { failed = true; return }
                let cost = max(bytes.count, Int(picture.size.width * picture.size.height * 4))
                MessageImageCache.shared.setObject(picture, forKey: key, cost: cost)
                image = picture
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
    private func save() {
        let panel = NSSavePanel(); panel.nameFieldStringValue = URL(fileURLWithPath:file.name).lastPathComponent
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        let url = model.endpoint("attachments/" + file.id)
        Task {
            do {
                let (bytes, response) = try await URLSession.shared.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                try await Task.detached(priority: .userInitiated) { try bytes.write(to: destination, options: .atomic) }.value
            } catch { model.report(error) }
        }
    }
}
