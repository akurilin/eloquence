import Observation
import UIKit

@MainActor @Observable
final class SessionModel {
    private static let autosaveSeconds = 15.0
    nonisolated private static let decisionsURL = URL(string: "https://api.openai.com/v1/decisions")!
    nonisolated private static let decisionsTimeoutSeconds = 10.0
    nonisolated private static let httpOK = 200
    // The built-in key enables restart and context filler checks.
    private static let openAIKey: String? = {
        let key = Bundle.main.object(forInfoDictionaryKey: "OpenAIAPIKey") as? String
        return key?.isEmpty == false ? key : nil
    }()
    static var restartsAvailable: Bool { openAIKey != nil }
    static var contextualFillersAvailable: Bool { openAIKey != nil }

    enum Phase {
        case idle, starting, listening, stopping
    }

    var phase: Phase = .idle
    var status = "Ready"
    var errorMessage: String?
    var reading: Coach.Reading?
    var me: String?
    var isProvisional = false
    private var fillerChecksFailed = false
    private var pendingFillerChecks = 0
    var elapsed = 0.0
    // Word times count from the first audio sent, so the lanes measure "now" from here.
    var audioStartedAt: Date?
    private(set) var turns: [AssemblyAIStream.Turn] = []
    // Buzzes and fillers this session, oldest first; the view shows them newest first.
    private(set) var violations: [Coach.Event] = []
    // Display text for the setup phrase, from the shared JS.
    private(set) var phrase = ""

    @ObservationIgnored private let microphone = Microphone()
    @ObservationIgnored private let haptics = Haptics()
    @ObservationIgnored private var stream: AssemblyAIStream?
    @ObservationIgnored private var captureTask: Task<Void, Never>?
    @ObservationIgnored private var runID = UUID()
    @ObservationIgnored private var log: SessionLog?
    // One Coach per session; it keeps the turns, identity and buzz state.
    @ObservationIgnored private var coach = Coach(contextualFillers: SessionModel.contextualFillersAvailable)
    @ObservationIgnored private var autosaveTask: Task<Void, Never>?
    // Send both check types in order through one worker.
    @ObservationIgnored private var restartQueue: [Coach.DecisionCheck] = []
    @ObservationIgnored private var restartWorker: Task<Void, Never>?

    init() { phrase = coach.phrase }

