import SwiftUI

struct SettingsHeading: View {
    let title: String
    let symbol: String
    init(_ title: String, symbol: String) { self.title = title; self.symbol = symbol }

    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: symbol).font(.system(size: 13)).frame(width: 16).accessibilityHidden(true)
            Text("# " + title).font(.systemLabel).accessibilityLabel(title)
        }.foregroundStyle(.secondary)
    }
}

/// Shared empty state for native Mac and iPhone sections: quiet symbol, clear heading, optional detail and next action.
struct EmptyStateCard: View {
    let symbol: String
    let title: String
    var detail: String = ""
    var actionTitle: String? = nil
    var action: (() -> Void)? = nil
    var compact = false
    var framed = true

    var body: some View {
        let content = VStack(spacing: compact ? 6 : 10) {
            Image(systemName: symbol)
                .font(.system(size: compact ? 18 : 24))
                .foregroundStyle(.secondary)
                .accessibilityHidden(true)
            Text(title)
                .font(compact ? .system(size: 13, weight: .semibold) : .headline)
                .multilineTextAlignment(.center)
            if !detail.isEmpty {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 440)
            }
            if let actionTitle, let action {
                Button(actionTitle, action: action)
                    .buttonStyle(RoomControlStyle(primary: true))
                    .padding(.top, 2)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(compact ? 14 : 24)

        if framed {
            content.detailSurface()
        } else {
            content
        }
    }
}

struct DetailNavButton:View {
    let title:String, symbol:String, selected:Bool, choose:()->Void
    @State private var over = false
    var body:some View {
        Button(action:choose) {
            HStack(spacing: 8) {
                Image(systemName: symbol).font(.system(size: 13)).frame(width: 16).accessibilityHidden(true)
                Text(title).font(.system(size:13,weight:selected ? .medium : .regular))
            }
            .foregroundStyle(selected ? Color.canvas : Color.secondary).padding(.horizontal,10)
            .frame(maxWidth:.infinity,minHeight:32,alignment:.leading).contentShape(Rectangle()) }
        .buttonStyle(.plain).background(selected ? Color.primary : over ? Color.primary.opacity(0.05) : .clear,in:RoundedRectangle(cornerRadius:0))
        .interfaceMotion(over).interfaceMotion(selected).onHover{over = $0}.accessibilityAddTraits(selected ? .isSelected : [])
    }
}
struct DetailRow: View {
    let title:String, subtitle:String, icon:String?
    var provider: String?
    var link = true
    var compact = false
    var body:some View {
        HStack(spacing:10) {
            if let provider { ServiceMark(id: provider, kind: .provider, size: 18) }
            else if let icon { Image(systemName:icon).foregroundStyle(.secondary).frame(width:18) }
            VStack(alignment:.leading,spacing:3) { Text(title).font(.system(size:14,weight:.medium)).lineLimit(compact ? 1 : 2)
                if !subtitle.isEmpty { Text(subtitle).font(.system(size:13)).foregroundStyle(.secondary).lineLimit(compact ? 1 : 3) } }
            Spacer(minLength:4); if link { Image(systemName:"chevron.right").font(.system(size:10,weight:.semibold)).foregroundStyle(.secondary) }
        }.padding(.horizontal,8).frame(minHeight:46).contentShape(Rectangle())
    }
}
struct InspectorSection<Content:View>:View {
    let name:String
    var actionTitle:String? = nil
    var action:()->Void = {}
    @ViewBuilder let content:()->Content
    var body:some View { VStack(alignment:.leading,spacing:7) {
        HStack { Text("# " + name).accessibilityLabel(name).font(.systemLabel).foregroundStyle(.secondary); Spacer()
            if let actionTitle { Button(actionTitle,action:action).buttonStyle(.plain).font(.system(size:13)).foregroundStyle(.secondary).contentShape(Rectangle()) }
        }.padding(.horizontal,9)
        VStack(alignment:.leading,spacing:1,content:content).padding(4).detailSurface()
    } }
}
extension Font {
    static var systemLabel: Font { Font.system(size:12,weight:.medium,design:.monospaced) }
    /// A row of tabs shares the width of the screen, so its names can only grow a little with the iPhone's text size.
    static func tabLabel(size:CGFloat,weight:Font.Weight) -> Font {
        #if os(iOS)
        .system(size:size,weight:weight,growingAtMost:1.15)
        #else
        .system(size:size,weight:weight)
        #endif
    }
}
extension View {
    func detailSurface() -> some View { frame(maxWidth:.infinity,alignment:.leading).background(Color.detailRaised,in:RoundedRectangle(cornerRadius:0))
        .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.08)).allowsHitTesting(false) }
         }
    func settingsTypography() -> some View { font(.system(size:14)).textFieldStyle(DetailField()).buttonStyle(RoomControlStyle()) }
    func inspectorTab(_ active:Bool, accent: Color? = nil) -> some View {
        let mark = accent ?? Color.primary
        return font(.system(size:13,weight:active ? .semibold : .regular)).padding(.horizontal,10).frame(height:32)
            .foregroundStyle(active ? (accent != nil ? Color.primary : Color.canvas) : Color.primary.opacity(0.75))
            .background {
                if active {
                    if let accent {
                        ZStack {
                            Color.detailBody
                            accent.opacity(0.11)
                        }
                    } else {
                        Color.primary
                    }
                } else {
                    Color.clear
                }
            }
            .overlay(alignment: .top) {
                if active, accent != nil {
                    Rectangle().fill(mark).frame(height: 2).allowsHitTesting(false)
                }
            }
            .overlay {
                if active, accent != nil {
                    Rectangle().strokeBorder(Color.primary.opacity(0.16)).allowsHitTesting(false)
                }
            }
            .contentShape(Rectangle())
            .interfaceMotion(active)
    }
}

extension Color { static let detailPanel = surface(0xEEEFEF,0x121212); static let detailBody = surface(0xF8F8F6,0x141414); static let detailRaised = surface(0xFDFDFC,0x202020) }
