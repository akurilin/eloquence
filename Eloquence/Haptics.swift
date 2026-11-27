import CoreHaptics

@MainActor
final class Haptics {
    private var engine: CHHapticEngine?

    func play(count: Int) throws {
        guard CHHapticEngine.capabilitiesForHardware().supportsHaptics else {
            throw PrototypeError.message("Vibration requires a physical iPhone.")
        }
        if engine == nil {
            let engine = try CHHapticEngine()
            engine.isAutoShutdownEnabled = true
            engine.playsHapticsOnly = true
            self.engine = engine
        }
        guard let engine else { return }
        try engine.start()
        // Space short pulses so the count is easy to feel.
        let events = (0..<count).map { index in
            CHHapticEvent(eventType: .hapticContinuous, parameters: [
                CHHapticEventParameter(parameterID: .hapticIntensity, value: 1),
                CHHapticEventParameter(parameterID: .hapticSharpness, value: 0.5)
            ], relativeTime: Double(index) * PrototypeConfig.hapticInterval,
               duration: PrototypeConfig.hapticDuration)
        }
        let pattern = try CHHapticPattern(events: events, parameters: [])
        try engine.makePlayer(with: pattern).start(atTime: CHHapticTimeImmediate)
    }
}
