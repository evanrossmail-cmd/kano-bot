import SwiftUI

/// Lays its views out in rows, wrapping like text. Views in the same row share a centre line.
struct FlowLayout:Layout {
    var spacing:CGFloat = 4
    /// Between rows. Checkboxes on an iPhone are tall enough to tap without the same gap again.
    var lineSpacing:CGFloat?
    private func rows(_ subviews:Subviews,_ width:CGFloat) -> (points:[CGPoint],size:CGSize) {
        var points:[CGPoint] = [], sizes:[CGSize] = [], x:CGFloat = 0, y:CGFloat = 0, row:CGFloat = 0, widest:CGFloat = 0, first = 0
        func centre() { for i in first..<points.count { points[i].y += (row - sizes[i].height) / 2 } }
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width:width,height:nil))
            // Half a point covers rounding: a row measured to fit exactly must not wrap when it is placed.
            if x > 0, x + size.width > width + 0.5 { centre(); first = points.count; x = 0; y += row + (lineSpacing ?? spacing); row = 0 }
            points.append(CGPoint(x:x,y:y)); sizes.append(size)
            x += size.width + spacing; row = max(row,size.height); widest = max(widest,x - spacing)
        }
        centre()
        return (points,CGSize(width:widest,height:y + row))
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize { rows(subviews,proposal.width ?? .infinity).size }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        for (view,point) in zip(subviews,rows(subviews,bounds.width).points) {
            view.place(at:CGPoint(x:bounds.minX + point.x,y:bounds.minY + point.y),proposal:ProposedViewSize(width:bounds.width,height:nil))
        }
    }
}

/// Text beside its buttons while both fit, otherwise the buttons move underneath. In an HStack the two squeeze each
/// other instead, and on an iPhone that breaks words in the middle.
struct ActionRow<Content:View,Actions:View>:View {
    /// The narrowest the text may get beside the buttons. Shorter text needs only its own width.
    var minimum:CGFloat = 230
    var centered = true
    @ViewBuilder let content:Content
    @ViewBuilder let actions:Actions
    var body:some View {
        ActionRowLayout(minimum:minimum,centered:centered) {
            VStack(alignment:.leading,spacing:4) { content }
            FlowLayout(spacing:8) { actions }
        }
    }
}
private struct ActionRowLayout:Layout {
    let minimum:CGFloat, centered:Bool
    private let gap:CGFloat = 12, below:CGFloat = 10
    private func measure(_ subviews:Subviews,_ proposed:CGFloat?) -> (text:CGSize,actions:CGSize,beside:Bool,size:CGSize) {
        guard subviews.count == 2 else { return (.zero,.zero,true,.zero) }
        let wantsText = subviews[0].sizeThatFits(.unspecified), wantsActions = subviews[1].sizeThatFits(.unspecified)
        let ideal = wantsText.width + (wantsActions.width > 0 ? gap + wantsActions.width : 0)
        let width = proposed.map { $0.isFinite ? $0 : ideal } ?? ideal
        if wantsActions.width == 0 {
            let text = subviews[0].sizeThatFits(ProposedViewSize(width:width,height:nil))
            return (text,.zero,true,CGSize(width:max(width,text.width),height:text.height))
        }
        let room = width - wantsActions.width - gap
        if room >= min(wantsText.width.rounded(.up),minimum) {
            let text = subviews[0].sizeThatFits(ProposedViewSize(width:room,height:nil))
            return (text,wantsActions,true,CGSize(width:width,height:max(text.height,wantsActions.height)))
        }
        let across = ProposedViewSize(width:width,height:nil)
        let text = subviews[0].sizeThatFits(across), actions = subviews[1].sizeThatFits(across)
        return (text,actions,false,CGSize(width:width,height:text.height + below + actions.height))
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize { measure(subviews,proposal.width).size }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        guard subviews.count == 2 else { return }
        let m = measure(subviews,bounds.width)
        func top(_ height:CGFloat) -> CGFloat { bounds.minY + (m.beside && centered ? (bounds.height - height) / 2 : 0) }
        // No height is proposed: a stack given an exact height shares it out equally and cuts off its longest text.
        subviews[0].place(at:CGPoint(x:bounds.minX,y:top(m.text.height)),proposal:ProposedViewSize(width:m.beside && m.actions.width > 0 ? bounds.width - m.actions.width - gap : bounds.width,height:nil))
        subviews[1].place(at:m.beside ? CGPoint(x:bounds.maxX - m.actions.width,y:top(m.actions.height)) : CGPoint(x:bounds.minX,y:bounds.minY + m.text.height + below),
                          proposal:ProposedViewSize(width:m.beside ? m.actions.width : bounds.width,height:nil))
    }
}

