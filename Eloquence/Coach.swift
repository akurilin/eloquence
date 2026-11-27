import CryptoKit
import Foundation
import JavaScriptCore

// Runs the shared Coach (tools/speech-inspector/assemblyai-coaching.js) in JavaScriptCore, so
// Eloquence Web, replay-session and the phone use one implementation of everything after the
// socket: turns, revisions, identity, pace and buzz. Swift only feeds it raw events and reads
// the result.
@MainActor
final class Coach {
    // The web default is 160 WPM for conversational speech; the phone trial uses 120.
    static let limitWPM = 120.0
    // Saved in the session file as coach_config, so replay-session rebuilds the same Coach.
    let configJSON: String

    struct Reading {
        let wpm: Double?
        let isAboveLimit: Bool
        // Whether this update should buzz (decided by the Coach).
        let buzz: Bool
        // Overspeed budget (0 to 1, buzz at 1) after this update, for the session log.
        let budget: Double
        // Enough speech has passed (the JS minimum) for the reading to be judged.
        let isReady: Bool
        // Speaking time left before another buzz is allowed.
        let cooldownMs: Double
        // Your speaking time so far, including short pauses.
        let speakingMs: Double
        // Which speaker label is you; nil until the setup phrase identifies you.
        let me: String?
        // Matched from nearby words while the phrase itself had no speaker label yet.
        let provisional: Bool
        // Fillers you said in the last 30 s; nil until you are identified.
        let fillerCount: Int?
        // Restarts reported in the last 30 s; nil until you are identified.
        let restartCount: Int?
        // Send these checks to the Decisions API.
        let restartChecks: [DecisionCheck]
        let fillerChecks: [DecisionCheck]
        // Log entries from this update only; the Coach reports each once.
        let events: [Event]
    }

    // The request body is JSON text from the Coach, sent unchanged; seq pairs the answer with it.
    struct DecisionCheck {
        enum Kind: String {
            case restart = "ClientRestartAnswer", filler = "ClientFillerAnswer"

            var predicateName: String {
                switch self {
                case .restart: "restart"
                case .filler: "unnecessary_filler"
                }
            }
        }

        let seq: Int
        let body: String
        let kind: Kind
    }

    // One line of the violation log.
    struct Event {
        enum Module { case pace, filler, restart }
        let module: Module
        let atMs: Double
        let reason: String
    }

    // Same labels as UNKNOWN_LABELS in the JS (knownSpeaker); the lanes call it per word.
    static func isKnown(_ label: String?) -> Bool {
        guard let label, !label.isEmpty else { return false }
        return !["Unattributed", "UNKNOWN", "PENDING"].contains(label)
    }

