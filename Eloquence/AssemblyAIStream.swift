import Foundation

// One AssemblyAI v3 streaming session, matching the web page's connection settings.
@MainActor
final class AssemblyAIStream {
    struct Word: Decodable {
        let text: String
        let start: Double?
        let end: Double?
        var speaker: String?
        var isFinal = false

        enum CodingKeys: String, CodingKey {
            case text, start, end, speaker, isFinal = "word_is_final"
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            text = try container.decode(String.self, forKey: .text)
            start = try container.decodeIfPresent(Double.self, forKey: .start)
            end = try container.decodeIfPresent(Double.self, forKey: .end)
            speaker = try container.decodeIfPresent(String.self, forKey: .speaker)
            isFinal = try container.decodeIfPresent(Bool.self, forKey: .isFinal) ?? false
        }
    }

    struct Turn: Decodable {
        let turnOrder: Int
        let transcript: String?
        var words: [Word]?

        enum CodingKeys: String, CodingKey {
            case turnOrder = "turn_order", transcript, words
        }
    }

    private struct TokenResponse: Decodable {
        let token: String
    }

    private struct Event: Decodable {
        let type: String?
        let error: String?
    }

    private static let tokenURL = URL(string: "https://streaming.assemblyai.com/v3/token")!
    private static let streamURL = URL(string: "wss://streaming.assemblyai.com/v3/ws")!
    static let model = "universal-3-6-pro"
    private static let tokenExpirySeconds = 60
    private static let timeoutSeconds = 15.0
    // Same correction window as Eloquence Web.
    private static let speakerRevisionIntervalMs = 300_000
    // AssemblyAI rejects audio messages outside 50–1000 ms, so send 100 ms like the web worklet.
    private static let chunkSamples = Int(PrototypeConfig.sampleRate) / 10
    private static let minimumChunkSamples = Int(PrototypeConfig.sampleRate) / 20

    private let socket: URLSessionWebSocketTask
    private var pending: [Int16] = []
    private var receiveTask: Task<Void, Never>?
    // Every message exactly as AssemblyAI sent it, for the session log and the Coach.
    private let onMessage: @MainActor (Data) -> Void
    // The 16 kHz mono samples exactly as sent, for the session's WAV file.
    private let onAudio: @MainActor ([Int16]) -> Void
    // The socket failed or closed unexpectedly while listening.
    private let onFailure: @MainActor (Error) -> Void

    private init(socket: URLSessionWebSocketTask, onMessage: @escaping @MainActor (Data) -> Void,
                 onAudio: @escaping @MainActor ([Int16]) -> Void, onFailure: @escaping @MainActor (Error) -> Void) {
        self.socket = socket
        self.onMessage = onMessage
        self.onAudio = onAudio
        self.onFailure = onFailure
    }

    // The key ships in the app for this personal prototype. Before sharing the app, fetch the
    // token from a server that holds the key instead, like tools/speech-inspector/server.py.
    static func connect(onMessage: @escaping @MainActor (Data) -> Void, onAudio: @escaping @MainActor ([Int16]) -> Void,
                        onFailure: @escaping @MainActor (Error) -> Void) async throws -> AssemblyAIStream {
        guard let key = Bundle.main.object(forInfoDictionaryKey: "AssemblyAIAPIKey") as? String, !key.isEmpty else {
            throw PrototypeError.message("This build has no AssemblyAI key. Rebuild with ASSEMBLYAI_API_KEY in .env.")
        }
        var tokenComponents = URLComponents(url: tokenURL, resolvingAgainstBaseURL: false)!
        tokenComponents.queryItems = [
            URLQueryItem(name: "expires_in_seconds", value: String(tokenExpirySeconds)),
            URLQueryItem(name: "max_session_duration_seconds", value: String(Int(PrototypeConfig.maximumSessionSeconds)))
        ]
        var request = URLRequest(url: tokenComponents.url!, timeoutInterval: timeoutSeconds)
        request.setValue(key, forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw PrototypeError.message("AssemblyAI token request failed (HTTP \(status)).") }
        let token = try JSONDecoder().decode(TokenResponse.self, from: data).token

        var streamComponents = URLComponents(url: streamURL, resolvingAgainstBaseURL: false)!
        streamComponents.queryItems = [
            URLQueryItem(name: "token", value: token),
            URLQueryItem(name: "sample_rate", value: String(Int(PrototypeConfig.sampleRate))),
            URLQueryItem(name: "encoding", value: "pcm_s16le"),
            URLQueryItem(name: "speech_model", value: model),
            // Labels let the setup phrase pick out your voice, like Group on the web page.
            URLQueryItem(name: "speaker_labels", value: "true"),
            URLQueryItem(name: "speaker_labels_revision_interval_ms", value: String(speakerRevisionIntervalMs))
        ]
        let stream = AssemblyAIStream(socket: URLSession.shared.webSocketTask(with: streamComponents.url!),
                                    onMessage: onMessage, onAudio: onAudio, onFailure: onFailure)
        stream.socket.resume()
        do {
            try await stream.waitFor("Begin")
        } catch {
            stream.cancel()
            throw error
        }
        stream.receiveTask = Task { await stream.receiveLoop() }
        return stream
    }

