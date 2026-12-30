import SwiftUI

struct TranscriptBubble: View {
    private static let detailSurface = Color.surface(0xFBFBFA, 0x1A1A1A)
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

    @ChatModel private var model: ChatStore
    @Environment(\.colorScheme) private var scheme
    var watchesStream = false
    let line: Line
    let chat: Chat
    var showModel = true
    var sources: [ChatMemory.Source] = []
    @State private var picking = false
    @State private var reacting = false
    @State private var connecting = false
    @State private var signIn: Task<Void, Never>?

    private var senderAgent: Agent? {
        let sender = line.body.from
        let agentID = sender?.string("kind") == "agent" ? sender?.string("id") : chat.agentId
        let agents = model.workspace?.agents
        return agents?.first { $0.id == agentID } ?? agents?.first { $0.id == chat.agentId }
    }
    private var linkColour: MessageColor {
        let key = senderAgent?.avatarColor ?? "ink"
        let rgb = scheme == .dark ? Agent.portraitColours[key] ?? 0xD9D4C8 : Agent.actionColours[key] ?? 0x33302B
        return MessageColor(Color(hex24:rgb))
    }
    private var accentColor: Color {
        senderAgent?.adaptiveAccent ?? Color.surface(0x33302B, 0xD9D4C8)
    }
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

    @ViewBuilder var body: some View {
        switch line.kind {
        case "message":
            message
        case "event", "notice":
            event
        case "card":
            card
        default:
            if let text = line.body.text { Text(text).foregroundStyle(.secondary).textSelection(.enabled) }
        }
    }

    private var message: some View {
        let text = line.body.text ?? ""
        let attachments = line.body.attachments ?? []
        let pictures = attachments.filter { $0.mime?.hasPrefix("image/") == true }
        let audios = attachments.filter { $0.mime?.hasPrefix("audio/") == true }
        let files = attachments.filter { $0.mime?.hasPrefix("image/") != true && $0.mime?.hasPrefix("audio/") != true }
        let streaming = line.body.streaming == true
        let imageOnly = !ownerMessage && !streaming && Self.matches(Self.imageOnlyRegex, text)
        let showText = !text.isEmpty && !imageOnly && !(line.body.voice == true && !audios.isEmpty)
        let alignment: Alignment = ownerMessage ? .trailing : .leading

        return VStack(alignment: ownerMessage ? .trailing : .leading, spacing: 4) {
            if let sender = line.body.from {
                let kind = sender.string("kind")
                let senderLabel = kind == "voice" ? "You, on a call"
                    : kind == "routine" ? "Routine: " + sender.string("name")
                    : sender.string("name")
                Text(senderLabel)
                    .font(.caption.bold()).foregroundStyle(kind == "agent" ? accentColor : .primary)
            }
            if !pictures.isEmpty { MessageImages(files: pictures, trailing: ownerMessage) }
            VStack(alignment: ownerMessage ? .trailing : .leading, spacing: 6) {
                if showText || streaming || !files.isEmpty {
                    VStack(alignment: .leading, spacing: 7) {
                        if showText || streaming { messageText(text) }
                        ForEach(files) { AttachmentButton(file: $0) }
                    }
                    .padding(.vertical, 11).padding(.horizontal, 15)
                    .foregroundStyle(Color.primary)
                    .background(TranscriptSurface(ownerMessage: ownerMessage, message: true,
                                                 accentColor: senderAgent?.hasCustomAccent == true ? accentColor : nil))
                    .modifier(MessageActions(text: text, react: react))
                    .frame(maxWidth: 680, alignment: alignment)
                }
                if imageOnly { RichMessage(source: text, accent: linkColour).frame(maxWidth: 480, alignment: .leading) }
                ForEach(audios) { VoiceMemoView(file: $0, transcript: line.body.voice == true ? text : nil) }
            }
            if !streaming {
                messageTools
            }
            if picking {
                FlowLayout(spacing: 4) {
                    ForEach(ChatReactions.options, id: \.emoji) { reaction in
                        Button { react(reaction.emoji) } label: {
                            Text(reaction.emoji).font(.system(size: 18))
                                .frame(width: 40, height: 40).contentShape(Rectangle())
                        }.accessibilityLabel("React with " + reaction.label)
                    }
                    if !text.isEmpty {
                        Button("Copy") { copyChatText(text); picking = false }.buttonStyle(RoomControlStyle())
                    }
                }
                .buttonStyle(.plain).padding(4).background(Color.floating).border(Color.primary.opacity(0.2))
                .accessibilityAction(.escape) { picking = false }
            }
            if let reactions = line.body.reactions, !reactions.isEmpty {
                ChatReactions(reactions: reactions, react: react).disabled(reacting)
            }
            if !ownerMessage, !streaming, !sources.isEmpty {
                MemoryCitations(sources: sources)
            }
        }
        .frame(maxWidth: .infinity, alignment: alignment)
        .tint(accentColor)
        .interfaceMotion(picking)
    }

