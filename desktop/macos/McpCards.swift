import AppKit
import SwiftUI

/// A small square status badge in the style of the staged action card.
struct CardBadge: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text.uppercased())
            .font(.system(size: 10, weight: .semibold, design: .monospaced))
            .foregroundStyle(color).lineLimit(1).fixedSize(horizontal: true, vertical: false)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(color.opacity(0.12))
            .overlay { Rectangle().strokeBorder(color.opacity(0.45)) }
    }
}

private let amber = Color(hex24: 0xD99B26)
private let green = Color(hex24: 0x3D9970)

/// An MCP server paused a tool call to ask for input (MCP elicitation): a short form, or a link to open.
struct ElicitationCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @EnvironmentObject private var model: Model
    @State private var text: [String: String] = [:]
    @State private var flags: [String: Bool] = [:]
    @State private var picks: [String: Set<String>] = [:]
    @State private var busy = false
    @State private var localError = ""

    private var status: String { card.status ?? "pending" }
    private var fields: [Value] { card.fields ?? [] }
    private var statusText: String {
        switch status { case "accepted": "Sent"; case "declined": "Declined"; case "cancelled": "Cancelled"; case "expired": "No longer waiting"; default: "Waiting for you" }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text((card.server ?? "A server") + " needs your input").font(.system(size: 13.5, weight: .semibold, design: .monospaced)).lineLimit(2)
                Spacer(minLength: 8)
                CardBadge(text: statusText, color: status == "pending" ? amber : status == "accepted" ? green : .secondary)
            }
            Text(card.message ?? "").textSelection(.enabled)
            if let tool = card.tool { Text("Asked while running \(tool). Your answer goes only to \(card.server ?? "that server").").font(.caption).foregroundStyle(.secondary) }
            if status == "pending" {
                if card.mode == "url", let raw = card.url, let url = URL(string: raw) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(url.host() ?? raw).font(.system(size: 13, weight: .semibold, design: .monospaced))
                        Text(raw).font(.caption.monospaced()).foregroundStyle(.secondary).textSelection(.enabled)
                    }.padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color.primary.opacity(0.04)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
                    HStack(spacing: 8) {
                        Button("Open " + (url.host() ?? "link")) { NSWorkspace.shared.open(url); send("accept") }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Decline") { send("decline") }.buttonStyle(RoomControlStyle()).disabled(busy)
                    }
                } else {
                    ForEach(Array(fields.enumerated()), id: \.offset) { _, field in fieldView(field) }
                    HStack(spacing: 8) {
                        Button(fields.isEmpty ? "Continue" : "Send") { submit() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Decline") { send("decline") }.buttonStyle(RoomControlStyle()).disabled(busy)
                    }
                }
            }
            if !localError.isEmpty { Text(localError).font(.caption).foregroundStyle(.red) }
        }
        .frame(maxWidth: 480, alignment: .leading)
        .textFieldStyle(DetailField())
        .onAppear(perform: seed)
    }

    private func seed() {
        for f in fields {
            let name = f.string("name")
            switch f.string("type") {
            case "boolean": if flags[name] == nil { flags[name] = f["default"].display == "true" }
            case "multi": if picks[name] == nil { picks[name] = Set(f["default"].elements.map(\.display)) }
            default: if text[name] == nil { let d = f["default"]; if case .null = d { text[name] = "" } else { text[name] = d.display } }
            }
        }
    }

    @ViewBuilder private func fieldView(_ f: Value) -> some View {
        let name = f.string("name"), title = f.string("title").isEmpty ? name : f.string("title")
        let required = f["required"].display == "true"
        VStack(alignment: .leading, spacing: 4) {
            switch f.string("type") {
            case "boolean":
                Toggle(isOn: Binding(get: { flags[name] ?? false }, set: { flags[name] = $0 })) { Text(title) }.toggleStyle(TerminalToggle())
            case "enum":
                SquareChoices(label: title + (required ? "" : " (optional)"), selection: Binding(get: { text[name] ?? "" }, set: { text[name] = $0 }),
                              options: (required ? [] : [(value: "", title: "None")]) + f["options"].elements.map { (value: $0.string("value"), title: $0.string("label")) })
            case "multi":
                Text(title + (required ? "" : " (optional)")).font(.system(size: 13, weight: .medium))
                ForEach(f["options"].elements, id: \.display) { o in
                    let value = o.string("value")
                    Toggle(isOn: Binding(get: { picks[name]?.contains(value) ?? false }, set: { on in var s = picks[name] ?? []; if on { s.insert(value) } else { s.remove(value) }; picks[name] = s })) { Text(o.string("label")) }.toggleStyle(TerminalToggle())
                }
            default:
                LabelledField(label: title + (required ? "" : " (optional)"), text: Binding(get: { text[name] ?? "" }, set: { text[name] = $0 }))
            }
            if !f.string("description").isEmpty { Text(f.string("description")).font(.caption).foregroundStyle(.secondary) }
        }
    }

    private func submit() {
        var content: [String: Any] = [:]
        for f in fields {
            let name = f.string("name")
            switch f.string("type") {
            case "boolean": content[name] = flags[name] ?? false
            case "multi": if let s = picks[name], !s.isEmpty { content[name] = Array(s) }
            case "number", "integer":
                let raw = (text[name] ?? "").trimmingCharacters(in: .whitespaces)
                if !raw.isEmpty { content[name] = Double(raw).map { f.string("type") == "integer" && $0.rounded() == $0 ? Int($0) as Any : $0 as Any } ?? raw }
            default:
                let raw = text[name] ?? ""
                if !raw.isEmpty { content[name] = raw }
            }
        }
        send("accept", content: content)
    }

    private func send(_ action: String, content: [String: Any]? = nil) {
        busy = true; localError = ""
        Task {
            defer { busy = false }
            do {
                var body: [String: Any] = ["action": action]
                if let content { body["content"] = content }
                let _: Receipt = try await model.request("chats/\(chatId)/rows/\(seq)/elicit", body)
            } catch { localError = error.localizedDescription }
        }
    }
}