    func start() async {
        guard phase == .idle else { return }
        let run = UUID()
        runID = run
        phase = .starting
        status = "Connecting…"
        errorMessage = nil
        reading = nil
        me = nil
        elapsed = 0
        audioStartedAt = nil
        turns = []
        violations = []
        isProvisional = false
        fillerChecksFailed = false
        pendingFillerChecks = 0
        coach = Coach(contextualFillers: Self.contextualFillersAvailable)
        dropRestartChecks()
        let log = SessionLog(coachConfigJSON: coach.configJSON)
        self.log = log
        UIApplication.shared.isIdleTimerDisabled = true
        do {
            try await Microphone.requestPermission()
            let stream = try await AssemblyAIStream.connect(
                onMessage: { [weak self] data in self?.receive(String(decoding: data, as: UTF8.self), for: run) },
                onAudio: { samples in log.addAudio(samples) },
                onFailure: { [weak self] error in self?.fail(error, for: run) })
            guard runID == run else { stream.cancel(); return }
            self.stream = stream
            guard UIApplication.shared.applicationState == .active else {
                throw PrototypeError.message("Keep the app open to start listening.")
            }
            let audio = try await microphone.start()
            guard runID == run else { microphone.stop(); return }
            phase = .listening
            status = "Listening"
            audioStartedAt = Date()
            // Rewrite the file while listening so a crash or force-quit loses little.
            autosaveTask = Task {
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(Self.autosaveSeconds))
                    if !Task.isCancelled { log.save(me: me, audioSent: elapsed) }
                }
            }
            captureTask = Task {
                do {
                    for try await chunk in audio {
                        // Drain queued audio after Stop so AssemblyAI receives the final words.
                        guard runID == run, phase == .listening || phase == .stopping else { break }
                        elapsed += Double(chunk.samples.count) / PrototypeConfig.sampleRate
                        try await stream.send(chunk.samples)
                        if elapsed >= PrototypeConfig.maximumSessionSeconds && phase == .listening {
                            Task { await stop() }
                        }
                    }
                } catch { fail(error, for: run) }
            }
        } catch { fail(error, for: run) }
    }

    func stop() async {
        guard phase == .listening else { return }
        let run = runID
        phase = .stopping
        status = "Finishing…"
        microphone.stop()
        UIApplication.shared.isIdleTimerDisabled = false
        // Freezes the reading so the final revisions cannot buzz afterward.
        dropRestartChecks()
        receive(#"{"type":"ClientStop"}"#, for: run)
        await captureTask?.value
        captureTask = nil
        guard runID == run else { return }
        await stream?.finish()
        stream = nil
        guard runID == run else { return }
        phase = .idle
        status = "Stopped"
        finishLog("stopped", error: nil)
    }

    func interrupt() async {
        guard phase == .listening else { return }
        log?.outcome = "interrupted"
        await stop()
        errorMessage = "Listening stopped. Keep the app open and use the built-in microphone."
    }

    // Red only once the reading is judged (the JS minimum of speech), so the first words,
    // which over-read, do not flash red. The buzz itself comes from the budget, not from this.
    var isWarning: Bool { (reading?.isAboveLimit ?? false) && (reading?.isReady ?? false) }

    // Every raw event goes to the log and the Coach in arrival order. The Coach's turns are
    // pulled back (a full encode) only when it recomputed.
    private func receive(_ raw: String, for run: UUID) {
        guard let log else { return }
        log.addEvent(raw, audioSent: elapsed)
        guard runID == run, let next = coach.ingest(raw) else { return }
        let live = coach.liveTurns()
        turns = live.turns
        log.turns = live.json
        me = next.me
        isProvisional = next.provisional
        reading = next
        violations += next.events
        sendRestartChecks(next.restartChecks + next.fillerChecks, for: run)
        // Simulator has no haptics; a missed buzz should not end the session.
        if next.buzz { try? haptics.play(count: 2) }
        log.addReading(next, audioSent: elapsed)
    }

    var fillerCheckNotice: String? {
        if !Self.contextualFillersAvailable { return "Filler context checks off; count is partial." }
        if fillerChecksFailed { return "Filler context check failed; count is partial." }
        if pendingFillerChecks > 0 {
            return phase == .listening ? "Filler context checks pending." : "Filler context checks incomplete; count is partial."
        }
        return nil
    }

    private func dropRestartChecks() {
        restartWorker?.cancel()
        restartWorker = nil
        restartQueue = []
    }

    private func sendRestartChecks(_ checks: [Coach.DecisionCheck], for run: UUID) {
        guard let key = Self.openAIKey, !checks.isEmpty, phase == .listening else { return }
        pendingFillerChecks += checks.filter { $0.kind == .filler }.count
        restartQueue += checks
        guard restartWorker == nil else { return }
        restartWorker = Task {
            while !restartQueue.isEmpty, !Task.isCancelled {
                let check = restartQueue.removeFirst()
                // Skip removed candidates to avoid a paid request for stale words.
                if check.kind == .filler, !coach.hasPendingFiller(check.seq) {
                    pendingFillerChecks -= 1
                    continue
                }
                let answer = await Self.decide(check, key: key)
                // An answer after Stop must not reach the frozen Coach.
                guard !Task.isCancelled, runID == run, phase == .listening else { return }
                if check.kind == .filler {
                    pendingFillerChecks -= 1
                    if answer.failed { fillerChecksFailed = true }
                }
                receive(answer.raw, for: run)
            }
            if runID == run { restartWorker = nil }
        }
    }

    // Log each answer as a client event so replay needs no API call.
    nonisolated private static func decide(_ check: Coach.DecisionCheck, key: String) async -> (raw: String, failed: Bool) {
        var request = URLRequest(url: decisionsURL, timeoutInterval: decisionsTimeoutSeconds)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.httpBody = Data(check.body.utf8)
        var answer: [String: Any] = ["type": check.kind.rawValue, "seq": check.seq, "probability": NSNull()]
        if check.kind == .restart { answer["choice"] = NSNull() }
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            if status != httpOK {
                answer["error"] = "HTTP \(status)"
            } else if let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                // A refusal has no probability or choice and stays null.
                for item in object["answers"] as? [[String: Any]] ?? [] {
                    if item["name"] as? String == check.kind.predicateName, let probability = item["probability"] as? NSNumber,
                       probability.doubleValue.isFinite, (0...1).contains(probability.doubleValue) {
                        answer["probability"] = probability.doubleValue
                    }
                    if check.kind == .restart, item["name"] as? String == "second_attempt", let choice = item["choice"] as? String { answer["choice"] = choice }
                }
            } else {
                answer["error"] = "response"
            }
        } catch {
            answer["error"] = "network"
        }
        // A missing filler probability is unknown, not a negative result.
        if check.kind == .filler, answer["probability"] is NSNull, answer["error"] == nil { answer["error"] = "response" }
        return (String(decoding: (try? JSONSerialization.data(withJSONObject: answer)) ?? Data(), as: UTF8.self), answer["error"] != nil)
    }

    private func finishLog(_ outcome: String, error: String?) {
        autosaveTask?.cancel()
        autosaveTask = nil
        log?.outcome = log?.outcome ?? outcome
        log?.error = error
        log?.save(me: me, audioSent: elapsed)
    }

    private func fail(_ error: Error, for run: UUID) {
        guard runID == run else { return }
        runID = UUID()
        microphone.stop()
        captureTask?.cancel()
        captureTask = nil
        stream?.cancel()
        stream = nil
        dropRestartChecks()
        phase = .idle
        status = "Stopped"
        UIApplication.shared.isIdleTimerDisabled = false
        errorMessage = error.localizedDescription
        finishLog("error", error: error.localizedDescription)
    }
}

