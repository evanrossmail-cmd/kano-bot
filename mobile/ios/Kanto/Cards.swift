import SwiftUI
import ImageIO
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
private typealias PlatformImage = UIImage
#else
import AppKit
private typealias PlatformImage = NSImage
#endif

struct ApprovalCard: View {
    @Environment(WorkspaceStore.self) var store
    @Environment(\.colorScheme) private var scheme
    let item: Workspace.Approval
    var choices = ["once", "deny"]
    var showChat = false
    var openChat: () -> Void = {}
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            let name = store.workspace?.agent(item.agentId)?.name ?? "Kanto"
            HStack(spacing: 7) {
                ToolMark(name: item.tool ?? "", payload: item.payload, size: 17, fallback: "exclamationmark.shield")
                Text(showChat ? name + " · Approval" : "Approval").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
            }
            Text(item.title)
            if !item.detail.isEmpty { Text(item.detail).font(.callout).textSelection(.enabled) }
            ApprovalActions(id: item.id, choices: choices, payload: item.payload)
            if showChat {
                Button("Open conversation", action: openChat)
                    .font(.subheadline).frame(minHeight: 44)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 11).padding(.horizontal, 15)
            .background(TranscriptSurface(ownerMessage: false, message: false, accentColor: store.workspace?.agent(item.agentId)?.adaptiveAccent))
    }
}

struct TranscriptBodyText: View {
    let line: Line
    let accent: Color
    let linkColour: MessageColor
    let watchesStream: Bool
    @Environment(\.accessibilityReduceMotion) private var reduced

    private var rendered: Text {
        let source = line.body.text ?? ""
        let base: Text
        if source.isEmpty {
            base = Text("")
        } else if let attributed = try? AttributedString(
            markdown: source,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            base = Text(attributed)
        } else {
            base = Text(verbatim: source)
        }
        if watchesStream && !reduced {
            return base + Text(" ▌").foregroundStyle(accent.opacity(0.78))
        }
        return base
    }

    var body: some View {
        rendered
            .font(.system(size: 14, weight: .regular, design: .monospaced))
            .lineSpacing(3)
            .tint(Color(linkColour))
            .textSelection(.enabled)
            .frame(maxWidth: line.body.streaming == true ? .infinity : nil, alignment: .leading)
    }
}

struct MessageActions: ViewModifier {
    let text: String
    let react: (String) -> Void

    func body(content: Content) -> some View {
        content.contextMenu {
            if !text.isEmpty {
                Button("Copy", systemImage: "doc.on.doc") { copyChatText(text) }
            }
            ForEach(ChatReactions.options, id: \.emoji) { reaction in
                Button("\(reaction.emoji)  \(reaction.label)") { react(reaction.emoji) }
            }
        }
    }
}

struct AttachmentButton: View {
    @Environment(WorkspaceStore.self) private var store
    let file: FileAttachment
    @State private var document: SavedFile?
    @State private var saving = false
    @State private var busy = false

    var body: some View {
        Button {
            guard !busy else { return }
            busy = true
            Task {
                defer { busy = false }
                do {
                    let data = try await store.downloadChatFile(file)
                    document = SavedFile(data)
                    saving = true
                } catch { store.report(error) }
            }
        } label: {
            Label(busy ? "Downloading…" : file.name, systemImage: ServiceMarks.fileSymbol(name: file.name, mime: file.mime))
                .font(.system(size: 13, design: .monospaced))
                .lineLimit(2)
                .frame(minHeight: 32)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .fileExporter(isPresented: $saving, document: document,
                      contentType: UTType(mimeType: file.mime ?? "") ?? .data, defaultFilename: file.name) { result in
            document = nil
            if case .failure(let error) = result { store.report(error) }
        }
    }
}

/// Decodes a picture off the main thread, no larger than it is shown, so a photo doesn't stall scrolling.
private func decodedPicture(_ bytes: Data, longestSide: Int) async -> PlatformImage? {
    await Task.detached(priority: .userInitiated) {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: longestSide
        ]
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            return PlatformImage(data: bytes)
        }
        #if os(iOS)
        return UIImage(cgImage: picture)
        #else
        return NSImage(cgImage: picture, size: NSSize(width: picture.width, height: picture.height))
        #endif
    }.value
}

private enum PhoneImageCache {
    static let shared: NSCache<NSString, PlatformImage> = {
        let cache = NSCache<NSString, PlatformImage>()
        cache.countLimit = 80
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()
}

struct MessageImages: View {
    let files: [FileAttachment]
    let trailing: Bool

    var body: some View {
        VStack(alignment: trailing ? .trailing : .leading, spacing: 6) {
            ForEach(files) { PhoneMessageImage(file: $0) }
        }
    }
}

private struct PhoneMessageImage: View {
    let file: FileAttachment
    @Environment(WorkspaceStore.self) private var store
    @State private var image: PlatformImage?
    @State private var rawData: Data?
    @State private var failed = false
    @State private var saving = false
    @State private var document: SavedFile?

