import AVFoundation
import CoreAudio

/// Short recordings for push to talk and dictation.
///
/// Bluetooth headphones (AirPods and the like) are a poor microphone for this: the moment an app
/// starts recording, macOS switches them into headset mode, which takes a second or more and drops
/// their sound quality while it lasts. A short clip then comes back mostly silent. So when the
/// Mac's input is Bluetooth and the owner hasn't said otherwise, the built-in microphone is used.
enum MicChoice: String, CaseIterable, Hashable {
    case builtInWithHeadphones, system
    var title: String { self == .builtInWithHeadphones ? "Built-in with headphones" : "Same as macOS" }
    var detail: String {
        self == .builtInWithHeadphones
            ? "When AirPods or other Bluetooth headphones are the Mac's microphone, Kanto listens through the built-in one instead. No delay, and your headphones keep their sound quality."
            : "Kanto always listens through the microphone chosen in System Settings → Sound."
    }
    static let key = "kano.mic.choice"
    static var current: MicChoice { MicChoice(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .builtInWithHeadphones }
}

enum MicDevices {
    private static func uint32(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector) -> UInt32? {
        var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var value: UInt32 = 0, size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr ? value : nil
    }
    static var defaultInput: AudioDeviceID? {
        uint32(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultInputDevice).flatMap { $0 == 0 ? nil : $0 }
    }
    static var defaultOutput: AudioDeviceID? {
        uint32(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyDefaultOutputDevice).flatMap { $0 == 0 ? nil : $0 }
    }
    /// Sound is going to Bluetooth headphones, so the microphone cannot hear it (no echo to cancel).
    static var headphonesOut: Bool { defaultOutput.map(isBluetooth) ?? false }
    static func transport(_ id: AudioDeviceID) -> UInt32 { uint32(id, kAudioDevicePropertyTransportType) ?? 0 }
    static func hasInput(_ id: AudioDeviceID) -> Bool {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyStreamConfiguration, mScope: kAudioDevicePropertyScopeInput, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(id, &address, 0, nil, &size) == noErr, size > 0 else { return false }
        let list = UnsafeMutableRawPointer.allocate(byteCount: Int(size), alignment: MemoryLayout<AudioBufferList>.alignment)
        defer { list.deallocate() }
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, list) == noErr else { return false }
        return UnsafeMutableAudioBufferListPointer(list.assumingMemoryBound(to: AudioBufferList.self)).contains { $0.mNumberChannels > 0 }
    }
    static var all: [AudioDeviceID] {
        var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDevices, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var size: UInt32 = 0
        guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { return [] }
        var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
        guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids) == noErr else { return [] }
        return ids
    }
    static func isBluetooth(_ id: AudioDeviceID) -> Bool {
        let t = transport(id)
        return t == kAudioDeviceTransportTypeBluetooth || t == kAudioDeviceTransportTypeBluetoothLE
    }
    /// The device's UID, which is also its AVCaptureDevice uniqueID.
    static func uid(_ id: AudioDeviceID) -> String? {
        var address = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyDeviceUID, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
        var cf: Unmanaged<CFString>?
        var size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        guard AudioObjectGetPropertyData(id, &address, 0, nil, &size, &cf) == noErr else { return nil }
        return cf?.takeRetainedValue() as String?
    }
    static var builtInInput: AudioDeviceID? { all.first { transport($0) == kAudioDeviceTransportTypeBuiltIn && hasInput($0) } }

    /// The device to record from, or nil to leave macOS's choice alone.
    static func preferred(_ choice: MicChoice = .current) -> AudioDeviceID? {
        guard choice == .builtInWithHeadphones, let current = defaultInput, isBluetooth(current) else { return nil }
        return builtInInput
    }
}