    func send(_ samples: [Float]) async throws {
        // Scale like the web worklet so both clients send identical PCM.
        pending += samples.map { sample in
            let clamped = max(-1, min(1, sample))
            return Int16(clamped * (clamped < 0 ? 32_768 : 32_767))
        }
        while pending.count >= Self.chunkSamples {
            try await sendAudio(Array(pending.prefix(Self.chunkSamples)))
            pending.removeFirst(Self.chunkSamples)
        }
    }

    // Send the last audio, then wait briefly for AssemblyAI to end the session.
    func finish() async {
        if !pending.isEmpty {
            // Pad a short tail with silence to reach the minimum message length.
            let tail = pending + Array(repeating: 0, count: max(0, Self.minimumChunkSamples - pending.count))
            pending = []
            try? await sendAudio(tail)
        }
        try? await socket.send(.string(#"{"type":"Terminate"}"#))
        let timeout = Task {
            try await Task.sleep(for: .seconds(Self.timeoutSeconds))
            cancel()
        }
        await receiveTask?.value
        timeout.cancel()
        socket.cancel(with: .normalClosure, reason: nil)
    }

    func cancel() {
        socket.cancel(with: .goingAway, reason: nil)
    }

    private func sendAudio(_ samples: [Int16]) async throws {
        onAudio(samples)
        try await socket.send(.data(samples.withUnsafeBufferPointer { Data(buffer: $0) }))
    }

    private func receiveLoop() async {
        do {
            while true {
                let (type, _) = try await receiveEvent()
                if type == "Termination" { break }
            }
        } catch {
            onFailure(error)
        }
    }

    private func waitFor(_ expected: String) async throws {
        let timeout = Task {
            try await Task.sleep(for: .seconds(Self.timeoutSeconds))
            socket.cancel(with: .goingAway, reason: nil)
        }
        defer { timeout.cancel() }
        let (type, _) = try await receiveEvent()
        guard type == expected else {
            throw PrototypeError.message("AssemblyAI sent \(type ?? "an unknown event") before \(expected).")
        }
    }

    private func receiveEvent() async throws -> (type: String?, data: Data) {
        let message: URLSessionWebSocketTask.Message
        do {
            message = try await socket.receive()
        } catch {
            // Close codes carry AssemblyAI's reason, e.g. an expired token or a bad parameter.
            guard socket.closeCode != .invalid else {
                throw PrototypeError.message("Cannot reach AssemblyAI. Check the network connection.")
            }
            let reason = socket.closeReason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            throw PrototypeError.message("AssemblyAI closed the connection (\(socket.closeCode.rawValue)\(reason.isEmpty ? "" : ": \(reason)")).")
        }
        let data: Data
        switch message {
        case .string(let text): data = Data(text.utf8)
        case .data(let bytes): data = bytes
        @unknown default: data = Data()
        }
        let event = try JSONDecoder().decode(Event.self, from: data)
        onMessage(data)
        if let error = event.error { throw PrototypeError.message("AssemblyAI: \(error)") }
        return (event.type, data)
    }
}
