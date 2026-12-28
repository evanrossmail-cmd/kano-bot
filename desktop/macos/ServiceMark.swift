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