/// Fields side by side while each has room for its text, otherwise in more rows. Each row fills the width.
struct FieldColumns:Layout {
    var minimum:CGFloat = 210
    var spacing:CGFloat = 10
    private func rows(_ subviews:Subviews,_ width:CGFloat) -> [Range<Int>] {
        let across = min(max(1,Int((width + spacing) / (minimum + spacing))),max(1,subviews.count))
        return stride(from:0,to:subviews.count,by:across).map { $0..<min($0 + across,subviews.count) }
    }
    private func column(_ row:Range<Int>,_ width:CGFloat) -> ProposedViewSize {
        ProposedViewSize(width:max(0,(width - spacing * CGFloat(row.count - 1)) / CGFloat(row.count)),height:nil)
    }
    private func resolved(_ width:CGFloat?,_ subviews:Subviews) -> CGFloat {
        if let width, width.isFinite { return width }
        return (minimum + spacing) * CGFloat(max(1,subviews.count)) - spacing
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize {
        let width = resolved(proposal.width,subviews), rows = rows(subviews,width)
        let heights = rows.map { row in row.map { subviews[$0].sizeThatFits(column(row,width)).height }.max() ?? 0 }
        return CGSize(width:width,height:heights.reduce(0,+) + spacing * CGFloat(max(0,rows.count - 1)))
    }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        var y = bounds.minY
        for row in rows(subviews,bounds.width) {
            let cell = column(row,bounds.width), height = row.map { subviews[$0].sizeThatFits(cell).height }.max() ?? 0
            for (offset,index) in row.enumerated() {
                subviews[index].place(at:CGPoint(x:bounds.minX + CGFloat(offset) * ((cell.width ?? 0) + spacing),y:y),proposal:cell)
            }
            y += height + spacing
        }
    }
}

/// Keeps a button's label on one line. A crowded row may not squeeze it: only a label too long for a phone wraps.
struct ButtonLabelLayout:Layout {
    private let longest:CGFloat = 240
    private func proposal(_ proposal:ProposedViewSize,_ subviews:Subviews) -> ProposedViewSize {
        guard let width = proposal.width, let label = subviews.first else { return ProposedViewSize(width:nil,height:proposal.height) }
        return ProposedViewSize(width:max(width,min(label.sizeThatFits(.unspecified).width.rounded(.up),longest)),height:proposal.height)
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize {
        subviews.first?.sizeThatFits(self.proposal(proposal,subviews)) ?? .zero
    }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        subviews.first?.place(at:bounds.origin,proposal:ProposedViewSize(width:bounds.width,height:proposal.height))
    }
}

/// Keep the searchable title and the accessible name independent of the artwork.
enum ChoiceIcon: View {
    case symbol(String), provider(String), webhook(String)

    var body: some View {
        switch self {
        case .symbol(let name):
            Image(systemName: name).font(.system(size: 12)).frame(width: 15).accessibilityHidden(true)
        case .provider(let id): ServiceMark(id: id, kind: .provider, size: 15)
        case .webhook(let id): ServiceMark(id: id, kind: .webhook, size: 15)
        }
    }
}

