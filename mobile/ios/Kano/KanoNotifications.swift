import Foundation
import UserNotifications
#if os(iOS)
import BackgroundTasks
import UIKit
#endif

/// Native iOS notification manager:
/// - Requests system alert/sound/badge permission on connect
/// - Registers interactive KANO_APPROVAL lock-screen actions (Allow once / Always allow / Deny)
/// - Delivers immediate local banners from SSE events and updates the app icon badge
/// - Uploads APNs device tokens to Kano when available
/// - Schedules BGAppRefreshTask to catch unread alerts & approvals while backgrounded
@MainActor
final class KanoNotificationManager: NSObject, UNUserNotificationCenterDelegate {
    static let shared = KanoNotificationManager()

    static let approvalCategory = "KANO_APPROVAL"
    static let chatCategory = "KANO_CHAT"
    static let refreshTaskId = "dev.kanobot.iphone.refresh"

    private enum ActionID {
        static let allowOnce = "KANO_ALLOW_ONCE"
        static let allowAlways = "KANO_ALLOW_ALWAYS"
        static let deny = "KANO_DENY"
        static let openChat = "KANO_OPEN_CHAT"
    }

    private weak var store: WorkspaceStore?
    private var deliveredIDs = Set<String>()
    private var requestedAuth = false
    private var cachedPushToken: String?
    private let lastSeenKey = "kano.notifications.lastSeenMs"

    private override init() {
        super.init()
    }

    private var canUseSystemNotifications: Bool {
        #if os(iOS)
        return true
        #else
        return Bundle.main.bundleURL.pathExtension == "app"
        #endif
    }

    func configureCategories() {
        guard canUseSystemNotifications else { return }
        let center = UNUserNotificationCenter.current()
        center.delegate = self

        let allowOnce = UNNotificationAction(identifier: ActionID.allowOnce, title: "Allow once", options: [])
        let allowAlways = UNNotificationAction(identifier: ActionID.allowAlways, title: "Always allow", options: [])
        let deny = UNNotificationAction(identifier: ActionID.deny, title: "Deny", options: [.destructive])
        let openChat = UNNotificationAction(identifier: ActionID.openChat, title: "Open chat", options: [.foreground])

        let approval = UNNotificationCategory(
            identifier: Self.approvalCategory,
            actions: [allowOnce, allowAlways, deny],
            intentIdentifiers: [],
            options: [.customDismissAction]
        )
        let chat = UNNotificationCategory(
            identifier: Self.chatCategory,
            actions: [openChat],
            intentIdentifiers: [],
            options: []
        )
        center.setNotificationCategories([approval, chat])
    }

    func attach(store: WorkspaceStore) {
        self.store = store
        configureCategories()
        if !requestedAuth {
            requestedAuth = true
            Task { await requestPermissionAndRegister() }
        } else if let token = cachedPushToken {
            Task { await uploadPushToken(token) }
        }
    }

    func requestPermissionAndRegister() async {
        guard canUseSystemNotifications else { return }
        let center = UNUserNotificationCenter.current()
        let granted = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        guard granted else { return }
        #if os(iOS)
        UIApplication.shared.registerForRemoteNotifications()
        scheduleBackgroundRefresh()
        #endif
        if let token = cachedPushToken {
            await uploadPushToken(token)
        }
    }

    func didRegisterRemoteToken(_ tokenData: Data) {
        let hex = tokenData.map { String(format: "%02x", $0) }.joined()
        guard !hex.isEmpty else { return }
        cachedPushToken = hex
        Task { await uploadPushToken(hex) }
    }

    private func uploadPushToken(_ hex: String) async {
        guard let api = store?.api else { return }
        #if DEBUG
        let sandbox = true
        #else
        let sandbox = false
        #endif
        #if os(iOS)
        let label = UIDevice.current.name
        #else
        let label = "Mac"
        #endif
        let bundleId = Bundle.main.bundleIdentifier ?? "dev.kanobot.iphone"
        _ = try? await api.post(
            ["notifications", "push-token"],
            [
                "token": .string(hex),
                "platform": .string("ios"),
                "bundleId": .string(bundleId),
                "sandbox": .bool(sandbox),
                "label": .string(label),
            ]
        )
    }

    func updateBadge(from workspace: Workspace?) {
        let unreadNotices = workspace?.notifications.filter { !$0.read }.count ?? 0
        let pendingApprovals = workspace?.pendingApprovals.count ?? 0
        let total = unreadNotices + pendingApprovals
        if let newest = workspace?.notifications.map(\.createdAt).max() {
            recordSeen(newest)
        }
        guard canUseSystemNotifications else { return }
        UNUserNotificationCenter.current().setBadgeCount(total) { _ in }
    }

    private func recordSeen(_ timestampMs: Double) {
        let prev = UserDefaults.standard.double(forKey: lastSeenKey)
        if timestampMs > prev {
            UserDefaults.standard.set(timestampMs, forKey: lastSeenKey)
        }
    }

