import SwiftUI

struct TranscriptBodyText: View {
    let line: Line
    let accent: Color
    let linkColour: NSColor
    let watchesStream: Bool
    @State private var textEnd: CGPoint?
    @Environment(\.accessibilityReduceMotion) private var reduced

    var body: some View {
        MessageText(source: line.body.text ?? "", tracksEnd: watchesStream && !reduced, endpoint: $textEnd,
                    linkColour: linkColour, fillWidth: line.body.streaming == true)
            .overlay(alignment: .topLeading) {
                if watchesStream, let textEnd {
                    Rectangle().fill(accent.opacity(0.78)).frame(width: 8, height: 16)
                        .offset(x: textEnd.x + 3, y: textEnd.y - 8).allowsHitTesting(false).accessibilityHidden(true)
                }
            }
    }
}

struct MessageActions: ViewModifier {
    let text: String
    let react: (String) -> Void
    func body(content: Content) -> some View {
        content.secondaryActions("Message") {
            if !text.isEmpty { PanelAction("Copy",symbol:"doc.on.doc") { copyChatText(text) } }
            for reaction in ChatReactions.options { PanelAction(reaction.emoji) { react(reaction.emoji) } }
        }
    }
}

struct TranscriptBottom:PreferenceKey {
    static let defaultValue = CGFloat.zero
    static func reduce(value:inout CGFloat,nextValue:()->CGFloat) { value = nextValue() }
}

private enum MessageImageCache {
    static let shared: NSCache<NSString, NSImage> = {
        let cache = NSCache<NSString, NSImage>()
        cache.countLimit = 80
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()
}

/// Pictures in a message, shown on their own at their natural size (never stretched), without a bubble.
/// Right-click, or the VoiceOver actions, offer Save and Copy.
struct MessageImages:View {
    let files:[FileAttachment]
    let trailing:Bool
    var body:some View {
        VStack(alignment:trailing ? .trailing : .leading,spacing:6) { ForEach(files) { MessageImage(file:$0) } }
    }
}
private struct MessageImage:View {
    let file:FileAttachment
    @EnvironmentObject private var model:Model
    @State private var image:NSImage?
    @State private var failed = false
    var body:some View {
        Group {
            if let image {
                Image(nsImage:image).resizable().interpolation(.high).aspectRatio(contentMode:.fit)
                    .frame(maxWidth:min(480,image.size.width),maxHeight:min(420,image.size.height))
            } else if failed {
                AttachmentButton(file:file)
            } else {
                Rectangle().fill(Color.primary.opacity(0.06)).frame(width:180,height:110)
            }
        }
        .accessibilityElement(children:.ignore).accessibilityLabel(file.name).accessibilityAddTraits(.isImage)
        .secondaryActions(file.name) {
            PanelAction("Save image…",symbol:"square.and.arrow.down") { save() }.disabled(image == nil)
            PanelAction("Copy image",symbol:"doc.on.doc") { if let image { NSPasteboard.general.clearContents(); NSPasteboard.general.writeObjects([image]) } }.disabled(image == nil)
        }
        .task(id:file.id) {
            let key = file.id as NSString
            if let cached = MessageImageCache.shared.object(forKey: key) {
                image = cached
                failed = false
                return
            }
            do {
                let (bytes,response) = try await URLSession.shared.data(from:model.endpoint("attachments/" + file.id))
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { failed = true; return }
                let picture: NSImage? = await Task.detached(priority: .userInitiated) {
                    NSImage(data: bytes)
                }.value
                guard !Task.isCancelled else { return }
                guard let picture else { failed = true; return }
                let cost = max(bytes.count, Int(picture.size.width * picture.size.height * 4))
                MessageImageCache.shared.setObject(picture, forKey: key, cost: cost)
                image = picture
            } catch { if !Task.isCancelled { failed = true } }
        }
    }
    private func save() {
        let panel = NSSavePanel(); panel.nameFieldStringValue = URL(fileURLWithPath:file.name).lastPathComponent
        guard panel.runModal() == .OK, let destination = panel.url else { return }
        let url = model.endpoint("attachments/" + file.id)
        Task {
            do {
                let (bytes, response) = try await URLSession.shared.data(from: url)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw URLError(.badServerResponse) }
                try await Task.detached(priority: .userInitiated) { try bytes.write(to: destination, options: .atomic) }.value
            } catch { model.report(error) }
        }
    }
}
