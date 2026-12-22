import SwiftUI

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

struct NotificationPreferencesSection: View {
    @ChatModel private var model: ChatStore
    @State private var prefs: NotificationPreferencesDTO?
    @State private var permissionStatus = ""
    @State private var feedback = ""
    @State private var busy = false

    private func load() async {
        permissionStatus = await model.notificationAuthorizationLabel()
        do {
            let loaded: NotificationPreferencesDTO = try await model.request("notifications/preferences")
            prefs = loaded
            model.setNotificationSoundEnabled(loaded.soundEnabled)
        } catch {
            if !Task.isCancelled { feedback = error.localizedDescription }
        }
    }

    private func save(_ next: NotificationPreferencesDTO) {
        prefs = next
        model.setNotificationSoundEnabled(next.soundEnabled)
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
                model.setNotificationSoundEnabled(updated.soundEnabled)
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
                    if ChatStore.supportsLocalMacSettings {
                        Text("Native macOS alerts and dock badge counts for approvals, completed runs, routines, and playbooks.")
                            .font(.caption).foregroundStyle(.secondary)
                    } else {
                        Text("Native iPhone and Mac alerts for approvals, completed runs, routines, and playbooks.")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if !permissionStatus.isEmpty {
                    Text(permissionStatus).font(.caption.monospaced()).foregroundStyle(.secondary)
                }
            }

            if let p = prefs {
                VStack(alignment: .leading, spacing: 8) {
                    Toggle("Enable live notifications", isOn: Binding(
                        get: { p.desktopEnabled },
                        set: { var n = p; n.desktopEnabled = $0; save(n) }
                    ))
                    FlowLayout(spacing: 8) {
                        if permissionStatus != "Allowed" {
                            Button("Request permission") {
                                Task {
                                    feedback = await model.requestNotificationPermission()
                                    permissionStatus = await model.notificationAuthorizationLabel()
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
                                        "text": "Notifications are working."
                                    ])
                                    feedback = "Test notification sent."
                                } catch {
                                    model.report(error)
                                }
                            }
                        }.disabled(busy)
                    }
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
                            FlowLayout(spacing: 8) {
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