    var body: some View {
        Group {
            if let image {
                #if os(iOS)
                Image(uiImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                    .frame(maxWidth: min(480, image.size.width), maxHeight: min(420, image.size.height))
                #else
                Image(nsImage: image).resizable().interpolation(.high).aspectRatio(contentMode: .fit)
                    .frame(maxWidth: min(480, image.size.width), maxHeight: min(420, image.size.height))
                #endif
            } else if failed {
                AttachmentButton(file: file)
            } else {
                Rectangle().fill(Color.primary.opacity(0.06)).frame(width: 180, height: 110)
            }
        }
        .accessibilityElement(children: .ignore).accessibilityLabel(file.name).accessibilityAddTraits(.isImage)
        .contextMenu {
            if let image {
                Button("Copy image", systemImage: "doc.on.doc") {
                    withOriginal { bytes in
                        let original = PlatformImage(data: bytes) ?? image
                        #if os(iOS)
                        UIPasteboard.general.image = original
                        #else
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.writeObjects([original])
                        #endif
                    }
                }
                Button("Save image…", systemImage: "square.and.arrow.down") {
                    withOriginal { bytes in
                        document = SavedFile(bytes)
                        saving = true
                    }
                }
            }
        }
        .fileExporter(isPresented: $saving, document: document,
                      contentType: UTType(mimeType: file.mime ?? "") ?? .image, defaultFilename: file.name) { result in
            document = nil
            if case .failure(let error) = result { store.report(error) }
        }
        .task(id: file.id) {
            let key = file.id as NSString
            if let cached = PhoneImageCache.shared.object(forKey: key) {
                image = cached
                failed = false
                return
            }
            do {
                let bytes = try await store.downloadChatFile(file)
                // Shown at most 480 points wide, on a screen with three pixels to the point.
                let decoded = await decodedPicture(bytes, longestSide: 1440)
                guard !Task.isCancelled else { return }
                guard let decoded else { failed = true; return }
                let cost = max(bytes.count, Int(decoded.size.width * decoded.size.height * 4))
                PhoneImageCache.shared.setObject(decoded, forKey: key, cost: cost)
                rawData = bytes
                image = decoded
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}

private extension PhoneMessageImage {
    /// The picture on screen may be a smaller copy; copying and saving use the file itself.
    func withOriginal(_ use: @escaping (Data) -> Void) {
        if let rawData { use(rawData); return }
        Task {
            do {
                let bytes = try await store.downloadChatFile(file)
                rawData = bytes
                use(bytes)
            } catch { store.report(error) }
        }
    }
}

struct DraftAttachmentChip: View {
    let file: FileAttachment
    let disabled: Bool
    let remove: () -> Void
    @Environment(WorkspaceStore.self) private var store
    @State private var thumb: PlatformImage?

    private var isImage: Bool { file.mime?.hasPrefix("image/") == true }

    var body: some View {
        Group {
            if isImage {
                ZStack(alignment: .topTrailing) {
                    Group {
                        if let thumb {
                            #if os(iOS)
                            Image(uiImage: thumb).resizable().scaledToFill()
                            #else
                            Image(nsImage: thumb).resizable().scaledToFill()
                            #endif
                        } else {
                            Rectangle().fill(Color.canvas.opacity(0.8))
                                .overlay { Image(systemName: "photo").foregroundStyle(.secondary) }
                        }
                    }
                    .frame(width: 56, height: 56)
                    .clipped()
                    .border(Color.primary.opacity(0.22))

                    Button(action: remove) {
                        Image(systemName: "xmark")
                            .font(.system(size: 9, weight: .bold))
                            .frame(width: 18, height: 18)
                            .foregroundStyle(Color.canvas)
                            .background(Color.primary.opacity(0.85))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(disabled)
                    .accessibilityLabel("Remove \(file.name)")
                }
                .task(id: file.id) {
                    do {
                        let bytes = try await store.downloadChatFile(file)
                        // 56 points, filled: 168 pixels on the short side covers most shapes.
                        let picture = await decodedPicture(bytes, longestSide: 320)
                        if !Task.isCancelled, let picture { thumb = picture }
                    } catch {}
                }
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "doc").font(.system(size: 12))
                    Text(file.name).font(.caption).lineLimit(1).truncationMode(.middle).frame(maxWidth: 140)
                    Button(action: remove) {
                        Image(systemName: "xmark")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .frame(width: 24, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(disabled)
                    .accessibilityLabel("Remove \(file.name)")
                }
                .padding(.leading, 8).padding(.trailing, 4).padding(.vertical, 4)
                .background(Color.canvas.opacity(0.85))
                .border(Color.primary.opacity(0.22))
            }
        }
    }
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
                      contentType: UTType(mimeType: file.mime ?? "") ?? .data, defaultFilename: file.name) { result in
            document = nil
            if case .failure(let error) = result { store.report(error) }
        }
    }
}