/// A long-running MCP tool call running as a background task.
struct McpTaskCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @EnvironmentObject private var model: Model
    @State private var busy = false
    @State private var confirming = false
    @State private var localError = ""

    private var status: String { card.status ?? "working" }
    private var open: Bool { status == "working" || status == "input_required" }
    private var label: (String, Color) {
        switch status {
        case "input_required": ("Needs your input", amber)
        case "completed": ("Finished", green)
        case "failed": ("Failed", .red)
        case "cancelled": ("Cancelled", .secondary)
        default: ("Running", amber)
        }
    }
    private func ago(_ ms: Double?) -> String {
        guard let ms else { return "" }
        return RelativeDateTimeFormatter().localizedString(for: Date(timeIntervalSince1970: ms / 1000), relativeTo: .now)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text((card.server ?? "MCP") + ": " + (card.tool ?? "task")).font(.system(size: 13.5, weight: .semibold, design: .monospaced)).lineLimit(2)
                Spacer(minLength: 8)
                CardBadge(text: label.0, color: label.1)
            }
            if open, let message = card.statusMessage, !message.isEmpty { Text(message).font(.system(size: 12.5, design: .monospaced)).foregroundStyle(.secondary) }
            Text("Started \(ago(card.startedAt))" + (open ? ". You can keep chatting; the result comes back here." : " · ended \(ago(card.updatedAt))"))
                .font(.caption).foregroundStyle(.secondary)
            if let preview = card.resultPreview, !preview.isEmpty {
                Text(preview).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                    .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color.primary.opacity(0.04)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
            }
            if let err = card.error, !err.isEmpty { Text(err).font(.caption).foregroundStyle(.red) }
            if open {
                HStack(spacing: 8) {
                    if confirming {
                        Button("Cancel task") { cancel() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Keep running") { confirming = false }.buttonStyle(RoomControlStyle())
                    } else { Button("Cancel…") { confirming = true }.buttonStyle(RoomControlStyle()) }
                }
            }
            if !localError.isEmpty { Text(localError).font(.caption).foregroundStyle(.red) }
        }.frame(maxWidth: 480, alignment: .leading)
    }

    private func cancel() {
        busy = true; localError = ""
        Task {
            defer { busy = false; confirming = false }
            do { let _: Receipt = try await model.request("chats/\(chatId)/rows/\(seq)/cancel-task", [:]) } catch { localError = error.localizedDescription }
        }
    }
}

