// Renders real RichMessage views (the app's own code) and checks every capability survives the split:
// highlighted code, KaTeX maths, on-demand Mermaid diagrams, tables, and one shared content process.
import AppKit
import SwiftUI
import WebKit

let samples: [(String, String)] = [
    ("code", "## Plan\n\n1. **Pack**\n   - passports\n2. Book\n\n```swift\nlet x = 42\nprint(x)\n```"),
    ("math", "Energy:\n\n$$E = mc^2$$\n\nand inline $a^2+b^2=c^2$ too.\n\n- one\n- two"),
    ("diagram", "Flow:\n\n```mermaid\ngraph TD\n  A[Start] --> B[Finish]\n```\n\n- done"),
    ("table", "| Day | Task |\n|-----|------|\n| Sat | Museum |\n| Sun | Rest |"),
]

func webViews(in view: NSView) -> [WKWebView] {
    (view as? WKWebView).map { [$0] } ?? view.subviews.flatMap(webViews)
}

@main struct RichCheck {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.accessory)
        let copies = Int(CommandLine.arguments.dropFirst().first ?? "3") ?? 3
        let all = (0..<copies).flatMap { _ in samples }
        let root = ScrollView { VStack(alignment: .leading, spacing: 12) {
            ForEach(Array(all.enumerated()), id: \.offset) { _, s in RichMessage(source: s.1, accent: .systemBlue).frame(width: 640) }
        }.padding() }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 700, height: 2400), styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = NSHostingView(rootView: root)
        window.orderFront(nil)
        let started = Date()
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(6))
            let views = webViews(in: window.contentView!)
            var failures: [String] = []
            for (i, view) in views.enumerated() {
                let kind = all[i].0
                let probe = """
                JSON.stringify({h: document.getElementById('message').getBoundingClientRect().height,
                 hljs: !!document.querySelector('pre code.hljs, pre code [class^="hljs-"]'),
                 katex: document.querySelectorAll('.katex').length,
                 diagram: !!document.querySelector('img.md-diagram'),
                 table: !!document.querySelector('table td'),
                 mermaidLoaded: !!window.__kanoMermaid})
                """
                let raw = (try? await view.evaluateJavaScript(probe)) as? String ?? "{}"
                let r = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any] ?? [:]
                let h = r["h"] as? Double ?? 0
                let ok: Bool
                switch kind {
                case "code": ok = h > 60 && (r["hljs"] as? Bool ?? false) && !(r["mermaidLoaded"] as? Bool ?? true)
                case "math": ok = h > 60 && (r["katex"] as? Int ?? 0) >= 2 && !(r["mermaidLoaded"] as? Bool ?? true)
                case "diagram": ok = (r["diagram"] as? Bool ?? false) && (r["mermaidLoaded"] as? Bool ?? false)
                default: ok = h > 40 && (r["table"] as? Bool ?? false)
                }
                if !ok { failures.append("\(kind)#\(i): \(raw)") }
                // The copy button in a code block's top corner puts exactly that code on the Mac clipboard.
                if kind == "code" && i == 0 {
                    NSPasteboard.general.clearContents()
                    _ = try? await view.evaluateJavaScript("document.querySelector('.md-copy').click(); true")
                    try? await Task.sleep(for: .milliseconds(300))
                    let copied = NSPasteboard.general.string(forType: .string)
                    if copied != "let x = 42\nprint(x)" { failures.append("copy button copied \(String(describing: copied))") }
                    else { print("PASS copy button copies the code block to the clipboard") }
                }
            }
            let pids = Set(views.compactMap { $0.value(forKey: "_webProcessIdentifier") as? Int32 })
            print("views=\(views.count) webProcesses=\(pids.count) elapsed=\(Int(Date().timeIntervalSince(started) * 1000))ms")
            if failures.isEmpty { print("PASS rich messages: highlighted code, KaTeX maths, on-demand Mermaid, tables, shared process") }
            else { print("FAIL\n" + failures.joined(separator: "\n")) }
            exit(failures.isEmpty && pids.count == 1 ? 0 : 1)
        }
        app.run()
    }
}
