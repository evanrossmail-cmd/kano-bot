import SwiftUI

struct CharacterPicker:View {
    static let shapes = ["orb","pebble","drop","bloom","shield","spark","cloud","gem","leaf","tile","moon","peak"]
    static let colours = ["ink","coral","amber","moss","teal","sky","indigo","plum","rose","clay","slate"]
    @Binding var shape:String
    @Binding var colour:String
    @Environment(\.colorScheme) var scheme
    @Environment(\.accessibilityReduceMotion) var reduced
    @State private var previewLook: CGSize = .zero
    func portrait(_ shape:String,_ colour:String,size:CGFloat,yaw:Double = 0,pitch:Double = 0) -> some View {
        Avatar3DView(shape: shape, colorKey: colour, size: size, scheme: scheme, yaw: yaw, pitch: pitch)
            .frame(width: size, height: size)
    }
    var body:some View {
        HStack(alignment:.center,spacing:20) {
            portrait(
                shape,
                colour,
                size: 72,
                yaw: reduced ? 0 : Double(previewLook.width) * Avatar3DView.maxYaw,
                pitch: reduced ? 0 : Double(previewLook.height) * Avatar3DView.maxPitch
            )
            .contentShape(Rectangle())
            .onContinuousHover { event in
                guard !reduced else { return }
                let next: CGSize
                switch event {
                case .active(let p):
                    next = CGSize(width: max(-1, min(1, 2 * p.x / 72 - 1)), height: max(-1, min(1, 2 * p.y / 72 - 1)))
                case .ended:
                    next = .zero
                }
                if next != previewLook { withAnimation(.easeOut(duration: 0.14)) { previewLook = next } }
            }
            VStack(alignment:.leading,spacing:14) {
                LazyVGrid(columns:Array(repeating:GridItem(.fixed(48),spacing:10),count:6),alignment:.leading,spacing:10) {
                    ForEach(Self.shapes,id:\.self) { item in
                        Button { shape = item } label:{
                            portrait(item,colour,size:36)
                                .frame(width:48,height:48)
                                .background(item == shape ? Color.primary.opacity(0.12) : .clear,in:RoundedRectangle(cornerRadius:0))
                                .overlay { if item == shape { Rectangle().stroke(Color.primary.opacity(0.45),lineWidth:1) } }
                                .contentShape(Rectangle())
                        }
                            .buttonStyle(.plain).help(item.capitalized).accessibilityLabel(item.capitalized)
                            .accessibilityAddTraits(item == shape ? .isSelected : [])
                    }
                }
                LazyVGrid(columns:[GridItem(.adaptive(minimum:28,maximum:28),spacing:8)],alignment:.leading,spacing:8) {
                    ForEach(Self.colours,id:\.self) { item in
                        Button { colour = item } label:{
                            portrait("orb",item,size:22)
                                .frame(width:28,height:28)
                                .overlay { if item == colour { Rectangle().stroke(Color.primary,lineWidth:1) } }
                                .contentShape(Rectangle())
                        }
                            .buttonStyle(.plain).help(item.capitalized).accessibilityLabel(item.capitalized)
                            .accessibilityAddTraits(item == colour ? .isSelected : [])
                    }
                }
            }
        }.frame(maxWidth:480,alignment:.leading).padding(.vertical,4)
    }
}
struct NewNativeAgent:View {
    @EnvironmentObject var model:Model
    @Environment(\.dismiss) var dismiss
    @State private var name = ""
    @State private var role = ""
    @State private var purpose = ""
    @State private var error = ""
    @State private var shape:String
    @State private var colour:String
    @State private var pinned = false
    @State private var busy = false
    let created:(Agent) -> Void
    init(count:Int,created:@escaping (Agent) -> Void) {
        self.created = created
        _shape = State(initialValue:CharacterPicker.shapes[count % CharacterPicker.shapes.count])
        _colour = State(initialValue:CharacterPicker.colours[(count+1) % CharacterPicker.colours.count])
    }
    func create() async {
        busy = true; defer { busy = false }
        do {
            let agent:Agent = try await model.request("agents",["name":name.trimmingCharacters(in:.whitespacesAndNewlines),"role":role,"description":purpose,"avatarShape":shape,"avatarColor":colour,"pinned":pinned])
            await model.connect(); created(agent)
        } catch { self.error = error.localizedDescription }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            Text("New agent").font(.title2.bold())
            CharacterPicker(shape:$shape,colour:$colour)
            TextField("Name",text:$name); TextField("Role",text:$role)
            TextField("What it is for",text:$purpose,axis:.vertical).lineLimit(2...4)
            Toggle("Pin to the top of the sidebar",isOn:$pinned)
            if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Create agent") { Task { await create() } }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }
        }.settingsTypography().padding(24).background(Color.detailBody).frame(width:540).disabled(busy)
    }
}
