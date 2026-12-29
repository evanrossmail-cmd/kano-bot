import AVFoundation
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

struct DraftAttachment:View {
    let file:FileAttachment
    let remove:()->Void
    @EnvironmentObject var model:Model
    @State private var thumb:NSImage?
    private var isImage:Bool { file.mime?.hasPrefix("image/") == true }
    var body:some View {
        Group {
            if isImage {
                ZStack(alignment:.topTrailing) {
                    Group {
                        if let thumb {
                            Image(nsImage:thumb).resizable().scaledToFill()
                        } else {
                            Rectangle().fill(Color.canvas.opacity(0.8))
                                .overlay { Image(systemName:"photo").foregroundStyle(.secondary) }
                        }
                    }
                    .frame(width:56,height:56)
                    .clipped()
                    .border(Color.primary.opacity(0.22))

                    Button(action:remove) {
                        Image(systemName:"xmark")
                            .font(.system(size:9,weight:.bold))
                            .frame(width:16,height:16)
                            .foregroundStyle(Color.canvas)
                            .background(Color.primary.opacity(0.85))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help("Remove " + file.name)
                    .accessibilityLabel("Remove " + file.name)
                }
                .task(id:file.id) {
                    do {
                        let (bytes,response) = try await URLSession.shared.data(from:model.endpoint("attachments/" + file.id))
                        guard (response as? HTTPURLResponse)?.statusCode == 200 else { return }
                        let img: NSImage? = await Task.detached(priority: .userInitiated) {
                            let opts: [CFString: Any] = [
                                kCGImageSourceCreateThumbnailFromImageAlways: true,
                                kCGImageSourceShouldCacheImmediately: true,
                                kCGImageSourceCreateThumbnailWithTransform: true,
                                kCGImageSourceThumbnailMaxPixelSize: 112,
                            ]
                            if let src = CGImageSourceCreateWithData(bytes as CFData, nil),
                               let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) {
                                return NSImage(cgImage: cg, size: NSSize(width: cg.width, height: cg.height))
                            }
                            return NSImage(data: bytes)
                        }.value
                        if !Task.isCancelled, let img { thumb = img }
                    } catch {}
                }
            } else {
                HStack(spacing:6) {
                    Image(systemName:ServiceMarks.fileSymbol(name:file.name,mime:file.mime)).accessibilityHidden(true)
                    Text(file.name).lineLimit(1).truncationMode(.middle).frame(maxWidth:140)
                    Button(action:remove) {
                        Image(systemName:"xmark").font(.system(size:10,weight:.semibold)).foregroundStyle(.secondary).frame(width:16,height:16).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).help("Remove " + file.name)
                    .accessibilityLabel("Remove " + file.name)
                }
                .padding(.horizontal,8).padding(.vertical,6)
                .background(Color.canvas.opacity(0.85))
                .border(Color.primary.opacity(0.22))
            }
        }
        .help(file.name)
    }
}

/// Prevents the NSTextView inside a SwiftUI TextEditor from hijacking file/image drags
/// and pasting raw POSIX file paths into the message draft.
struct ComposerDropGuard: NSViewRepresentable {
    func makeNSView(context: Context) -> GuardView { GuardView() }
    func updateNSView(_ view: GuardView, context: Context) {
        if !view.stripped { view.scheduleStrip() }
    }

    final class GuardView: NSView {
        private var observer: NSObjectProtocol?
        var stripped = false
        private var scheduled = false
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            stripped = false
            if window != nil {
                scheduleStrip()
                if observer == nil {
                    observer = NotificationCenter.default.addObserver(
                        forName: NSText.didBeginEditingNotification,
                        object: nil,
                        queue: .main
                    ) { [weak self] notif in
                        guard let tv = notif.object as? NSTextView, !tv.registeredDraggedTypes.isEmpty else { return }
                        Task { @MainActor [weak self] in
                            guard let self, tv.window === self.window else { return }
                            self.stripNearbyTextViews()
                        }
                    }
                }
            } else if let observer {
                NotificationCenter.default.removeObserver(observer)
                self.observer = nil
            }
        }
        deinit {
            if let observer { NotificationCenter.default.removeObserver(observer) }
        }
        func scheduleStrip() {
            guard !scheduled else { return }
            scheduled = true
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.scheduled = false
                self.stripNearbyTextViews()
            }
        }
        private func stripNearbyTextViews() {
            var ancestor: NSView? = superview
            for _ in 0..<3 {
                guard let current = ancestor else { break }
                if stripRecursively(in: current) {
                    stripped = true
                    return
                }
                ancestor = current.superview
            }
        }
        @discardableResult
        private func stripRecursively(in root: NSView) -> Bool {
            var found = false
            if let tv = root as? NSTextView {
                if !tv.registeredDraggedTypes.isEmpty {
                    tv.unregisterDraggedTypes()
                }
                found = true
            }
            for sub in root.subviews {
                if stripRecursively(in: sub) { found = true }
            }
            return found
        }
    }
}

enum DroppedAttachmentLoader {
    struct LoadedFile {
        let url: URL
        let isTemporary: Bool
    }