/// Records one clip from one microphone and writes it as an .m4a when it stops.
///
/// AVCaptureSession, not AVAudioEngine: an engine is tied to the Mac's output device too, so with
/// AirPods it reconfigures and silently stops about a second in, even when recording from the
/// built-in microphone. A capture session opens only the microphone it is given.
final class MicRecorder: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    struct Clip { let url: URL; let seconds: Double; let peak: Int16; let usedBuiltIn: Bool }
    private let session = AVCaptureSession()
    private let output = AVCaptureAudioDataOutput()
    private let control = DispatchQueue(label: "kano.mic.control")
    private let data = DispatchQueue(label: "kano.mic.data")
    private let lock = NSLock()
    private var samples = [Int16]()
    private var rate: Double = 24000
    private var peak: Int16 = 0
    private var recent: Int16 = 0
    private var started = false
    private let choice: MicChoice
    private(set) var usedBuiltIn = false
    /// Called once, on the main actor, when the microphone is actually delivering sound.
    var onLive: (@MainActor () -> Void)?
    /// Live: each chunk of 24 kHz mono samples as it arrives, on the capture queue. When set,
    /// nothing is kept for a clip.
    var onChunk: (([Int16]) -> Void)?

    init(choice: MicChoice = .current) { self.choice = choice }

    func start() throws {
        var device: AVCaptureDevice?
        if let id = MicDevices.preferred(choice), let uid = MicDevices.uid(id), let builtIn = AVCaptureDevice(uniqueID: uid) {
            device = builtIn; usedBuiltIn = true
        }
        guard let mic = device ?? AVCaptureDevice.default(for: .audio) else {
            throw NSError(domain: "Kanto", code: 1, userInfo: [NSLocalizedDescriptionKey: "No microphone is connected."])
        }
        let input = try AVCaptureDeviceInput(device: mic)
        session.beginConfiguration()
        guard session.canAddInput(input), session.canAddOutput(output) else {
            session.commitConfiguration()
            throw NSError(domain: "Kanto", code: 1, userInfo: [NSLocalizedDescriptionKey: "The microphone is not available."])
        }
        session.addInput(input)
        output.audioSettings = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 24000, AVNumberOfChannelsKey: 1,
                                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false]
        output.setSampleBufferDelegate(self, queue: data)
        session.addOutput(output)
        session.commitConfiguration()
        let session = self.session
        control.async { session.startRunning() } // can take a moment; never on the main thread
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let block = CMSampleBufferGetDataBuffer(sampleBuffer),
              let asbd = CMSampleBufferGetFormatDescription(sampleBuffer).flatMap({ CMAudioFormatDescriptionGetStreamBasicDescription($0)?.pointee }) else { return }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 0 else { return }
        var bytes = [UInt8](repeating: 0, count: length)
        guard CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: &bytes) == kCMBlockBufferNoErr else { return }
        // Asked for 16-bit mono; cope with float or several channels in case macOS hands over something else.
        let channels = max(1, Int(asbd.mChannelsPerFrame))
        let isFloat = asbd.mFormatFlags & kAudioFormatFlagIsFloat != 0
        var chunk = [Int16]()
        bytes.withUnsafeBytes { raw in
            if isFloat && asbd.mBitsPerChannel == 32 {
                let f = raw.bindMemory(to: Float.self)
                chunk = stride(from: 0, to: f.count, by: channels).map { Int16(max(-1, min(1, f[$0])) * 32767) }
            } else if asbd.mBitsPerChannel == 16 {
                let i = raw.bindMemory(to: Int16.self)
                chunk = channels == 1 ? Array(i) : stride(from: 0, to: i.count, by: channels).map { i[$0] }
            }
        }
        guard !chunk.isEmpty else { return }
        if let stream = onChunk {
            let r = asbd.mSampleRate > 0 ? asbd.mSampleRate : 24000
            stream(r == 24000 ? chunk : Self.resample(chunk, from: r))
            return
        }
        var loud: Int16 = 0
        for s in chunk { let a = s == .min ? .max : abs(s); if a > loud { loud = a } }
        lock.lock()
        rate = asbd.mSampleRate > 0 ? asbd.mSampleRate : 24000
        samples.append(contentsOf: chunk)
        if loud > peak { peak = loud }
        if loud > recent { recent = loud }
        // Bluetooth headsets send pure digital silence while they switch modes; that is not "live" yet.
        let first = !started && loud > 0
        if loud > 0 { started = true }
        lock.unlock()
        if first, let live = onLive { Task { @MainActor in live() } }
    }

    /// The loudest sample since the last call, in decibels below full scale, for the sound wave.
    func takeLevel() -> Float {
        lock.lock(); defer { lock.unlock() }
        let loud = recent
        recent = 0
        return loud > 0 ? 20 * log10(Float(loud) / 32767) : -160
    }

    func cancel() {
        let session = self.session
        control.sync { if session.isRunning { session.stopRunning() } }
        data.sync {} // let buffers already on their way land
    }

    /// Stops and writes the clip. Throws if no sound ever arrived from the microphone.
    func stop() throws -> Clip {
        cancel()
        lock.lock(); let pcm = samples, loudest = peak, sampleRate = rate; lock.unlock()
        guard !pcm.isEmpty else { throw NSError(domain: "Kanto", code: 2, userInfo: [NSLocalizedDescriptionKey: "The microphone did not start."]) }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("kano-mic-\(UUID().uuidString).m4a")
        guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: false),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(pcm.count)), let dest = buffer.int16ChannelData?[0] else { throw CocoaError(.fileWriteUnknown) }
        buffer.frameLength = AVAudioFrameCount(pcm.count)
        pcm.withUnsafeBufferPointer { dest.update(from: $0.baseAddress!, count: pcm.count) }
        do {
            let file = try AVAudioFile(forWriting: url, settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 48000],
                                       commonFormat: .pcmFormatInt16, interleaved: false)
            try file.write(from: buffer)
        }
        return Clip(url: url, seconds: Double(pcm.count) / sampleRate, peak: loudest, usedBuiltIn: usedBuiltIn)
    }

    /// Linear resampling to 24 kHz, for the rare microphone that ignores the requested rate.
    static func resample(_ x: [Int16], from rate: Double) -> [Int16] {
        let n = Int(Double(x.count) * 24000 / rate)
        guard n > 0, x.count > 1 else { return [] }
        let step = rate / 24000
        return (0..<n).map { i in
            let t = Double(i) * step, j = min(Int(t), x.count - 2), f = t - Double(j)
            return Int16(Double(x[j]) * (1 - f) + Double(x[j + 1]) * f)
        }
    }

    /// Below this the clip is silence or room hiss: about -40 dBFS.
    static let quiet: Int16 = 330
}
