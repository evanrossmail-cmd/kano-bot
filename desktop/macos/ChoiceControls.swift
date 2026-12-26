import SwiftUI

/// Lays its views out in rows, wrapping like text.
struct FlowLayout:Layout {
    var spacing:CGFloat = 4
    private func rows(_ subviews:Subviews,_ width:CGFloat) -> (points:[CGPoint],size:CGSize) {
        var points:[CGPoint] = [], x:CGFloat = 0, y:CGFloat = 0, row:CGFloat = 0, widest:CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(ProposedViewSize(width:width,height:nil))
            if x > 0, x + size.width > width { x = 0; y += row + spacing; row = 0 }
            points.append(CGPoint(x:x,y:y))
            x += size.width + spacing; row = max(row,size.height); widest = max(widest,x - spacing)
        }
        return (points,CGSize(width:widest,height:y + row))
    }
    func sizeThatFits(proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) -> CGSize { rows(subviews,proposal.width ?? .infinity).size }
    func placeSubviews(in bounds:CGRect,proposal:ProposedViewSize,subviews:Subviews,cache:inout ()) {
        for (view,point) in zip(subviews,rows(subviews,bounds.width).points) {
            view.place(at:CGPoint(x:bounds.minX + point.x,y:bounds.minY + point.y),proposal:ProposedViewSize(width:bounds.width,height:nil))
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
    @State private var query = ""
    private typealias Row = (offset:Int,element:(value:Value,title:String))
    private var rows:[Row] { Array(options.enumerated()) }
    private var shown:[Row] { query.isEmpty ? rows : rows.filter { $0.element.title.localizedCaseInsensitiveContains(query) } }
    /// Two options can share a value. Only the first of them is the one chosen.
    private var chosen:Int? { options.firstIndex { $0.value == selection } }
    private var long:Bool { options.count > 12 || options.reduce(0) { $0 + $1.title.count } > 240 }
    private func choice(_ row:Row,fill:Bool) -> some View {
        let option = row.element, on = row.offset == chosen
        return Button { if option.value != selection { selection = option.value } } label:{
            Text(option.title).font(.system(size:12,weight:on ? .semibold : .regular,design:.monospaced)).multilineTextAlignment(.leading)
                .padding(.horizontal,9).padding(.vertical,fill ? 0 : 6).frame(maxWidth:fill ? .infinity : nil,minHeight:fill ? 28 : nil,alignment:.leading)
                .foregroundStyle(on ? Color.canvas : Color.primary).background(on ? Color.primary : Color.floating)
                .overlay { if !fill { Rectangle().strokeBorder(Color.primary.opacity(0.28)).allowsHitTesting(false) } }
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(unavailable.contains(option.value)).opacity(unavailable.contains(option.value) ? 0.5 : 1)
            .accessibilityAddTraits(on ? .isSelected : [])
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