    // The bundled file's text and its hash, saved with each session so a phone-versus-replay
    // difference can be traced to different rules.
    private static let script: (source: String, version: String)? = {
        guard let url = Bundle.main.url(forResource: "assemblyai-coaching", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        return (source, SHA256.hash(data: Data(source.utf8)).map { String(format: "%02x", $0) }.joined())
    }()

    static var rulesVersion: String { script?.version ?? "unavailable" }

    private let context = JSContext()!
    private var ingestFunction: JSValue?
    private var turnsFunction: JSValue?
    private var pendingFillerFunction: JSValue?
    // Display text for the setup phrase (ENROLLMENT_PHRASE in the JS).
    private(set) var phrase = ""

    // One Coach per session. The script is an ES module, which evaluateScript rejects, so the
    // leading `export` keywords are stripped; the glue returns only plain values.
    init(contextualFillers: Bool = false) {
        configJSON = #"{"identity":{"mode":"phrase"},"paceLimit":\#(Int(Self.limitWPM)),"contextualFillers":\#(contextualFillers)}"#
        context.exceptionHandler = { _, exception in NSLog("Coach JS error: %@", exception?.toString() ?? "unknown") }
        guard let script = Self.script else { NSLog("Coach JS missing from the app bundle"); return }
        context.evaluateScript(script.source.replacingOccurrences(of: "(?m)^export ", with: "", options: .regularExpression))
        context.evaluateScript("""
        globalThis.coach = new Coach(\(configJSON));
        globalThis.ingestRaw = (raw) => {
          const out = coach.ingest(JSON.parse(raw));
          return !out.updated ? null : { me: out.me, provisional: out.provisional, wpm: out.pace.wpm,
            warning: out.pace.warning, speakingMs: out.pace.overall_speaking_duration_ms,
            ready: out.ready, buzz: out.buzz, budget: out.budget, cooldownMs: out.cooldown_ms,
            fillers: out.fillers.count, restarts: out.restarts_recent, events: out.events,
            restartChecks: out.restart_checks.map((check) => ({ seq: check.seq, body: JSON.stringify(check.body) })),
            fillerChecks: out.filler_checks.map((check) => ({ seq: check.seq, body: JSON.stringify(check.body) })) };
        };
        globalThis.liveTurnsJSON = () => JSON.stringify(coach.liveTurns());
        globalThis.hasPendingFiller = (seq) => coach.pendingFillers.has(seq);
        """)
        ingestFunction = context.objectForKeyedSubscript("ingestRaw")
        turnsFunction = context.objectForKeyedSubscript("liveTurnsJSON")
        pendingFillerFunction = context.objectForKeyedSubscript("hasPendingFiller")
        phrase = context.evaluateScript("ENROLLMENT_PHRASE")?.toString() ?? ""
    }

    // Feed one raw event: an AssemblyAI message as received, or a client event such as
    // {"type":"ClientStop"}. Returns nil when live coaching state did not change.
    func ingest(_ raw: String) -> Reading? {
        guard let result = ingestFunction?.call(withArguments: [raw]), result.isObject else { return nil }
        let wpm = result.forProperty("wpm")
        let me = result.forProperty("me")
        let fillers = result.forProperty("fillers")
        let restarts = result.forProperty("restarts")
        return Reading(
            wpm: wpm?.isNumber == true && wpm?.toDouble().isFinite == true ? wpm?.toDouble() : nil,
            isAboveLimit: result.forProperty("warning")?.toBool() ?? false,
            buzz: result.forProperty("buzz")?.toBool() ?? false,
            budget: result.forProperty("budget")?.toDouble() ?? 0,
            isReady: result.forProperty("ready")?.toBool() ?? false,
            cooldownMs: result.forProperty("cooldownMs")?.toDouble() ?? 0,
            speakingMs: result.forProperty("speakingMs")?.toDouble() ?? 0,
            me: me?.isString == true ? me?.toString() : nil,
            provisional: result.forProperty("provisional")?.toBool() ?? false,
            fillerCount: fillers?.isNumber == true ? Int(fillers?.toInt32() ?? 0) : nil,
            restartCount: restarts?.isNumber == true ? Int(restarts?.toInt32() ?? 0) : nil,
            restartChecks: (result.forProperty("restartChecks")?.toArray() ?? []).compactMap { Self.decisionCheck($0, kind: .restart) },
            fillerChecks: (result.forProperty("fillerChecks")?.toArray() ?? []).compactMap { Self.decisionCheck($0, kind: .filler) },
            events: (result.forProperty("events")?.toArray() ?? []).compactMap(Self.event))
    }

    // Revisions can remove a candidate before its queued check is sent.
    func hasPendingFiller(_ seq: Int) -> Bool {
        pendingFillerFunction?.call(withArguments: [seq])?.toBool() ?? false
    }

    private static func event(_ value: Any) -> Event? {
        guard let item = value as? [String: Any], let at = item["at_ms"] as? Double else { return nil }
        if item["module"] as? String == "pace", let wpm = item["wpm"] as? Double {
            return Event(module: .pace, atMs: at, reason: "\(Int(wpm.rounded())) wpm")
        }
        if item["module"] as? String == "restart", let snippet = item["snippet"] as? String {
            return Event(module: .restart, atMs: at, reason: snippet)
        }
        guard item["module"] as? String == "filler", let word = item["word"] as? String else { return nil }
        let spoken = word.lowercased().trimmingCharacters(in: .punctuationCharacters)
        return Event(module: .filler, atMs: at, reason: "“\(spoken)”")
    }

    private static func decisionCheck(_ value: Any, kind: DecisionCheck.Kind) -> DecisionCheck? {
        guard let item = value as? [String: Any], let seq = item["seq"] as? Int, let body = item["body"] as? String else { return nil }
        return DecisionCheck(seq: seq, body: body, kind: kind)
    }

    // The Coach's turns in order, as JSON for the session file and decoded for the lanes. Costs
    // a full encode, so call it only when ingest returned a reading.
    func liveTurns() -> (json: String, turns: [AssemblyAIStream.Turn]) {
        guard let json = turnsFunction?.call(withArguments: [])?.toString(), json != "undefined" else { return ("[]", []) }
        let turns = try? JSONDecoder().decode([AssemblyAIStream.Turn].self, from: Data(json.utf8))
        return (json, turns ?? [])
    }
}
