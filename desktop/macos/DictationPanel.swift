import SwiftUI

/// What to do with a recording. The Mac and iPhone message boxes share this panel: while you dictate,
/// the message row becomes a timer and sound wave, with these three choices above it.
enum DictationChoice: String, CaseIterable, Hashable {
    case cancel, send, edit
    var label: String {
        switch self {
        case .cancel: "Cancel dictation"
        case .send: "Send dictation"
        case .edit: "Edit before sending"
        }
    }
    var symbol: String {
        switch self {
        case .cancel: "xmark"
        case .send: "arrow.up"
        case .edit: "square.and.pencil"
        }
    }
}

enum DictationText {
    static let unheard = "Kanto didn’t catch that. Try again."
    /// Adds dictated words to whatever was already typed.
    static func joined(_ draft: String, _ words: String) -> String {
        draft + (draft.isEmpty || draft.last?.isWhitespace == true ? "" : " ") + words
    }
    /// Loudness in decibels, as a bar height from 0 to 1.
    static func level(decibels: Float) -> Float { decibels.isFinite ? max(0, min(1, (decibels + 50) / 40)) : 0 }
    static func clock(_ seconds: Double) -> String {
        let whole = max(0, Int(seconds))
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }
}

/// Where each choice is on screen, so a finger still holding the microphone can slide onto one.
struct DictationFrames: PreferenceKey {
    static let defaultValue: [DictationChoice: CGRect] = [:]
    static func reduce(value: inout [DictationChoice: CGRect], nextValue: () -> [DictationChoice: CGRect]) {
        value.merge(nextValue()) { _, new in new }
    }
}

private struct DictationActions: View {
    let hot: DictationChoice?
    let ready: Bool
    let choose: (DictationChoice) -> Void

    private func fill(_ choice: DictationChoice) -> Color {
        switch choice {
        case .cancel: hot == choice ? .red : .floating
        case .send: Color.primary.opacity(hot == choice ? 0.7 : 1)
        case .edit: hot == choice ? Color.primary.opacity(0.25) : .floating
        }
    }
    private func ink(_ choice: DictationChoice) -> Color {
        choice == .send ? .canvas : choice == .cancel && hot == choice ? .white : .primary
    }

    var body: some View {
        HStack(spacing: 8) {
            ForEach(DictationChoice.allCases, id: \.self) { choice in
                Button { choose(choice) } label: {
                    Image(systemName: choice.symbol).font(.system(size: 15, weight: .bold))
                        .frame(maxWidth: .infinity).frame(height: 44)
                        .foregroundStyle(ink(choice).opacity(ready || choice == .cancel ? 1 : 0.4))
                        .background(fill(choice))
                        .background(Color.canvas)
                        .overlay(Rectangle().strokeBorder(Color.primary.opacity(0.3)))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(!ready && choice != .cancel)
                .accessibilityLabel(choice.label)
                .help(choice.label)
                .background(GeometryReader { box in
                    Color.clear.preference(key: DictationFrames.self, value: [choice: box.frame(in: .global)])
                })
            }
        }
    }
}

/// Elapsed time and a scrolling wave of square pixels. It keeps its last shape while the words are worked out.
private struct DictationWave: View {
    let transcribing: Bool
    let sample: @MainActor () -> (level: Float, seconds: Double)
    @State private var levels: [Float] = []
    @State private var seconds = 0.0

    var body: some View {
        HStack(spacing: 14) {
            Text(DictationText.clock(seconds)).font(.system(size: 14, design: .monospaced)).monospacedDigit()
                .foregroundStyle(.secondary)
            Canvas { context, size in
                let pitch: CGFloat = 7, side: CGFloat = 3
                for i in 0..<max(0, Int(size.width / pitch)) {
                    let level = i < levels.count ? CGFloat(levels[levels.count - 1 - i]) : 0
                    let height = side + (min(size.height, 26) - side) * level
                    let bar = CGRect(x: size.width - CGFloat(i) * pitch - side, y: (size.height - height) / 2, width: side, height: height)
                    context.fill(Path(bar), with: .style(.primary.opacity(level > 0.08 ? 0.85 : 0.4)))
                }
            }
            .opacity(transcribing ? 0.45 : 1)
            if transcribing { ProgressView().controlSize(.small) }
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(transcribing ? "Turning your words into text" : "Recording")
        .task(id: transcribing) {
            guard !transcribing else { return }
            while !Task.isCancelled {
                let now = sample()
                levels.append(now.level)
                if levels.count > 400 { levels.removeFirst(200) }
                seconds = now.seconds
                try? await Task.sleep(for: .milliseconds(100))
            }
        }
    }
}

private struct DictationRise: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var still
    let recording: Bool
    let ready: Bool
    let hot: DictationChoice?
    let maxWidth: CGFloat
    let choose: (DictationChoice) -> Void
    func body(content: Content) -> some View {
        content.overlay(alignment: .top) {
            ZStack(alignment: .bottom) {
                if recording {
                    DictationActions(hot: hot, ready: ready, choose: choose)
                        .frame(maxWidth: maxWidth)
                        .padding(.horizontal, 16).padding(.top, 22).padding(.bottom, 2)
                        .frame(maxWidth: .infinity)
                        .background(LinearGradient(colors: [Color.canvas.opacity(0), .canvas], startPoint: .top, endPoint: .center).allowsHitTesting(false))
                        .transition(still ? .opacity : .scale(scale: 0.5, anchor: .bottom).combined(with: .opacity))
                }
            }
            .animation(.snappy(duration: 0.2), value: recording)
            .alignmentGuide(.top) { $0[.bottom] }
        }
    }
}

extension View {
    /// Shows the timer and wave in place of the message row. The row stays in place underneath, so a
    /// finger that is still holding its microphone button keeps its touch.
    func dictationWave(active: Bool, transcribing: Bool, sample: @escaping @MainActor () -> (level: Float, seconds: Double)) -> some View {
        opacity(active ? 0.011 : 1).accessibilityHidden(active)
            .overlay { if active { DictationWave(transcribing: transcribing, sample: sample) } }
    }
    /// `ready` is false while the microphone is still opening; until then only Cancel works.
    /// The three choices, floating just above the message box so the conversation does not move.
    func dictationActions(recording: Bool, ready: Bool = true, hot: DictationChoice? = nil, maxWidth: CGFloat, choose: @escaping (DictationChoice) -> Void) -> some View {
        modifier(DictationRise(recording: recording, ready: ready, hot: hot, maxWidth: maxWidth, choose: choose))
    }
}
