import SwiftUI

/// Shared by the Mac and iPhone. The host chooses the verified mailbox.
struct PassphraseRecovery: View {
    let post: (String, [String: String]) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var enteringCode = false
    @State private var complete = false
    @State private var sending = false
    @State private var saving = false
    @State private var code = ""
    @State private var next = ""
    @State private var confirmation = ""
    @State private var error = ""
    @State private var sent = false
    @FocusState private var focused: Field?
    private enum Field { case code, next, confirmation }
    private var busy: Bool { sending || saving }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack {
                    KantoPixelMark(state: busy ? .thinking : .idle, size: 36)
                    Text("Kanto Bot").font(.headline)
                }
                Text(complete ? "Passphrase changed" : "Reset passphrase")
                    .font(.title2.bold())
                if complete {
                    Text("You’ve been signed out on every device. Sign in again with your new passphrase.")
                } else if enteringCode {
                    Text(sent ? "Check your recovery inbox. Your latest code expires in 10 minutes." : "Enter the latest code from your recovery email.")
                        .foregroundStyle(.secondary)
                    TextField("8-digit code", text: $code)
                        #if os(iOS)
                        .keyboardType(.numberPad).textContentType(.oneTimeCode)
                        #endif
                        .focused($focused, equals: .code)
                        .accessibilityLabel("8-digit code")
                        .onSubmit { focused = .next }
                    SecureField("New passphrase", text: $next)
                        .textContentType(.newPassword)
                        .focused($focused, equals: .next)
                        .onSubmit { focused = .confirmation }
                    SecureField("Confirm new passphrase", text: $confirmation)
                        .textContentType(.newPassword)
                        .focused($focused, equals: .confirmation)
                        .onSubmit(reset)
                    Text("Use at least 10 characters. Resetting signs out all devices and keeps your chats and agents.")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("Kanto will send an 8-digit code to the recovery email verified on your workspace Mac.")
                        .foregroundStyle(.secondary)
                }
                if !error.isEmpty {
                    Text(error).foregroundStyle(.red).font(.callout).textSelection(.enabled)
                }
                if !complete {
                    Button(action: enteringCode ? reset : send) {
                        Text(enteringCode ? (saving ? "Saving…" : "Reset passphrase") : (sending ? "Sending…" : "Email me a code"))
                            .bold().frame(maxWidth: .infinity, minHeight: 44)
                            .foregroundStyle(Color.canvas).background(Color.primary).contentShape(Rectangle())
                    }
                    Button(enteringCode ? (sending ? "Sending…" : "Send a new code") : "I already have a code") {
                        if enteringCode { send() }
                        else { error = ""; enteringCode = true; focused = .code }
                    }.frame(minHeight: 32)
                }
                Button("Back to sign in") { dismiss() }.frame(minHeight: 36)
            }
            .textFieldStyle(DetailField()).buttonStyle(.plain)
            .disabled(busy).padding(24).frame(maxWidth: 440)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Color.floating).interactiveDismissDisabled(busy)
        #if os(macOS)
        .frame(width: 420, height: enteringCode && !complete ? 550 : 375)
        #endif
    }

    private func send() {
        guard !busy else { return }
        sending = true
        error = ""
        Task {
            defer { sending = false }
            do {
                try await post("request", [:])
                code = ""
                sent = true
                enteringCode = true
                focused = .code
            } catch { self.error = error.localizedDescription }
        }
    }

    private func reset() {
        guard !busy else { return }
        let digits = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard digits.range(of: "^[0-9]{8}$", options: .regularExpression) != nil else {
            error = "Enter the 8-digit code from your email."; focused = .code; return
        }
        guard (10...400).contains(next.utf16.count), !next.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            error = "Use 10 to 400 characters."; focused = .next; return
        }
        guard next == confirmation else {
            error = "The passphrases don’t match."; focused = .confirmation; return
        }
        saving = true
        error = ""
        Task {
            defer { saving = false }
            do {
                try await post("reset", ["code": digits, "next": next])
                code = ""; next = ""; confirmation = ""
                complete = true
            } catch { self.error = error.localizedDescription }
        }
    }
}