/// Every choice is visible: there are no dropdown menus. A few options wrap side by side; a longer list scrolls in
/// place and can be searched. Use this instead of Picker.
struct SquareChoices<Value:Hashable>:View {
    let label:String
    @Binding var selection:Value
    let options:[(value:Value,title:String)]
    var unavailable:Set<Value> = []
    var icon: ((Value) -> ChoiceIcon)?
    @State private var query = ""
    private typealias Row = (offset:Int,element:(value:Value,title:String))
    private var rows:[Row] { Array(options.enumerated()) }
    private var shown:[Row] { query.isEmpty ? rows : rows.filter { $0.element.title.localizedCaseInsensitiveContains(query) } }
    /// Two options can share a value. Only the first of them is the one chosen.
    private var chosen:Int? { options.firstIndex { $0.value == selection } }
    private var long:Bool { options.count > 12 || options.reduce(0) { $0 + $1.title.count } > 240 }
    private func minimumHeight(fill: Bool) -> CGFloat? {
        #if os(iOS)
        if icon != nil { return 44 }
        #endif
        return fill ? 28 : nil
    }
    private func choice(_ row:Row,fill:Bool) -> some View {
        let option = row.element, on = row.offset == chosen
        return Button { if option.value != selection { selection = option.value } } label:{
            HStack(spacing: 7) {
                icon?(option.value)
                Text(option.title).font(.system(size:12,weight:on ? .semibold : .regular,design:.monospaced)).multilineTextAlignment(.leading)
            }
                .padding(.horizontal,9).padding(.vertical,fill ? 0 : 6).frame(maxWidth:fill ? .infinity : nil,minHeight:minimumHeight(fill:fill),alignment:.leading)
                .foregroundStyle(on ? Color.canvas : Color.primary).background(on ? Color.primary : Color.floating)
                .overlay { if !fill { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) } }
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(unavailable.contains(option.value)).opacity(unavailable.contains(option.value) ? 0.5 : 1)
            .accessibilityLabel(option.title).accessibilityAddTraits(on ? .isSelected : [])
    }
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            if !label.isEmpty { Text(label).font(.system(size:13,weight:.medium)).accessibilityHidden(true) }
            if options.isEmpty { Text("Nothing to choose from yet").foregroundStyle(.secondary) }
            else if !long { FlowLayout { ForEach(rows,id:\.offset) { choice($0,fill:false) } } }
            else {
                VStack(spacing:0) {
                    if options.count > 12 {
                        TextField("Search \(options.count) options",text:$query).textFieldStyle(.plain).padding(8).accessibilityLabel("Search " + label)
                        Divider()
                    }
                    ScrollViewReader { reader in
                        ScrollView { LazyVStack(spacing:0) { ForEach(shown,id:\.offset) { choice($0,fill:true) } } }
                            .frame(height:168).onAppear { if let chosen { reader.scrollTo(chosen,anchor:chosen < 3 ? .top : .center) } }
                    }
                }.background(Color.floating).border(Color.primary.opacity(0.28))
            }
        }.frame(maxWidth:.infinity,alignment:.leading).accessibilityElement(children:.contain).accessibilityLabel(label)
    }
}

/// A text field whose name stays visible once it has been filled in, which the grouped form used to do.
struct LabelledField:View {
    let label:String
    @Binding var text:String
    var axis:Axis = .horizontal
    /// Shown while the field is empty: what is used if nothing is typed.
    var prompt = ""
    var body:some View {
        VStack(alignment:.leading,spacing:6) {
            Text(label).font(.system(size:13,weight:.medium)).accessibilityHidden(true)
            TextField("",text:$text,prompt:Text(prompt).foregroundStyle(Color.primary.opacity(0.45)),axis:axis).accessibilityLabel(label)
        }.frame(maxWidth:.infinity,alignment:.leading)
    }
}

/// One option in a `SquareDropdown`.
struct DropdownOption<Value: Hashable> {
    let value: Value
    let title: String
    var badge: String? = nil
    var badgeGreen: Bool = false
    var disabled: Bool = false
}

/// Compact square dropdown with built-in search and optional refresh action, matching Kanto's square terminal UI on Mac and iPhone.
struct SquareDropdown<Value: Hashable>: View {
    let label: String
    @Binding var selection: Value
    let options: [DropdownOption<Value>]
    var placeholder: String = "Choose…"
    var icon: ((Value) -> ChoiceIcon)? = nil
    var refreshing: Bool = false
    var onRefresh: (() -> Void)? = nil
    var footerTitle: String? = nil
    var onFooterAction: (() -> Void)? = nil

    @State private var expanded = false
    @State private var query = ""

    init(
        label: String,
        selection: Binding<Value>,
        options: [DropdownOption<Value>],
        placeholder: String = "Choose…",
        icon: ((Value) -> ChoiceIcon)? = nil,
        refreshing: Bool = false,
        onRefresh: (() -> Void)? = nil,
        footerTitle: String? = nil,
        onFooterAction: (() -> Void)? = nil
    ) {
        self.label = label
        self._selection = selection
        self.options = options
        self.placeholder = placeholder
        self.icon = icon
        self.refreshing = refreshing
        self.onRefresh = onRefresh
        self.footerTitle = footerTitle
        self.onFooterAction = onFooterAction
    }

    init(
        label: String,
        selection: Binding<Value>,
        options: [(value: Value, title: String)],
        unavailable: Set<Value> = [],
        placeholder: String = "Choose…",
        icon: ((Value) -> ChoiceIcon)? = nil,
        refreshing: Bool = false,
        onRefresh: (() -> Void)? = nil,
        footerTitle: String? = nil,
        onFooterAction: (() -> Void)? = nil
    ) {
        self.init(
            label: label,
            selection: selection,
            options: options.map { DropdownOption(value: $0.value, title: $0.title, disabled: unavailable.contains($0.value)) },
            placeholder: placeholder,
            icon: icon,
            refreshing: refreshing,
            onRefresh: onRefresh,
            footerTitle: footerTitle,
            onFooterAction: onFooterAction
        )
    }

