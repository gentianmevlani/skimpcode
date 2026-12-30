// On-device speech to text with Apple's SpeechTranscriber (macOS 26+).
// Modes:
//   1. One-shot file: islx-speech-to-text clip.wav
//      Prints the transcript. Exit 2 means this Mac cannot do it (older macOS or English model not installed).
//   2. Timed transcript: islx-speech-to-text --timed clip.wav
//      Prints JSON array of { "startSec": Double, "endSec": Double, "text": String } for frame-accurate captions.
//   3. Streaming NDJSON daemon: islx-speech-to-text --stream [sampleRate]
//      Reads JSON lines on stdin:
//        {"op":"audio","pcm":"<base64 little-endian Int16 mono>"}
//        {"op":"end"}   -> finalizes current utterance and emits {"type":"final","text":"..."}
//        {"op":"reset"} -> aborts current utterance and readies the next one
//      Emits JSON lines on stdout:
//        {"type":"ready"}
//        {"type":"partial","text":"..."}
//        {"type":"final","text":"..."}
// Never downloads a model and never opens the microphone.
import AVFoundation
import Foundation
import Speech

func emitLine(_ obj: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj, options: []),
          var line = String(data: data, encoding: .utf8) else { return }
    line.append("\n")
    FileHandle.standardOutput.write(Data(line.utf8))
}

#if compiler(>=6.2)
/// The transcript, or nil when this Mac has no installed English model.
@available(macOS 26.0, *)
func transcript(of clip: URL) async throws -> String? {
    guard SpeechTranscriber.isAvailable,
          let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")),
          await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) else { return nil }
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    async let text = transcriber.results.reduce(into: "") { $0 += String($1.text.characters) }
    let file = try AVAudioFile(forReading: clip)
    if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    return try await text
}

/// On-device timed speech segments for frame-accurate captions (Final Cut Pro expert).
@available(macOS 26.0, *)
func timedTranscript(of clip: URL) async throws -> [[String: Any]]? {
    guard SpeechTranscriber.isAvailable,
          let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")),
          await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) else { return nil }
    let transcriber = SpeechTranscriber(
        locale: locale,
        transcriptionOptions: [],
        reportingOptions: [],
        attributeOptions: [.audioTimeRange]
    )
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    async let segments: [[String: Any]] = {
        var out: [[String: Any]] = []
        for try await res in transcriber.results {
            var emittedRuns = false
            for run in res.text.runs {
                let piece = String(res.text[run.range].characters).trimmingCharacters(in: .whitespacesAndNewlines)
                if piece.isEmpty { continue }
                if let tr = run.audioTimeRange {
                    let s = tr.start.seconds
                    let d = tr.duration.seconds
                    if s.isFinite && d.isFinite && d > 0 {
                        out.append(["startSec": s, "endSec": s + d, "text": piece])
                        emittedRuns = true
                    }
                }
            }
            if !emittedRuns {
                let full = String(res.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                let s = res.range.start.seconds
                let d = res.range.duration.seconds
                if !full.isEmpty && s.isFinite && d.isFinite && d > 0 {
                    out.append(["startSec": s, "endSec": s + d, "text": full])
                }
            }
        }
        return out
    }()
    let file = try AVAudioFile(forReading: clip)
    if let last = try await analyzer.analyzeSequence(from: file) {
        try await analyzer.finalizeAndFinish(through: last)
    } else {
        await analyzer.cancelAndFinishNow()
    }
    return try await segments
}

@available(macOS 26.0, *)
final class StreamingUtterance {
    private let locale: Locale
    private let inputFormat: AVAudioFormat
    private var targetFormat: AVAudioFormat?
    private var converter: AVAudioConverter?
    private var continuation: AsyncStream<AnalyzerInput>.Continuation?
    private var analyzer: SpeechAnalyzer?
    private var resultsTask: Task<String, Error>?
    private var analyzeTask: Task<Void, Error>?

