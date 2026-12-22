import AVFoundation
import SwiftUI

/// A question from the agent (Hermes's clarify tool): tap a choice, tick several and send, or type an answer.
struct QuestionCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @ChatModel private var model: ChatStore
    @State private var picked: [String] = []
    @State private var other = ""
    @State private var busy = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(card.question ?? "").textSelection(.enabled).foregroundStyle(Color.primary)
            switch card.status {
            case "pending": choices
            case "answered": Label(card.answer ?? "", systemImage: "checkmark").foregroundStyle(.secondary).textSelection(.enabled)
            default: Text("No longer waiting for an answer.").foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: 460, alignment: .leading)
    }

    @ViewBuilder private var choices: some View {
        let options = card.choices ?? []
        ForEach(Array(options.enumerated()), id: \.offset) { index, option in
            if card.multiSelect == true {
                Button { if picked.contains(option) { picked.removeAll { $0 == option } } else { picked.append(option) } } label: {
                    choiceRow(option, recommended: card.recommended == index, symbol: picked.contains(option) ? "checkmark.square.fill" : "square")
                }.buttonStyle(.plain).disabled(busy).accessibilityAddTraits(picked.contains(option) ? .isSelected : [])
            } else {
                Button { send(option) } label: { choiceRow(option, recommended: card.recommended == index, symbol: nil) }
                    .buttonStyle(.plain).disabled(busy)
            }
        }
        HStack(spacing: 8) {
            TextField(options.isEmpty ? "Type your answer" : "Or type your own answer", text: $other)
                .onSubmit { submitOther() }.disabled(busy)
            Button("Send") { submitOther() }.disabled(busy || other.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        if card.multiSelect == true || card.skippable == true {
            HStack(spacing: 8) {
                if card.multiSelect == true {
                    Button(picked.count == 1 ? "Send 1 choice" : "Send \(picked.count) choices") { send(options.filter { picked.contains($0) }) }
                        .disabled(busy || picked.isEmpty)
                }
                if card.skippable == true { Button("Skip") { send("skip") }.disabled(busy) }
            }
        }
    }

    private func choiceRow(_ option: String, recommended: Bool, symbol: String?) -> some View {
        HStack(spacing: 8) {
            if let symbol { Image(systemName: symbol) }
            Text(option).frame(maxWidth: .infinity, alignment: .leading)
            if recommended { Text("Recommended").font(.caption).foregroundStyle(.secondary) }
        }
        .padding(.horizontal, 10).padding(.vertical, 7)
        .background(Color.primary.opacity(0.05))
        .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }
        .contentShape(Rectangle())
    }

    private func submitOther() {
        let text = other.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { send(text) }
    }

    private func send(_ answer: Any) {
        busy = true
        Task {
            defer { busy = false }
            do { let _: Receipt = try await model.request("chats/\(chatId)/rows/\(seq)/answer", ["answer": answer]) }
            catch { model.report(error) }
        }
    }
}