    func deliver(_ notice: Workspace.Notice) {
        guard !notice.read else { return }
        guard deliveredIDs.insert(notice.id).inserted else { return }
        if deliveredIDs.count > 200 {
            deliveredIDs.removeFirst()
        }
        recordSeen(notice.createdAt)

        let content = UNMutableNotificationContent()
        content.title = (notice.title?.isEmpty == false ? notice.title! : "Kano Bot")
        content.body = notice.text
        content.sound = .default

        let approvalId = notice.metadata?.string("approvalId") ?? ""
        let isApproval = notice.kind == "approval" || !approvalId.isEmpty
        content.categoryIdentifier = isApproval ? Self.approvalCategory : Self.chatCategory
        if isApproval || notice.priority == "high" {
            content.interruptionLevel = .timeSensitive
        }

        var info: [AnyHashable: Any] = ["notificationId": notice.id]
        if let chatId = notice.chatId, !chatId.isEmpty { info["chatId"] = chatId }
        if let agentId = notice.agentId, !agentId.isEmpty { info["agentId"] = agentId }
        if !approvalId.isEmpty { info["approvalId"] = approvalId }
        content.userInfo = info

        let request = UNNotificationRequest(identifier: "kano-\(notice.id)", content: content, trigger: nil)
        guard canUseSystemNotifications else { return }
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    #if os(iOS)
    func scheduleBackgroundRefresh() {
        let req = BGAppRefreshTaskRequest(identifier: Self.refreshTaskId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    private struct DeltaResponse: Decodable {
        let notifications: [Workspace.Notice]
        let unreadCount: Int
        let pendingApprovals: Int
        let serverTime: Double
    }

    func performBackgroundRefresh() async -> Bool {
        scheduleBackgroundRefresh()
        let address = UserDefaults.standard.string(forKey: "workspaceAddress") ?? ""
        guard !address.isEmpty, let api = try? WorkspaceAPI(address: address) else { return false }
        let vault = SessionVault()
        if let saved = try? vault.load(for: api.base) {
            api.restore(saved)
        } else {
            return false
        }
        let after = UserDefaults.standard.double(forKey: lastSeenKey)
        let query = [URLQueryItem(name: "after", value: String(Int64(after)))]
        guard let delta: DeltaResponse = try? await api.get("notifications", "since", query: query) else {
            return false
        }
        for notice in delta.notifications {
            deliver(notice)
        }
        recordSeen(delta.serverTime)
        UNUserNotificationCenter.current().setBadgeCount(delta.unreadCount + delta.pendingApprovals) { _ in }
        return true
    }
    #endif

    // MARK: - UNUserNotificationCenterDelegate

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler([.banner, .sound, .list, .badge])
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        let info = response.notification.request.content.userInfo
        let actionId = response.actionIdentifier
        let chatId = info["chatId"] as? String
        let approvalId = info["approvalId"] as? String
        let notificationId = info["notificationId"] as? String

        Task { @MainActor in
            defer { completionHandler() }
            if let approvalId, !approvalId.isEmpty {
                switch actionId {
                case ActionID.allowOnce:
                    await self.resolveApproval(id: approvalId, choice: "once")
                    return
                case ActionID.allowAlways:
                    await self.resolveApproval(id: approvalId, choice: "always")
                    return
                case ActionID.deny:
                    await self.resolveApproval(id: approvalId, choice: "deny")
                    return
                default:
                    break
                }
            }
            if let notificationId, !notificationId.isEmpty, let api = self.store?.api {
                _ = try? await api.post(["notifications", "read"], ["ids": .array([.string(notificationId)])])
            }
            if let chatId, !chatId.isEmpty, let store = self.store {
                store.room = nil
                store.page = nil
                store.workspaceOpen = false
                store.destination = chatId
            }
        }
    }

    private func resolveApproval(id: String, choice: String) async {
        if let api = store?.api {
            _ = try? await api.post(["approvals", id], ["choice": .string(choice)])
            store?.scheduleRefresh()
            return
        }
        let address = UserDefaults.standard.string(forKey: "workspaceAddress") ?? ""
        guard !address.isEmpty, let api = try? WorkspaceAPI(address: address) else { return }
        if let saved = try? SessionVault().load(for: api.base) {
            api.restore(saved)
            _ = try? await api.post(["approvals", id], ["choice": .string(choice)])
        }
    }
}

#if os(iOS)
final class KanoAppDelegate: NSObject, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        Task { @MainActor in
            KanoNotificationManager.shared.configureCategories()
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: KanoNotificationManager.refreshTaskId, using: nil) { task in
            guard let refresh = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            let work = Task { @MainActor in
                let ok = await KanoNotificationManager.shared.performBackgroundRefresh()
                refresh.setTaskCompleted(success: ok)
            }
            refresh.expirationHandler = {
                work.cancel()
                refresh.setTaskCompleted(success: false)
            }
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        Task { @MainActor in
            KanoNotificationManager.shared.didRegisterRemoteToken(deviceToken)
        }
    }
}
#endif
