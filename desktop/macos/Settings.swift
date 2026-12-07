import SwiftUI

enum Value: Codable {
    case string(String), number(Double), bool(Bool), array([Value]), object([String:Value]), null
    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let x = try? c.decode(String.self) { self = .string(x) }
        else if let x = try? c.decode(Bool.self) { self = .bool(x) }
        else if let x = try? c.decode(Double.self) { self = .number(x) }
        else if let x = try? c.decode([Value].self) { self = .array(x) }
        else { self = .object(try c.decode([String:Value].self)) }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let x): try c.encode(x)
        case .number(let x): try c.encode(x)
        case .bool(let x): try c.encode(x)
        case .object(let x): try c.encode(x)
        case .array(let x): try c.encode(x)
        case .null: try c.encodeNil()
        }
    }
    var display: String {
        switch self {
        case .string(let s): return s
        case .bool(let b): return b ? "true" : "false"
        case .null: return "null"
        case .number(let n):
            if n.isFinite && n.rounded() == n && abs(n) < 9_007_199_254_740_992 {
                return String(Int64(n))
            }
            return String(n)
        case .array, .object:
            let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted,.sortedKeys]
            return (try? String(decoding:encoder.encode(self),as:UTF8.self)) ?? ""
        }
    }
}
struct ApprovalActions: View {
    @EnvironmentObject var model: Model
    let id: String, choices: [String]
    let payload: Value?
    @State private var busy = false
    @State private var resolved = false
    var body: some View {
        VStack(alignment:.leading) {
            if let payload {
                DisclosureGroup("Exactly what will be done") { Text(payload.display).font(.system(.body,design:.monospaced)).textSelection(.enabled) }
            }
            if resolved { Text("Decision recorded") }
            else { HStack {
                ForEach(choices,id:\.self) { choice in
                    Button(["once":"Allow once","session":"Allow for session","always":"Always allow","deny":"Deny"][choice] ?? choice) {
                        busy = true
                        Task {
                            defer { busy = false }
                            do { let _: Receipt = try await model.request("approvals/" + id,["choice":choice]); resolved = true }
                            catch { model.report(error) }
                        }
                    }
                }
            }.disabled(busy) }
        }
    }
}
struct NativeComputer: View {
    struct Snapshot: Decodable {
        struct State: Decodable { struct Setup: Decodable { let title, detail: String; let command:String? }; let setup:Setup?; let provider,providerLabel,status,sleepVerb,sleepNote:String; let billed:Bool; let progress,error:String?; let screens,control:[Value] }
        let settings:Value; let state: State
    }
    @EnvironmentObject var model: Model
    var compact = false
    var onComputerState:(Snapshot.State) -> Void = { _ in }
    @State private var info: Snapshot.State?
    @State private var options:Value?
    @State private var editing = false
    @State private var provider = "local"
    @State private var busy = false
    @State private var confirming: String?
    @State private var loadError = ""
    func refreshOnce() async {
        do {
            let s:Snapshot = try await model.request("computer")
            info = s.state; options = s.settings; loadError = ""; onComputerState(s.state)
        } catch {
            if !Task.isCancelled { loadError = error.localizedDescription }
        }
    }
    func action(_ path: String) {
        busy = true
        Task {
            defer { busy = false }
            do { let _: Receipt = try await model.request("computer/" + path,["confirm":true]); let s:Snapshot = try await model.request("computer"); info = s.state; options = s.settings; loadError = ""; onComputerState(s.state) }
            catch { model.report(error) }
        }
    }
    var body: some View {
        VStack(alignment:.leading,spacing:12) {
            if let info {
                Text(info.providerLabel).font(.title2.bold()); Text(info.status.capitalized)
                if let setup = info.setup { Text(setup.title); Text(setup.detail); if let command = setup.command { Text(command).textSelection(.enabled) } }
                if let progress = info.progress { Text(progress) }; if let error = info.error { Text(error) }
                if !loadError.isEmpty { Text(loadError).font(.caption).foregroundStyle(.secondary) }
                if info.status == "running" { Text(info.sleepNote); Button(info.sleepVerb) { confirming = "suspend" } }
                else if ["stopped","suspended","error"].contains(info.status) { Button("Wake computer") { confirming = "wake" } }
                if info.status == "absent" { Button("Set up computer") { confirming = "create" } }
                if !compact, let options {
                    DisclosureGroup("Provider & resources") {
                        ForEach(options["providers"].elements,id:\.identifier) { item in
                            HStack {
                                Text(item.string("label")); Spacer()
                                if item.identifier == info.provider { Text("Selected") }
                                else { Button("Use provider") { provider = item.identifier; confirming = "provider" } }
                            }
                            if !item.string("detail").isEmpty { Text(item.string("detail")).font(.caption) }
                        }
                        Button("Edit computer settings") { editing = true }
                        if !["unconfigured","absent","creating"].contains(info.status) { Button(info.billed ? "Forget cloud computer" : "Delete local computer") { confirming = "forget" } }
                    }.sheet(isPresented:$editing) { ComputerPreferences(options:options) }
                }
            } else if !loadError.isEmpty {
                Text(loadError).foregroundStyle(.secondary)
                Button("Retry") { Task { await refreshOnce() } }
            } else { ProgressView() }
        }.disabled(busy).task {
            var delay = 5
            while !Task.isCancelled {
                do {
                    let s:Snapshot = try await model.request("computer")
                    info = s.state; options = s.settings; loadError = ""; onComputerState(s.state)
                    delay = 5
                } catch {
                    if Task.isCancelled { break }
                    loadError = error.localizedDescription
                    delay = min(delay * 2, 30)
                }
                try? await Task.sleep(for:.seconds(delay))
            }
        }.confirmationDialog("Change computer state?",isPresented:Binding(get:{confirming != nil},set:{if !$0 { confirming = nil }}),presenting:confirming) { path in
            Button(path == "provider" ? "Switch provider" : path.capitalized,role:path == "forget" ? .destructive : nil) {
                if path == "provider" { Task { do { let s:Snapshot = try await model.request("computer/provider",["provider":provider],method:"PUT"); info = s.state; options = s.settings; loadError = ""; onComputerState(s.state) } catch { model.report(error) } } }
                else { action(path) }
            }
        } message:{ path in
            Text(path == "forget" ? (info?.billed == true ? "This removes the link. Billing can continue until you delete the computer at the provider." : "This deletes the Linux computer and all files saved inside it.") : path == "create" ? (info?.billed == true ? "Creating this computer starts billing with the provider." : "Download Linux and allocate disk space on this Mac.") : path == "provider" ? "Agents will use the selected provider for future computer work." : (info?.sleepNote ?? ""))
        }
    }
}
struct NativeSettings: View {
    @EnvironmentObject private var model:Model
    @Environment(\.dismiss) private var dismiss
    @State private var tab:String
    init(initial:String = "Permissions") { _tab = State(initialValue:initial == "Memory" ? "Permissions" : initial) }
    let groups = [
        ("Agent Controls",["Permissions","Orchestrator","Curator","Connected apps","Computer","Devices","Secrets"]),
        ("Activity & Knowledge",["History","Usage","Related"]),
        ("This installation",["Account","Platform","Runtime"])
    ]
    let blurbs = [
        "Permissions":"Autonomy presets, always-allow terminal/tools, and standing rules",
        "Orchestrator":"Two-model Planner + Executor pairing",
        "Curator":"Background skill maintenance, pruning, consolidation and rollback",
        "Connected apps":"Apps your agents can use on your behalf",
        "Computer":"Where agents browse and run commands",
        "Devices":"Cross-device clients, Tailscale mesh and paired SSH machines",
        "Secrets":"Passwords, API keys and Keychain credentials",
        "Related":"How your projects, decisions, chats and documents connect",
        "History":"Every change and who made it",
        "Usage":"Tokens, time and cost",
        "Account":"Sign-in and appearance",
        "Platform":"Keys for the services Kano Bot is built on",
        "Runtime":"Hermes and diagnostics"
    ]
    func navigation(_ title:String) -> some View { DetailNavButton(title:title,selected:tab == title) { tab = title } }
    var openBrainButton: some View {
        Button {
            model.destination = "Brain"
            dismiss()
        } label: {
            HStack(spacing: 6) {
                Text("Open Second Brain")
                Spacer()
                Image(systemName: "arrow.up.right").font(.system(size: 11))
            }
            .font(.system(size: 12.5, design: .monospaced))
            .padding(.horizontal, 10).padding(.vertical, 7)
            .foregroundStyle(.secondary)
            .background(Color.floating)
            .border(Color.primary.opacity(0.25))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
    }
    @ViewBuilder var pane:some View {
        switch tab {
        case "Orchestrator": OrchestratorSettingsView()
        case "Curator": CuratorSettingsView()
        case "Connected apps": ConnectedAppsView()
        case "Computer": ScrollView { NativeComputer().padding(16).detailSurface().padding(2) }
        case "Devices": DevicesSettingsView()
        case "Account": AccountPanel()
        default: Administration(section:tab).id(tab)
        }
    }
    var body:some View {
        GeometryReader { geo in
            let narrow = geo.size.width < 620
            VStack(alignment:.leading,spacing:0) {
                VStack(alignment:.leading,spacing:3) {
                    Text(tab == "Account" ? "General" : tab == "Permissions" ? "Permissions & Autonomy" : tab).font(.system(size:19,weight:.semibold)); Text(blurbs[tab] ?? "").font(.system(size:13)).foregroundStyle(.secondary)
                }.padding(.leading,narrow ? 16 : 28).padding(.trailing,narrow ? 56 : 68).padding(.vertical,16)
                Divider()
                if narrow {
                    ScrollViewReader { reader in ScrollView(.horizontal) { HStack(spacing:3) { ForEach(groups.flatMap(\.1),id:\.self) { title in navigation(title).fixedSize().id(title) } } }.scrollIndicators(.hidden).onAppear { reader.scrollTo(tab,anchor:.center) } }.padding(.horizontal,12).padding(.vertical,8)
                }
                HStack(alignment:.top,spacing:narrow ? 0 : 32) {
                    if !narrow { ScrollView { VStack(alignment:.leading,spacing:15) {
                        ForEach(groups,id:\.0) { group in VStack(alignment:.leading,spacing:1) {
                            Text("# " + group.0).accessibilityLabel(group.0).font(.system(size:10.5,weight:.medium,design:.monospaced)).foregroundStyle(.secondary).padding(.horizontal,10).padding(.bottom,4)
                            ForEach(group.1,id:\.self) { navigation($0) }
                            if group.0 == "Activity & Knowledge" { openBrainButton }
                        } }
                    }.padding(2) }.frame(width:210) }
                    pane.settingsTypography().frame(maxWidth:.infinity,maxHeight:.infinity,alignment:.topLeading)
                }.padding(.horizontal,narrow ? 16 : 26).padding(.top,narrow ? 4 : 22).frame(maxWidth:1120).frame(maxWidth:.infinity)
            }.background(Color.canvas)
        }
    }
}

struct AccountPanel:View {
    @EnvironmentObject private var model:Model
    @Environment(\.dismiss) private var dismiss
    @AppStorage("nativeAppearance") private var appearance = "System"
    @State private var current = ""
    @State private var next = ""
    @State private var confirmation = ""
    @State private var result = ""
    @State private var busy = false
    func credential(_ label:String,_ value:Binding<String>) -> some View {
        VStack(alignment:.leading,spacing:4) { Text(label).font(.system(size:13,weight:.medium)); SecureField("",text:value).accessibilityLabel(label) }
    }
    var body:some View {
        ScrollView {
            VStack(alignment:.leading,spacing:16) {
                VStack(alignment:.leading,spacing:10) {
                    Text("Appearance").font(.headline)
                    SquareSegments(label:"Theme",selection:Binding(get:{appearance},set:{ theme in
                        Task {
                            do { let _:Receipt = try await model.request("ui",["theme":theme.lowercased()],method:"PUT"); appearance = theme; await model.connect() }
                            catch { model.report(error) }
                        }
                    }),options:[("System","Match this device"),("Light","Light"),("Dark","Dark")])
                    Text("Dates and times are shown in " + model.timezoneIdentifier + " time.").foregroundStyle(.secondary)
                }
                Divider(); GoogleAccountPanel(); Divider()
                VStack(alignment:.leading,spacing:10) {
                    Text("Passphrase").font(.headline)
                    Text("Your passphrase also works when Google sign-in is unavailable.").foregroundStyle(.secondary)
                    credential("Current passphrase",$current)
                    ViewThatFits(in:.horizontal) {
                        HStack(alignment:.top,spacing:12) { credential("New passphrase",$next).frame(minWidth:155); credential("New passphrase again",$confirmation).frame(minWidth:155) }
                        VStack(alignment:.leading,spacing:8) { credential("New passphrase",$next); credential("New passphrase again",$confirmation) }
                    }
                    Text("At least 10 characters.").font(.caption).foregroundStyle(.secondary)
                    if !result.isEmpty { Text(result) }
                    Button("Change passphrase") {
                        busy = true
                        Task { defer { busy = false }
                            do { let _:Receipt = try await model.request("auth/passphrase",["current":current,"next":next]); current = ""; next = ""; confirmation = ""; result = "Passphrase changed." }
                            catch { model.report(error) }
                        }
                    }.disabled(busy || current.isEmpty || next.count < 10 || confirmation != next)
                    Button("Sign out of this app") {
                        busy = true
                        Task { defer { busy = false }
                            do { let _:Receipt = try await model.request("auth/logout",[:]); dismiss(); model.workspace = nil; await model.connect() }
                            catch { model.report(error) }
                        }
                    }.disabled(busy)
                }
                Divider(); Text("Using it from your iPhone").font(.headline); Text("With Tailscale configured, open this Mac’s private HTTPS address on your iPhone and sign in with the same passphrase.").foregroundStyle(.secondary)
                Divider(); Text("Welcome guide").font(.headline)
                Button("Show the welcome guide again") {
                    busy = true
                    Task { defer { busy = false }
                        do { let _:Receipt = try await model.request("onboarding/reopen",[:]); dismiss(); await model.connect() }
                        catch { model.report(error) }
                    }
                }.disabled(busy)
                Text("Kano Bot " + (model.workspace?.config.version ?? "")).font(.caption)
            }.frame(maxWidth:.infinity,alignment:.leading).padding(2).padding(.bottom,28)
        }
    }
}

struct ComputerPreferences:View {
    let options:Value
    @EnvironmentObject private var model:Model
    @Environment(\.dismiss) private var dismiss
    @State private var idle:Int
    @State private var wake:Bool
    @State private var cpus:Int
    @State private var memory:Int
    @State private var screens:Int
    @State private var busy = false
    init(options:Value) {
        self.options = options
        _idle = State(initialValue:Int(options["idleSuspendMinutes"].display) ?? 0)
        _wake = State(initialValue:options["autoWake"].display == "true")
        _cpus = State(initialValue:Int(options["local"]["cpus"].display) ?? 2)
        _memory = State(initialValue:Int(options["local"]["memoryGb"].display) ?? 4)
        _screens = State(initialValue:Int(options["local"]["maxScreens"].display) ?? 1)
    }
    var body:some View {
        Form {
            Text("Computer settings").font(.title2.bold())
            Toggle("Wake automatically",isOn:$wake)
            TextField("Idle minutes before sleep (0 disables)",value:$idle,format:.number)
            Stepper("Local CPU cores · " + String(cpus),value:$cpus,in:1...max(cpus,(Int(options["host"]["cores"].display) ?? 3)-2))
            Stepper("Local memory · " + String(memory) + " GB",value:$memory,in:2...max(memory,(Int(options["host"]["memoryGb"].display) ?? 4)/2))
            Text("CPU and memory apply when you next set up a local computer.").font(.caption).foregroundStyle(.secondary)
            Stepper("Local desktops · " + String(screens),value:$screens,in:1...4)
            HStack { Button("Cancel") { dismiss() }.keyboardShortcut(.cancelAction); Spacer(); Button("Save") {
                busy = true; Task { defer { busy = false }; do {
                    let _:Receipt = try await model.request("computer/settings",["idleSuspendMinutes":idle,"autoWake":wake,"localCpus":cpus,"localMemoryGb":memory,"localMaxScreens":screens],method:"PUT")
                    dismiss()
                } catch { model.report(error) } }
            }.buttonStyle(RoomControlStyle(primary:true)).keyboardShortcut(.defaultAction).disabled(busy || !(0...1440).contains(idle)) }
        }.formStyle(SquareForm()).settingsTypography().padding(22).background(Color.detailBody).frame(width:560)
    }
}
