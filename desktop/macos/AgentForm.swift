import SwiftUI

struct CharacterPicker:View {
    static let shapes = ["orb","pebble","drop","bloom","shield","spark","cloud","gem","leaf","tile","moon","peak"]
    static let colours = ["ink","coral","amber","moss","teal","sky","indigo","plum","rose","clay","slate"]
    @Binding var shape:String
    @Binding var colour:String
    /// For touch, on a phone.
    var compact = false
    /// Stacked, for a column beside something else.
    var narrow = false
    @Environment(\.colorScheme) var scheme
    @Environment(\.accessibilityReduceMotion) var reduced
    @State private var previewLook: CGSize = .zero
    @State private var previewEyeLook: CGSize = .zero
    func portrait(_ shape:String,_ colour:String,size:CGFloat,yaw:Double = 0,pitch:Double = 0,eyeX:Double = 0,eyeY:Double = 0) -> some View {
        Avatar3DView(shape: shape, colorKey: colour, size: size, scheme: scheme, yaw: yaw, pitch: pitch, eyeX: eyeX, eyeY: eyeY)
            .frame(width: size, height: size)
    }
    var body:some View {
        let layout = compact || narrow ? AnyLayout(VStackLayout(spacing: 16)) : AnyLayout(HStackLayout(spacing: 20))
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
                    : Array(repeating: GridItem(.fixed(48), spacing: narrow ? 4 : 10), count: 6)
                LazyVGrid(columns: columns, alignment: .leading, spacing: narrow ? 4 : 10) {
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
                LazyVGrid(columns:[GridItem(.adaptive(minimum:compact ? 36 : narrow ? 26 : 28,maximum:compact ? 36 : narrow ? 26 : 28),spacing:narrow ? 2 : 8)],alignment:.leading,spacing:8) {
                    ForEach(Self.colours,id:\.self) { item in
                        Button { colour = item } label:{
                            portrait("orb",item,size:22)
                                .frame(width:compact ? 36 : narrow ? 26 : 28,height:compact ? 36 : 28)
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
    // Missing from a server older than the specialist gallery.
    let group:String?
    let goodAt:[String]?
    let handbook:Bool?
    let avatarShape:String?
    let avatarColor:String?
}

extension [AgentPreset] {
    /// In the order they were chosen: the first is the main one.
    func chosen(_ ids:[String]) -> [AgentPreset] { ids.compactMap { id in first { $0.id == id } } }
    /// "Coder", "Coder and Teacher", "Coder, Teacher and Chef".
    var names:String { map(\.label).formatted(.list(type:.and).locale(Locale(identifier:"en_GB"))) }
    // What the server fills in for several specialists (combinedRole and combinedDescription in presets.ts).
    var role:String { joined(map(\.role),", ",80) }
    var purpose:String { joined(map(\.description)," ",600) }
    private func joined(_ parts:[String],_ separator:String,_ limit:Int) -> String {
        parts.reduce("") { all, part in all.isEmpty ? part : all.count + separator.count + part.count <= limit ? all + separator + part : all }
    }
    /// A server older than the gallery sends no groups, and sets an agent up as one specialist at most.
    var takesSeveral:Bool { first?.group != nil }
    func toggling(_ id:String,in ids:[String]) -> [String] {
        ids.contains(id) ? ids.filter { $0 != id } : takesSeveral ? ids + [id] : [id]
    }
}

/// Every specialist, in groups, each with its own character.
struct SpecialistGallery: View {
    let presets:[AgentPreset]
    let selected:[String]
    var columns = 2
    var blank:(() -> Void)?
    let toggle:(String) -> Void
    private var groups:[String] {
        presets.reduce(into:[String]()) { list, p in if !list.contains(p.group ?? "") { list.append(p.group ?? "") } }
    }
    var body: some View {
        VStack(alignment:.leading,spacing:16) {
            if let blank {
                SpecialistCard(title:"Blank",detail:"The standard tools. You describe the role.",on:selected.isEmpty,action:blank)
            }
            ForEach(groups,id:\.self) { group in
                VStack(alignment:.leading,spacing:6) {
                    if !group.isEmpty { Text(group).font(.caption.weight(.semibold)).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader) }
                    cards(presets.filter { ($0.group ?? "") == group })
                }
            }
        }
    }
    private func cards(_ list:[AgentPreset]) -> some View {
        // Rows, so every card in a row is as tall as its tallest neighbour.
        VStack(spacing:8) {
            ForEach(Array(stride(from:0,to:list.count,by:columns)),id:\.self) { start in
                HStack(spacing:8) {
                    ForEach(list[start..<min(start + columns,list.count)]) { card($0) }
                    ForEach(0..<max(0,start + columns - list.count),id:\.self) { _ in Color.clear.frame(maxWidth:.infinity,maxHeight:1) }
                }.fixedSize(horizontal:false,vertical:true)
            }
        }
    }
    private func card(_ p:AgentPreset) -> some View {
        SpecialistCard(title:p.label,detail:p.summary,shape:p.avatarShape,colour:p.avatarColor,on:selected.contains(p.id)) { toggle(p.id) }
    }
}

struct SpecialistCard: View {
    let title:String
    let detail:String
    var shape:String?
    var colour:String?
    let on:Bool
    let action:() -> Void
    var body: some View {
        Button(action:action) {
            HStack(spacing:12) {
                SpecialistPortrait(shape:shape,colour:colour)
                VStack(alignment:.leading,spacing:2) {
                    Text(title).font(.system(size:13,weight:.semibold))
                    Text(detail).font(.system(size:12)).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
                Spacer(minLength:0)
                if on { Image(systemName:"checkmark").font(.system(size:12,weight:.semibold)).accessibilityHidden(true) }
            }
            .multilineTextAlignment(.leading)
            .padding(10).frame(maxWidth:.infinity,minHeight:58,maxHeight:.infinity,alignment:.leading)
            .background(on ? Color.primary.opacity(0.10) : Color.floating)
            .overlay { Rectangle().strokeBorder(Color.primary.opacity(on ? 0.55 : 0.14),lineWidth:on ? 1.5 : 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityElement(children:.ignore)
        .accessibilityLabel(title).accessibilityHint(detail)
        .accessibilityAddTraits(on ? [.isButton,.isSelected] : .isButton)
        .accessibilityAction(.default,action)
    }
}

struct SpecialistPortrait: View {
    let shape:String?
    let colour:String?
    /// The character's art comes in whole pixels: 34 points draws it 36 across.
    private let size:CGFloat = 34
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Group {
            if let shape, let colour {
                Avatar3DView(shape:shape,colorKey:colour,size:size,scheme:scheme,yaw:0,pitch:0,eyeX:0,eyeY:0)
            } else {
                Rectangle().strokeBorder(Color.primary.opacity(0.3),style:StrokeStyle(lineWidth:1,dash:[4,3])).padding(2)
            }
        }.frame(width:36,height:36).accessibilityHidden(true)
    }
}

/// What choosing these specialists gives an agent.
struct SpecialistDetail: View {
    let presets:[AgentPreset]
    /// With more than this many, only their names: the list they are chosen from needs the room.
    var described = 4
    var body: some View {
        VStack(alignment:.leading,spacing:7) {
            if presets.count == 1 {
                ForEach(presets[0].goodAt ?? [],id:\.self) { row("checkmark",$0) }
            } else if presets.count > described {
                row("checkmark",presets.names)
            } else {
                ForEach(presets) { row("checkmark",$0.label + ": " + $0.summary) }
            }
            if presets.contains(where:{ $0.handbook == true }) {
                row("book",presets.count == 1 ? "Comes with a handbook it reads before this kind of work. You can read it under Skills."
                    : "It works out which one you need, and reads that handbook first. You can read them under Skills.").foregroundStyle(.secondary)
            }
        }.font(.system(size:13))
    }
    private func row(_ icon:String,_ text:String) -> some View {
        HStack(alignment:.firstTextBaseline,spacing:8) {
            Image(systemName:icon).font(.system(size:11,weight:.semibold)).frame(width:14).accessibilityHidden(true)
            Text(text).fixedSize(horizontal:false,vertical:true)
        }
    }
}

/// Sets up an agent that already exists. Each button says exactly what it allows.
struct SpecialistChooser: View {
    let name:String
    let current:[String]
    let hasMac:Bool
    let presets:[AgentPreset]
    var compact = false
    let apply:([String],Bool) async throws -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var picked:[String]
    @State private var busy = false
    @State private var error = ""
    init(name:String,current:[String],hasMac:Bool,presets:[AgentPreset],compact:Bool = false,apply:@escaping ([String],Bool) async throws -> Void) {
        self.name = name; self.current = current; self.hasMac = hasMac; self.presets = presets; self.compact = compact; self.apply = apply
        _picked = State(initialValue:current)
    }
    private var chosen:[AgentPreset] { presets.chosen(picked) }
    private func run(_ allowMac:Bool) {
        busy = true; error = ""
        Task {
            defer { busy = false }
            do { try await apply(picked,allowMac); dismiss() } catch { self.error = error.localizedDescription }
        }
    }
    var body: some View {
        VStack(alignment:.leading,spacing:0) {
            header.padding(compact ? 18 : 22)
            Divider()
            ScrollView {
                SpecialistGallery(presets:presets,selected:picked,columns:compact ? 1 : 3) { picked = presets.toggling($0,in:picked) }.padding(compact ? 18 : 22)
            }
            Divider()
            footer.padding(compact ? 18 : 22)
        }
        .font(.system(size:14)).buttonStyle(RoomControlStyle()).background(Color.detailBody).disabled(busy)
        #if os(macOS)
        .frame(width:820,height:680)
        #endif
    }
    private var header: some View {
        VStack(alignment:.leading,spacing:6) {
            Text("Choose specialists").font(.title2.bold())
            Text("One, or as many as you like. \(name) keeps its name, look, chats and memory, and anything you wrote yourself.")
                .foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
        }
    }
    @ViewBuilder private var footer: some View {
        VStack(alignment:.leading,spacing:12) {
            if !chosen.isEmpty {
                SpecialistDetail(presets:chosen,described:compact ? 1 : 4)
                if !wantMac.isEmpty {
                    Text("\(wantMac.names) \(wantMac.count > 1 ? "work" : "works") best when \(name) can run commands on the Mac running Kanto. They start in \(name)’s own workspace folder, and its file tools stay inside that folder. \(name) does not have this now.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
                }
            } else if !current.isEmpty {
                Text("With none chosen, \(name) goes back to being a general agent.").foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
            let layout = compact ? AnyLayout(VStackLayout(alignment:.leading,spacing:8)) : AnyLayout(HStackLayout(spacing:8))
            layout {
                Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
                if !compact { Spacer() }
                actions
            }
        }
    }
    private var wantMac:[AgentPreset] { hasMac ? [] : chosen.filter { $0.execTarget == "local" } }
    @ViewBuilder private var actions: some View {
        if !wantMac.isEmpty {
            Button("Set up without") { run(false) }
            Button("Set up and allow Mac commands") { run(true) }.buttonStyle(RoomControlStyle(primary:true))
        } else if chosen.isEmpty && !current.isEmpty {
            Button(current.count > 2 ? "Remove all \(current.count)" : "Remove \(presets.chosen(current).names)") { run(false) }.buttonStyle(RoomControlStyle(primary:true))
        } else {
            Button(!chosen.isEmpty && picked == current ? "Set up again" : "Set up") { run(false) }
                .buttonStyle(RoomControlStyle(primary:true)).disabled(chosen.isEmpty)
        }
    }
}

struct AgentForm: View {
    let compact: Bool
    let loadPresets: () async throws -> [AgentPreset]
    /// The typed fields, the specialists' ids (main one first) and whether to pin it.
    let submit: ([String: String], [String], Bool) async throws -> Void
    @Environment(\.dismiss) var dismiss
    @State private var name = ""
    @State private var role = ""
    @State private var purpose = ""
    @State private var error = ""
    @State private var shape:String
    @State private var colour:String
    // The character follows the first specialist until the owner picks a shape or colour of their own.
    @State private var ownShape = false
    @State private var ownColour = false
    @State private var pinned = false
    @State private var busy = false
    @State private var presets:[AgentPreset] = []
    @State private var picked:[String] = []
    @State private var loaded = false
    // On a phone the gallery and the form take turns; a Mac has room for both.
    @State private var browsing = true
    private let firstShape:String
    private let firstColour:String
    init(count: Int, compact: Bool = false, loadPresets: @escaping () async throws -> [AgentPreset],
         submit: @escaping ([String: String], [String], Bool) async throws -> Void) {
        self.compact = compact
        self.loadPresets = loadPresets
        self.submit = submit
        firstShape = CharacterPicker.shapes[count % CharacterPicker.shapes.count]
        firstColour = CharacterPicker.colours[(count+1) % CharacterPicker.colours.count]
        _shape = State(initialValue:firstShape)
        _colour = State(initialValue:firstColour)
    }
    /// The typed name, or the first specialist's role when none is typed.
    var finalName:String {
        let typed = name.trimmingCharacters(in:.whitespacesAndNewlines)
        return typed.isEmpty ? String((chosen.first?.role ?? "").prefix(40)) : typed
    }
    func create() async {
        busy = true; defer { busy = false }
        do {
            var payload = ["name":finalName,"role":role,"description":purpose,"avatarShape":shape,"avatarColor":colour]
            if !presets.takesSeveral, let only = picked.first { payload["preset"] = only }
            try await submit(payload, presets.takesSeveral ? picked : [], pinned)
        } catch { self.error = error.localizedDescription }
    }
    private var chosen:[AgentPreset] { presets.chosen(picked) }
    /// The specialists fill Role and the purpose while those are empty or still their own words; typed text is kept.
    func choose(_ ids:[String]) {
        let previous = chosen
        let next = presets.chosen(ids)
        picked = ids
        if role.trimmingCharacters(in:.whitespaces).isEmpty || role == previous.role { role = next.role }
        if purpose.trimmingCharacters(in:.whitespaces).isEmpty || purpose == previous.purpose { purpose = next.purpose }
        if !ownShape { shape = next.first?.avatarShape ?? firstShape }
        if !ownColour { colour = next.first?.avatarColor ?? firstColour }
    }
    var body:some View {
        VStack(alignment:.leading,spacing:0) {
            header.padding(.horizontal,compact ? 18 : 24).padding(.vertical,compact ? 10 : 18)
            Divider()
            if compact { phone } else { desk }
        }
        .font(.system(size: 14)).textFieldStyle(DetailField()).buttonStyle(RoomControlStyle()).toggleStyle(TerminalToggle())
        .disabled(busy)
        .task { presets = (try? await loadPresets()) ?? []; loaded = true }
    }
    private var header: some View {
        HStack {
            Text("New agent").font(.title2.bold())
            if compact {
                Spacer()
                Button { dismiss() } label: {
                    Image(systemName: "xmark").frame(width: 44, height: 44).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel("Close new agent")
            }
        }
    }
    @ViewBuilder private var phone: some View {
        if !loaded {
            ProgressView().frame(maxWidth:.infinity,maxHeight:.infinity)
        } else if browsing && !presets.isEmpty {
            ScrollView { gallery(columns:1).padding(18) }
            if !chosen.isEmpty {
                Divider()
                Button { browsing = false } label: {
                    Text("Continue with \(chosen.count) \(chosen.count > 1 ? "specialists" : "specialist")").frame(maxWidth:.infinity)
                }.buttonStyle(RoomControlStyle(primary:true)).padding(.horizontal,18).padding(.vertical,12)
            }
        } else {
            ScrollView {
                VStack(alignment:.leading,spacing:16) {
                    if !presets.isEmpty { Button("Change specialists") { browsing = true } }
                    CharacterPicker(shape:ownedShape,colour:ownedColour,compact:true)
                    fields
                    footer
                }.padding(18)
            }.scrollDismissesKeyboard(.interactively)
        }
    }
    private var desk: some View {
        VStack(spacing:0) {
            HStack(spacing:0) {
                if !presets.isEmpty {
                    ScrollView { gallery(columns:2).padding(24) }
                    Divider()
                }
                ScrollView {
                    VStack(alignment:.leading,spacing:16) {
                        CharacterPicker(shape:ownedShape,colour:ownedColour,narrow:true)
                        fields
                    }.padding(24)
                }.frame(width:364)
            }
            Divider()
            footer.padding(.horizontal,24).padding(.vertical,16)
        }
    }
    private func gallery(columns:Int) -> some View {
        VStack(alignment:.leading,spacing:14) {
            Text(presets.takesSeveral ? "Choose one specialist or several, or start from blank. You can change any of it later." : "Start from a specialist, or from blank. You can change any of it later.")
                .foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            SpecialistGallery(presets:presets,selected:picked,columns:columns,blank:{ choose([]); browsing = false }) { choose(presets.toggling($0,in:picked)) }
        }
    }
    private var ownedShape:Binding<String> { Binding(get:{ shape },set:{ shape = $0; ownShape = true }) }
    private var ownedColour:Binding<String> { Binding(get:{ colour },set:{ colour = $0; ownColour = true }) }
    @ViewBuilder private var fields: some View {
        LabelledField(label:"Name",text:$name,prompt:chosen.first?.role ?? "")
        if let main = chosen.first {
            SpecialistDetail(presets:chosen)
            if chosen.count > 1 {
                Text("Its look and suggested name come from \(main.label), the first one you chose. You can change both.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
            let onMac = chosen.filter { $0.execTarget == "local" }
            if !onMac.isEmpty {
                Text("\(onMac.names) agents run commands on the Mac running Kanto, starting in their own workspace folder. Their file tools can only read and write inside that folder.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal:false,vertical:true)
            }
        }
        LabelledField(label:"Role",text:$role)
        LabelledField(label:"What it is for",text:$purpose,axis:.vertical)
        Toggle("Pin to the top of the sidebar",isOn:$pinned)
        if !error.isEmpty { Text(error).font(.caption).foregroundStyle(.red) }
    }
    private var footer: some View {
        HStack {
            Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction)
            Spacer()
            Button("Create agent") { Task { await create() } }
                .buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(finalName.isEmpty)
        }
    }
}
