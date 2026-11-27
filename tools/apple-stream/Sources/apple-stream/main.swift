import AVFoundation
import Foundation
import Network
import Speech

// Local WebSocket server that speaks a subset of AssemblyAI's v3 streaming protocol,
// backed by Apple's on-device SpeechAnalyzer + SpeechTranscriber.
// One session at a time; every connection gets a fresh analyzer.

let model = "apple-speechtranscriber"

var port: UInt16 = 8866
if let i = CommandLine.arguments.firstIndex(of: "--port"), i + 1 < CommandLine.arguments.count,
  let p = UInt16(CommandLine.arguments[i + 1])
{
  port = p
}

func log(_ s: String) { FileHandle.standardError.write(Data((s + "\n").utf8)) }

struct Word {
  var text: String
  var start: Int  // ms
  var end: Int  // ms
  var confidence: Double?
}

final class Session: @unchecked Sendable {
  let conn: NWConnection
  let begun = Date()
  let (rawStream, rawCont) = AsyncStream<Data>.makeStream()
  var audioBytes = 0
  var finalWords = 0
  var partialTurns = 0

  init(_ conn: NWConnection) { self.conn = conn }

  // MARK: websocket plumbing

  func sendText(_ obj: [String: Any], then done: (() -> Void)? = nil) {
    guard let data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    let ctx = NWConnection.ContentContext(
      identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
    conn.send(content: data, contentContext: ctx, isComplete: true, completion: .contentProcessed { _ in done?() })
  }

  func close() {
    let meta = NWProtocolWebSocket.Metadata(opcode: .close)
    meta.closeCode = .protocolCode(.normalClosure)
    let ctx = NWConnection.ContentContext(identifier: "close", metadata: [meta])
    conn.send(content: nil, contentContext: ctx, isComplete: true, completion: .contentProcessed { [conn] _ in
      conn.cancel()
    })
  }

  func fail(_ message: String) {
    sendText(["type": "Error", "error": message]) { self.close() }
  }

  func receive() {
    conn.receiveMessage { [self] data, ctx, _, error in
      let meta = ctx?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
      if error != nil || meta?.opcode == .close {
        rawCont.finish()
        conn.cancel()
        return
      }
      if let data, let meta {
        if meta.opcode == .binary {
          audioBytes += data.count
          rawCont.yield(data)
        } else if meta.opcode == .text,
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          obj["type"] as? String == "Terminate"
        {
          rawCont.finish()
        }
      }
      receive()
    }
  }

  // MARK: speech

  func run() async {
    receive()
    do {
      let transcriber = SpeechTranscriber(
        locale: Locale(identifier: "en-US"), transcriptionOptions: [],
        reportingOptions: [.volatileResults, .fastResults],
        attributeOptions: [.audioTimeRange, .transcriptionConfidence])
      let modules: [any SpeechModule] = [transcriber]
      if await AssetInventory.status(forModules: modules) != .installed {
        if let req = try await AssetInventory.assetInstallationRequest(supporting: modules) {
          try await req.downloadAndInstall()
        }
      }
      let analyzer = SpeechAnalyzer(modules: modules)
      guard let target = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else {
        throw NSError(domain: "apple-stream", code: 1, userInfo: [NSLocalizedDescriptionKey: "no audio format"])
      }
      let src = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
      let converter = src == target ? nil : AVAudioConverter(from: src, to: target)
      let (inStream, inCont) = AsyncStream<AnalyzerInput>.makeStream()

      let consumer = Task { try await self.consume(transcriber) }

      try await analyzer.prepareToAnalyze(in: target)
      try await analyzer.start(inputSequence: inStream)
      sendText([
        "type": "Begin", "id": UUID().uuidString,
        "expires_at": Int(Date().timeIntervalSince1970) + 3600,
        "configuration": ["model": model],
      ])

      for await data in rawStream {
        let frames = AVAudioFrameCount(data.count / 2)
        guard frames > 0, let buf = AVAudioPCMBuffer(pcmFormat: src, frameCapacity: frames) else { continue }
        buf.frameLength = frames
        _ = data.withUnsafeBytes { raw in
          memcpy(buf.int16ChannelData![0], raw.baseAddress!, Int(frames) * 2)
        }
        if let converter {
          let cap = AVAudioFrameCount(Double(frames) * target.sampleRate / 16000) + 16
          let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: cap)!
          var given = false
          var err: NSError?
          converter.convert(to: out, error: &err) { _, st in
            if given { st.pointee = .noDataNow; return nil }
            given = true
            st.pointee = .haveData
            return buf
          }
          if let err { throw err }
          inCont.yield(AnalyzerInput(buffer: out))
        } else {
          inCont.yield(AnalyzerInput(buffer: buf))
        }
      }
      inCont.finish()
      try await analyzer.finalizeAndFinishThroughEndOfInput()
      try await consumer.value

      let audio = Double(audioBytes) / 32000
      let wall = Date().timeIntervalSince(begun)
      sendText([
        "type": "Termination", "audio_duration_seconds": audio, "session_duration_seconds": wall,
      ]) { self.close() }
      log(String(format: "session end: %.1f s audio, %d final words, %d partial updates, %.1f s wall", audio, finalWords, partialTurns, wall))
    } catch {
      log("session error: \(error)")
      fail("\(error)")
    }
  }

