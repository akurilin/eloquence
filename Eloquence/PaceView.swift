import AVFoundation
import SwiftUI

struct PaceView: View {
    @State private var model = SessionModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        VStack(spacing: 24) {
            Text("“\(model.phrase)”")
                .font(.title3.weight(.semibold))
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.top, 8)
            LanesView(turns: model.turns, me: model.me, isProvisional: model.isProvisional, audioStartedAt: model.audioStartedAt,
                      elapsed: model.elapsed, isLive: model.phase == .listening)
            HStack(spacing: 10) {
                paceTile
                fillersTile
                restartsTile
            }
            if let notice = model.fillerCheckNotice {
                Text(notice).font(.caption).foregroundStyle(.secondary)
            }
            log
            statusRow
            button
        }
        .padding(20)
        .background(Color(uiColor: .systemBackground))
        .alert("Eloquence", isPresented: Binding(
            get: { model.errorMessage != nil },
            set: { if !$0 { model.errorMessage = nil } }
        )) {
            Button("OK") { model.errorMessage = nil }
        } message: { Text(model.errorMessage ?? "") }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { Task { await model.interrupt() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { event in
            guard let raw = event.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
            Task { await model.interrupt() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.routeChangeNotification)) { event in
            guard let raw = event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
                  [.oldDeviceUnavailable, .newDeviceAvailable].contains(reason) else { return }
            Task { await model.interrupt() }
        }
    }

    private static let paceColor = Color.teal
    private static let fillersColor = Color.orange
    private static let restartsColor = Color.purple

    // The bar is the buzz budget: it fills while over the curve's tolerance, drains while under
    // the limit, and buzzes at 100%. It moves only when a turn's words are labeled.
    private var paceTile: some View {
        let wpm = model.reading?.wpm
        return tile("Pace", color: Self.paceColor, number: wpm.map { String(Int($0.rounded())) }, unit: "wpm",
                    fill: model.reading?.budget ?? 0, numberColor: model.isWarning ? .red : .primary)
    }

    private var fillersTile: some View {
        let count = model.reading?.fillerCount
        return tile("Fillers", color: Self.fillersColor, number: count.map(String.init), unit: "/ 30 s",
                    fill: Double(count ?? 0) / 3, numberColor: .primary)
    }

    // Needs the OpenAI key; without one the tile says off.
    private var restartsTile: some View {
        let count = model.reading?.restartCount
        return tile("Restarts", color: Self.restartsColor, number: SessionModel.restartsAvailable ? count.map(String.init) : "off",
                    unit: SessionModel.restartsAvailable ? "/ 30 s" : "", fill: Double(count ?? 0) / 3, numberColor: .primary)
    }

    private func tile(_ title: String, color: Color, number: String?, unit: String, fill: Double, numberColor: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption.weight(.semibold)).foregroundStyle(color)
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(number ?? "—").font(.system(size: 22, weight: .bold, design: .rounded)).monospacedDigit()
                    .foregroundStyle(numberColor)
                Text(unit).font(.caption).foregroundStyle(.secondary)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.7)
            Capsule().fill(color.opacity(0.2)).frame(height: 4)
                .overlay(alignment: .leading) {
                    GeometryReader { bar in
                        Capsule().fill(color).frame(width: bar.size.width * min(max(fill, 0), 1))
                    }
                }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }

    private static func color(_ module: Coach.Event.Module) -> Color {
        switch module {
        case .pace: paceColor
        case .filler: fillersColor
        case .restart: restartsColor
        }
    }

    private static func label(_ module: Coach.Event.Module) -> String {
        switch module {
        case .pace: "Pace"
        case .filler: "Filler"
        case .restart: "Restart"
        }
    }

    private var log: some View {
        ScrollView {
            LazyVStack(spacing: 6) {
                ForEach(Array(model.violations.enumerated().reversed()), id: \.offset) { _, event in
                    let color = Self.color(event.module)
                    HStack(spacing: 8) {
                        Text(PrototypeConfig.timestamp(event.atMs / 1000)).monospacedDigit()
                        Text(Self.label(event.module)).fontWeight(.semibold)
                        Text(event.reason)
                        Spacer(minLength: 0)
                    }
                    .font(.subheadline)
                    .lineLimit(1)
                    .foregroundStyle(color)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(color.opacity(0.18), in: RoundedRectangle(cornerRadius: 10))
                    .clipped()
                }
            }
        }
    }

    private var statusRow: some View {
        HStack(spacing: 8) {
            if model.phase == .starting || model.phase == .stopping { ProgressView().controlSize(.small) }
            else { Circle().fill(model.phase == .listening ? .green : .secondary).frame(width: 9, height: 9) }
            Text(model.status).font(.subheadline)
            Spacer(minLength: 4)
            Text(PrototypeConfig.timestamp(model.elapsed)).monospacedDigit().font(.subheadline)
        }
        .padding(12)
        .background(Color(uiColor: .secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var button: some View {
        if model.phase == .listening {
            Button { Task { await model.stop() } } label: {
                Text("Stop").frame(maxWidth: .infinity).padding(.vertical, 8)
            }
            .buttonStyle(.bordered).tint(.red)
        } else {
            Button { Task { await model.start() } } label: {
                Text("Start").frame(maxWidth: .infinity).padding(.vertical, 8)
            }
            .buttonStyle(.borderedProminent)
            .disabled(model.phase != .idle)
        }
    }
}