/// New instructions an agent drafted for itself. Only the owner can apply them.
struct InstructionsDraftCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @EnvironmentObject private var model: Model
    @State private var busy = false
    @State private var expanded = false
    @State private var localError = ""

    private var status: String { card.status ?? "pending" }

    var body: some View {
        let lines = (card.text ?? "").components(separatedBy: "\n")
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Proposed instructions").font(.system(size: 13.5, weight: .semibold, design: .monospaced))
                Spacer(minLength: 8)
                CardBadge(text: status == "pending" ? "For you to review" : status == "applied" ? "Applied" : "Discarded", color: status == "pending" ? amber : status == "applied" ? green : .secondary)
            }
            if let summary = card.summary { Text(summary).textSelection(.enabled) }
            Text(expanded ? (card.text ?? "") : lines.prefix(14).joined(separator: "\n") + (lines.count > 14 ? "\n…" : ""))
                .font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color.primary.opacity(0.04)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
            if lines.count > 14 { Button(expanded ? "Show less" : "Show all \(lines.count) lines") { expanded.toggle() }.buttonStyle(.plain).foregroundStyle(.secondary) }
            if status == "pending" {
                HStack(spacing: 8) {
                    Button("Apply") { act("apply") }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                    Button("Edit in Context") { model.requestedTab = "Context" }.buttonStyle(RoomControlStyle()).disabled(busy)
                    Button("Discard") { act("discard") }.buttonStyle(RoomControlStyle()).disabled(busy)
                }
            }
            if !localError.isEmpty { Text(localError).font(.caption).foregroundStyle(.red) }
        }.frame(maxWidth: 520, alignment: .leading)
    }

    private func act(_ action: String) {
        busy = true; localError = ""
        Task {
            defer { busy = false }
            do { let _: Receipt = try await model.request("chats/\(chatId)/rows/\(seq)/instructions", ["action": action]) } catch { localError = error.localizedDescription }
        }
    }
}

/// A change to Kano's settings that an agent proposed. Nothing changes until the owner applies it.
struct SettingsChangeCardView: View {
    let chatId: String
    let seq: Int
    let card: Line.Body
    @EnvironmentObject private var model: Model
    @State private var busy = false
    @State private var localError = ""

    private var status: String { card.status ?? "pending" }
    /// The web app's tab ids, mapped to the native Settings sections.
    private var section: String {
        ["permissions": "Permissions", "models": "Model Providers", "apps": "Connected apps", "mcp": "MCP Hub", "usage": "Usage", "account": "Account"][card.tab ?? ""] ?? "Permissions"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text(card.title ?? "Settings change").font(.system(size: 13.5, weight: .semibold, design: .monospaced)).lineLimit(2)
                Spacer(minLength: 8)
                CardBadge(text: status == "pending" ? "For you to review" : status == "applied" ? "Applied" : "Discarded", color: status == "pending" ? amber : status == "applied" ? green : .secondary)
            }
            if let summary = card.summary, !summary.isEmpty { Text(summary).textSelection(.enabled) }
            VStack(alignment: .leading, spacing: 5) {
                ForEach(Array((card.lines ?? []).enumerated()), id: \.offset) { _, line in
                    HStack(alignment: .firstTextBaseline, spacing: 10) {
                        Text(line.string("label")).foregroundStyle(.secondary).frame(minWidth: 110, alignment: .leading)
                        Text(line.string("before")).strikethrough().foregroundStyle(.secondary)
                        Image(systemName: "arrow.right").font(.caption).foregroundStyle(.secondary)
                        Text(line.string("after")).fontWeight(.semibold)
                    }.font(.system(size: 12.5)).textSelection(.enabled)
                }
            }
            .padding(8).frame(maxWidth: .infinity, alignment: .leading).background(Color.primary.opacity(0.04)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.14)) }
            if status == "pending", card.elevates == true {
                let name = model.workspace?.agents.first(where: { $0.id == card.agentId })?.name ?? "an agent"
                Label("This lets \(name) do more without asking you first. Nothing changes until you apply it.", systemImage: "exclamationmark.shield")
                    .font(.caption).foregroundStyle(amber)
            }
            if status == "pending" {
                HStack(spacing: 8) {
                    Button("Apply") { act("apply") }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                    Button("Open in Settings") { model.settingsSection = section }.buttonStyle(RoomControlStyle()).disabled(busy)
                    Button("Discard") { act("discard") }.buttonStyle(RoomControlStyle()).disabled(busy)
                }
            }
            if !localError.isEmpty { Text(localError).font(.caption).foregroundStyle(.red) }
        }.frame(maxWidth: 520, alignment: .leading)
    }

    private func act(_ action: String) {
        busy = true; localError = ""
        Task {
            defer { busy = false }
            do { let _: Receipt = try await model.request("chats/\(chatId)/rows/\(seq)/settings-change", ["action": action]) } catch { localError = error.localizedDescription }
        }
    }
}