    @ViewBuilder private func messageText(_ text: String) -> some View {
        if line.body.role == "assistant" {
            if line.body.streaming != true, Self.matches(Self.richMarkdownRegex, text) {
                RichMessage(source: text, accent: linkColour)
            } else {
                TranscriptBodyText(line: line, accent: accentColor, linkColour: linkColour, watchesStream: watchesStream)
            }
        } else if !ownerSections.isEmpty {
            ForEach(ownerSections.indices, id: \.self) { i in
                if i > 0 { Divider().padding(.vertical, 3) }
                Text(verbatim: ownerSections[i]).font(.system(size: 14, weight: .regular, design: .monospaced)).lineSpacing(3).textSelection(.enabled)
            }
        } else {
            Text(verbatim: text).font(.system(size: 14, weight: .regular, design: .monospaced)).lineSpacing(3).textSelection(.enabled)
        }
    }

    private var messageTools: some View {
        Button { picking.toggle() } label: {
            HStack(spacing: 5) {
                if ownerMessage { time }
                Image(systemName: picking ? "xmark" : "face.smiling").font(.system(size: 12.5))
                if !ownerMessage { time }
                if showModel, let model = line.body.model, !model.string("model").isEmpty {
                    let used = model.string("model")
                    ServiceMark(id: model.string("provider"), kind: .provider, size: 12)
                    Text(used.split(separator: "/").last.map(String.init) ?? used).font(.system(size: 10, design: .monospaced)).lineLimit(1)
                }
            }
            .foregroundStyle(.secondary)
            .fixedSize()
            .padding(.horizontal, 4)
            .padding(.vertical, 4)
            .frame(minWidth: 44, minHeight: 28, alignment: ownerMessage ? .trailing : .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(picking ? "Close message actions" : "React")
        .accessibilityValue(time)
        .help(modelNote)
        .disabled(reacting || line.body.streaming == true)
    }

    /// Which model wrote this and why it was chosen. Conversation options change it for the chat.
    private var modelNote: String {
        guard let used = line.body.model, !used.string("model").isEmpty else { return "React or copy" }
        let why = used.string("why")
        return used.string("model") + (used["auto"].display == "true" ? " · chosen by Kanto" : " · fixed") + (why.isEmpty ? "" : "\n" + why) + "\nClick to react or copy"
    }

    private var time: Text {
        Text(Date(timeIntervalSince1970: line.createdAt / 1000), format: .dateTime.hour().minute())
            .font(.system(size: 10, design: .monospaced))
    }

    private func react(_ emoji: String) {
        guard !reacting, line.body.streaming != true else { return }
        picking = false
        reacting = true
        Task {
            defer { reacting = false }
            do { let _: Receipt = try await model.request("chats/\(chat.id)/rows/\(line.seq)/react", ["emoji": emoji]) }
            catch { model.report(error) }
        }
    }

    private var event: some View {
        let body = line.body
        let label = body.text ?? body.title ?? body.label ?? body.detail ?? line.kind.capitalized
        return VStack(alignment: .center, spacing: 6) {
            Text(label).multilineTextAlignment(.center).textSelection(.enabled)
            if let detail = body.detail, detail != label { Text(detail).textSelection(.enabled) }
            if let origin = body.origin {
                Button("Back to " + origin.string("section").capitalized + " ↗") {
                    model.openChatRoom(origin.string("section"), item: origin.string("id"))
                }.buttonStyle(RoomControlStyle())
            }
            if let need = body.need { setupLink(need) }
            if let call = body.call {
                let entries = call["transcript"].elements
                let tasks = call["tasks"].elements
                if !entries.isEmpty || !tasks.isEmpty {
                    DisclosureGroup("Call transcript") {
                        ForEach(Array(tasks.enumerated()), id: \.offset) { _, task in
                            Label(task.display, systemImage: "checklist")
                        }
                        ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                            Text(entry.string("role").capitalized + " · " + entry.string("text")).textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }.padding(10).background(Self.detailSurface).border(Color.primary.opacity(0.12))
                }
            }
        }.font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary)
            .padding(.vertical, 2).frame(maxWidth: 560).frame(maxWidth: .infinity)
    }

    @ViewBuilder private var card: some View {
        let body = line.body
        if body.card == "artifact" {
            ArtifactCardView(card: body, chatId: chat.id, seq: line.seq)
                .frame(maxWidth: 680, alignment: .leading)
        } else if body.card == "a2ui", let messages = body.messages, messages.count == 2 {
            briefing(messages)
        } else if body.card == "request", let team = body.teamChatId {
            let recipient: String = model.workspace?.agents.first { $0.id == body.toAgentId }?.name ?? "agent"
            let status: String = (body.status ?? "").capitalized
            VStack(alignment: .leading, spacing: 8) {
                Text("Messaged \(recipient) · \(status)")
                    .font(.caption.bold()).foregroundStyle(.secondary)
                if let summary = body.summary { Text(summary).textSelection(.enabled) }
                if let answer = body.answer { Text(answer).textSelection(.enabled) }
                Button("View exchange") { model.openChatTab(team, from: chat.id) }.buttonStyle(RoomControlStyle())
            }.roomCard(compact: true)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                cardBody
            }
            .padding(.vertical, 11).padding(.horizontal, 15)
            .background(TranscriptSurface(ownerMessage: false, message: false,
                                          accentColor: senderAgent?.hasCustomAccent == true ? accentColor : nil))
            .frame(maxWidth: 680, alignment: .leading)
        }
    }

