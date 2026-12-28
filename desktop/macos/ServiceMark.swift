import SwiftUI
import ImageIO

/// The same names, aliases and artwork are bundled with the web, Mac and iPhone clients.
/// Only catalogue entries can supply a filename. A saved website never triggers a favicon lookup.
struct ServiceMarks {
    struct Mark {
        let name: String
        let template: Bool
    }

    private struct Entry: Decodable {
        let template: Bool?
        let aliases: [String]?
        let hosts: [String]?
    }

    static let shared = ServiceMarks()
    private var services: [String: Mark] = [:]
    private var hosts: [String: Mark] = [:]

    private init() {
        guard let url = Bundle.main.url(forResource: "marks", withExtension: "json", subdirectory: "Brands"),
              let data = try? Data(contentsOf: url),
              let entries = try? JSONDecoder().decode([String: Entry].self, from: data) else { return }
        for (name, entry) in entries {
            let mark = Mark(name: name, template: entry.template == true)
            services[name] = mark
            for alias in entry.aliases ?? [] { services[Self.key(alias)] = mark }
            for host in entry.hosts ?? [] { hosts[host] = mark }
        }
    }

    static func key(_ id: String) -> String {
        id.lowercased().filter { !$0.isWhitespace && $0 != "-" && $0 != "_" }
    }

    func lookup(_ id: String, kind: ServiceMark.Kind) -> Mark? {
        if kind == .site {
            var host = id.lowercased()
            if host.hasPrefix(".") { host.removeFirst() }
            if host.hasPrefix("www.") { host.removeFirst(4) }
            return hosts[host]
        }
        if kind == .key {
            guard id.uppercased().hasSuffix("_API_KEY") else { return nil }
            return lookup(String(id.dropLast(8)), kind: .provider)
        }
        let key = Self.key(id)
        return services[kind == .provider && key == "google" ? "gemini" : key]
    }

    enum ToolTarget: Equatable {
        case service(String)
        case symbol(String)
    }

    private func matchServicePrefix(_ id: String) -> String? {
        let parts = id.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
        guard !parts.isEmpty else { return nil }
        if parts.count >= 2 {
            let pair = parts[0] + parts[1]
            if pair.count >= 4, lookup(pair, kind: .service) != nil { return pair }
        }
        if parts[0].count >= 3, lookup(parts[0], kind: .service) != nil { return parts[0] }
        return nil
    }

    /// Resolve a tool call or approval payload to a bundled service logo or a neutral SF Symbol.
    func toolTarget(name: String, payload: Value? = nil, fallback: String = "wrench") -> ToolTarget {
        if let payload {
            for field in ["toolkit", "toolkitSlug", "server", "serverName", "app", "provider"] {
                let raw = payload.string(field).trimmingCharacters(in: .whitespacesAndNewlines)
                if !raw.isEmpty, lookup(raw, kind: .service) != nil { return .service(raw) }
            }
            let action = !payload.string("action").isEmpty ? payload.string("action") : payload.string("tool")
            if !action.isEmpty, let matched = matchServicePrefix(action) { return .service(matched) }
        }
        let raw = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !raw.isEmpty else { return .symbol(fallback) }
        let lower = raw.lowercased()
        let parts = lower.split { !$0.isLetter && !$0.isNumber }.map(String.init)
        if parts.first == "mcp", parts.count >= 2 {
            let server = parts[1]
            if server.count >= 2, lookup(server, kind: .service) != nil { return .service(server) }
            return .symbol("powerplug")
        }
        if let prefix = matchServicePrefix(raw) { return .service(prefix) }
        // "list_tasks" and "task_update" are the same kind of work.
        let tokens = Set(parts).union(parts.filter { $0.hasSuffix("s") }.map { String($0.dropLast()) })
        if !tokens.isDisjoint(with: ["terminal", "shell", "bash", "exec", "command", "process", "ssh"]) { return .symbol("terminal") }
        if lower.contains("code_mode") || lower.contains("execute_code") || !tokens.isDisjoint(with: ["code", "sandbox", "python", "script", "eval", "forge"]) { return .symbol("chevron.left.forwardslash.chevron.right") }
        if parts.count > 1, parts[0] == "computer" { return .symbol("desktopcomputer") }
        if !tokens.isDisjoint(with: ["browser", "navigate", "cdp", "screenshot", "webpage", "fetch", "url", "http"]) { return .symbol("globe") }
        if !tokens.isDisjoint(with: ["search", "research", "news", "feed", "briefing", "find"]) { return .symbol("magnifyingglass") }
        if !tokens.isDisjoint(with: ["mail", "email", "inbox"]) { return .symbol("envelope") }
        if !tokens.isDisjoint(with: ["calendar", "meeting", "reminder", "event"]) { return .symbol("calendar") }
        if !tokens.isDisjoint(with: ["memory", "brain", "recall", "retain", "reflect", "vault", "knowledge", "fact", "soul", "instructions"]) { return .symbol("brain") }
        if lower.contains("your_mac") || !tokens.isDisjoint(with: ["mac", "macos", "desktop", "finder", "clipboard", "computer", "screen", "click", "device", "shortcut", "key"]) { return .symbol("desktopcomputer") }
        if !tokens.isDisjoint(with: ["file", "document", "doc", "read", "write", "patch", "edit", "pdf", "csv", "xlsx", "docx", "extract", "artifact", "attachment"]) { return .symbol("doc.text") }
        if !tokens.isDisjoint(with: ["task", "goal", "todo", "milestone", "experiment"]) { return .symbol("checklist") }
        if !tokens.isDisjoint(with: ["routine", "automation", "schedule", "cron", "cronjob", "watcher", "loop", "playbook", "trigger", "webhook", "followup"]) { return .symbol("calendar.badge.clock") }
        if !tokens.isDisjoint(with: ["delegate", "agent", "team", "swarm", "subagent"]) || lower.contains("ask_agent") { return .symbol("person.2") }
        if !tokens.isDisjoint(with: ["mcp", "app", "connect", "connection", "composio", "integration"]) || lower.contains("app_action") { return .symbol("powerplug") }
        return .symbol(fallback)
    }

