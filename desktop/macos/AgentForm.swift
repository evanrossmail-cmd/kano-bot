import SwiftUI

struct CharacterPicker:View {
    static let shapes = ["orb","pebble","drop","bloom","shield","spark","cloud","gem","leaf","tile","moon","peak"]
    static let colours = ["ink","coral","amber","moss","teal","sky","indigo","plum","rose","clay","slate"]
    @Binding var shape:String
    @Binding var colour:String
    var compact = false
    @Environment(\.colorScheme) var scheme
    @Environment(\.accessibilityReduceMotion) var reduced
    @State private var previewLook: CGSize = .zero
    @State private var previewEyeLook: CGSize = .zero
    func portrait(_ shape:String,_ colour:String,size:CGFloat,yaw:Double = 0,pitch:Double = 0,eyeX:Double = 0,eyeY:Double = 0) -> some View {
        Avatar3DView(shape: shape, colorKey: colour, size: size, scheme: scheme, yaw: yaw, pitch: pitch, eyeX: eyeX, eyeY: eyeY)
            .frame(width: size, height: size)
    }
    var body:some View {
        let layout = compact ? AnyLayout(VStackLayout(spacing: 16)) : AnyLayout(HStackLayout(spacing: 20))
        layout {
            portrait(
                shape,
                colour,
                size: 72,
                yaw: reduced ? 0 : Double(previewLook.width) * Avatar3DView.maxYaw,
                pitch: reduced ? 0 : Double(previewLook.height) * Avatar3DView.maxPitch,
                eyeX: reduced ? 0 : Double(previewEyeLook.width),
                eyeY: reduced ? 0 : Double(previewEyeLook.height)
            )
            .contentShape(Rectangle())
            #if os(macOS)
            .onContinuousHover { event in
                guard !reduced else { return }
                let next: CGSize
                switch event {
                case .active(let p):
                    next = CGSize(width: max(-1, min(1, 2 * p.x / 72 - 1)), height: max(-1, min(1, 2 * p.y / 72 - 1)))
                case .ended:
                    next = .zero
                }
                if next != previewEyeLook { withAnimation(.easeOut(duration: 0.08)) { previewEyeLook = next } }
                if next != previewLook { withAnimation(.easeOut(duration: 0.18)) { previewLook = next } }
            }
            #endif
            VStack(alignment:.leading,spacing:14) {
                let columns = compact ? Array(repeating: GridItem(.flexible(), spacing: 8), count: 4)
                    : Array(repeating: GridItem(.fixed(48), spacing: 10), count: 6)
                LazyVGrid(columns: columns, alignment: .leading, spacing: 10) {
                    ForEach(Self.shapes,id:\.self) { item in
                        Button { shape = item } label:{
                            portrait(item,colour,size:36)
                                .frame(width: 48, height: 48)
                                .background(item == shape ? Color.primary.opacity(0.12) : .clear,in:RoundedRectangle(cornerRadius:0))
                                .overlay { if item == shape { Rectangle().stroke(Color.primary.opacity(0.45),lineWidth:1) } }
                                .contentShape(Rectangle())
                        }
                            .buttonStyle(.plain)
                            #if os(macOS)
                            .help(item.capitalized)
                            #endif
                            .accessibilityLabel(item.capitalized)
                            .accessibilityAddTraits(item == shape ? .isSelected : [])
                    }
                }
                LazyVGrid(columns:[GridItem(.adaptive(minimum:compact ? 36 : 28,maximum:compact ? 36 : 28),spacing:8)],alignment:.leading,spacing:8) {
                    ForEach(Self.colours,id:\.self) { item in
                        Button { colour = item } label:{
                            portrait("orb",item,size:22)
                                .frame(width:compact ? 36 : 28,height:compact ? 36 : 28)
                                .overlay { if item == colour { Rectangle().stroke(Color.primary,lineWidth:1) } }
                                .contentShape(Rectangle())
                        }
                            .buttonStyle(.plain)
                            #if os(macOS)
                            .help(item.capitalized)
                            #endif
                            .accessibilityLabel(item.capitalized)
                            .accessibilityAddTraits(item == colour ? .isSelected : [])
                    }
                }
            }
        }.frame(maxWidth:480,alignment:.leading).padding(.vertical,4)
    }
}
struct AgentPreset:Decodable,Identifiable {
    let id:String
    let label:String
    let role:String
    let summary:String
    let description:String
    let execTarget:String
}
struct AgentForm: View {
    let compact: Bool
    let loadPresets: () async throws -> [AgentPreset]
    let submit: ([String: String], Bool) async throws -> Void
    @Environment(\.dismiss) var dismiss
    @State private var name = ""
    @State private var role = ""
    @State private var purpose = ""
    @State private var error = ""
    @State private var shape:String
    @State private var colour:String
    @State private var pinned = false
    @State private var busy = false
    @State private var presets:[AgentPreset] = []
    @State private var presetId = ""
    init(count: Int, compact: Bool = false, loadPresets: @escaping () async throws -> [AgentPreset],
         submit: @escaping ([String: String], Bool) async throws -> Void) {
        self.compact = compact
        self.loadPresets = loadPresets
        self.submit = submit
        _shape = State(initialValue:CharacterPicker.shapes[count % CharacterPicker.shapes.count])
        _colour = State(initialValue:CharacterPicker.colours[(count+1) % CharacterPicker.colours.count])
    }
    func create() async {
        busy = true; defer { busy = false }
        do {
            var payload = ["name":name.trimmingCharacters(in:.whitespacesAndNewlines),"role":role,"description":purpose,"avatarShape":shape,"avatarColor":colour]
            if !presetId.isEmpty { payload["preset"] = presetId }
            try await submit(payload, pinned)
        } catch { self.error = error.localizedDescription }
    }
    var preset:AgentPreset? { presets.first { $0.id == presetId } }
    /// Choosing a preset fills Role and the purpose when they are empty or still the previous preset's; typed text is kept.
    func choose(_ id:String) {
        let previous = preset
        let next = presets.first { $0.id == id }
        presetId = next?.id ?? ""
        if role.trimmingCharacters(in:.whitespaces).isEmpty || role == previous?.role { role = next?.role ?? "" }
        if purpose.trimmingCharacters(in:.whitespaces).isEmpty || purpose == previous?.description { purpose = next?.description ?? "" }
    }
    func presetCard(_ title:String,_ detail:String,on:Bool,action:@escaping () -> Void) -> some View {
        Button(action:action) {
            VStack(alignment:.leading,spacing:3) {
                Text(title).font(.callout.weight(.semibold))
                Text(detail).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            .frame(maxWidth:.infinity,minHeight:52,alignment:.topLeading).padding(10)
            .background(on ? Color.primary.opacity(0.10) : Color.primary.opacity(0.03))
            .overlay { Rectangle().stroke(Color.primary.opacity(on ? 0.45 : 0.12),lineWidth:1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
    var body:some View {
        VStack(alignment:.leading,spacing:16) {
            HStack {
                Text("New agent").font(.title2.bold())
                if compact {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityLabel("Close new agent")
                }
            }
            CharacterPicker(shape:$shape,colour:$colour,compact:compact)
            TextField("Name",text:$name)
            if !presets.isEmpty {
                VStack(alignment:.leading,spacing:6) {
                    Text("Start from").font(.caption).foregroundStyle(.secondary)
                    LazyVGrid(columns:Array(repeating: GridItem(.flexible(), spacing: 8), count:compact ? 1 : 2),spacing:8) {
                        presetCard("Blank","The standard tools. You describe the role.",on:presetId.isEmpty) { choose("") }
                        ForEach(presets) { p in presetCard(p.label,p.summary,on:p.id == presetId) { choose(p.id) } }
                    }
                    if let p = preset, p.execTarget == "local" {
                        Text("\(p.label) agents run commands on this Mac, starting in their own workspace folder. Their file tools can only read and write inside that folder.")
                            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                    }
                }
            }
            TextField("Role",text:$role)
            TextField("What it is for",text:$purpose,axis:.vertical).lineLimit(2...4)
            Toggle("Pin to the top of the sidebar",isOn:$pinned)
            if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Create agent") { Task { await create() } }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(name.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty) }
        }
        .font(.system(size: 14)).textFieldStyle(DetailField()).buttonStyle(RoomControlStyle()).toggleStyle(TerminalToggle())
        .padding(compact ? 18 : 24).disabled(busy)
        .task { presets = (try? await loadPresets()) ?? [] }
    }
}
