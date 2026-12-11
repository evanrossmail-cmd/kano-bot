import SwiftUI

// One read-only connection per visible desktop. The existing relay authenticates
// the session, negotiates with the VM and separately gates every keyboard/mouse event.
@MainActor final class DesktopScreen: ObservableObject {
    @Published var image: NSImage?
    @Published var status = "Connecting…"
    @Published var controlling = false
    private var ws: URLSessionWebSocketTask?
    private(set) var width = 0, height = 0
    private func send(_ bytes:[UInt8]) async throws {
        guard let ws else { throw URLError(.networkConnectionLost) }
        try await ws.send(.data(Data(bytes)))
    }
    private nonisolated static func u16(_ data:Data,_ index:Int) -> Int { Int(data[index]) << 8 | Int(data[index+1]) }
    private nonisolated static func u32(_ data:Data,_ index:Int) -> Int { u16(data,index) << 16 | u16(data,index+2) }
    private nonisolated static func pair(_ n:Int) -> [UInt8] { [UInt8(truncatingIfNeeded:n >> 8),UInt8(truncatingIfNeeded:n)] }
    func disconnect() { ws?.cancel(with:.goingAway,reason:nil) }
    private nonisolated static func runRFB(
        socket: URLSessionWebSocketTask,
        onSize: @MainActor @Sendable @escaping (Int, Int) -> Void,
        onFrame: @MainActor @Sendable @escaping (CGImage, Int, Int) -> Void
    ) async throws {
        var buffer = Data()
        var cursor = 0
        func read(_ count:Int) async throws -> Data {
            guard count >= 0, count <= 32_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
            while buffer.count - cursor < count {
                try Task.checkCancellation()
                guard case .data(let part) = try await socket.receive() else { throw URLError(.networkConnectionLost) }
                if cursor > 0 && (cursor == buffer.count || cursor >= 65_536) {
                    if cursor == buffer.count {
                        buffer.removeAll(keepingCapacity: true)
                    } else {
                        buffer.removeFirst(cursor)
                    }
                    cursor = 0
                }
                buffer.append(part)
            }
            let result = buffer.subdata(in: cursor..<(cursor + count))
            cursor += count
            if cursor == buffer.count {
                buffer.removeAll(keepingCapacity: true)
                cursor = 0
            } else if cursor >= 262_144 {
                buffer.removeFirst(cursor)
                cursor = 0
            }
            return result
        }
        func write(_ bytes:[UInt8]) async throws {
            try await socket.send(.data(Data(bytes)))
        }
        guard try await read(12) == Data("RFB 003.008\n".utf8) else { throw URLError(.badServerResponse) }
        try await write(Array("RFB 003.008\n".utf8))
        guard try await read(2) == Data([1,1]) else { throw URLError(.userAuthenticationRequired) }
        try await write([1])
        guard try await read(4) == Data(repeating:0,count:4) else { throw URLError(.userAuthenticationRequired) }
        try await write([1])
        let initData = try await read(24)
        let width = u16(initData,0), height = u16(initData,2)
        guard width > 0, height > 0, width * height <= 8_000_000 else { throw URLError(.dataLengthExceedsMaximum) }
        _ = try await read(u32(initData,20))
        await onSize(width, height)
        var pixels = Data(count:width*height*4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue:CGImageAlphaInfo.noneSkipLast.rawValue)
        // 32-bit little endian true colour, RGBX in memory, raw rectangles.
        try await write([0,0,0,0,32,24,0,1,0,255,0,255,0,255,0,8,16,0,0,0])
        try await write([2,0,0,1,0,0,0,0])
        let region = [UInt8](repeating:0,count:4) + pair(width) + pair(height)
        try await write([3,0]+region)
        while !Task.isCancelled {
            let type = try await read(1)[0]
            if type == 2 { continue } // bell
            if type == 3 { let header = try await read(7); _ = try await read(u32(header,3)); continue }
            guard type == 0 else { throw URLError(.cannotDecodeContentData) }
            let header = try await read(3)
            for _ in 0..<u16(header,1) {
                let r = try await read(12)
                let x = u16(r,0), y = u16(r,2), w = u16(r,4), h = u16(r,6)
                guard u32(r,8) == 0, x+w <= width, y+h <= height else { throw URLError(.cannotDecodeContentData) }
                let rowBytes = w * 4
                let block = try await read(rowBytes * h)
                let strideBytes = width * 4
                pixels.withUnsafeMutableBytes { dstBuf in
                    block.withUnsafeBytes { srcBuf in
                        guard let dstBase = dstBuf.baseAddress, let srcBase = srcBuf.baseAddress else { return }
                        for row in 0..<h {
                            let dstOffset = (y + row) * strideBytes + x * 4
                            let srcOffset = row * rowBytes
                            memcpy(dstBase.advanced(by: dstOffset), srcBase.advanced(by: srcOffset), rowBytes)
                        }
                    }
                }
            }
            guard let provider = CGDataProvider(data:pixels as CFData),
                  let cg = CGImage(width:width,height:height,bitsPerComponent:8,bitsPerPixel:32,bytesPerRow:width*4,space:colorSpace,bitmapInfo:bitmapInfo,provider:provider,decode:nil,shouldInterpolate:true,intent:.defaultIntent) else { throw URLError(.cannotDecodeContentData) }
            await onFrame(cg, width, height)
            try await write([3,1]+region)
        }
    }
    func connect(_ agent:Agent,_ model:Model) async {
        guard var address = URLComponents(url:model.endpoint("agents/\(agent.id)/screen"),resolvingAgainstBaseURL:true) else {
            status = "Invalid screen address."
            return
        }
        address.scheme = address.scheme == "https" ? "wss" : "ws"
        guard let url = address.url else {
            status = "Invalid screen address."
            return
        }
        var req = URLRequest(url:url)
        req.allHTTPHeaderFields = HTTPCookie.requestHeaderFields(with:HTTPCookieStorage.shared.cookies(for:model.endpoint("agents")) ?? [])
        req.setValue("binary",forHTTPHeaderField:"Sec-WebSocket-Protocol")
        let socket = URLSession.shared.webSocketTask(with:req)
        socket.maximumMessageSize = 32_000_000
        ws = socket; image = nil; status = "Connecting…"; socket.resume()
        defer {
            socket.cancel(with:.goingAway,reason:nil)
            if ws === socket { ws = nil; image = nil }
        }
        do {
            try await Self.runRFB(
                socket: socket,
                onSize: { [weak self] w, h in
                    guard let self, self.ws === socket else { return }
                    self.width = w; self.height = h
                },
                onFrame: { [weak self] cg, w, h in
                    guard let self, self.ws === socket else { return }
                    self.image = NSImage(cgImage:cg,size:NSSize(width:w,height:h))
                    if self.status != "Live" { self.status = "Live" }
                }
            )
        } catch { if !Task.isCancelled, ws === socket { status = error.localizedDescription } }
    }
    func pointer(_ x:CGFloat,_ y:CGFloat,buttons:UInt8) async throws {
        guard controlling, width > 0, height > 0 else { return }
        try await send([5,buttons]+Self.pair(max(0,min(width-1,Int(x*CGFloat(width)))))+Self.pair(max(0,min(height-1,Int(y*CGFloat(height))))))
    }
    func key(_ symbol:UInt32,down:Bool) async throws {
        guard controlling else { return }
        try await send([4,down ? 1 : 0,0,0] + [24,16,8,0].map { UInt8(truncatingIfNeeded:symbol >> $0) })
    }
    func typeText(_ text:String) async throws {
        guard controlling else { return }
        for char in text.unicodeScalars {
            let v = char.value == 10 ? 0xff0d : char.value > 255 ? 0x01000000 | char.value : char.value
            let key = [UInt8(truncatingIfNeeded:v >> 24),UInt8(truncatingIfNeeded:v >> 16),UInt8(truncatingIfNeeded:v >> 8),UInt8(truncatingIfNeeded:v)]
            try await send([4,1,0,0]+key); try await send([4,0,0,0]+key)
        }
    }
}
struct DesktopPresentation {
    let screen:DesktopScreen
    let changeControl:() async throws -> Void
}