  // Apple volatile/final results -> AssemblyAI-style turns. The page replaces a turn
  // when it sees the same turn_order again, so one open turn is rewritten by volatile
  // results and closed by a final one.
  func consume(_ transcriber: SpeechTranscriber) async throws {
    var turn = 0
    var lastFinalEnd = 0
    var openHasWords = false
    var latestVolatile: [Word] = []  // with estimated times
    var prevNow = 0  // end of the previous volatile range (or last final end)

    // Volatile results carry one time range for the whole result, not per-word times,
    // and the page keys words by start:end. So give each volatile word an estimated
    // time: words that match the previous volatile list keep their times, the rest
    // (new or rewritten) are spread evenly from where the first changed word began
    // (or the previous range end) to now. The final result replaces these estimates
    // with Apple's real per-word times.
    func norm(_ t: String) -> String { t.lowercased().filter { $0.isLetter || $0.isNumber } }
    func estimate(_ raw: [Word], now: Int) -> [Word] {
      var n = 0
      while n < raw.count, n < latestVolatile.count, norm(raw[n].text) == norm(latestVolatile[n].text) { n += 1 }
      var out = Array(latestVolatile[0..<n])
      for i in 0..<n { out[i].confidence = raw[i].confidence }
      let changed = raw.count - n
      if changed > 0 {
        var s = n < latestVolatile.count ? latestVolatile[n].start : prevNow
        if let last = out.last, s <= last.end { s = last.end + 1 }
        let step = max((now - s) / changed, 2)
        for i in 0..<changed {
          var w = raw[n + i]
          w.start = s + i * step
          w.end = w.start + step - 1
          out.append(w)
        }
      }
      return out
    }

    func send(_ words: [Word], final: Bool) {
      let ws: [[String: Any]] = words.map { w in
        var d: [String: Any] = ["text": w.text, "start": w.start, "end": w.end, "word_is_final": final]
        if let c = w.confidence { d["confidence"] = c }
        return d
      }
      sendText([
        "type": "Turn", "turn_order": turn, "turn_is_formatted": true,
        "end_of_turn": final, "end_of_turn_confidence": final ? 1 : 0,
        "transcript": words.map(\.text).joined(separator: " "), "words": ws,
      ])
    }

    for try await r in transcriber.results {
      let words = Self.extract(r.text)
      if r.isFinal {
        if words.isEmpty {
          if openHasWords { send([], final: false); openHasWords = false }
          continue
        }
        send(words, final: true)
        finalWords += words.count
        turn += 1
        lastFinalEnd = max(lastFinalEnd, words.map(\.end).max() ?? 0)
        openHasWords = false
        let rest = latestVolatile.filter { $0.start >= lastFinalEnd }
        latestVolatile = rest
        prevNow = max(prevNow, lastFinalEnd)
        if !rest.isEmpty {
          send(rest, final: false)
          openHasWords = true
        }
      } else {
        let raw = words.filter { $0.start >= lastFinalEnd }
        let fresh = estimate(raw, now: words.map(\.end).max() ?? 0)
        latestVolatile = fresh
        prevNow = max(prevNow, words.map(\.end).max() ?? 0)
        if !fresh.isEmpty {
          send(fresh, final: false)
          partialTurns += 1
          openHasWords = true
        } else if openHasWords {
          send([], final: false)
          openHasWords = false
        }
      }
    }
  }

  static func extract(_ a: AttributedString) -> [Word] {
    var out: [Word] = []
    for run in a.runs {
      guard let r = run.audioTimeRange else { continue }
      let txt = String(a[run.range].characters)
      for p in txt.split(whereSeparator: { $0.isWhitespace }) {
        out.append(Word(
          text: String(p), start: Int((r.start.seconds * 1000).rounded()),
          end: Int((r.end.seconds * 1000).rounded()), confidence: run.transcriptionConfidence))
      }
    }
    return out
  }
}

let busy = NSLock()
var inSession = false
func setBusy(_ b: Bool) -> Bool {  // returns the previous value
  busy.lock()
  defer { busy.unlock() }
  let was = inSession
  inSession = b
  return was
}

let params = NWParameters.tcp
let ws = NWProtocolWebSocket.Options()
ws.autoReplyPing = true
params.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!)
let listener = try NWListener(using: params)

listener.stateUpdateHandler = { state in
  switch state {
  case .ready: print("Apple speech server listening on ws://127.0.0.1:\(port)"); fflush(stdout)
  case .failed(let e): log("listener failed: \(e)"); exit(1)
  default: break
  }
}
listener.newConnectionHandler = { conn in
  conn.start(queue: .global())
  let session = Session(conn)
  if setBusy(true) {
    // Wait for the websocket handshake before replying.
    conn.stateUpdateHandler = { if case .ready = $0 { session.fail("server busy"); conn.stateUpdateHandler = nil } }
    return
  }
  log("session start")
  Task {
    await session.run()
    _ = setBusy(false)
  }
}
listener.start(queue: .main)
dispatchMain()
