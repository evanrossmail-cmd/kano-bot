import SwiftUI

private struct InterfaceMotion<Value: Equatable>: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let value: Value
    let duration: Double

    func body(content: Content) -> some View {
        content.animation(reduceMotion ? nil : .easeOut(duration: duration), value: value)
    }
}

extension View {
    func interfaceMotion<Value: Equatable>(_ value: Value, duration: Double = 0.14) -> some View {
        modifier(InterfaceMotion(value: value, duration: duration))
    }
}

// Shared by the settings column and the agent inspector, not the chat canvas.
struct DetailField: TextFieldStyle {
    func _body(configuration: TextField<Self._Label>) -> some View {
        configuration.textFieldStyle(.plain).font(.system(size:14)).padding(.horizontal,11).padding(.vertical,8)
            .background(Color.floating)
            .overlay { RoundedRectangle(cornerRadius:0).strokeBorder(.primary.opacity(0.2)).allowsHitTesting(false) }
    }
}
struct DetailNavButton:View {
    let title:String, selected:Bool, choose:()->Void
    @State private var over = false
    var body:some View {
        Button(action:choose) { Text(title).font(.system(size:14,weight:selected ? .medium : .regular))
            .foregroundStyle(selected ? Color.canvas : Color.secondary).padding(.horizontal,10)
            .frame(maxWidth:.infinity,minHeight:32,alignment:.leading).contentShape(Rectangle()) }
        .buttonStyle(.plain).background(selected ? Color.primary : over ? Color.primary.opacity(0.05) : .clear,in:RoundedRectangle(cornerRadius:0))
        .interfaceMotion(over).interfaceMotion(selected).onHover{over = $0}.accessibilityAddTraits(selected ? .isSelected : [])
    }
}
struct DetailRow: View {
    let title:String, subtitle:String, icon:String?
    var link = true
    var compact = false
    var body:some View {
        HStack(spacing:10) { if let icon { Image(systemName:icon).foregroundStyle(.secondary).frame(width:18) }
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
    static let systemLabel = Font.system(size:12,weight:.medium,design:.monospaced)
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