struct AgentScreen: View {
    let agent:Agent
    @EnvironmentObject var model:Model
    @StateObject private var screen = DesktopScreen()
    @State private var watching = false
    @State private var text = ""
    @State private var switching = false
    private func closeExpandedDesktop() {
        if model.expandedDesktop?.screen === screen { model.expandedDesktop = nil }
    }
    func applyControl(_ state:NativeComputer.Snapshot.State) {
        guard let local = state.screens.first(where:{$0.string("agentId") == agent.id}) else { screen.controlling = false; return }
        screen.controlling = state.control.contains { $0.string("screenId") == local.string("screenId") && $0.string("owner") == "owner" }
    }
    func changeControl() async throws {
        guard !switching else { return }
        switching = true
        defer { switching = false }
        let action = screen.controlling ? "handback" : "takeover"
        let state:NativeComputer.Snapshot.State = try await model.request("agents/\(agent.id)/" + action,[:])
        applyControl(state)
    }
    var body: some View {
        VStack(alignment:.leading) {
            NativeComputer(compact:true) { state in
                if !switching { applyControl(state) }
            }
            if ["remote","host"].contains(agent.execTarget) {
                Toggle("View desktop",isOn:$watching)
                if watching {
                    Text(screen.status).font(.caption)
                    if screen.image != nil {
                        DesktopPicture(screen:screen,report:{model.error = $0})
                        Button("Full screen") {
                            model.expandedDesktop = DesktopPresentation(screen:screen,changeControl:changeControl)
                        }
                        Button(screen.controlling ? "Hand back" : "Take control") {
                            Task { do { try await changeControl() } catch { model.report(error) } }
                        }.disabled(switching)
                        if screen.controlling { TextField("Type on desktop",text:$text).onSubmit {
                            let entry = text
                            guard !entry.isEmpty else { return }
                            text = ""
                            Task { do { try await screen.typeText(entry+"\n") } catch { model.report(error) } }
                        } }
                    }
                }
            }
        }.task(id:watching) { if watching { await screen.connect(agent,model) } }
        .onChange(of:watching) { _,value in if !value { closeExpandedDesktop(); screen.disconnect() } }
        .onDisappear { closeExpandedDesktop(); screen.disconnect() }
    }
}