    /// Extract a recognized site hostname from a watched URL locally (never makes a network request).
    func watcherSiteHost(kind: String, target: String) -> String? {
        guard kind == "web", !target.isEmpty else { return nil }
        let normalized = target.lowercased().hasPrefix("http://") || target.lowercased().hasPrefix("https://") ? target : "https://" + target
        guard let host = URL(string: normalized)?.host, lookup(host, kind: .site) != nil else { return nil }
        return host
    }

    /// Pick the best service mark for a live event routine row.
    func eventTriggerService(triggerType: String, webhookProvider: String?, filter: [String: String]) -> String? {
        if triggerType == "webhook" {
            guard let id = webhookProvider, id != "generic", lookup(id, kind: .webhook) != nil else { return nil }
            return id
        }
        if triggerType == "composio_event" {
            for val in filter.values {
                if let matched = matchServicePrefix(val) { return matched }
            }
            return "composio"
        }
        return nil
    }

    static func eventTriggerSymbol(_ triggerType: String) -> String {
        switch triggerType {
        case "vault_change": return "book"
        case "feed_match": return "newspaper"
        case "goal_update": return "target"
        case "webhook": return "link"
        default: return "bolt"
        }
    }

    static func fileSymbol(name: String, mime: String? = nil, docKind: String? = nil) -> String {
        let m = (mime ?? "").lowercased()
        let ext = URL(fileURLWithPath: name).pathExtension.lowercased()
        if m.hasPrefix("image/") || ["png", "jpg", "jpeg", "gif", "webp", "svg", "heic", "heif", "bmp", "ico", "avif"].contains(ext) { return "photo" }
        if m.hasPrefix("audio/") || ["mp3", "wav", "m4a", "ogg", "flac", "aac", "opus", "aiff"].contains(ext) { return "waveform" }
        if m.hasPrefix("video/") || ["mp4", "mov", "webm", "mkv", "m4v", "avi"].contains(ext) { return "film" }
        if m == "application/pdf" || ext == "pdf" { return "doc.richtext" }
        if m.contains("spreadsheet") || m.contains("excel") || m == "text/csv" || ["csv", "tsv", "xlsx", "xls", "ods", "numbers"].contains(ext) { return "tablecells" }
        if m == "text/html" || ["html", "htm"].contains(ext) || docKind == "page" { return "globe" }
        if m.contains("zip") || m.contains("tar") || m.contains("gzip") || m.contains("compressed") || ["zip", "tar", "gz", "tgz", "bz2", "xz", "7z", "rar"].contains(ext) { return "doc.zipper" }
        if m.contains("json") || m.contains("javascript") || m.contains("typescript") || m.contains("xml") || m.contains("yaml")
            || ["ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "swift", "rs", "go", "rb", "java", "kt", "c", "cc", "cpp", "h", "hpp", "sh", "zsh", "bash", "sql", "json", "yaml", "yml", "toml", "xml", "css", "scss"].contains(ext) {
            return "chevron.left.forwardslash.chevron.right"
        }
        if m == "text/markdown" || m == "text/plain" || ["md", "markdown", "mdx", "txt", "rtf", "org"].contains(ext) || docKind == "note" { return "doc.plaintext" }
        return "doc"
    }

