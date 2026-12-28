import AppKit
import SwiftUI
import UserNotifications

struct LiveNotificationPayload: Decodable {
    let id: String
    let kind: String?
    let title: String?
    let text: String
    let priority: String?
    let agentId: String?
    let chatId: String?
    let category: String?
    let metadata: Value?
    let read: Bool?
    let createdAt: Double?
}

struct NotificationEventDTO: Decodable {
    let type: String
    let notification: LiveNotificationPayload
}

@MainActor
final class KantoNotificationCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = KantoNotificationCenter()

    private weak var model: Model?
    private var configured = false

    private enum ActionID {
        static let reviewSend = "KANO_REVIEW_SEND"
        static let approve = "KANO_APPROVE"
        static let snooze2h = "KANO_SNOOZE_2H"
        static let dismiss = "KANO_DISMISS"
        static let openChat = "KANO_OPEN_CHAT"
        static let saveNote = "KANO_SAVE_NOTE"
    }

    private var isBundledApp: Bool {
        Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier != nil
    }

    nonisolated private static let soundPrefKey = "kanoNotificationSoundEnabled"
    nonisolated private static var isSoundEnabled: Bool {
        if UserDefaults.standard.object(forKey: soundPrefKey) == nil { return true }
        return UserDefaults.standard.bool(forKey: soundPrefKey)
    }

    func setSoundEnabled(_ enabled: Bool) {
        UserDefaults.standard.set(enabled, forKey: Self.soundPrefKey)
    }

    func syncPreferences() {
        guard let model, model.workspace != nil else { return }
        Task { [weak self] in
            guard let self, let model = self.model, model.workspace != nil else { return }
            if let prefs: NotificationPreferencesDTO = try? await model.request("notifications/preferences") {
                self.setSoundEnabled(prefs.soundEnabled)
            }
        }
    }

    func configure(model: Model) {
        self.model = model
        guard !configured else { return }
        configured = true
        guard isBundledApp else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        registerCategories(on: center)
        Task {
            let settings = await center.notificationSettings()
            if settings.authorizationStatus == .notDetermined {
                _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
            }
        }
    }

    private func registerCategories(on center: UNUserNotificationCenter) {
        let reviewSend = UNNotificationAction(identifier: ActionID.reviewSend, title: "Review & Send", options: [.foreground])
        let approve = UNNotificationAction(identifier: ActionID.approve, title: "Approve", options: [])
        let openChat = UNNotificationAction(identifier: ActionID.openChat, title: "Open Chat", options: [.foreground])
        let snooze2h = UNNotificationAction(identifier: ActionID.snooze2h, title: "Snooze 2h", options: [])
        let dismiss = UNNotificationAction(identifier: ActionID.dismiss, title: "Dismiss", options: [.destructive])
        let saveNote = UNTextInputNotificationAction(
            identifier: ActionID.saveNote,
            title: "Save Note",
            options: [],
            textInputButtonTitle: "Save",
            textInputPlaceholder: "Decisions or next steps…"
        )

        let draftCat = UNNotificationCategory(identifier: "kano.draft", actions: [reviewSend, snooze2h, dismiss], intentIdentifiers: [], options: [.customDismissAction])
        let stagedCat = UNNotificationCategory(identifier: "kano.staged", actions: [approve, snooze2h, dismiss], intentIdentifiers: [], options: [.customDismissAction])
        let approvalCat = UNNotificationCategory(identifier: "kano.approval", actions: [approve, dismiss], intentIdentifiers: [], options: [.customDismissAction])
        let debriefCat = UNNotificationCategory(identifier: "kano.debrief", actions: [saveNote, dismiss], intentIdentifiers: [], options: [.customDismissAction])
        let loopCat = UNNotificationCategory(identifier: "kano.loop", actions: [openChat, snooze2h, dismiss], intentIdentifiers: [], options: [.customDismissAction])
        center.setNotificationCategories([draftCat, stagedCat, approvalCat, debriefCat, loopCat])
    }

    func requestPermission() async -> String {
        guard isBundledApp else {
            return "Using macOS notification fallback (unbundled run)."
        }
        let center = UNUserNotificationCenter.current()
        do {
            let granted = try await center.requestAuthorization(options: [.alert, .sound, .badge])
            return granted ? "Notifications enabled." : "Notifications denied in System Settings."
        } catch {
            return error.localizedDescription
        }
    }

    func authorizationLabel() async -> String {
        guard isBundledApp else { return "Fallback" }
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        switch settings.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return "Allowed"
        case .denied: return "Denied in System Settings"
        case .notDetermined: return "Not requested"
        @unknown default: return "Unknown"
        }
    }

    func updateDockBadge(from workspace: Workspace?) {
        // No application object yet (a test harness, or a call before launch): nothing to badge.
        guard let app = NSApp else { return }
        guard let workspace else {
            app.dockTile.badgeLabel = nil
            return
        }
        // A pending approval also has its own notice; count the pair once.
        let pending = Set(workspace.pendingApprovals.map(\.id))
        let notices = workspace.notifications.filter { !$0.read && !pending.contains($0.metadata?.string("approvalId") ?? "") }
        let total = notices.count + pending.count
        app.dockTile.badgeLabel = total > 0 ? String(total) : nil
    }

    func deliver(_ payload: LiveNotificationPayload) {
        let title = (payload.title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? payload.title!
            : "Kanto Bot"
        let body = payload.text

        if isBundledApp {
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            content.sound = Self.isSoundEnabled ? .default : nil
            if let cat = payload.category, !cat.isEmpty {
                content.categoryIdentifier = cat
            } else if payload.kind == "approval" {
                content.categoryIdentifier = "kano.approval"
            }

            var info: [AnyHashable: Any] = ["notificationId": payload.id]
            if let chatId = payload.chatId { info["chatId"] = chatId }
            if let agentId = payload.agentId { info["agentId"] = agentId }
            if let meta = payload.metadata {
                let keys = ["signalId", "proactiveCategory", "draftId", "stagedActionId", "approvalId", "loopId", "followupId", "meetingTitle", "vaultPath"]
                for k in keys {
                    let val = meta.string(k)
                    if !val.isEmpty { info[k] = val }
                }
            }
            content.userInfo = info

            let req = UNNotificationRequest(identifier: "kano-" + payload.id, content: content, trigger: nil)
            UNUserNotificationCenter.current().add(req) { [weak self] error in
                if error != nil {
                    Task { @MainActor in
                        self?.deliverViaOsascript(title: title, body: body)
                    }
                }
            }
        } else {
            deliverViaOsascript(title: title, body: body)
        }
    }

    /// These buttons are pressed without opening Kanto, so a failure has to say so outside it too.
    private func deliverFailure(_ title: String, _ error: Error) {
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = (error is AuthExpiredError ? "Sign in to Kanto Bot and try again." : model?.friendlyError(error)) ?? error.localizedDescription
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "kano-failure-" + UUID().uuidString, content: content, trigger: nil))
    }

    private func deliverViaOsascript(title: String, body: String) {
        Task.detached(priority: .utility) {
            let script = """
            on run argv
                display notification (item 2 of argv) with title (item 1 of argv)
            end run
            """
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
            proc.arguments = ["-e", script, "--", title, body]
            try? proc.run()
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler(Self.isSoundEnabled ? [.banner, .sound, .list] : [.banner, .list])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        let actionId = response.actionIdentifier
        let replyText = (response as? UNTextInputNotificationResponse)?.userText
        var payload: [String: String] = [:]
        for key in ["notificationId", "chatId", "agentId", "signalId", "proactiveCategory", "draftId", "stagedActionId", "approvalId", "loopId", "followupId", "meetingTitle", "vaultPath"] {
            if let v = info[key] as? String, !v.isEmpty { payload[key] = v }
        }

        Task { @MainActor in
            defer { completionHandler() }
            let openMain = {
                NSApp.activate(ignoringOtherApps: true)
                if let chatId = payload["chatId"], !chatId.isEmpty {
                    self.model?.destination = chatId
                }
                if let main = NSApp.windows.first(where: { $0.canBecomeMain }) {
                    main.makeKeyAndOrderFront(nil)
                }
            }

            @MainActor
            func postAction(_ action: String, extra: [String: Any] = [:], failure: String? = nil) async {
                guard let model = self.model else { return }
                var body: [String: Any] = ["action": action]
                for (k, v) in payload { body[k] = v }
                for (k, v) in extra { body[k] = v }
                do { let _: Receipt = try await model.request("proactive/notification-action", body) }
                catch { if let failure { self.deliverFailure(failure, error) } }
                KantoQuickBar.shared.refreshReadyStatus()
            }
            @MainActor
            func answer(_ approvalId: String, _ choice: String, failure: String) async {
                do { try await self.model?.submitApproval(approvalId, choice: choice) }
                catch { self.deliverFailure(failure, error) }
            }

            switch actionId {
            case ActionID.approve:
                if let approvalId = payload["approvalId"] {
                    await answer(approvalId, "once", failure: "Not approved")
                } else {
                    await postAction("approve", failure: "Not approved")
                }
            case ActionID.snooze2h:
                await postAction("snooze", extra: ["snoozeMinutes": 120], failure: "Not snoozed")
            case ActionID.dismiss, UNNotificationDismissActionIdentifier:
                if actionId == ActionID.dismiss, let approvalId = payload["approvalId"] {
                    await answer(approvalId, "deny", failure: "Not dismissed")
                } else {
                    await postAction("dismiss")
                }
            case ActionID.saveNote:
                let note = replyText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !note.isEmpty {
                    await postAction("capture_note", extra: ["noteText": note], failure: "Note not saved")
                }
            case ActionID.reviewSend, ActionID.openChat, UNNotificationDefaultActionIdentifier:
                openMain()
                await postAction("engaged")
            default:
                openMain()
            }
        }
    }
}