private struct DesktopPicture:View {
    @ObservedObject var screen:DesktopScreen
    let report:(String)->Void
    var body:some View {
        if let image = screen.image {
            Image(nsImage:image).resizable().aspectRatio(contentMode:.fit).overlay {
                if screen.controlling { DesktopInput(screen:screen,report:report) }
            }
        } else { Text(screen.status) }
    }
}
struct FullDesktop:View {
    @ObservedObject var screen:DesktopScreen
    let changeControl:() async throws -> Void
    @State private var pending = false
    @State private var error = ""
    let report:(String)->Void
    let close:()->Void
    var body:some View {
        VStack(spacing:4) {
            HStack {
                Text(screen.controlling ? "You have control" : "Viewing desktop")
                Spacer()
                Button(screen.controlling ? "Hand back" : "Take control") {
                    pending = true; error = ""
                    Task {
                        defer { pending = false }
                        do { try await changeControl() } catch { self.error = error.localizedDescription }
                    }
                }.disabled(pending || screen.image == nil)
                Button("Return to chat",action:close).keyboardShortcut(.cancelAction)
            }
                .padding(8)
            if !error.isEmpty { Text(error).foregroundStyle(.secondary) }
            DesktopPicture(screen:screen,report:report).frame(maxWidth:.infinity,maxHeight:.infinity)
        }.background(Color.canvas)
    }
}
