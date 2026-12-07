import AVFoundation
import SwiftUI

/// A question from the agent (Hermes's clarify tool): tap a choice, tick several and send, or type an answer.
struct QuestionCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @EnvironmentObject private var model: Model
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
    @EnvironmentObject private var model: Model
    @StateObject private var player = MemoPlayer()
    @State private var showTranscript = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Button { player.toggle(url: model.endpoint("attachments/" + file.id)) { model.report($0) } } label: {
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
    private var ticker: Timer?
    private var loadTask: Task<Void, Never>?

    func toggle(url: URL, report: @escaping (Error) -> Void) {
        if let player {
            if player.isPlaying { player.pause(); playing = false; ticker?.invalidate() } else { start(player) }
            return
        }
        guard loadTask == nil else { return }
        loadTask = Task {
            defer { loadTask = nil }
            do {
                // Downloaded through the app's own session, which carries the sign-in.
                let (data, response) = try await URLSession.shared.data(from: url)
                try Task.checkCancellation()
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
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

    func stop() { loadTask?.cancel(); loadTask = nil; player?.stop(); playing = false; ticker?.invalidate() }

    private func start(_ player: AVAudioPlayer) {
        player.play(); playing = true
        ticker?.invalidate()
        ticker = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            Task { @MainActor in guard let self, let p = self.player else { return }; self.elapsed = p.currentTime }
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.playing = false; self.elapsed = 0; self.ticker?.invalidate() }
    }
}