// One JSON file per session in Documents (visible in Files), shaped like the web sessions in
// .build/assemblyai-sessions/ so the same tooling reads both. Events are stored as the raw text
// AssemblyAI sent, spliced in unparsed, so the file holds exactly what the server said. The audio
// sent goes next to it as a WAV with the same name, so `./eloquence.py replay FILE.wav` can
// stream the session again.
@MainActor
final class SessionLog {
    private struct Reading: Encodable {
        let elapsedMs: Int
        let audioSentMs: Int
        let me: String?
        let wpm: Double?
        let warning: Bool
        let ready: Bool
        let speakingMs: Int
        let buzzed: Bool
        let budget: Double

        enum CodingKeys: String, CodingKey {
            case elapsedMs = "elapsed_ms", audioSentMs = "audio_sent_ms", me, wpm, warning, ready
            case speakingMs = "speaking_ms", buzzed, budget
        }
    }

    private static let received: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    private let startedAt = Date()
    private let coachConfigJSON: String

    init(coachConfigJSON: String) { self.coachConfigJSON = coachConfigJSON }
    private var events: [String] = []
    private var readings: [String] = []
    private var configuration = "null"
    private var writing: Task<Void, Never>?
    private var audio: WavWriter?
    // The Coach's turns as JSON, spliced in unparsed.
    var turns = "[]"
    var outcome: String?
    var error: String?

    private static func json(_ value: some Encodable) -> String {
        (try? JSONEncoder().encode(value)).map { String(decoding: $0, as: UTF8.self) } ?? "null"
    }

    private func elapsedMs() -> Int { Int(Date().timeIntervalSince(startedAt) * 1000) }