    static func slashSymbol(for name: String) -> String {
        switch name.lowercased() {
        case "goal": return "target"
        case "research": return "magnifyingglass"
        case "btw": return "arrow.turn.down.right"
        case "auto": return "sparkles"
        case "curator": return "books.vertical"
        case "playbook": return "list.number"
        case "grill-me": return "questionmark.circle"
        case "loop": return "repeat"
        case "swarm": return "square.stack.3d.up"
        case "plan": return "checklist"
        case "remember": return "brain"
        case "recall": return "magnifyingglass"
        case "vault": return "book"
        case "private": return "lock"
        case "model": return "cpu"
        case "summarize": return "doc.text"
        case "clear": return "arrow.counterclockwise"
        default: return "bolt"
        }
    }

    static func workspaceTabSymbol(_ id: String) -> String {
        switch id {
        case "Overview": return "house"
        case "Documents": return "doc.text"
        case "Tasks": return "checklist"
        case "Computer": return "desktopcomputer"
        case "Terminal": return "terminal"
        case "Context": return "person.text.rectangle"
        default:
            if id.hasPrefix("doc:") { return "doc.plaintext" }
            if id.hasPrefix("app:") { return "macwindow" }
            return "bubble.left"
        }
    }

    static func memorySymbol(for kind: String) -> String {
        switch kind.lowercased() {
        case "core": return "pin"
        case "user_explicit": return "person.badge.shield.checkmark"
        case "verified_external": return "checkmark.shield"
        case "agent_observed": return "eye"
        case "inferred": return "sparkles"
        case "unconfirmed": return "questionmark.circle"
        case "retain": return "plus.circle"
        case "delete": return "trash"
        case "flag": return "flag"
        case "recall": return "magnifyingglass"
        case "project": return "folder"
        default: return "brain"
        }
    }
}

/// Decorative icon for tool steps and approval cards: matches bundled service logos before falling back to a symbol.
struct ToolMark: View {
    let name: String
    var payload: Value? = nil
    var size: CGFloat = 14
    var fallback: String = "wrench"

    var body: some View {
        switch ServiceMarks.shared.toolTarget(name: name, payload: payload, fallback: fallback) {
        case .service(let id):
            ServiceMark(id: id, size: size)
        case .symbol(let symbol):
            Image(systemName: symbol)
                .font(.system(size: max(10, size - 2)))
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        }
    }
}

/// Decorative icon for a web or folder watcher: matches recognized site hosts locally.
struct WatcherMark: View {
    let kind: String
    let target: String
    var size: CGFloat = 16

    var body: some View {
        if let host = ServiceMarks.shared.watcherSiteHost(kind: kind, target: target) {
            ServiceMark(id: host, kind: .site, size: size)
        } else {
            Image(systemName: kind == "web" ? "globe" : "folder")
                .font(.system(size: max(11, size - 2)))
                .foregroundStyle(.secondary)
                .frame(width: size, height: size)
                .accessibilityHidden(true)
        }
    }
}

/// Decorative, with an adjacent text label. Monochrome artwork inherits the row's
/// foreground, including when the selection inverts the colours.
struct ServiceMark: View {
    enum Kind { case service, provider, site, server, webhook, computer, key }
    let id: String
    var kind: Kind = .service
    var size: CGFloat = 20
    var logo: String?
    private static let images = NSCache<NSString, CGImage>()

    private func image(_ name: String) -> CGImage? {
        if let cached = Self.images.object(forKey: name as NSString) { return cached }
        guard let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: "Brands"),
              let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { return nil }
        Self.images.setObject(image, forKey: name as NSString)
        return image
    }

    private var symbol: String {
        switch kind {
        case .provider:
            switch id {
            case "auto": return "sparkles"
            case "custom": return "server.rack"
            case "": return "arrow.uturn.backward"
            case "none": return "minus"
            default: return "cpu"
            }
        case .site: return "globe"
        case .key: return "key"
        case .server:
            switch ServiceMarks.key(id) {
            case "filesystem", "localfilesystem": return "folder"
            case "fetch": return "globe"
            default: return "server.rack"
            }
        case .webhook: return "link"
        case .computer: return "desktopcomputer"
        case .service: return "square.grid.2x2"
        }
    }

    private var fallback: some View {
        Image(systemName: symbol).resizable().scaledToFit().padding(size * 0.08)
    }

    var body: some View {
        Group {
            if let mark = ServiceMarks.shared.lookup(id, kind: kind), let bitmap = image(mark.name) {
                Image(decorative: bitmap, scale: 1)
                    .renderingMode(mark.template ? .template : .original)
                    .resizable().interpolation(.high).scaledToFit()
            } else if kind == .service, let logo, let url = URL(string: logo), url.scheme?.lowercased() == "https", url.host != nil {
                AsyncImage(url: url) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFit().padding(1).background(Color.white)
                    } else { fallback }
                }
            } else { fallback }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
