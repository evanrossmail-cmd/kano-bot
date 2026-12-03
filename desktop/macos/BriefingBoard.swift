import SwiftUI

struct BriefingBoard: View {
    let title:String
    let sections:[(String,String)]
    var facts:[Int:[(String,String)]] = [:]
    func next(_ heading:String)->Bool { let h = heading.lowercased(); return h.contains("next step") || h.hasPrefix("recommend") }
    func tile(_ i:Int)->some View {
        let item = sections[i], featured = next(item.0)
        return VStack(alignment:.leading,spacing:10) {
            Text(item.0).font(.title3.weight(.semibold)).fixedSize(horizontal:false,vertical:true)
            Divider()
            Text(item.1).font(.body).lineSpacing(3).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            if let metrics = facts[i], !metrics.isEmpty {
                Divider()
                LazyVGrid(columns:[GridItem(.adaptive(minimum:74),alignment:.leading)],alignment:.leading,spacing:8) {
                    ForEach(metrics.indices,id:\.self) { j in VStack(alignment:.leading) { Text(metrics[j].0).font(.caption).foregroundStyle(.secondary); Text(metrics[j].1).font(.headline) } }
                }
            }
        }.padding(16).frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
        .background(featured ? Color.floating : Color.detailRaised,in:RoundedRectangle(cornerRadius:0))
        .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.09)) }
    }
    var body:some View {
        let regular = sections.indices.filter { !next(sections[$0].0) }
        VStack(alignment:.leading,spacing:12) {
            Label("Agent briefing",systemImage:"rectangle.grid.2x2").font(.caption.weight(.medium)).foregroundStyle(.secondary)
            Text(title).font(.title2.weight(.semibold)).fixedSize(horizontal:false,vertical:true)
            LazyVGrid(columns:[GridItem(.adaptive(minimum:185),spacing:9,alignment:.topLeading)],alignment:.leading,spacing:9) { ForEach(regular,id:\.self) { tile($0) } }
            ForEach(sections.indices.filter{next(sections[$0].0)},id:\.self) { tile($0) }
        }.padding(14).frame(maxWidth:.infinity,alignment:.leading).background(Color.detailPanel,in:RoundedRectangle(cornerRadius:0)).textSelection(.enabled)
    }
}
