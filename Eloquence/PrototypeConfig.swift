import Foundation

// Keep experimental limits together so device trials can tune them.
enum PrototypeConfig {
    static let sampleRate = 16_000.0
    static let channelCount: UInt32 = 1
    static let tapFrames: UInt32 = 4_096
    static let queuedAudioChunks = 32
    static let maximumSessionSeconds = 30.0 * 60.0
    static let hapticDuration = 0.14
    static let hapticInterval = 0.35

    static func timestamp(_ seconds: Double) -> String {
        let total = max(0, Int(seconds))
        return String(format: "%02d:%02d", total / 60, total % 60)
    }
}

enum PrototypeError: LocalizedError {
    case message(String)

    var errorDescription: String? {
        if case .message(let message) = self { return message }
        return nil
    }
}
