import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

struct FileAttachment: Decodable, Identifiable { let id, name: String; let mime:String? }
struct DraftAttachment:View {
    let file:FileAttachment
    let remove:()->Void
    @EnvironmentObject var model:Model
    var body:some View {
        HStack(spacing:6) {
            if file.mime?.hasPrefix("image/") == true {
                AsyncImage(url:model.endpoint("attachments/" + file.id)) { image in
                    image.resizable().scaledToFill()
                } placeholder:{ Image(systemName:"photo") }
                .frame(width:54,height:54).clipShape(RoundedRectangle(cornerRadius:0))
            } else {
                Image(systemName:"doc"); Text(file.name).lineLimit(1).truncationMode(.middle).frame(maxWidth:140)
            }
            Button(action:remove) { Image(systemName:"xmark.circle.fill").foregroundStyle(.secondary).contentShape(Rectangle()) }
                .buttonStyle(.plain).help("Remove " + file.name)
                .accessibilityLabel("Remove " + file.name)
        }.padding(4).background(Color.canvas.opacity(0.7),in:RoundedRectangle(cornerRadius:0)).help(file.name)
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
    private var recorder: AVAudioRecorder?
    func start() async throws {
        guard await AVCaptureDevice.requestAccess(for:.audio) else { throw NSError(domain:"Kano",code:1,userInfo:[NSLocalizedDescriptionKey:"Allow Kano Bot to use the microphone in System Settings."]) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
        let r = try AVAudioRecorder(url:url,settings:[AVFormatIDKey:kAudioFormatMPEG4AAC,AVSampleRateKey:24000,AVNumberOfChannelsKey:1])
        guard r.record() else { throw CocoaError(.fileWriteUnknown) }
        recorder = r; recording = true
    }
    func cancel() {
        recorder?.stop(); recorder?.deleteRecording(); recorder = nil; recording = false
    }
    func finish(_ model: Model) async throws -> String {
        guard let r = recorder else { return "" }
        r.stop(); recording = false; recorder = nil
        defer { r.deleteRecording() }
        let transcript: Transcription = try await model.upload("voice/stt",file:r.url,limit:25*1024*1024)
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
        } label: { Label(file.name,systemImage:"paperclip").contentShape(Rectangle()) }.buttonStyle(.plain).disabled(saving).help("Save attachment")
    }
}