    static func loadFiles(from providers: [NSItemProvider], limit: Int) async -> [LoadedFile] {
        var results: [LoadedFile] = []
        for provider in providers.prefix(limit) {
            if let url = await loadFileURL(from: provider) {
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir), !isDir.boolValue {
                    results.append(LoadedFile(url: url, isTemporary: false))
                    continue
                }
            }
            if let tempURL = await loadImageTempFile(from: provider) {
                results.append(LoadedFile(url: tempURL, isTemporary: true))
            }
        }
        return results
    }

    private static func loadFileURL(from provider: NSItemProvider) async -> URL? {
        guard provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) else { return nil }
        return await withCheckedContinuation { cont in
            provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                if let url = item as? URL {
                    cont.resume(returning: url.standardizedFileURL)
                } else if let data = item as? Data,
                          let str = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
                          let url = URL(string: str) {
                    cont.resume(returning: url.standardizedFileURL)
                } else if let str = item as? String, let url = URL(string: str.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    cont.resume(returning: url.standardizedFileURL)
                } else {
                    cont.resume(returning: nil)
                }
            }
        }
    }

    private static func loadImageTempFile(from provider: NSItemProvider) async -> URL? {
        let candidates: [(UTType, String)] = [
            (.png, "png"),
            (.jpeg, "jpg"),
            (.gif, "gif"),
            (.webP, "webp"),
            (.tiff, "tiff"),
            (.image, "png")
        ]
        for (ut, ext) in candidates where provider.hasItemConformingToTypeIdentifier(ut.identifier) {
            let data: Data? = await withCheckedContinuation { cont in
                provider.loadDataRepresentation(forTypeIdentifier: ut.identifier) { d, _ in
                    cont.resume(returning: d)
                }
            }
            guard let raw = data, !raw.isEmpty else { continue }
            var output = raw
            var finalExt = ext
            if ext == "tiff" || ut == .image {
                if let img = NSImage(data: raw),
                   let tiff = img.tiffRepresentation,
                   let rep = NSBitmapImageRep(data: tiff),
                   let png = rep.representation(using: .png, properties: [:]) {
                    output = png
                    finalExt = "png"
                }
            }
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent("kano-drop-\(UUID().uuidString).\(finalExt)")
            if (try? output.write(to: tmp, options: .atomic)) != nil {
                return tmp
            }
        }
        return nil
    }
}
private struct Transcription: Decodable { let text: String }

extension Model {
    func upload<T: Decodable>(_ path: String, file: URL, limit: Int) async throws -> T {
        let boundary = UUID().uuidString
        let data: Data = try await Task.detached(priority: .userInitiated) {
            let bytes = try file.resourceValues(forKeys:[.fileSizeKey]).fileSize ?? 0
            guard bytes <= limit else { throw CocoaError(.fileReadTooLarge) }
            let name = file.lastPathComponent.components(separatedBy:CharacterSet.controlCharacters.union(CharacterSet(charactersIn:"\"\\"))).joined(separator:"_")
            let mime = UTType(filenameExtension:file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: \(mime)\r\n\r\n".utf8)
            body.append(try Data(contentsOf:file,options:.mappedIfSafe))
            body.append(Data("\r\n--\(boundary)--\r\n".utf8))
            return body
        }.value
        var req = URLRequest(url:endpoint(path))
        req.httpMethod = "POST"
        req.setValue("multipart/form-data; boundary=" + boundary,forHTTPHeaderField:"Content-Type")
        req.httpBody = data
        return try await perform(req)
    }
}
@MainActor final class Dictation: ObservableObject {
    @Published var recording = false
    @Published var transcribing = false
    /// The chat has left the screen, so its own draft state is no longer kept.
    var left = false
    private var recorder: MicRecorder?
    private var startedAt = Date()
    func sample() -> (level: Float, seconds: Double) {
        // Peaks run louder than the average the iPhone measures.
        guard let recorder else { return (0, 0) }
        return (DictationText.level(decibels: recorder.takeLevel() - 8), Date().timeIntervalSince(startedAt))
    }
    func start() async throws {
        guard await AVCaptureDevice.requestAccess(for:.audio) else { throw NSError(domain:"Kanto",code:1,userInfo:[NSLocalizedDescriptionKey:"Allow Kanto Bot to use the microphone in System Settings."]) }
        // The built-in microphone when the Mac's input is Bluetooth headphones (see Microphone.swift).
        let r = MicRecorder()
        try r.start()
        guard !left else { r.cancel(); return }
        recorder = r; startedAt = Date(); recording = true
    }
    func cancel() {
        recorder?.cancel(); recorder = nil; recording = false
    }
    func finish(_ model: Model) async throws -> String {
        guard let r = recorder else { return "" }
        recording = false; recorder = nil; transcribing = true
        defer { transcribing = false }
        let clip = try r.stop()
        defer { try? FileManager.default.removeItem(at:clip.url) }
        guard clip.peak >= MicRecorder.quiet else { throw NSError(domain:"Kanto",code:3,userInfo:[NSLocalizedDescriptionKey:"Kanto couldn't hear anything. Check the microphone in Settings → Your Mac."]) }
        let transcript: Transcription = try await model.upload("voice/stt",file:clip.url,limit:25*1024*1024)
        return transcript.text
    }
}

struct AttachmentButton:View {
    let file:FileAttachment
    @EnvironmentObject private var model:Model
    @State private var saving = false
    var body:some View {
        Button { let panel = NSSavePanel(); panel.nameFieldStringValue = URL(fileURLWithPath:file.name).lastPathComponent
            guard panel.runModal() == .OK, let destination = panel.url else { return }
            saving = true
            Task { defer { saving = false }; do {
                let (data,response) = try await URLSession.shared.data(from:model.endpoint("attachments/" + file.id))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                try await Task.detached(priority:.userInitiated) { try data.write(to:destination,options:.atomic) }.value
            } catch { model.report(error) } }
        } label: { Label(file.name,systemImage:ServiceMarks.fileSymbol(name:file.name,mime:file.mime)).contentShape(Rectangle()) }.buttonStyle(.plain).disabled(saving).help("Save attachment")
    }
}
