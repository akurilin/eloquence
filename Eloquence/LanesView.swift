import SwiftUI

// One dot per word in a lane per speaker, sliding left as audio arrives. Dots move between
// lanes when AssemblyAI revises a speaker, so assignment is visible as it happens.
struct LanesView: View {
    let turns: [AssemblyAIStream.Turn]
    let me: String?
    let isProvisional: Bool
    let audioStartedAt: Date?
    let elapsed: Double
    let isLive: Bool

    private static let windowMs = 20_000.0
    private static let dotSize: CGFloat = 8
    private static let laneHeight: CGFloat = 24
    private static let labelWidth: CGFloat = 80

    private struct Lane: Identifiable {
        let id: String
        let title: String
        let color: Color
        let isPending: Bool
        var words: [AssemblyAIStream.Word] = []
    }

    var body: some View {
        let lanes = lanes()
        TimelineView(.animation(paused: !isLive)) { context in
            let now = isLive ? audioStartedAt.map { context.date.timeIntervalSince($0) * 1_000 } ?? 0 : elapsed * 1_000
            VStack(spacing: 6) {
                ForEach(lanes) { lane in
                    HStack(spacing: 8) {
                        Text(lane.title)
                            .font(.caption.weight(lane.id == me ? .semibold : .regular))
                            .foregroundStyle(lane.id == me ? Color.primary : Color.secondary)
                            .frame(width: Self.labelWidth, alignment: .leading)
                        dots(lane, now: now)
                            .frame(height: Self.laneHeight)
                            .background(Color(uiColor: .secondarySystemBackground), in: Capsule())
                    }
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(me == nil ? "Waiting for the setup phrase" : "Your voice is identified")
    }

    private func dots(_ lane: Lane, now: Double) -> some View {
        Canvas { context, size in
            let inset = Self.dotSize
            let width = size.width - inset * 2
            for word in lane.words {
                guard let start = word.start, let end = word.end else { continue }
                let age = max(0, now - (start + end) / 2)
                guard age <= Self.windowMs else { continue }
                let x = inset + width * (1 - age / Self.windowMs)
                let rect = CGRect(x: x - Self.dotSize / 2, y: (size.height - Self.dotSize) / 2,
                                  width: Self.dotSize, height: Self.dotSize)
                // Faint dots are words AssemblyAI may still change.
                let color = lane.color.opacity(word.isFinal ? 1 : 0.4)
                if lane.isPending {
                    context.stroke(Circle().path(in: rect.insetBy(dx: 0.75, dy: 0.75)), with: .color(color), lineWidth: 1.5)
                } else {
                    context.fill(Circle().path(in: rect), with: .color(color))
                }
            }
        }
    }

    // You first, then other speakers, then words without a speaker yet.
    private func lanes() -> [Lane] {
        var byLabel: [String: Lane] = [:]
        var pending = Lane(id: "", title: "Pending", color: Color(uiColor: .systemGray3), isPending: true)
        for word in turns.flatMap({ $0.words ?? [] }) {
            guard let label = word.speaker, Coach.isKnown(label) else {
                pending.words.append(word)
                continue
            }
            let isMe = label == me
            byLabel[label, default: Lane(
                id: label,
                title: isMe ? (isProvisional ? "You?" : "You") : "Speaker \(label)",
                color: isMe ? .blue : Color(uiColor: .systemGray),
                isPending: false
            )].words.append(word)
        }
        let speakers = byLabel.values.sorted { first, second in
            let firstIsMe = first.id == me
            return firstIsMe != (second.id == me) ? firstIsMe : first.id < second.id
        }
        return speakers + [pending]
    }
}
