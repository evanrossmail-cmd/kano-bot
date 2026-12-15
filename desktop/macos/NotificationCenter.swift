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

struct NotificationPreferencesDTO: Codable {
    var desktopEnabled: Bool
    var soundEnabled: Bool
    var quietHoursEnabled: Bool
    var quietStart: String
    var quietEnd: String
    var onApproval: Bool
    var onRunComplete: Bool
    var onRoutine: Bool
    var onPlaybook: Bool
    var onAgentNotice: Bool
}

@MainActor
final class KanoNotificationCenter: NSObject, UNUserNotificationCenterDelegate {
    static let shared = KanoNotificationCenter()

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
        let unreadNotices = workspace.notifications.filter { !$0.read }.count
        let pendingApprovals = workspace.pendingApprovals.count
        let total = unreadNotices + pendingApprovals
        app.dockTile.badgeLabel = total > 0 ? String(total) : nil
    }

    func deliver(_ payload: LiveNotificationPayload) {
        let title = (payload.title?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? payload.title!
            : "Kano Bot"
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
            func postAction(_ action: String, extra: [String: Any] = [:]) async {
                guard let model = self.model else { return }
                var body: [String: Any] = ["action": action]
                for (k, v) in payload { body[k] = v }
                for (k, v) in extra { body[k] = v }
                let _: Receipt? = try? await model.request("proactive/notification-action", body)
                KanoQuickBar.shared.refreshReadyStatus()
            }

            switch actionId {
            case ActionID.approve:
                if let approvalId = payload["approvalId"], !approvalId.isEmpty, let model = self.model {
                    let _: Receipt? = try? await model.request("approvals/" + approvalId, ["choice": "once"])
                } else {
                    await postAction("approve")
                }
            case ActionID.snooze2h:
                await postAction("snooze", extra: ["snoozeMinutes": 120])
            case ActionID.dismiss, UNNotificationDismissActionIdentifier:
                if actionId == ActionID.dismiss, let approvalId = payload["approvalId"], !approvalId.isEmpty, let model = self.model {
                    let _: Receipt? = try? await model.request("approvals/" + approvalId, ["choice": "deny"])
                } else {
                    await postAction("dismiss")
                }
            case ActionID.saveNote:
                let note = replyText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if !note.isEmpty {
                    await postAction("capture_note", extra: ["noteText": note])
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

struct NotificationPreferencesSection: View {
    @EnvironmentObject private var model: Model
    @State private var prefs: NotificationPreferencesDTO?
    @State private var permissionStatus = ""
    @State private var feedback = ""
    @State private var busy = false

    private func load() async {
        permissionStatus = await KanoNotificationCenter.shared.authorizationLabel()
        do {
            let loaded: NotificationPreferencesDTO = try await model.request("notifications/preferences")
            prefs = loaded
            KanoNotificationCenter.shared.setSoundEnabled(loaded.soundEnabled)
        } catch {
            if !Task.isCancelled { feedback = error.localizedDescription }
        }
    }

    private func save(_ next: NotificationPreferencesDTO) {
        prefs = next
        KanoNotificationCenter.shared.setSoundEnabled(next.soundEnabled)
        Task {
            do {
                let body: [String: Any] = [
                    "desktopEnabled": next.desktopEnabled,
                    "soundEnabled": next.soundEnabled,
                    "quietHoursEnabled": next.quietHoursEnabled,
                    "quietStart": next.quietStart,
                    "quietEnd": next.quietEnd,
                    "onApproval": next.onApproval,
                    "onRunComplete": next.onRunComplete,
                    "onRoutine": next.onRoutine,
                    "onPlaybook": next.onPlaybook,
                    "onAgentNotice": next.onAgentNotice
                ]
                let updated: NotificationPreferencesDTO = try await model.request("notifications/preferences", body, method: "PUT")
                prefs = updated
                KanoNotificationCenter.shared.setSoundEnabled(updated.soundEnabled)
            } catch {
                model.report(error)
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    Text("# Notifications").font(.systemLabel).foregroundStyle(.secondary)
                    Text("Native macOS alerts and dock badge counts for approvals, completed runs, routines, and playbooks.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer()
                if !permissionStatus.isEmpty {
                    Text(permissionStatus).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }

            if let p = prefs {
                HStack(spacing: 10) {
                    Toggle("Enable desktop notifications", isOn: Binding(
                        get: { p.desktopEnabled },
                        set: { var n = p; n.desktopEnabled = $0; save(n) }
                    ))
                    Spacer()
                    if permissionStatus != "Allowed" {
                        Button("Request permission") {
                            Task {
                                feedback = await KanoNotificationCenter.shared.requestPermission()
                                permissionStatus = await KanoNotificationCenter.shared.authorizationLabel()
                            }
                        }
                    }
                    Button("Send test") {
                        busy = true
                        Task {
                            defer { busy = false }
                            do {
                                let _: Receipt = try await model.request("notifications/test", [
                                    "title": "Kano Bot",
                                    "text": "Notifications are working on this Mac."
                                ])
                                feedback = "Test notification sent."
                            } catch {
                                model.report(error)
                            }
                        }
                    }.disabled(busy)
                }

                DisclosureGroup("Triggers & quiet hours") {
                    VStack(alignment: .leading, spacing: 8) {
                        Toggle("Approval requests", isOn: Binding(
                            get: { p.onApproval },
                            set: { var n = p; n.onApproval = $0; save(n) }
                        ))
                        Toggle("Completed long runs & failures", isOn: Binding(
                            get: { p.onRunComplete },
                            set: { var n = p; n.onRunComplete = $0; save(n) }
                        ))
                        Toggle("Routine updates", isOn: Binding(
                            get: { p.onRoutine },
                            set: { var n = p; n.onRoutine = $0; save(n) }
                        ))
                        Toggle("Playbook approvals & completions", isOn: Binding(
                            get: { p.onPlaybook },
                            set: { var n = p; n.onPlaybook = $0; save(n) }
                        ))
                        Toggle("Direct agent notifications", isOn: Binding(
                            get: { p.onAgentNotice },
                            set: { var n = p; n.onAgentNotice = $0; save(n) }
                        ))
                        Toggle("Play notification sound", isOn: Binding(
                            get: { p.soundEnabled },
                            set: { var n = p; n.soundEnabled = $0; save(n) }
                        ))
                        Divider()
                        Toggle("Quiet hours", isOn: Binding(
                            get: { p.quietHoursEnabled },
                            set: { var n = p; n.quietHoursEnabled = $0; save(n) }
                        ))
                        if p.quietHoursEnabled {
                            HStack(spacing: 10) {
                                Text("From").font(.caption).foregroundStyle(.secondary)
                                TextField("22:00", text: Binding(
                                    get: { p.quietStart },
                                    set: { var n = p; n.quietStart = $0; prefs = n }
                                )).frame(width: 72)
                                Text("to").font(.caption).foregroundStyle(.secondary)
                                TextField("08:00", text: Binding(
                                    get: { p.quietEnd },
                                    set: { var n = p; n.quietEnd = $0; prefs = n }
                                )).frame(width: 72)
                                Button("Save hours") {
                                    if let cur = prefs { save(cur); feedback = "Quiet hours saved." }
                                }
                            }
                        }
                    }.padding(.top, 6)
                }
            } else {
                ProgressView()
            }

            if !feedback.isEmpty {
                Text(feedback).font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .detailSurface()
        .task { await load() }
    }
}