/// Products, flights, hotels and calendar events from the agent's show_cards tool.
struct RichCardsView: View {
    let kind: String
    let items: [Value]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                Group {
                    switch kind {
                    case "flight": flight(item)
                    case "event": event(item)
                    default: tile(item)
                    }
                }
                .padding(10)
                .frame(maxWidth: 460, alignment: .leading)
                .background(Color.primary.opacity(0.04))
            }
        }
    }

    private func text(_ item: Value, _ key: String) -> String? { let s = item.string(key); return s.isEmpty ? nil : s }
    private func number(_ item: Value, _ key: String) -> Double? { if case .number(let n) = item[key] { return n }; return nil }
    private func link(_ item: Value) -> URL? {
        guard let raw = text(item, "url"), let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return nil }
        return url
    }
    private func rating(_ item: Value) -> String? {
        guard let value = number(item, "rating") else { return nil }
        let reviews = number(item, "reviews").map { " (" + Int($0).formatted() + ")" } ?? ""
        return "★ " + String(format: "%.1f", value) + reviews
    }

    @ViewBuilder private func tile(_ item: Value) -> some View {
        HStack(alignment: .top, spacing: 10) {
            if let raw = text(item, "image"), let url = URL(string: raw), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable().aspectRatio(contentMode: .fill) } else { Color.primary.opacity(0.06) }
                }
                .frame(width: 76, height: 76).clipped().accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 4) {
                if let url = link(item) { Link(text(item, "title") ?? "", destination: url).fontWeight(.semibold) }
                else { Text(text(item, "title") ?? "").fontWeight(.semibold) }
                let meta = [text(item, "price"), rating(item), text(item, "store"), text(item, "location")].compactMap { $0 }
                if !meta.isEmpty { Text(meta.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary) }
                let stay = [text(item, "checkIn").map { "In " + $0 }, text(item, "checkOut").map { "Out " + $0 }].compactMap { $0 }
                if !stay.isEmpty { Text(stay.joined(separator: " · ")).font(.caption).foregroundStyle(.secondary) }
                if let detail = text(item, "detail") { Text(detail).font(.caption).foregroundStyle(.secondary) }
            }
        }
    }

    @ViewBuilder private func flight(_ item: Value) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(text(item, "from") ?? "").fontWeight(.semibold)
                Image(systemName: "airplane").accessibilityHidden(true)
                Text(text(item, "to") ?? "").fontWeight(.semibold)
            }
            Text([text(item, "depart"), text(item, "arrive").map { "→ " + $0 }].compactMap { $0 }.joined(separator: " ")).monospacedDigit()
            let stops: String? = number(item, "stops").map { $0 == 0 ? "Nonstop" : "\(Int($0)) stop" + ($0 > 1 ? "s" : "") }
            let meta = [text(item, "airline"), text(item, "flightNumber"), text(item, "duration"), stops].compactMap { $0 }
            if !meta.isEmpty { Text(meta.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary) }
            if let detail = text(item, "detail") { Text(detail).font(.caption).foregroundStyle(.secondary) }
            HStack {
                if let price = text(item, "price") { Text(price).fontWeight(.bold) }
                Spacer(minLength: 8)
                if let url = link(item) { Link("Book", destination: url) }
            }
        }
    }

    @ViewBuilder private func event(_ item: Value) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            let allDay: Bool = { if case .bool(let b) = item["allDay"] { return b }; return false }()
            let when = allDay ? (text(item, "start") ?? "") + " · All day" : [text(item, "start"), text(item, "end")].compactMap { $0 }.joined(separator: " – ")
            Label(when, systemImage: "clock").font(.callout).foregroundStyle(.secondary).monospacedDigit()
            Text(text(item, "title") ?? "").fontWeight(.semibold)
            let meta = [text(item, "location"), text(item, "calendar")].compactMap { $0 }
            if !meta.isEmpty { Text(meta.joined(separator: " · ")).font(.callout).foregroundStyle(.secondary) }
            if let detail = text(item, "detail") { Text(detail).font(.caption).foregroundStyle(.secondary) }
            if let url = link(item) { Link("Open", destination: url) }
        }
    }
}

/// A voice memo (or any audio file) in a message: play and pause, how far in, and its transcript.
struct VoiceMemoView: View {
    let file: FileAttachment
    let transcript: String?
    @ChatModel private var model: ChatStore
    @StateObject private var player = MemoPlayer()
    @State private var showTranscript = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Button { player.toggle(load: { try await model.downloadChatFile(file) }, report: model.report) } label: {
                    Image(systemName: player.playing ? "pause.fill" : "play.fill").frame(width: 28, height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain).background(Color.primary.opacity(0.08))
                .accessibilityLabel(player.playing ? "Pause voice memo" : "Play voice memo")
                Label(transcript == nil ? file.name : "Voice memo", systemImage: "waveform").font(.caption).foregroundStyle(.secondary)
                if player.duration > 0 { Text(clock(player.elapsed) + " / " + clock(player.duration)).font(.caption).monospacedDigit().foregroundStyle(.secondary) }
            }
            if let transcript, !transcript.isEmpty {
                DisclosureGroup("Transcript", isExpanded: $showTranscript) { Text(transcript).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                    .font(.caption)
            }
        }
        .frame(maxWidth: 340, alignment: .leading)
        .onDisappear { player.stop() }
    }

    private func clock(_ t: TimeInterval) -> String { String(format: "%d:%02d", Int(t) / 60, Int(t) % 60) }
}

