import SwiftUI
import AppKit

// TextKit lays out both the visible reply and the glyph used for its avatar's gaze.
struct MessageText: NSViewRepresentable {
    let source:String
    let tracksEnd:Bool
    @Binding var endpoint:CGPoint?

    var linkColour:NSColor? = nil

    final class MessageView:NSTextView {
        override func scrollWheel(with event:NSEvent) {
            if let transcript = enclosingScrollView { transcript.scrollWheel(with:event) }
            else { super.scrollWheel(with:event) }
        }
        var cachedSource:String?
        var tracking = false
        var report:((CGPoint?) -> Void)?
        var lastReported:CGPoint?
        var pending:DispatchWorkItem?

        func measured(width:CGFloat,includeEndpoint:Bool = true) -> (size:CGSize, end:CGPoint?) {
            guard let container = textContainer, let manager = layoutManager else { return (.zero,nil) }
            container.containerSize = CGSize(width:max(1,width),height:.greatestFiniteMagnitude)
            manager.ensureLayout(for:container)
            let used = manager.usedRect(for:container)
            let count = manager.numberOfGlyphs
            let last = includeEndpoint && count > 0 ? manager.boundingRect(forGlyphRange:NSRange(location:count-1,length:1),in:container) : .zero
            return (CGSize(width:ceil(used.width),height:max(18,ceil(used.height))),includeEndpoint && count > 0 ? CGPoint(x:last.maxX,y:last.midY) : nil)
        }
        func updateTracking() {
            guard pending == nil, tracking else { return }
            let work = DispatchWorkItem { [weak self] in
                guard let self else { return }; pending = nil
                guard tracking, bounds.width > 0 else { return }
                let end = measured(width:bounds.width).end
                if lastReported != end { lastReported = end; report?(end) }
            }
            pending = work
            DispatchQueue.main.asyncAfter(deadline:.now()+0.08,execute:work)
        }
        override func layout() { super.layout(); updateTracking() }
    }

    static func formatted(_ source:String) -> NSAttributedString {
        guard let parsed = try? AttributedString(markdown:source) else { return NSAttributedString(string:source,attributes:[.font:NSFont.monospacedSystemFont(ofSize:14,weight:.regular)]) }
        let result = NSMutableAttributedString()
        var previous:Int?
        for run in parsed.runs {
            let components = run.presentationIntent?.components ?? []
            let block = components.first?.identity
            var prefix = "", size:CGFloat = 14
            let inline = run.inlinePresentationIntent ?? []
            var bold = inline.contains(.stronglyEmphasized), code = inline.contains(.code)
            var isCodeBlock = false, isQuote = false, isRule = false
            var listDepth = 0
            var cell:Int?
            for level in components {
                switch level.kind {
                case .header(let rank): size = CGFloat(max(14, 21 - rank)); bold = true
                case .codeBlock: code = true; isCodeBlock = true
                case .tableCell(let index): cell = index
                case .tableHeaderRow: bold = true
                case .listItem(let ordinal):
                    listDepth += 1
                    if prefix.isEmpty {
                        let listKind = components.first { $0.kind == .orderedList || $0.kind == .unorderedList }?.kind
                        prefix = listKind == .orderedList ? String(ordinal) + ". " : "• "
                    }
                case .blockQuote:
                    isQuote = true
                    if prefix.isEmpty { prefix = "│ " }
                case .thematicBreak:
                    isRule = true
                default: break
                }
            }
            if listDepth > 1 {
                prefix = String(repeating: "  ", count: listDepth - 1) + prefix
            }
            let weight:NSFont.Weight = bold ? .bold : .regular
            var font = NSFont.monospacedSystemFont(ofSize:code ? max(12, size - 1) : size, weight:weight)
            if inline.contains(.emphasized) { font = NSFontManager.shared.convert(font,toHaveTrait:.italicFontMask) }
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 3
            paragraph.paragraphSpacing = prefix.isEmpty ? 7 : 4
            if !prefix.isEmpty {
                let indent = (prefix as NSString).size(withAttributes: [.font: font]).width
                paragraph.headIndent = indent
            } else if isCodeBlock {
                paragraph.firstLineHeadIndent = 8
                paragraph.headIndent = 8
            }
            let fg: NSColor = (isQuote || inline.contains(.strikethrough)) ? .secondaryLabelColor : .labelColor
            var attrs:[NSAttributedString.Key:Any] = [.font:font,.foregroundColor:fg,.paragraphStyle:paragraph]
            if code { attrs[.backgroundColor] = NSColor.labelColor.withAlphaComponent(isCodeBlock ? 0.06 : 0.10) }
            if inline.contains(.strikethrough) { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if let link = run.link, ["https","http","mailto"].contains(link.scheme?.lowercased()) { attrs[.link] = link }
            var text = isRule ? "────────────────" : String(parsed[run.range].characters)
            if block != previous {
                if result.length > 0 { text = (cell.map { $0 > 0 ? "    " : "\n" } ?? "\n") + prefix + text }
                else { text = prefix + text }
                previous = block
            }
            result.append(NSAttributedString(string:text,attributes:attrs))
        }
        return result
    }
    func makeNSView(context:Context) -> MessageView {
        let manager = NSLayoutManager(), storage = NSTextStorage(), container = NSTextContainer()
        storage.addLayoutManager(manager); manager.addTextContainer(container)
        container.lineFragmentPadding = 0; container.widthTracksTextView = false
        let view = MessageView(frame:.zero,textContainer:container)
        view.isEditable = false; view.isSelectable = true; view.drawsBackground = false; view.textContainerInset = .zero
        view.isHorizontallyResizable = false; view.isVerticallyResizable = false
        return view
    }
    func updateNSView(_ view:MessageView,context:Context) {
        if let linkColour, view.linkTextAttributes?[.foregroundColor] as? NSColor != linkColour {
            var attributes = view.linkTextAttributes ?? [:]
            attributes[.foregroundColor] = linkColour
            attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue
            view.linkTextAttributes = attributes
        }
        if view.cachedSource != source { view.cachedSource = source; view.textStorage?.setAttributedString(Self.formatted(source)); view.needsLayout = true }
        view.tracking = tracksEnd
        view.report = { endpoint = $0 }
        view.updateTracking()
    }
    func sizeThatFits(_ proposal:ProposedViewSize,nsView:MessageView,context:Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
        return nsView.measured(width:width,includeEndpoint:false).size
    }
    static func dismantleNSView(_ view:MessageView,coordinator:()) { view.pending?.cancel(); view.report = nil }
}