    init(locale: Locale, sampleRate: Double) throws {
        self.locale = locale
        guard let fmt = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: sampleRate, channels: 1, interleaved: true) else {
            throw NSError(domain: "islx-stt", code: 1, userInfo: [NSLocalizedDescriptionKey: "Invalid PCM16 format"])
        }
        self.inputFormat = fmt
    }

    func startIfNeeded() async throws {
        if analyzer != nil { return }
        let transcriber = SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults],
            attributeOptions: []
        )
        let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) ?? inputFormat
        self.targetFormat = target
        self.converter = target == inputFormat ? nil : AVAudioConverter(from: inputFormat, to: target)

        var cont: AsyncStream<AnalyzerInput>.Continuation?
        let stream = AsyncStream<AnalyzerInput> { c in cont = c }
        self.continuation = cont

        let analyzer = SpeechAnalyzer(modules: [transcriber])
        self.analyzer = analyzer

        self.resultsTask = Task {
            var finalized = ""
            var latestVolatile = ""
            for try await res in transcriber.results {
                let piece = String(res.text.characters)
                if res.isFinal {
                    finalized += piece
                    latestVolatile = ""
                    let full = finalized.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !full.isEmpty { emitLine(["type": "partial", "text": full]) }
                } else {
                    latestVolatile = piece
                    let full = (finalized + latestVolatile).trimmingCharacters(in: .whitespacesAndNewlines)
                    if !full.isEmpty { emitLine(["type": "partial", "text": full]) }
                }
            }
            return (finalized + latestVolatile).trimmingCharacters(in: .whitespacesAndNewlines)
        }

        self.analyzeTask = Task {
            try await analyzer.start(inputSequence: stream)
        }
    }

    func push(pcmData: Data) async throws {
        let frames = UInt32(pcmData.count / 2)
        if frames == 0 { return }
        try await startIfNeeded()
        guard let inBuf = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: frames) else { return }
        inBuf.frameLength = frames
        pcmData.withUnsafeBytes { raw in
            if let dst = inBuf.int16ChannelData?[0], let src = raw.baseAddress {
                memcpy(dst, src, Int(frames) * 2)
            }
        }
        let bufferToSend: AVAudioPCMBuffer
        if let converter = converter, let target = targetFormat {
            let ratio = target.sampleRate / inputFormat.sampleRate
            let outCapacity = max(1, UInt32(ceil(Double(frames) * ratio)) + 32)
            guard let outBuf = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: outCapacity) else { return }
            var supplied = false
            var convErr: NSError?
            let status = converter.convert(to: outBuf, error: &convErr) { _, outStatus in
                if supplied {
                    outStatus.pointee = .noDataNow
                    return nil
                }
                supplied = true
                outStatus.pointee = .haveData
                return inBuf
            }
            if status == .error || outBuf.frameLength == 0 { return }
            bufferToSend = outBuf
        } else {
            bufferToSend = inBuf
        }
        continuation?.yield(AnalyzerInput(buffer: bufferToSend))
    }

    func finalize() async -> String {
        guard let analyzer = analyzer else { return "" }
        continuation?.finish()
        continuation = nil
        do {
            try await analyzer.finalizeAndFinishThroughEndOfInput()
        } catch {
            await analyzer.cancelAndFinishNow()
        }
        _ = try? await analyzeTask?.value
        let text = (try? await resultsTask?.value) ?? ""
        self.analyzer = nil
        self.resultsTask = nil
        self.analyzeTask = nil
        return text
    }

    func reset() async {
        continuation?.finish()
        continuation = nil
        if let analyzer = analyzer {
            await analyzer.cancelAndFinishNow()
        }
        resultsTask?.cancel()
        analyzeTask?.cancel()
        self.analyzer = nil
        self.resultsTask = nil
        self.analyzeTask = nil
    }
}

@available(macOS 26.0, *)
func runStreamDaemon(sampleRate: Double) async throws -> Int32 {
    guard SpeechTranscriber.isAvailable,
          let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")),
          await SpeechTranscriber.installedLocales.contains(where: { $0.identifier == locale.identifier }) else {
        return 2
    }
    let session = try StreamingUtterance(locale: locale, sampleRate: sampleRate)
    emitLine(["type": "ready"])

    for try await line in FileHandle.standardInput.bytes.lines {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { continue }
        guard let data = trimmed.data(using: .utf8),
              let msg = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let op = msg["op"] as? String else { continue }
        if op == "audio", let b64 = msg["pcm"] as? String, let pcm = Data(base64Encoded: b64) {
            try? await session.push(pcmData: pcm)
        } else if op == "end" {
            let text = await session.finalize()
            emitLine(["type": "final", "text": text])
        } else if op == "reset" {
            await session.reset()
        }
    }
    await session.reset()
    return 0
}
#endif

let args = CommandLine.arguments
if args.count == 3 && args[1] == "--timed" {
    #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
        do {
            guard let segments = try await timedTranscript(of: URL(fileURLWithPath: args[2])) else { exit(2) }
            let data = try JSONSerialization.data(withJSONObject: segments, options: [])
            if let json = String(data: data, encoding: .utf8) {
                print(json)
            }
            exit(0)
        } catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
    #endif
    exit(2)
}

if args.count >= 2 && args[1] == "--stream" {
    let rate = args.count >= 3 ? (Double(args[2]) ?? 24_000) : 24_000
    #if compiler(>=6.2)
    if #available(macOS 26.0, *) {
        do {
            let code = try await runStreamDaemon(sampleRate: rate)
            exit(code)
        } catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }
    #endif
    exit(2)
}

guard args.count == 2 else { exit(64) }
#if compiler(>=6.2)
if #available(macOS 26.0, *) {
    do {
        guard let text = try await transcript(of: URL(fileURLWithPath: args[1])) else { exit(2) }
        print(text)
        exit(0)
    } catch {
        FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
        exit(1)
    }
}
#endif
exit(2)
