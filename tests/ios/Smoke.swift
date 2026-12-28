import Foundation
import Security

final class LoopbackTrust: NSObject, URLSessionDelegate, URLSessionTaskDelegate {
    let certificate: SecCertificate
    init(_ path: String) throws {
        certificate = SecCertificateCreateWithData(nil, try Data(contentsOf: URL(fileURLWithPath: path)) as CFData)!
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.host == "127.0.0.1", let trust = challenge.protectionSpace.serverTrust,
              SecTrustSetAnchorCertificates(trust, [certificate] as CFArray) == errSecSuccess,
              SecTrustSetAnchorCertificatesOnly(trust, true) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

@main
struct Smoke {
    struct Failure: Error { let reason: String }

    static func testTranscript() throws {
        func row(_ seq: Int, _ revision: Int, _ kind: String, interim: Bool = false, time: Int = 100) throws -> Row {
            let json = #"{"seq":\#(seq),"updatedSeq":\#(revision),"kind":"\#(kind)","createdAt":\#(time),"body":{"interim":\#(interim)}}"#
            return try JSONDecoder().decode(Row.self, from: Data(json.utf8))
        }
        var transcript = Transcript()
        func merge(_ rows: [Row]) throws {
            transcript.merge(rows)
            let expected = TranscriptEntry.entries(transcript.rows)
            guard expected.count == transcript.entries.count,
                  zip(expected, transcript.entries).allSatisfy({ expected, actual in
                      expected.id == actual.id && expected.first.updatedSeq == actual.first.updatedSeq &&
                      expected.divider == actual.divider && expected.steps.map(\.seq) == actual.steps.map(\.seq) &&
                      expected.steps.map(\.updatedSeq) == actual.steps.map(\.updatedSeq)
                  }) else { throw Failure(reason: "Cached message groups differ from the full transcript") }
        }
        try merge([row(3, 3, "tool"), row(4, 4, "message", interim: true)])
        try merge([row(4, 5, "message", interim: true)])
        try merge([row(4, 6, "message")])
        try merge([row(1, 1, "message"), row(2, 2, "tool"), row(4, 4, "tool"), row(5, 7, "message")])
        try merge([row(5, 8, "message", time: 4_000_000)])
        try merge([row(3, 9, "message"), row(5, 10, "message", time: 4_000_000)])
        guard transcript.rows.map(\.updatedSeq) == [1, 2, 9, 6, 10] else {
            throw Failure(reason: "An older snapshot replaced a newer edit")
        }
        print("Streaming edits, step grouping, late snapshots and time dividers passed.")
    }

    @MainActor static func run() async throws {
        try testTranscript()
        for invalid in ["http://example.org", "https://user@example.org", "https://example.org/api", "https://example.org?x"] {
            if (try? WorkspaceAPI(address: invalid)) != nil { throw Failure(reason: "Accepted " + invalid) }
        }
        let server = "https://127.0.0.1:" + CommandLine.arguments[1]
        let delegate = try LoopbackTrust(CommandLine.arguments[2])
        let client = try WorkspaceAPI(address: server, delegate: delegate)
        let store = WorkspaceStore()
        try await store.connect(client, remember: false)
        try await store.login("correct horse battery staple", remember: false)
        guard let saved = client.savedSession, let agent = store.workspace?.agents.first else {
            throw Failure(reason: "No workspace or cookie")
        }
        let restored = try WorkspaceAPI(address: server, delegate: delegate)
        restored.restore(saved)
        let state: SessionState = try await restored.get("auth", "state")
        guard state.authenticated, restored.session.configuration.httpCookieStorage?.cookies(for: restored.base)?.first?.isHTTPOnly == true else { throw Failure(reason: "Cookie restore failed") }
        print("HTTPS login, bootstrap and secure session restoration passed.")
        let id = try await store.createChat(agentID: agent.id, title: "Phone client test")
        let history = store.workspace!.chats[agent.id]!.first { $0.kind == "main" }!.id
        guard let workspace = store.workspace, workspace.initialChat(last: "") == history,
              workspace.initialChat(last: id) == id, workspace.sidebar(pinned: true).first?.id == history,
              workspace.sidebar(pinned: false, query: "phone client").first?.id == id,
              let created = workspace.chat(id) else { throw Failure(reason: "Sidebar selection or filtering failed") }
        await store.changePin(created)
        guard let pin = store.workspace?.sidebar(pinned: true).first(where: { $0.id == id }) else {
            throw Failure(reason: "Pin missing after refresh " + store.message)
        }
        await store.changePin(pin)
        guard store.workspace?.sidebar(pinned: false).contains(where: { $0.id == id }) == true else {
            throw Failure(reason: "Unpin failed")
        }
        guard store.workspace?.sidebar(pinned: false, sideChats: false).contains(where: { $0.id == id }) == false,
              store.workspace?.sidebar(pinned: false, query: "phone client", sideChats: false).first?.id == id else {
            throw Failure(reason: "An unpinned side chat must stay out of the sidebar unless shown or searched for")
        }
        let scout = try await store.createAgent(fields: ["name": "Scout", "role": "Research"], pinned: false)
        guard let otherMain = store.workspace?.chats[scout.id]?.first(where: { $0.kind == "main" }) else {
            throw Failure(reason: "Missing secondary agent")
        }
        await store.changePin(otherMain)
        guard store.workspace?.agent(scout.id)?.isPinned == !scout.isPinned else {
            throw Failure(reason: "Agent pin not updated " + store.message)
        }
        let group = try await store.createChat(agentID: agent.id, title: "Design review", members: [scout.id])
        await store.sync()
        guard store.workspace?.sidebar(pinned: false).filter({ $0.id == group }).count == 1,
              store.workspace?.sidebar(pinned: false, agentID: scout.id).contains(where: { $0.id == group }) == true else {
            throw Failure(reason: "Group is missing or duplicated")
        }
        await store.setPaused(true)
        guard store.workspace?.pause.paused == true else { throw Failure(reason: "Pause failed") }
        await store.setPaused(false)
        guard store.workspace?.pause.paused == false else { throw Failure(reason: "Resume failed") }
        var sidebar = store.workspace!
        for kind in ["team", "routine", "experiment"] {
            let internalID = "internal-\(kind)"
            sidebar.update(.init(id: internalID, agentId: agent.id, kind: kind, title: "Private exchange",
                                 archived: false, memberIds: [scout.id], peerAgentId: scout.id, lastPreview: nil,
                                 hermesSessionId: nil, lastActivityAt: 42, pinPosition: 0, unread: 1))
            guard sidebar.chat(internalID) != nil, sidebar.initialChat(last: internalID) != internalID,
                  !sidebar.conversations().contains(where: { $0.id == internalID }),
                  sidebar.sidebar(pinned: true, query: "Private exchange").isEmpty else {
                throw Failure(reason: "Internal conversation was visible")
            }
        }
        guard sidebar.conversations().contains(where: { $0.id == group }) else { throw Failure(reason: "Group hidden") }
        store.showWorkspace(for: history)
        guard store.workspaceOpen, store.page == nil, store.room == nil, store.destination == history else {
            throw Failure(reason: "Workspace did not open natively")
        }
        let routines: RoutinesSnapshot = try await client.get("routines", query: [.init(name: "agentId", value: agent.id)])
        let context: Value = try await client.get(["agents", agent.id, "context"])
        let computer: ComputerSnapshot = try await client.get("computer")
        guard routines.errors.isEmpty, context["instructions"]["text"].display != "null", !computer.state.status.isEmpty else {
            throw Failure(reason: "Workspace API checks failed")
        }
        for room in WorkspaceRoom.allCases {
            store.showRoom(room)
            guard store.room == room, store.page == nil, !store.workspaceOpen else { throw Failure(reason: "Room opened in a sheet") }
            store.showChat(history)
            guard store.room == nil, store.destination == history, !store.workspaceOpen else { throw Failure(reason: "Could not leave room") }
        }
        print("Sidebar selection, filtering, pinning, group creation, pausing, native workspace and all five room destinations passed.")
        await store.openChat(history)
        guard store.moreHistory, store.rows.count == 120 else { throw Failure(reason: "Expected history pagination") }
        await store.loadEarlier()
        guard !store.moreHistory, store.rows.first?.seq == 1, store.rows.count >= 125 else {
            throw Failure(reason: "Earlier messages missing")
        }
        let slow = Task { await store.openChat(history) }
        while !store.loading { await Task.yield() }
        await store.openChat(id)
        await slow.value
        guard store.chatID == id && store.rows.isEmpty else { throw Failure(reason: "Late response replaced the new chat") }
        let cancelled = Task { await store.openChat(history) }
        cancelled.cancel()
        await cancelled.value
        guard store.chatID == id, !store.loading else { throw Failure(reason: "Cancelled navigation took over") }
        print("History pagination and fast chat switching passed.")

        store.drafts[id] = Draft(text: "A staged prompt")
        await store.send(to: id, enqueue: true)
        guard store.queue.first?.text == "A staged prompt", store.drafts[id] == nil else {
            throw Failure(reason: "A queued draft did not reach the queue")
        }
        try await client.post(["chats", id, "queue"], method: "DELETE")
        await store.sync()
        guard store.queue.isEmpty else { throw Failure(reason: "Queue was not refreshed") }
        let hits: [MessageHit] = try await client.get("search", query: [.init(name: "q", value: "Earlier")])
        guard hits.contains(where: { $0.chatId == history && $0.seq > 0 }) else { throw Failure(reason: "Invalid search result") }
        let invalid = "missing-chat"
        store.drafts[invalid] = Draft(text: "Original")
        // Both tasks run on the main actor. The edit runs when send suspends for I/O.
        let edit = Task { store.drafts[invalid] = Draft(text: "Follow-up") }
        await store.send(to: invalid)
        await edit.value
        guard !store.message.isEmpty, store.drafts[invalid]?.text == "Original\nFollow-up" else {
            throw Failure(reason: "A failed send lost draft text")
        }
        store.message = ""
        store.drafts[invalid] = nil
        print("Failed send preserved the original and the new draft.")

        let watch = Task { await store.watch() }
        defer { watch.cancel() }

        func wait(_ label: String, until condition: () -> Bool) async throws {
            for _ in 0..<480 {
                if !store.message.isEmpty { throw Failure(reason: label + " " + store.message) }
                if condition() { return }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw Failure(reason: "Timeout waiting for " + label + ", offline \(store.offline), rows \(store.rows.count)")
        }

        func send(_ text: String) async throws {
            store.drafts[id, default: Draft()].text = text
            await store.send(to: id)
            if !store.message.isEmpty { throw Failure(reason: store.message) }
        }

        let file = URL(fileURLWithPath: CommandLine.arguments[3])
        await store.attach(file, to: id)
        guard let attachment = store.drafts[id]?.attachments.first,
              try await client.download(attachment) == Data(contentsOf: file) else {
            throw Failure(reason: "Attachment round trip failed " + store.message)
        }
        let icon = URL(fileURLWithPath: "mobile/ios/Kanto/Assets.xcassets/AppIcon.appiconset/Kanto.png")
        await store.attachPhoto(to: id) { try Data(contentsOf: icon) }
        guard let photo = store.drafts[id]?.attachments.last, photo.mime == "image/jpeg",
              try await client.download(photo).starts(with: [0xff, 0xd8]) else { throw Failure(reason: "Photo conversion failed") }
        store.drafts[id]?.text = "[[say:File received.]]"
        let nextDraft = Task { store.drafts[id] = Draft(text: "Next draft") }
        await store.send(to: id)
        await nextDraft.value
        guard store.drafts[id]?.text == "Next draft", store.drafts[id]?.attachments.isEmpty == true else {
            throw Failure(reason: "A successful send cleared the next draft or retained sent attachments")
        }
        try await wait("file response") { store.rows.contains { $0.body.role == "assistant" && $0.body.text == "File received." } }
        guard store.rows.contains(where: { $0.body.attachments?.first?.id == attachment.id }) else {
            throw Failure(reason: "Attachment missing from message")
        }
        print("New chat, file upload and download, send and streaming passed.")
        for allow in [true, false] {
            let name = allow ? "Allowed on phone" : "Denied on phone"
            try await send("[[tool:save_document {\"title\":\"\(name)\",\"content\":\"Phone test\"}]] [[say:Done.]]")
            try await wait("approval") { store.workspace?.pendingApprovals.first?.chatId == id }
            let item = store.workspace!.pendingApprovals[0]
            guard item.payload?.display.contains(name) == true else { throw Failure(reason: "Missing approval payload") }
            await store.decide(item.id, allow: allow)
            try await wait("approval result") {
                store.rows.contains { $0.body.approvalId == item.id && $0.body.status == (allow ? "allowed" : "denied") }
            }
        }
        print("Allow once and deny passed.")
        try await send("[[tool:clarify {\"questions\":[{\"question\":\"Which day?\",\"choices\":[\"Monday\",\"Friday\"]}]}]]")
        try await wait("question") { store.rows.contains { $0.body.card == "question" && $0.body.status == "pending" } }
        let question = store.rows.first { $0.body.card == "question" }!
        await store.answer(question.seq, in: id, with: .string("Friday"))
        try await wait("question response") { store.rows.contains { $0.body.role == "assistant" && $0.body.text?.contains("Friday") == true } }
        watch.cancel()
        await watch.value
        let latest = store.rows.count
        try await client.post(["chats", id, "messages"], ["text": .string("[[say:Back online.]]")])
        let reconnected = Task { await store.watch() }
        defer { reconnected.cancel() }
        try await wait("reconnect") { store.rows.count > latest && store.rows.contains { $0.body.text == "Back online." } }
        let ids = store.rows.map(\.seq)
        guard ids == Array(Set(ids)).sorted() else { throw Failure(reason: "Duplicate or reordered rows") }
        let other = WorkspaceStore()
        try await other.connect(restored, remember: false)
        guard other.workspace != nil else { throw Failure(reason: "Second client failed to resume") }
        await store.signOut()
        await other.sync()
        guard other.workspace == nil, other.api == nil, !other.message.isEmpty else {
            throw Failure(reason: "Expired credentials did not clear workspace")
        }
        let loggedOut: SessionState = try await restored.get("auth", "state")
        guard !loggedOut.authenticated && store.workspace == nil && store.rows.isEmpty else { throw Failure(reason: "Sign out failed") }
        print("Question response, reconnection and sign out passed.")
    }

    static func main() async {
        do { try await run() }
        catch { print("FAILED", error); exit(1) }
    }
}
