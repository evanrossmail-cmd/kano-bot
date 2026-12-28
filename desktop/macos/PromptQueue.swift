import SwiftUI

struct PromptQueueTray: View {
    let chatId: String
    let items: [QueuedPromptItem]
    let busy: Bool
    let onRunOne: (QueuedPromptItem) -> Void
    let onEdit: (QueuedPromptItem) -> Void
    let onRemove: (QueuedPromptItem) -> Void
    let onRunAll: () -> Void
    let onClearAll: () -> Void
    @State private var confirmingClear = false
    @State private var expanded = false

    var body: some View {
        if !items.isEmpty {
            let hasStaged = items.contains { !$0.autoSend }
            let showList = items.count == 1 || expanded
            let firstPreview: String = {
                guard let first = items.first else { return "" }
                let trimmed = first.text.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty { return trimmed }
                return first.attachments.isEmpty ? "" : "\(first.attachments.count) \(first.attachments.count == 1 ? "attachment" : "attachments")"
            }()

            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 8) {
                    Text("QUEUE · \(items.count)")
                        .font(.system(size: 11, weight: .bold, design: .monospaced))
                    if !showList && !firstPreview.isEmpty {
                        Text("Next: \(firstPreview)")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    } else {
                        Text(busy ? "auto-runs next when reply finishes" : hasStaged ? "staged · press Run or send" : "waiting to run")
                            .font(.system(size: 11, design: .monospaced))
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer()
                    if items.count > 1 {
                        Button {
                            expanded.toggle()
                        } label: {
                            Text(expanded ? "Hide" : "Show all")
                                .font(.system(size: 11, design: .monospaced))
                                .padding(.horizontal, 7).padding(.vertical, 3)
                                .background(Color.canvas)
                                .border(Color.primary.opacity(0.28))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if !busy {
                        Button {
                            onRunAll()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "play.fill").font(.system(size: 9))
                                Text(items.count > 1 ? "Run queue" : "Run")
                            }
                            .font(.system(size: 11, weight: .semibold, design: .monospaced))
                            .padding(.horizontal, 8).padding(.vertical, 3)
                            .foregroundStyle(Color.canvas)
                            .background(Color.primary)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                    if items.count > 1 {
                        Button {
                            confirmingClear = true
                        } label: {
                            Text("Clear")
                                .font(.system(size: 11, design: .monospaced))
                                .padding(.horizontal, 7).padding(.vertical, 3)
                                .background(Color.canvas)
                                .border(Color.primary.opacity(0.28))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 6)

                if showList {
                    Divider()
                    ScrollView {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(items.enumerated()), id: \.element.id) { idx, item in
                                if idx > 0 { Divider() }
                                VStack(alignment: .leading, spacing: 5) {
                                    HStack(spacing: 6) {
                                        Text("#\(idx + 1)")
                                            .font(.system(size: 11, weight: .bold, design: .monospaced))
                                            .fixedSize()
                                        Text(item.autoSend ? "runs next" : "staged")
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(.secondary)
                                            .fixedSize()
                                            .padding(.horizontal, 5).padding(.vertical, 1)
                                            .overlay {
                                                Rectangle()
                                                    .strokeBorder(Color.primary.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                                            }
                                        if let origin = item.originDevice, !origin.isEmpty {
                                            Text("from \(origin)")
                                                .font(.system(size: 10.5, design: .monospaced))
                                                .foregroundStyle(.secondary)
                                                .lineLimit(1)
                                                .truncationMode(.tail)
                                        }
                                        Spacer(minLength: 4)
                                        Button {
                                            onRunOne(item)
                                        } label: {
                                            HStack(spacing: 3) {
                                                Image(systemName: "play.fill").font(.system(size: 9))
                                                Text("Run")
                                            }
                                            .font(.system(size: 11, design: .monospaced))
                                            .padding(.horizontal, 6).padding(.vertical, 3)
                                            .background(Color.canvas)
                                            .border(Color.primary.opacity(0.28))
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .fixedSize()
                                        .help("Run now")

                                        Button {
                                            onEdit(item)
                                        } label: {
                                            HStack(spacing: 3) {
                                                Image(systemName: "pencil").font(.system(size: 9))
                                                Text("Edit")
                                            }
                                            .font(.system(size: 11, design: .monospaced))
                                            .padding(.horizontal, 6).padding(.vertical, 3)
                                            .background(Color.canvas)
                                            .border(Color.primary.opacity(0.28))
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .fixedSize()
                                        .help("Move back to composer to edit")

                                        Button {
                                            onRemove(item)
                                        } label: {
                                            Image(systemName: "xmark")
                                                .font(.system(size: 10))
                                                .frame(width: 24, height: 22)
                                                .background(Color.canvas)
                                                .border(Color.primary.opacity(0.28))
                                                .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .fixedSize()
                                        .accessibilityLabel("Remove queued prompt")
                                        .help("Remove from queue")
                                    }
                                    if !item.text.isEmpty {
                                        Text(item.text)
                                            .font(.system(size: 12.5, design: .monospaced))
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .textSelection(.enabled)
                                    }
                                    if !item.attachments.isEmpty {
                                        ScrollView(.horizontal, showsIndicators: false) {
                                            HStack(spacing: 6) {
                                                ForEach(item.attachments) { file in
                                                    HStack(spacing: 4) {
                                                        Image(systemName: "doc").font(.system(size: 10))
                                                        Text(file.name)
                                                            .font(.system(size: 11, design: .monospaced))
                                                            .lineLimit(1)
                                                            .truncationMode(.middle)
                                                    }
                                                    .foregroundStyle(.secondary)
                                                    .padding(.horizontal, 6).padding(.vertical, 2)
                                                    .overlay {
                                                        Rectangle()
                                                            .strokeBorder(Color.primary.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [2, 2]))
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                                .padding(.horizontal, 10).padding(.vertical, 7)
                                .background(Color.canvas)
                                .overlay(alignment: .leading) {
                                    Rectangle()
                                        .fill(Color.primary.opacity(0.6))
                                        .frame(width: 2)
                                }
                            }
                        }
                    }
                    .frame(maxHeight: 196)
                }
            }
            .background(Color.floating)
            .border(Color.primary.opacity(0.32))
            .padding(.horizontal, 16)
            .confirmationDialog("Clear all \(items.count) queued prompts?", isPresented: $confirmingClear) {
                Button("Clear queue", role: .destructive) { onClearAll() }
            }
        }
    }
}
