import SwiftUI
import UniformTypeIdentifiers

struct ApprovalCard: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let item: Workspace.Approval
    var choices = ["once", "deny"]
    var showChat = false
    var openChat: () -> Void = {}
    @State private var expanded = false
    @State private var confirmAlways = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            let name = store.workspace?.agent(item.agentId)?.name ?? "Kano"
            Text(showChat ? name + " · Approval" : "Approval").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
            Text(item.title)
            if !item.detail.isEmpty { Text(item.detail).font(.callout).textSelection(.enabled) }
            if let payload = item.payload {
                Button {
                    expanded.toggle()
                } label: {
                    Label("Exactly what will be done", systemImage: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 12, weight: .medium)).frame(minHeight: 36)
                }.accessibilityValue(expanded ? "Expanded" : "Collapsed")
                if expanded {
                    Text(payload.display).font(.caption).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading).padding(10).background(scheme.canvas)
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { actions }
                VStack(alignment: .leading, spacing: 8) { actions }
            }
            .disabled(store.resolving.contains(item.id) || store.offline)
            .confirmationDialog("Always allow this action?", isPresented: $confirmAlways, titleVisibility: .visible) {
                Button("Always allow") { Task { await store.decide(item.id, choice: "always") } }
                Button("Cancel", role: .cancel) {}
            }
            if showChat {
                Button("Open conversation", action: openChat)
                    .font(.subheadline).frame(minHeight: 44)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 11).padding(.horizontal, 15)
            .background(TranscriptSurface(ownerMessage: false, message: false, accentColor: store.workspace?.agent(item.agentId)?.adaptiveAccent))
            .interfaceMotion(expanded, duration: 0.18)
    }

    @ViewBuilder private var actions: some View {
        ForEach(choices, id: \.self) { choice in
            if let label = ["once": "Allow once", "session": "Allow for session", "always": "Always allow", "deny": "Deny"][choice] {
                Button(label) {
                    if choice == "always" { confirmAlways = true }
                    else { Task { await store.decide(item.id, choice: choice) } }
                }.buttonStyle(RoomControlStyle())
            }
        }
    }
}

struct QuestionCard: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let row: Row
    let chatID: String
    @State private var selected = Set<String>()
    @State private var input = ""
    @State private var busy = false
    private var options: [String] { row.body.choices ?? [] }
    private var multiple: Bool { row.body.multiSelect == true }
    private var typed: String { input.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Question").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
            Text(row.body.question ?? "Your answer").font(.headline)
            if row.body.status == "pending" {
                ForEach(options.indices, id: \.self) { index in
                    let option = options[index]
                    Button {
                        if selected.contains(option) { selected.remove(option) }
                        else if multiple { selected.insert(option) }
                        else { selected = [option] }
                        input = ""
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: selected.contains(option) ? "checkmark.square.fill" : "square")
                            VStack(alignment: .leading) {
                                Text(option).multilineTextAlignment(.leading)
                                if index == row.body.recommended { Text("Recommended").font(.caption).foregroundStyle(scheme.accent) }
                            }
                            Spacer()
                        }.padding(10).frame(minHeight: 44).border(scheme.rule).contentShape(Rectangle())
                    }.accessibilityAddTraits(selected.contains(option) ? .isSelected : [])
                }
                TextField("Type your answer", text: $input, axis: .vertical).lineLimit(1...5)
                    .padding(12).background(scheme.canvas)
                    .onChange(of: input) { _, value in if !value.isEmpty { selected.removeAll() } }
                if typed.utf16.count > 4000 { Text("Use 4,000 characters or fewer.").font(.caption).foregroundStyle(scheme.attention) }
                HStack {
                    Button("Answer") {
                        if multiple && !selected.isEmpty {
                            submit(.array(options.filter(selected.contains).map(Value.string)))
                        } else {
                            submit(.string(selected.first ?? typed))
                        }
                    }.buttonStyle(TerminalButton(filled: true))
                        .disabled((typed.isEmpty && selected.isEmpty) || typed.utf16.count > 4000)
                    if row.body.skippable == true {
                        Button("Skip") { submit(.string("skip")) }.buttonStyle(TerminalButton())
                    }
                }
            } else {
                Text(row.body.answer ?? "Question expired").foregroundStyle(.secondary)
            }
        }.font(.callout).disabled(busy || store.offline)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 11).padding(.horizontal, 15)
            .background(TranscriptSurface(ownerMessage: false, message: false, accentColor: nil))
    }

    private func submit(_ value: Value) {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            await store.answer(row.seq, in: chatID, with: value)
        }
    }
}

private struct SavedFile: FileDocument {
    static let readableContentTypes: [UTType] = [.data]
    let data: Data
    init(_ data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents else { throw CocoaError(.fileReadUnknown) }
        self.data = data
    }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct DownloadButton: View {
    @Environment(WorkspaceStore.self) var store
    let file: Attachment
    @State private var document: SavedFile?
    @State private var saving = false
    @State private var busy = false

    var body: some View {
        Button {
            guard !busy, let api = store.api else { return }
            busy = true
            Task {
                defer { busy = false }
                do {
                    let data = try await api.download(file)
                    guard api === store.api else { return }
                    document = SavedFile(data)
                    saving = true
                } catch { if api === store.api { store.report(error) } }
            }
        } label: {
            Label(busy ? "Downloading…" : file.name, systemImage: "arrow.down.doc")
                .font(.caption.bold()).lineLimit(2).frame(minHeight: 44)
        }.disabled(busy)
        .fileExporter(isPresented: $saving, document: document,
                      contentType: UTType(mimeType: file.mime) ?? .data, defaultFilename: file.name) { result in
            document = nil
            if case .failure(let error) = result { store.report(error) }
        }
    }
}