    @ViewBuilder private var cardBody: some View {
        let body = line.body
        switch body.card {
        case "elicitation":
            ElicitationCardView(chatId: chat.id, seq: line.seq, card: body).id(line.updatedSeq)
        case "mcp_task":
            McpTaskCardView(chatId: chat.id, seq: line.seq, card: body)
        case "instructions_draft":
            InstructionsDraftCardView(chatId: chat.id, seq: line.seq, card: body)
        case "settings_change":
            SettingsChangeCardView(chatId: chat.id, seq: line.seq, card: body)
        case "staged_action":
            StagedActionCardView(card: body)
        case "followup":
            FollowupCardView(card: body)
        case "question":
            Text("Question").font(.caption.bold()).foregroundStyle(.secondary)
            QuestionCardView(chatId: chat.id, seq: line.seq, card: body)
        case "approval":
            HStack(spacing: 7) {
                ToolMark(name: body.tool ?? "", payload: body.payload, size: 17, fallback: "exclamationmark.shield")
                Text("Approval").font(.caption.bold()).foregroundStyle(.secondary)
            }
            Text(body.title ?? "Approval requested")
            if let detail = body.detail { Text(detail).font(.callout).textSelection(.enabled) }
            if body.status == "pending", let id = body.approvalId {
                ApprovalActions(id: id, choices: body.choices ?? ["once", "deny"], payload: body.payload)
            } else { Text((body.status ?? "").capitalized).foregroundStyle(.secondary) }
        case "email":
            if let draft = body.draft, let id = body.draftId, let version = body.version, let hash = body.payloadHash {
                NativeEmail(id: id, hash: hash, version: version, status: body.status ?? "", draft: draft)
                    .id(hash + (body.status ?? ""))
                if let error = body.error { Text(error).foregroundStyle(.red) }
            }
        case "weather":
            weather
        case "items":
            let label = ["product": "Products", "flight": "Flights", "hotel": "Hotels", "event": "Calendar"]
            Text(body.title ?? label[body.kind ?? ""] ?? "Cards").font(.caption.bold()).foregroundStyle(.secondary)
            RichCardsView(kind: body.kind ?? "", items: body.items ?? [])
        case "task":
            if let task = body.taskId { NativeTaskCard(id: task) }
        case "connect":
            if let toolkit = body.toolkit { connection(toolkit) }
        default:
            Text((body.card ?? "Update").replacingOccurrences(of: "_", with: " ").capitalized)
                .font(.caption.bold()).foregroundStyle(.secondary)
            if let title = body.title ?? body.label { Text(title).bold() }
            if let detail = body.detail ?? body.text ?? body.message ?? body.reason { Text(detail).textSelection(.enabled) }
            if let subtitle = body.excerpt ?? body.answer ?? body.summary { Text(subtitle).textSelection(.enabled) }
            if let preview = body.preview { DisclosureGroup("Arguments") { Text(preview).textSelection(.enabled) } }
            if let status = body.status { Text(status.capitalized).font(.caption).foregroundStyle(.secondary) }
            if let error = body.error { Text(error).foregroundStyle(.red) }
            if let doc = body.documentId {
                Button("Open document") { model.openChatTab("doc:" + doc, from: chat.id) }.buttonStyle(RoomControlStyle())
            }
            if let experiment = body.experimentId {
                Button("Compare alternatives") { model.openChatRoom("experiments", item: experiment) }.buttonStyle(RoomControlStyle())
            }
            if let need = body.need { setupLink(need) }
        }
    }

