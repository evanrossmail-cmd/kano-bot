import AppKit
import SwiftUI
import WebKit

extension KantoBridgeHandler {
    /// A pinned app: state on the server, and asking (when allowed) as a turn in the app's own chat.
    static func pinned(appId: String, model: Model) -> KantoBridgeHandler {
        KantoBridgeHandler { op, args in
            let key = args["key"] as? String ?? ""
            switch op {
            case "state.get":
                let path = "pinned-apps/\(appId)/state" + (key.isEmpty ? "" : "?key=" + (key.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? key))
                let r: Value = try await model.request(path)
                return r["value"].foundation
            case "state.set":
                let _: Receipt = try await model.request("pinned-apps/\(appId)/state", ["key": key, "value": args["value"] ?? NSNull()], method: "PUT")
                return nil
            case "ask":
                let started: Value = try await model.request("pinned-apps/\(appId)/ask", ["text": args["text"] as? String ?? ""])
                let runId = started.string("runId")
                let until = Date().addingTimeInterval(600)
                var missed = 0
                while Date() < until {
                    try await Task.sleep(for: .milliseconds(1500))
                    let r: Value
                    // The agent works on while the connection is briefly gone.
                    do { r = try await model.request("pinned-apps/\(appId)/ask/\(runId)"); missed = 0 }
                    catch let error as URLError {
                        missed += 1
                        if Task.isCancelled || missed > 5 { throw error }
                        continue
                    }
                    switch r.string("status") {
                    case "completed": return r.string("output")
                    case "failed", "cancelled", "interrupted": throw BridgeFailure(message: r.string("error").isEmpty ? "The agent’s turn \(r.string("status"))." : r.string("error"))
                    default: continue
                    }
                }
                throw BridgeFailure(message: "The agent did not answer within ten minutes.")
            default: throw BridgeFailure(message: "Unknown call.")
            }
        }
    }
}

/// A pinned app, as a workspace tab or in its own window.
struct PinnedAppView: View {
    let appId: String
    var inWindow = false
    var onUnpinned: () -> Void = {}
    @EnvironmentObject private var model: Model
    @State private var app: Value?
    @State private var gone = false
    @State private var loadError = ""
    @State private var busy = false
    @State private var confirmUnpin = false
    @State private var handler: KantoBridgeHandler?

    private var agentName: String { model.workspace?.agents.first(where: { $0.id == app?.string("agentId") })?.name ?? "its agent" }

    func load() async {
        do { app = try await model.request("pinned-apps/" + appId); gone = false; loadError = "" }
        catch {
            if Task.isCancelled { return }
            if (error as NSError).code == 404 { gone = true } else { loadError = error.localizedDescription }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if gone {
                Text("This app is no longer pinned").font(.headline)
                Text("It was unpinned, so its saved state is gone. The artifact is still in the chat it came from.").foregroundStyle(.secondary)
            } else if let app {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(app.string("title")).font(.system(size: 15, weight: .semibold)).lineLimit(2)
                        Text("Version \(app["version"].display)" + ((Int(app["stateBytes"].display) ?? 0) > 2 ? " · \(max(1, (Int(app["stateBytes"].display) ?? 0) / 1024)) KB saved" : "")).font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer()
                    if !inWindow { Button("Pop out") { PinnedAppWindows.shared.open(appId: appId, title: app.string("title"), model: model) }.buttonStyle(RoomControlStyle()) }
                    if confirmUnpin {
                        Button("Unpin and erase its data") { unpin() }.buttonStyle(RoomControlStyle(primary: true)).disabled(busy)
                        Button("Keep") { confirmUnpin = false }.buttonStyle(RoomControlStyle())
                    } else { Button("Unpin…") { confirmUnpin = true }.buttonStyle(RoomControlStyle()) }
                }
                Toggle(isOn: Binding(get: { app["allowAsk"].display == "true" }, set: { on in setAllow(on) })) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Can message \(agentName)")
                        Text(app["allowAsk"].display == "true" ? "Its messages start turns in its own chat, with \(agentName)’s usual permissions." : "Off: the app can only keep its own data. It never has network access.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }.toggleStyle(TerminalToggle()).disabled(busy)
                    .padding(8).background(Color.primary.opacity(0.03)).overlay { Rectangle().strokeBorder(Color.primary.opacity(0.18)) }
                if let handler {
                    KantoAppWebView(html: KantoAppDocument.build(kind: app.string("kind"), content: app.string("content")), pinned: true, handler: handler)
                        .id(app["version"].display)
                        .frame(maxWidth: .infinity, minHeight: 320, maxHeight: .infinity)
                        .background(Color.floating).border(Color.primary.opacity(0.22))
                }
            } else if !loadError.isEmpty { Text(loadError).foregroundStyle(.red) }
            else { ProgressView("Opening app…").controlSize(.small) }
        }
        .padding(inWindow ? 14 : 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task(id: appId) { if handler == nil { handler = .pinned(appId: appId, model: model) }; await load() }
        .onChange(of: model.appsTick) { _, _ in Task { await load() } }
    }

    private func setAllow(_ on: Bool) {
        busy = true
        Task { defer { busy = false }; do { app = try await model.request("pinned-apps/" + appId, ["allowAsk": on], method: "PATCH") } catch { model.report(error) } }
    }
    private func unpin() {
        busy = true
        Task {
            defer { busy = false; confirmUnpin = false }
            do { let _: Receipt = try await model.request("pinned-apps/" + appId, method: "DELETE"); gone = true; PinnedAppWindows.shared.close(appId: appId); onUnpinned() }
            catch { model.report(error) }
        }
    }
}

/// Pinned apps popped out into windows of their own: one window per app.
@MainActor final class PinnedAppWindows: NSObject, NSWindowDelegate {
    static let shared = PinnedAppWindows()
    private var windows: [String: NSWindow] = [:]

    func open(appId: String, title: String, model: Model) {
        if let existing = windows[appId] { existing.makeKeyAndOrderFront(nil); NSApp.activate(); return }
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 720, height: 640), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        window.title = title
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: PinnedAppView(appId: appId, inWindow: true).environmentObject(model).background(Color.detailPanel))
        window.delegate = self
        window.setFrameAutosaveName("kano.app." + appId)
        if !window.setFrameUsingName("kano.app." + appId) { window.center() }
        windows[appId] = window
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    func close(appId: String) { windows.removeValue(forKey: appId)?.close() }

    func windowWillClose(_ notification: Notification) {
        guard let window = notification.object as? NSWindow, let key = windows.first(where: { $0.value === window })?.key else { return }
        windows.removeValue(forKey: key)
    }
}
