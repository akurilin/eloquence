import AVFoundation

struct AudioChunk: Sendable {
    let samples: [Float]
    let capturedAt: Date
}

// The tap owns its converter. Only copied, mono samples leave the audio callback.
@MainActor
final class Microphone {
    private let engine = AVAudioEngine()
    private var continuation: AsyncThrowingStream<AudioChunk, Error>.Continuation?
    private var hasTap = false

    // Ask before connecting so the prompt cannot hold an idle AssemblyAI session open.
    static func requestPermission() async throws {
        guard await AVAudioApplication.requestRecordPermission() else {
            throw PrototypeError.message("Allow microphone access in Settings to record speech.")
        }
    }

    func start() async throws -> AsyncThrowingStream<AudioChunk, Error> {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .measurement, options: [.defaultToSpeaker])
        try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
        try session.setActive(true)
        if let builtIn = session.availableInputs?.first(where: { $0.portType == .builtInMic }) {
            try session.setPreferredInput(builtIn)
        }
        let node = engine.inputNode
        let source = node.outputFormat(forBus: 0)
        guard source.sampleRate > 0, source.channelCount > 0,
              let target = AVAudioFormat(commonFormat: .pcmFormatFloat32,
                                        sampleRate: PrototypeConfig.sampleRate,
                                        channels: PrototypeConfig.channelCount, interleaved: false),
              let converter = AVAudioConverter(from: source, to: target) else {
            throw PrototypeError.message("The microphone format is not supported.")
        }
        let pair = AsyncThrowingStream<AudioChunk, Error>.makeStream(
            bufferingPolicy: .bufferingOldest(PrototypeConfig.queuedAudioChunks)
        )
        continuation = pair.continuation
        let sink = pair.continuation
        node.installTap(onBus: 0, bufferSize: PrototypeConfig.tapFrames, format: source) { buffer, _ in
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * target.sampleRate / source.sampleRate)) + 1
            guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: converted, error: &error) { _, status in
                if supplied { status.pointee = .noDataNow; return nil }
                supplied = true
                status.pointee = .haveData
                return buffer
            }
            if let error { sink.finish(throwing: error); return }
            guard converted.frameLength > 0, let channel = converted.floatChannelData?[0] else { return }
            let samples = Array(UnsafeBufferPointer(start: channel, count: Int(converted.frameLength)))
            if case .dropped = sink.yield(AudioChunk(samples: samples, capturedAt: Date())) {
                sink.finish(throwing: PrototypeError.message("Audio processing fell behind. Stop and try again."))
            }
        }
        hasTap = true
        do {
            engine.prepare()
            try engine.start()
        } catch {
            stop()
            throw error
        }
        return pair.stream
    }

    func stop() {
        engine.stop()
        if hasTap { engine.inputNode.removeTap(onBus: 0); hasTap = false }
        continuation?.finish()
        continuation = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}