@MainActor final class MemoPlayer: NSObject, ObservableObject, AVAudioPlayerDelegate {
    @Published var playing = false
    @Published var elapsed: TimeInterval = 0
    @Published var duration: TimeInterval = 0
    private var player: AVAudioPlayer?
    nonisolated(unsafe) private var ticker: Timer?
    nonisolated(unsafe) private var loadTask: Task<Void, Never>?

    deinit {
        ticker?.invalidate()
        loadTask?.cancel()
    }

    func toggle(load: @escaping @MainActor () async throws -> Data, report: @escaping (Error) -> Void) {
        if let player {
            if player.isPlaying { player.pause(); playing = false; ticker?.invalidate(); ticker = nil } else { start(player) }
            return
        }
        guard loadTask == nil else { return }
        loadTask = Task {
            defer { loadTask = nil }
            do {
                // Downloaded through the app's own session, which carries the sign-in.
                let data = try await load()
                try Task.checkCancellation()
                #if os(iOS)
                let audio = AVAudioSession.sharedInstance()
                try? audio.setCategory(.playback, mode: .default)
                try? audio.setActive(true)
                #endif
                let created = try AVAudioPlayer(data: data)
                created.delegate = self
                player = created
                duration = created.duration
                start(created)
            } catch is CancellationError {
                return
            } catch { report(error) }
        }
    }

    func stop() { loadTask?.cancel(); loadTask = nil; player?.stop(); playing = false; ticker?.invalidate(); ticker = nil }

    private func start(_ player: AVAudioPlayer) {
        player.play(); playing = true
        ticker?.invalidate()
        ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in guard let self, let p = self.player else { return }; self.elapsed = p.currentTime }
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.playing = false; self.elapsed = 0; self.ticker?.invalidate(); self.ticker = nil }
    }
}

/// Inline 1-click staged proactive action card (Calendar event, Reminder, Finder move, Vault note, or bundle).
struct StagedActionCardView: View {
    let card: Line.Body
    @ChatModel private var model: ChatStore
    @State private var busy = false
    @State private var localError = ""

    private var status: String { card.status ?? "pending" }
    private var actionable: Bool { status == "pending" || status == "failed" }
    private var kindLabel: String {
        switch card.kind ?? "" {
        case "calendar_event": return "CALENDAR"
        case "reminder_create": return "REMINDER"
        case "finder_move": return "FINDER"
        case "vault_note": return "VAULT NOTE"
        case "draft_bundle": return "BUNDLE"
        default: return "STAGED"
        }
    }
    private var statusBadgeText: String {
        switch status {
        case "applied": return "APPLIED"
        case "applying": return "APPLYING…"
        case "discarded": return "DISCARDED"
        case "failed": return "FAILED"
        default: return "STAGED · \(kindLabel)"
        }
    }
    private var accent: Color {
        switch status {
        case "applied": return Color(hex24: 0x3D9970)
        case "failed": return Color.red
        case "discarded": return Color.secondary
        default: return Color(hex24: 0xD99B26)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(card.title ?? "Staged action")
                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Color.primary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                Text(statusBadgeText)
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundStyle(accent)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(accent.opacity(0.12))
                    .overlay { Rectangle().strokeBorder(accent.opacity(0.45)) }
            }

            if let summary = card.summary, !summary.isEmpty {
                Text(summary)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if let details = card.details, !details.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(details.enumerated()), id: \.offset) { _, row in
                        HStack(alignment: .top, spacing: 10) {
                            Text(row.string("label"))
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .frame(width: 78, alignment: .leading)
                            Text(row.string("value"))
                                .font(.system(size: 11.5, design: .monospaced))
                                .foregroundStyle(Color.primary)
                                .textSelection(.enabled)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                .padding(8)
                .background(Color.primary.opacity(0.04))
                .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
            }

            if let res = card.resultText, !res.isEmpty {
                Label(res, systemImage: "checkmark")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if let err = (!localError.isEmpty ? localError : (status == "failed" ? card.error : nil)), !err.isEmpty {
                Text(err)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(Color.red)
            }

            if actionable, let id = card.actionId {
                HStack(spacing: 8) {
                    Button(status == "failed" ? "Retry apply" : "Apply") {
                        perform("apply", id: id)
                    }
                    .buttonStyle(RoomControlStyle(primary: true))
                    .disabled(busy)

                    Button("Discard") {
                        perform("discard", id: id)
                    }
                    .buttonStyle(RoomControlStyle())
                    .disabled(busy)
                }
            }
        }
        .frame(maxWidth: 480, alignment: .leading)
        .onChange(of: status) { _, _ in localError = "" }
    }

    private func perform(_ verb: String, id: String) {
        busy = true
        localError = ""
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("proactive/staged/\(id)/\(verb)", [:])
                model.refreshChatActions()
            } catch {
                localError = error.localizedDescription
            }
        }
    }
}