    // Raw text of an AssemblyAI message, or of a client event such as {"type":"ClientStop"}.
    func addEvent(_ raw: String, audioSent: Double) {
        if configuration == "null", let object = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
           object["type"] as? String == "Begin", let found = object["configuration"],
           let encoded = try? JSONSerialization.data(withJSONObject: found) {
            configuration = String(decoding: encoded, as: UTF8.self)
        }
        let at = Self.json(Self.received.string(from: Date()))
        events.append(#"{"received_at":\#(at),"elapsed_ms":\#(elapsedMs()),"audio_sent_ms":\#(Int(audioSent * 1000)),"event":\#(raw)}"#)
    }

    func addAudio(_ samples: [Int16]) {
        if audio == nil { audio = WavWriter(name: Self.baseName(startedAt) + ".wav") }
        audio?.append(samples)
    }

    func addReading(_ reading: Coach.Reading, audioSent: Double) {
        readings.append(Self.json(Reading(
            elapsedMs: elapsedMs(), audioSentMs: Int(audioSent * 1000), me: reading.me, wpm: reading.wpm,
            warning: reading.isAboveLimit, ready: reading.isReady, speakingMs: Int(reading.speakingMs),
            buzzed: reading.buzz, budget: reading.budget)))
    }

    // Build the text here and write on a background task, one write at a time, so the file
    // never ends up older than the last save.
    func save(me: String?, audioSent: Double) {
        audio?.finishHeader()
        guard !events.isEmpty else { return }
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        let fields = [
            "\"source\":\"iphone\"", "\"started_at\":\(Self.json(Self.received.string(from: startedAt)))",
            "\"app_build\":\(Self.json(build))", "\"rules_version\":\(Self.json(Coach.rulesVersion))",
            "\"coach_config\":\(coachConfigJSON)",
            "\"model\":\(Self.json(AssemblyAIStream.model))", "\"configuration\":\(configuration)",
            "\"me_speaker_label\":\(Self.json(me))", "\"audio_sent_ms\":\(Int(audioSent * 1000))",
            "\"outcome\":\(Self.json(outcome))", "\"error\":\(Self.json(error))",
            "\"events\":[\(events.joined(separator: ","))]", "\"turns\":\(turns)",
            "\"readings\":[\(readings.joined(separator: ","))]"
        ]
        let text = "{" + fields.joined(separator: ",") + "}"
        let name = Self.baseName(startedAt) + ".json"
        let previous = writing
        writing = Task.detached {
            await previous?.value
            guard let folder = try? FileManager.default.url(
                for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true) else { return }
            try? text.write(to: folder.appendingPathComponent(name), atomically: true, encoding: .utf8)
        }
    }

    // Sortable by time, with no colons so the Files app and AirDrop accept the name.
    private static func baseName(_ date: Date) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(identifier: "UTC")
        formatter.dateFormat = "yyyy-MM-dd'T'HH-mm-ss'Z'"
        return formatter.string(from: date)
    }
}

// 16 kHz mono 16-bit PCM appended to the file as it is sent, so a long session never sits in
// memory. The header's sizes are patched at each save, so a crash loses at most the audio since
// the last one (~15 s).
@MainActor
private final class WavWriter {
    private let handle: FileHandle?
    private var bytes: UInt32 = 0

    init(name: String) {
        let folder = try? FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        let url = folder?.appendingPathComponent(name)
        if let url, FileManager.default.createFile(atPath: url.path, contents: nil) {
            handle = try? FileHandle(forWritingTo: url)
        } else {
            handle = nil
        }
        try? handle?.write(contentsOf: Self.header(dataBytes: 0))
    }

    func append(_ samples: [Int16]) {
        let data = samples.withUnsafeBufferPointer { Data(buffer: $0) }
        try? handle?.write(contentsOf: data)
        bytes += UInt32(data.count)
    }

    func finishHeader() {
        guard let handle else { return }
        try? handle.seek(toOffset: 0)
        try? handle.write(contentsOf: Self.header(dataBytes: bytes))
        _ = try? handle.seekToEnd()
    }

    // Little-endian samples, so this is already the WAV byte order on every Apple device.
    private static func header(dataBytes: UInt32) -> Data {
        func le<T: FixedWidthInteger>(_ value: T) -> [UInt8] { withUnsafeBytes(of: value.littleEndian) { Array($0) } }
        let rate = UInt32(PrototypeConfig.sampleRate)
        var header = Array("RIFF".utf8) + le(36 + dataBytes) + Array("WAVEfmt ".utf8)
        header += le(UInt32(16)) + le(UInt16(1)) + le(UInt16(1)) + le(rate) + le(rate * 2) + le(UInt16(2)) + le(UInt16(16))
        header += Array("data".utf8) + le(dataBytes)
        return Data(header)
    }
}
