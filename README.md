# Eloquence

Eloquence is a prototype real-time conversation coach. It listens to a live
conversation (or replayed audio) and alerts the speaker—via haptic buzzes on
iPhone or audio/visual cues on the web—when they speak too fast, use filler
words, restart sentences, talk in long unbroken stretches, or dominate speaking
time.

The project is still an active **work in progress**. Right now, development is
focused on nailing the core coaching experience and validating whether current
on-device and cloud streaming speech models (transcription, word timings, filler
retention, and live speaker diarization) are fast and reliable enough on **Eloquence Web**.
The **iOS port is partial and intentionally deferred** until the web experience
and underlying speech pipeline are solid.

![Eloquence Web prototype](docs/web.jpg)

## Architecture & repository layout

The web app, headless replay CLI, and iOS app all share a single coaching engine
(`tools/speech-inspector/assemblyai-coaching.js`), which runs directly in the
browser, in Node.js, and on iPhone via `JavaScriptCore`.

| Path | Description |
| --- | --- |
| `tools/speech-inspector/` | **Eloquence Web**: local web interface for live microphone and audio-file coaching (Solo and Group modes), local Silero VAD pause detection, and an audio clipper |
| `tools/apple-stream/` | Local macOS Swift server wrapping Apple's `SpeechTranscriber` behind the streaming protocol |
| `tools/voxtral_stream.py` | Local WebSocket bridge for Mistral Voxtral Realtime |
| `tools/replay/` | Headless CLI tools to replay audio files or saved session logs through the coaching engine |
| `Eloquence/` | **iOS prototype (early/incomplete)**: SwiftUI app streaming live audio to AssemblyAI with haptic feedback |
| `tests/` | Free, deterministic tests for coaching math, speaker identification, and session replay |
| `eloquence.py` | Single CLI entry point for running the web app, tests, replays, and iOS builds |

*Note: The research side of this project—including the audio datasets, model
benchmarks, and evaluation suites used to validate and tune the coaching
modules—is intentionally kept outside of Git (in a gitignored `research/`
directory) because the recordings contain private conversations.*

## Quick start

Run `./eloquence.py --help` to see all available commands.

### 1. Run deterministic tests

No API keys required (requires Node.js 22+):

```bash
./eloquence.py test
```

### 2. Run Eloquence Web

Create a `.env` file in the repository root with the keys for whichever engines
you want to use:

```bash
ASSEMBLYAI_API_KEY=...   # AssemblyAI streaming (Solo & Group)
MISTRAL_API_KEY=...      # Optional: Mistral Voxtral Realtime (Solo & Group)
OPENAI_API_KEY=...       # Optional: contextual filler ("like", "so") and restart checks
```

Apple `SpeechTranscriber` (Solo mode) runs locally on macOS 26+ with no API key.

Start the local web app:

```bash
./eloquence.py web
```

### 3. Run the iOS prototype (early WIP)

The iOS app is an early subset of the web experience (full porting is deferred
until the web implementation is nailed down). Requires Xcode and an Apple
Account (a free Personal Team works, requiring reinstall every seven days).

![Eventual iOS concept mockup](docs/mockup.png)

1. Sign in under **Xcode > Settings > Accounts**, connect your iPhone, tap
   **Trust**, and enable **Settings > Privacy & Security > Developer Mode**.
2. Add your device and team IDs to `.env`:

   ```bash
   ASSEMBLYAI_API_KEY=...
   ELOQUENCE_DEVICE_ID=...  # "physical" row from: xcrun devicectl list devices
   ELOQUENCE_TEAM_ID=...    # Xcode > Settings > Accounts
   ```

3. Build, install, and launch:

   ```bash
   ./eloquence.py install-ios
   ```

   *(Note: API keys are embedded into the local iOS build for prototyping; do
   not distribute compiled builds.)*

Without a physical iPhone, run it in Simulator using your Mac's microphone
(without haptics):

```bash
./eloquence.py run-simulator <SIMULATOR_ID>
```