/// Inline self-scheduling conditional follow-up card (Watching / Triggered / Auto-resolved / Cancelled).
struct FollowupCardView: View {
    let card: Line.Body
    @ChatModel private var model: ChatStore
    @State private var busy = false
    @State private var localError = ""

    private var status: String { card.status ?? "watching" }
    private var watching: Bool { status == "watching" }
    private var statusLabel: String {
        switch status {
        case "watching": return "WATCHING"
        case "triggered": return "TRIGGERED"
        case "auto_resolved": return "AUTO-RESOLVED"
        case "cancelled": return "CANCELLED"
        default: return "EXPIRED"
        }
    }
    private var accent: Color {
        switch status {
        case "watching": return Color(hex24: 0xD99B26)
        case "triggered", "auto_resolved": return Color(hex24: 0x3D9970)
        default: return Color.secondary
        }
    }
    private var checkTimeText: String {
        guard let ms = card.checkAt else { return "" }
        let d = Date(timeIntervalSince1970: ms / 1000)
        return d.formatted(date: .abbreviated, time: .shortened)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(card.title ?? "Conditional follow-up")
                    .font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Color.primary)
                    .lineLimit(2)
                Spacer(minLength: 8)
                Text(statusLabel)
                    .font(.system(size: 10, weight: .semibold, design: .monospaced))
                    .foregroundStyle(accent)
                    .lineLimit(1)
                    .fixedSize(horizontal: true, vertical: false)
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(accent.opacity(0.12))
                    .overlay { Rectangle().strokeBorder(accent.opacity(0.45)) }
            }

            VStack(alignment: .leading, spacing: 4) {
                if let cond = card.conditionText, !cond.isEmpty {
                    kvRow("If", cond)
                }
                if let act = card.actionText, !act.isEmpty {
                    kvRow("Then", act)
                }
                if !checkTimeText.isEmpty {
                    kvRow("Check", checkTimeText)
                }
            }
            .padding(8)
            .background(Color.primary.opacity(0.04))
            .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }

            if let out = card.outcomeText, !out.isEmpty {
                Text(out)
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
            }

            if !localError.isEmpty {
                Text(localError)
                    .font(.system(size: 11.5, design: .monospaced))
                    .foregroundStyle(Color.red)
            }

            if watching, let id = card.followupId {
                HStack(spacing: 8) {
                    Button("Run now") { perform("run", id: id) }
                        .buttonStyle(RoomControlStyle())
                        .disabled(busy)
                    Button("Cancel") { perform("cancel", id: id) }
                        .buttonStyle(RoomControlStyle())
                        .disabled(busy)
                }
            }
        }
        .frame(maxWidth: 480, alignment: .leading)
        .onChange(of: status) { _, _ in localError = "" }
    }

    private func kvRow(_ key: String, _ val: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Text(key)
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(.secondary)
                .frame(width: 52, alignment: .leading)
            Text(val)
                .font(.system(size: 11.5, design: .monospaced))
                .foregroundStyle(Color.primary)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func perform(_ verb: String, id: String) {
        busy = true
        localError = ""
        Task {
            defer { busy = false }
            do {
                let _: Receipt = try await model.request("proactive/followups/\(id)/\(verb)", [:])
                model.refreshChatActions()
            } catch {
                localError = error.localizedDescription
            }
        }
    }
}

struct NativeTaskCard:View {
    let id:String
    @ChatModel private var model: ChatStore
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
            do { let tasks:[Value] = try await model.request("tasks"); task = tasks.first { $0.identifier == id }; loaded = true }
            catch { model.report(error) }
        }
    }
}
