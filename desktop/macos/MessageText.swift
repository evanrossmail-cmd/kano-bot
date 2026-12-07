import SwiftUI
import AppKit

// TextKit lays out both the visible reply and the glyph used for its avatar's gaze.
struct MessageText: NSViewRepresentable {
    let source:String
    let tracksEnd:Bool
    @Binding var endpoint:CGPoint?

    var linkColour:NSColor? = nil
    var fillWidth:Bool = false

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

        func sync(_ source:String) {
            guard cachedSource != source else { return }
            cachedSource = source
            textStorage?.setAttributedString(MessageText.formatted(source))
            invalidateIntrinsicContentSize()
            needsLayout = true
        }

        func measured(width:CGFloat,includeEndpoint:Bool = true,fillWidth:Bool = false) -> (size:CGSize, end:CGPoint?) {
            guard let container = textContainer, let manager = layoutManager else { return (.zero,nil) }
            let targetWidth = max(1,width)
            container.containerSize = CGSize(width:targetWidth,height:.greatestFiniteMagnitude)
            manager.ensureLayout(for:container)
            let used = manager.usedRect(for:container)
            let count = manager.numberOfGlyphs
            var wrapped = false
            if !fillWidth && count > 0 {
                let firstLine = manager.lineFragmentUsedRect(forGlyphAt:0,effectiveRange:nil)
                if used.height > firstLine.height + 1 {
                    let nsText = (textStorage?.string ?? "") as NSString
                    var index = 0
                    while index < count {
                        var range = NSRange()
                        manager.lineFragmentRect(forGlyphAt:index,effectiveRange:&range)
                        let next = NSMaxRange(range)
                        if next < count {
                            let charRange = manager.characterRange(forGlyphRange:range,actualGlyphRange:nil)
                            let endIdx = NSMaxRange(charRange) - 1
                            if charRange.length > 0 && endIdx < nsText.length {
                                let lastChar = nsText.character(at:endIdx)
                                if lastChar != 0x0A && lastChar != 0x0D {
                                    wrapped = true
                                    break
                                }
                            }
                        }
                        if next <= index { break }
                        index = next
                    }
                }
            }
            let measuredWidth:CGFloat = (fillWidth || wrapped) ? targetWidth : min(targetWidth, max(24, ceil(used.width)))
            let last = includeEndpoint && count > 0 ? manager.boundingRect(forGlyphRange:NSRange(location:count-1,length:1),in:container) : .zero
            return (CGSize(width:measuredWidth,height:max(18,ceil(used.height))),includeEndpoint && count > 0 ? CGPoint(x:last.maxX,y:last.midY) : nil)
        }
        func updateTracking() {
            guard pending == nil, tracking else { return }
            let work = DispatchWorkItem { [weak self] in
                guard let self else { return }; pending = nil
                guard tracking, bounds.width > 0 else { return }
                let end = measured(width:bounds.width,includeEndpoint:true).end
                if lastReported != end { lastReported = end; report?(end) }
            }
            pending = work
            DispatchQueue.main.asyncAfter(deadline:.now()+0.08,execute:work)
        }
        override func layout() {
            if let container = textContainer, bounds.width > 0 {
                let target = CGSize(width:bounds.width,height:.greatestFiniteMagnitude)
                if abs(container.containerSize.width - target.width) > 0.5 {
                    container.containerSize = target
                }
            }
            super.layout()
            updateTracking()
        }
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
        view.sync(source)
        view.tracking = tracksEnd
        view.report = { endpoint = $0 }
        view.updateTracking()
    }
    func sizeThatFits(_ proposal:ProposedViewSize,nsView:MessageView,context:Context) -> CGSize? {
        nsView.sync(source)
        let width:CGFloat
        if let proposed = proposal.width, proposed.isFinite {
            if proposed <= 0 { return CGSize(width:24,height:18) }
            width = proposed
        } else {
            width = 650
        }
        return nsView.measured(width:width,includeEndpoint:false,fillWidth:fillWidth).size
    }
    static func dismantleNSView(_ view:MessageView,coordinator:()) { view.pending?.cancel(); view.report = nil }
}
