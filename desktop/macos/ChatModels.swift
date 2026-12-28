import Foundation
#if os(iOS)
import UIKit
#else
import AppKit
#endif

@MainActor func copyChatText(_ text: String) {
    #if os(iOS)
    UIPasteboard.general.string = text
    #else
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #endif
}

@MainActor func openExternalURL(_ url: URL) {
    #if os(iOS)
    UIApplication.shared.open(url)
    #else
    NSWorkspace.shared.open(url)
    #endif
}

struct AuthExpiredError: LocalizedError { var errorDescription: String? { "Session expired" } }

struct Item: Decodable, Identifiable {
    let id: String
    let title, name, detail, prompt, summary, goal, status, scheduleDisplay, agentId, url, source, schedule: String?
    let limits: Value?
    let checkCommand, baseBranch, baseCommit, mergeNote: String?
    let kind: String?
    let saved, enabled, continuity, codeMode: Bool?
    let script: RoutineScript?
    struct RoutineScript: Decodable { let code: String; let outdated: Bool; let runs: Int; let lastOk: Bool?; let lastError: String? }
    let nextRunAt: Double?
    let lastError: String?
    let execution: Value?
    /// Run now was accepted, and Hermes has not started it yet.
    let manualRunPending: Bool?
    let pollingHint: Value?
    struct Step: Decodable, Identifiable { let id, text: String; let done: Bool; let evidence, suggestedBy: String? }
    struct Variant: Decodable, Identifiable {
        let id, label, approach, status: String
        let branch, chatId: String?
        let tokens: Int?
        let measurements: [Value]
        let diffStat: Value?
        let checkExitCode: Int?
        let checkOutputTail, error: String?
    }
    let nextSteps: [Step]?
    let variants: [Variant]?
}

struct RoutinesSnapshot: Decodable {
    struct Issue: Decodable { let agentId, error: String }
    let routines: [Item]
    let errors: [Issue]
}

struct Feed: Decodable {
    let items: [Item]
    let topics: [Value]
}

// Rows and queue items have the same wire format on both native clients.
struct Receipt: Decodable { init(from decoder: Decoder) throws {} }

struct FileAttachment: Decodable, Identifiable { let id, name: String; let mime:String?; let size:Int? }

struct Line: Decodable, Identifiable {
    struct Body: Decodable { let text, title, label, role, detail, card, status, approvalId, toolkit, reason: String?
        let messages:[Value]?; let draft:EmailDraft?; let draftId,payloadHash,location,excerpt,answer,summary,preview:String?; let version:Int?
        let fromAgentId,toAgentId:String?
        let taskId,documentId,teamChatId,experimentId,need,toolkitName,logo,resumeError,resumeRunId:String?
        let granted:Bool?; let from,call,origin:Value?
        let current:Value?; let days:[Value]?
        struct Reaction:Decodable { let emoji:String; let by:String? }
        let reactions:[Reaction]?
        let interim:Bool?; let streaming:Bool?; let payload: Value?; let choices: [String]?; let attachments: [FileAttachment]?
        let question:String?; let multiSelect,skippable,voice:Bool?; let recommended:Int?; let kind:String?; let items:[Value]?
        let artifactId,content,language:String?; let table,chart:Value?
        let actionId,followupId,conditionText,actionText,outcomeText,resultText,error:String?
        let checkAt,expiresAt:Double?; let details:[Value]?
        let elicitationId,serverId,server,tool,message,mode,url,appId,revises,statusMessage,resultPreview,agentId,baseHash:String?
        let fields:[Value]?; let startedAt,updatedAt:Double?
        let lines:[Value]?; let elevates:Bool?; let tab:String?
        let runId, name, source: String?
        /// Which model wrote a finished reply: provider, model, auto, why.
        let model: Value?
        let durationMs: Double?
    }
    let createdAt:Double
    let updatedSeq: Int
    let seq: Int
    let kind: String
    let body: Body
    var id: Int { seq }
}

struct QueuedPromptItem: Decodable, Identifiable {
    let id: String
    let chatId: String
    let agentId: String?
    let text: String
    let attachmentIds: [String]
    let attachments: [FileAttachment]
    let autoSend: Bool
    let originDevice: String?
    let createdAt: Double
}

struct QueueListResponse: Decodable {
    let items: [QueuedPromptItem]
}

struct ConnectLink: Decodable { let redirectUrl: URL; let attemptId: String }
struct ConnectResult: Decodable { let status: String; let detail: String? }

extension ChatStore {
    var timezoneIdentifier: String { workspace?.config.timezone ?? "Europe/London" }
    var timezone: TimeZone { TimeZone(identifier: timezoneIdentifier) ?? TimeZone(identifier: "Europe/London") ?? .current }

    /// Every agent as a choice, after an optional first choice such as "All agents".
    func agentChoices(_ first: String? = nil, firstValue: String = "", value: (Agent) -> String = { $0.id }) -> [(value: String, title: String)] {
        (first.map { [(value: firstValue, title: $0)] } ?? []) + (workspace?.agents ?? []).map { (value: value($0), title: $0.name) }
    }

    func connectApp(_ toolkit: String, chat: String? = nil, seq: Int? = nil) async throws {
        var input: [String:Any] = ["toolkit":toolkit]
        if let chat, let seq { input["chatId"] = chat; input["seq"] = seq }
        let link: ConnectLink = try await request("apps/connect",input)
        guard link.redirectUrl.scheme == "https", link.redirectUrl.host != nil,
              link.redirectUrl.user == nil, link.redirectUrl.password == nil else { throw URLError(.badURL) }
        #if os(iOS)
        let opened = await UIApplication.shared.open(link.redirectUrl)
        #else
        let opened = NSWorkspace.shared.open(link.redirectUrl)
        #endif
        guard opened else { throw URLError(.cannotOpenFile) }
        var missed = 0
        for _ in 0..<180 {
            try await Task.sleep(for:.seconds(2))
            let result: ConnectResult
            do { result = try await request("apps/attempts/\(link.attemptId)/settle",[:]); missed = 0 }
            catch let error as URLError {
                // The phone drops connections while the browser is in front; the sign-in goes on without them.
                missed += 1
                if Task.isCancelled || missed > 5 { throw error }
                continue
            }
            if result.status == "connected" { return }
            if result.status == "failed" { throw NSError(domain:"Kanto",code:1,userInfo:[NSLocalizedDescriptionKey:result.detail ?? "Connection failed."]) }
        }
        throw URLError(.timedOut)
    }
}