    private var chosenIndex: Int? { options.firstIndex { $0.value == selection } }
    private var selectedOption: DropdownOption<Value>? { chosenIndex.map { options[$0] } }
    private var indexed: [(offset: Int, option: DropdownOption<Value>)] { options.enumerated().map { (offset: $0.offset, option: $0.element) } }
    private var filtered: [(offset: Int, option: DropdownOption<Value>)] {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if q.isEmpty { return indexed }
        return indexed.filter {
            $0.option.title.localizedCaseInsensitiveContains(q)
                || ($0.option.badge?.localizedCaseInsensitiveContains(q) ?? false)
        }
    }

    private var rowHeight: CGFloat {
        #if os(iOS)
        40
        #else
        30
        #endif
    }

    private var triggerHeight: CGFloat {
        #if os(iOS)
        42
        #else
        34
        #endif
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !label.isEmpty {
                Text(label).font(.system(size: 13, weight: .medium)).accessibilityHidden(true)
            }
            HStack(spacing: 6) {
                Button {
                    expanded.toggle()
                    if !expanded { query = "" }
                } label: {
                    HStack(spacing: 7) {
                        if let sel = selectedOption {
                            icon?(sel.value)
                            Text(sel.title)
                                .font(.system(size: 12.5, design: .monospaced))
                                .lineLimit(1)
                                .foregroundStyle(Color.primary)
                            if let badge = sel.badge, !badge.isEmpty {
                                Text(badge)
                                    .font(.caption2.monospaced())
                                    .padding(.horizontal, 5).padding(.vertical, 1)
                                    .background(sel.badgeGreen ? Color.green.opacity(0.16) : Color.primary.opacity(0.08))
                                    .foregroundStyle(sel.badgeGreen ? Color.green : Color.secondary)
                            }
                        } else {
                            Text(placeholder)
                                .font(.system(size: 12.5, design: .monospaced))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 8)
                        Image(systemName: expanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                    .padding(.horizontal, 10)
                    .frame(maxWidth: .infinity, minHeight: triggerHeight, alignment: .leading)
                    .background(Color.floating)
                    .overlay { Rectangle().strokeBorder(Color.primary.opacity(expanded ? 0.52 : 0.28)).allowsHitTesting(false) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(label.isEmpty ? (selectedOption?.title ?? placeholder) : "\(label): \(selectedOption?.title ?? placeholder)")

                if let onRefresh {
                    Button {
                        onRefresh()
                    } label: {
                        Group {
                            if refreshing {
                                ProgressView().controlSize(.small)
                            } else {
                                Image(systemName: "arrow.clockwise").font(.system(size: 12))
                            }
                        }
                        .frame(width: triggerHeight, height: triggerHeight)
                        .background(Color.floating)
                        .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(refreshing)
                    .help("Refresh available models")
                    .accessibilityLabel("Refresh \(label.isEmpty ? "options" : label)")
                }
            }

            if expanded {
                VStack(spacing: 0) {
                    if options.count > 6 {
                        HStack(spacing: 6) {
                            Image(systemName: "magnifyingglass").font(.system(size: 11)).foregroundStyle(.secondary)
                            TextField("Search \(options.count) options…", text: $query)
                                .verbatimInput()
                                .textFieldStyle(.plain)
                                .font(.system(size: 12.5, design: .monospaced))
                                .accessibilityLabel("Search \(label)")
                            if !query.isEmpty {
                                Button { query = "" } label: {
                                    Image(systemName: "xmark").font(.system(size: 10)).foregroundStyle(.secondary)
                                        .frame(width: 20, height: 20).contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Clear search")
                            }
                        }
                        .padding(.horizontal, 9).padding(.vertical, 7)
                        Divider()
                    }

                    if filtered.isEmpty {
                        Text(options.isEmpty ? "Nothing to choose from yet" : "No matches for \"\(query)\"")
                            .font(.caption.monospaced())
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 10).padding(.vertical, 9)
                    } else {
                        let listHeight = min(220, CGFloat(filtered.count) * rowHeight)
                        ScrollViewReader { reader in
                            ScrollView {
                                LazyVStack(spacing: 0) {
                                    ForEach(filtered, id: \.offset) { item in
                                        let opt = item.option
                                        let on = item.offset == chosenIndex
                                        Button {
                                            guard !opt.disabled else { return }
                                            selection = opt.value
                                            expanded = false
                                            query = ""
                                        } label: {
                                            HStack(spacing: 7) {
                                                icon?(opt.value)
                                                Text(opt.title)
                                                    .font(.system(size: 12, weight: on ? .semibold : .regular, design: .monospaced))
                                                    .lineLimit(1)
                                                    .multilineTextAlignment(.leading)
                                                Spacer(minLength: 8)
                                                if let badge = opt.badge, !badge.isEmpty {
                                                    Text(badge)
                                                        .font(.caption2.monospaced())
                                                        .padding(.horizontal, 5).padding(.vertical, 1)
                                                        .background(on ? Color.canvas.opacity(0.18) : (opt.badgeGreen ? Color.green.opacity(0.16) : Color.primary.opacity(0.08)))
                                                        .foregroundStyle(on ? Color.canvas : (opt.badgeGreen ? Color.green : Color.secondary))
                                                }
                                                if on {
                                                    Image(systemName: "checkmark")
                                                        .font(.system(size: 10.5, weight: .bold))
                                                        .accessibilityHidden(true)
                                                }
                                            }
                                            .padding(.horizontal, 10)
                                            .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
                                            .foregroundStyle(on ? Color.canvas : Color.primary)
                                            .background(on ? Color.primary : Color.clear)
                                            .contentShape(Rectangle())
                                        }
                                        .buttonStyle(.plain)
                                        .disabled(opt.disabled)
                                        .opacity(opt.disabled ? 0.45 : 1)
                                        .id(item.offset)
                                        .accessibilityLabel(opt.title)
                                        .accessibilityAddTraits(on ? .isSelected : [])
                                    }
                                }
                            }
                            .frame(height: listHeight)
                            .onAppear {
                                if let chosenIndex { reader.scrollTo(chosenIndex, anchor: chosenIndex < 3 ? .top : .center) }
                            }
                        }
                    }

                    if let footerTitle, let onFooterAction {
                        Divider()
                        Button {
                            expanded = false
                            query = ""
                            onFooterAction()
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "pencil").font(.system(size: 11))
                                Text(footerTitle).font(.system(size: 12, design: .monospaced))
                                Spacer()
                            }
                            .padding(.horizontal, 10)
                            .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
                            .foregroundStyle(.secondary)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .background(Color.floating)
                .overlay { Rectangle().strokeBorder(Color.primary.opacity(0.35)).allowsHitTesting(false) }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(label)
    }
}

/// Model dropdown backed by live discovered models, with a Refresh button for new releases and an optional custom-ID mode.
struct ModelDropdown: View {
    let label: String
    @Binding var selection: String
    let models: [String]
    var totalCount: Int = 0
    var placeholder: String = "Choose a model…"
    var emptyHint: String = "No models listed yet. Link this provider or press Refresh."
    var refreshing: Bool = false
    var onRefresh: (() -> Void)? = nil

    @State private var customEntry = false

    private var dropdownOptions: [DropdownOption<String>] {
        var list = models.map { DropdownOption(value: $0, title: $0) }
        let trimmed = selection.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && !models.contains(trimmed) {
            list.insert(DropdownOption(value: trimmed, title: trimmed, badge: "Custom"), at: 0)
        }
        return list
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if !models.isEmpty && !customEntry {
                SquareDropdown(
                    label: label,
                    selection: $selection,
                    options: dropdownOptions,
                    placeholder: placeholder,
                    refreshing: refreshing,
                    onRefresh: onRefresh,
                    footerTitle: "Enter a custom model ID…",
                    onFooterAction: { customEntry = true }
                )
                let shownCount = totalCount > models.count ? "\(models.count) of \(totalCount)" : "\(models.count)"
                Text("\(shownCount) model\(models.count == 1 ? "" : "s") available · Refresh checks for new releases.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            } else {
                if !label.isEmpty {
                    Text(label).font(.system(size: 13, weight: .medium)).accessibilityHidden(true)
                }
                HStack(spacing: 6) {
                    TextField("", text: $selection, prompt: Text("Exact model ID").foregroundStyle(Color.primary.opacity(0.45)))
                        .verbatimInput()
                        .accessibilityLabel(label.isEmpty ? "Model ID" : label)
                    if let onRefresh {
                        Button(refreshing ? "Refreshing…" : "Refresh") { onRefresh() }
                            .buttonStyle(RoomControlStyle())
                            .disabled(refreshing)
                    }
                    if !models.isEmpty {
                        Button("Choose from list") { customEntry = false }
                            .buttonStyle(RoomControlStyle())
                    }
                }
                Text(models.isEmpty ? emptyHint : "Type any model ID, or switch back to the live list.")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: models.isEmpty) { wasEmpty, isEmpty in
            if wasEmpty && !isEmpty { customEntry = false }
        }
    }
}