    private func setupLink(_ need: String) -> some View {
        Button("Open settings") {
            let tabs = ["composio": "apps", "computer": "computer", "orgo": "computer", "model": "models",
                        "xai": "platform", "honcho": "memory"]
            model.openChatSettings(tabs[need] ?? "permissions")
        }.buttonStyle(RoomControlStyle())
    }

    @ViewBuilder private func connection(_ toolkit: String) -> some View {
        let body = line.body
        let name = body.toolkitName ?? toolkit
        HStack(spacing: 8) {
            ServiceMark(id: toolkit, logo: body.logo)
            Text(name).font(.headline)
        }
        if let reason = body.reason, !reason.isEmpty, reason != name { Text(reason) }
        if let error = body.resumeError { Text(error).foregroundStyle(.secondary) }
        if body.status == "pending" {
            let requester = model.workspace?.agents.first { $0.id == (body.agentId ?? chat.agentId) }?.name ?? "this agent"
            Text("Connecting from this request gives " + requester + " access to " + name + ".").font(.caption)
            FlowLayout(spacing: 8) {
                Button(connecting ? "Waiting for sign-in…" : "Connect " + name) {
                    connecting = true
                    signIn = Task {
                        defer { connecting = false }
                        do { try await model.connectApp(toolkit, chat: chat.id, seq: line.seq) }
                        catch { if !Task.isCancelled { model.report(error) } }
                    }
                }.disabled(connecting)
                Button("Not now") { signIn?.cancel(); cardAction("skip") }
            }.buttonStyle(RoomControlStyle())
        } else {
            Text((body.status ?? "").capitalized)
            if body.status == "connected", body.resumeRunId == nil {
                Button(body.granted == true ? "Resume task" : "Allow agent and resume") { cardAction("resume") }
                    .buttonStyle(RoomControlStyle()).disabled(connecting)
            }
        }
    }

    @ViewBuilder private var weather: some View {
        if let location = line.body.location, let current = line.body.current {
            Text(location).font(.headline)
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(current["tempC"].display + "°").font(.system(size: 32, weight: .medium))
                Text(current.string("condition")).foregroundStyle(.secondary)
            }
            ForEach(Array((line.body.days ?? []).enumerated()), id: \.offset) { _, day in
                Divider()
                HStack(spacing: 8) {
                    Text(day.string("date"))
                    Text(day.string("condition")).foregroundStyle(.secondary)
                    Spacer(minLength: 4)
                    Text(day["minC"].display + "–" + day["maxC"].display + " °C").monospacedDigit()
                }.font(.callout)
            }
            if let source = line.body.source { Text(source).font(.caption).foregroundStyle(.secondary) }
        }
    }

    @ViewBuilder private func briefing(_ messages: [Value]) -> some View {
        let update = messages[0]["surfaceUpdate"], begin = messages[1]["beginRendering"]
        let nodes = update["components"].elements
        if update.string("surfaceId") == begin.string("surfaceId"),
           let root = nodes.first(where: { $0.identifier == begin.string("root") }) {
            let ids = root["component"]["Column"]["children"]["explicitList"].elements.map(\.display)
            let labels = ids.compactMap { key in nodes.first { $0.identifier == key }?["component"]["Text"] }
            let title = labels.first?["text"].string("literalString") ?? "Briefing"
            let sections = labels.indices.compactMap { i -> (String, String)? in
                guard labels[i].string("usageHint") == "h3", i + 1 < labels.count else { return nil }
                return (labels[i]["text"].string("literalString"), labels[i + 1]["text"].string("literalString"))
            }
            BriefingBoard(title: title, sections: sections, facts: briefingFacts(ids, nodes))
        }
    }
}
