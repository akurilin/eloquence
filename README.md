# Eloquence

**A real-time conversation coach.** Eloquence listens while you talk and gives
you a quiet nudge, such as a buzz on your phone, the moment you start rushing,
filling silence with "um" and "like", or taking over the conversation. You can
fix it in that conversation instead of hearing about it afterwards.

> [!NOTE]
> **Status: early prototype, work in progress.** The main question right now is
> whether today's streaming speech models are fast and accurate enough to coach
> someone live. Most work happens in **Eloquence Web**, a local browser app for
> developing and testing the coaching. The iPhone app covers only part of it and
> will catch up once the web version and the speech pipeline are solid.

![Eloquence Web coaching a live session](docs/web.jpg)

## Why

Most speaking feedback comes too late. A recording, a coach, or a transcript
can tell you that you talked too fast in a meeting, but only after the meeting.
Habits like filler words, rushing, or long monologues are hard to break
because you don't notice them while you're doing them.

Eloquence aims to be a discreet, always-on coach for everyday conversations:
meetings, interviews, dinners, phone calls. It tracks only your voice, gives
feedback you can feel without anyone else noticing, and leaves the other people
in the conversation alone. It is useful for:

- **Practice.** Rehearse a talk, an interview, or a pitch and get feedback as
  you go.
- **Real conversations.** Build better habits in the conversations that matter,
  not only in rehearsal.
- **Review.** Every session is saved with its transcript and flags, so you can
  look back at what was flagged and when.

## What it coaches

| Coach | Flags when you… |
| --- | --- |
| **Pace** | speak faster than your words-per-minute limit for long enough |
| **Fillers** | say "um" and "uh", plus "like", "so", "you know" and similar when used as filler (an LLM tells filler use from real use) |
| **Possible restarts** | drop a sentence partway and start it again |
| **Long sentences** | run sentences on past a word limit |
| **Speech without pauses** | talk for a long time without stopping to breathe |
| **Speaking stretch** | hold the floor for too long in a group conversation |
| **Word share** | say much more than your share of the words in a group conversation |

Every coach can be turned on or off and has its own limit.

**On the roadmap:** interruptions and vocal fry. Neither can be detected
reliably from what current streaming speech APIs return.

### Solo and Group

- **Solo**: every word heard is yours. Good for practice.
- **Group**: several people talk and only you get coached. Eloquence tells
  your voice apart by having you say a short setup phrase, or, with some
  engines, from reference clips of your voice. What the others say still counts
  toward shared measures such as word share.

## How it works

```
 microphone / audio file
          │
          ▼
 streaming speech engine ──── AssemblyAI (cloud) · Apple SpeechTranscriber
          │                   (on-device, macOS) · Mistral Voxtral Realtime
          │  words, timings, speaker labels
          ▼
 coaching engine ◄─────────── optional LLM checks for context fillers
 (one JavaScript module)      and restarts
          │
          ▼
 cues: on-screen and audio (web) · haptic buzzes (iPhone)
```

The coaching rules live in one JavaScript module,
[`tools/speech-inspector/assemblyai-coaching.js`](tools/speech-inspector/assemblyai-coaching.js).
The browser, the headless replay tools in Node.js, and the iPhone app (through
JavaScriptCore) all run that same module, so a session behaves the same
wherever it runs and can be replayed to tune the rules.

The hard part is the speech layer, not the coaching rules. A cue only helps if
it arrives within about a second, which needs:

- **low latency** from speech to final word timings,
- **filler retention**, since many transcribers quietly drop "um" and "uh",
- **live speaker diarization** that reliably tells you apart from everyone else.

Eloquence Web lets you switch between engines and compare them side by side on
live or recorded audio.

## Getting started

Requires **Python 3** and **Node.js 22+**. Every workflow runs through one
entry point:

```bash
./eloquence.py --help
```

### Run the tests

These are free and deterministic, with no API keys:

```bash
./eloquence.py test
```

### Run Eloquence Web

Create a `.env` in the repository root with keys for the engines you want:

```bash
ASSEMBLYAI_API_KEY=...   # AssemblyAI streaming (Solo and Group)
MISTRAL_API_KEY=...      # Optional: Mistral Voxtral Realtime (Solo and Group)
OPENAI_API_KEY=...       # Optional: context checks for fillers like "like" and "so", and restarts
```

Apple SpeechTranscriber runs on-device on macOS 26+ and needs no key (Solo
only). Then start the app:

```bash
./eloquence.py web
```

It opens at <http://127.0.0.1:8865>. You can coach from your microphone or
replay an audio file at real-time speed.

### Run the iPhone prototype

The iPhone app is an early subset of the web app. It streams to AssemblyAI and
buzzes when you go over your pace limit, and it shows filler and restart
counts on screen. It needs Xcode and an Apple Account; a
free Personal Team works, but you have to reinstall every seven days.

1. Sign in under **Xcode › Settings › Accounts**, connect your iPhone, tap
   **Trust**, and turn on **Settings › Privacy & Security › Developer Mode**.
2. Add your device and team IDs to `.env`:

   ```bash
   ASSEMBLYAI_API_KEY=...
   ELOQUENCE_DEVICE_ID=...  # "physical" row from: xcrun devicectl list devices
   ELOQUENCE_TEAM_ID=...    # Xcode › Settings › Accounts
   ```

3. Build, install, and launch:

   ```bash
   ./eloquence.py install-ios
   ```

> [!WARNING]
> To keep the prototype simple, API keys are built into the local iOS build.
> Don't share the compiled app.

Without an iPhone, you can run it in Simulator with your Mac's microphone (no
haptics):

```bash
./eloquence.py run-simulator <SIMULATOR_ID>
```

<p align="center">
  <img src="docs/mockup.png" alt="Concept mockup of the iPhone voice setup and live transcript" width="640"><br>
  <em>Concept mockup of the iPhone flow: set up your voice, then coach a live conversation.</em>
</p>

## Repository layout

| Path | What's there |
| --- | --- |
| [`eloquence.py`](eloquence.py) | Command-line entry point: web app, tests, replays, iOS builds |
| [`tools/speech-inspector/`](tools/speech-inspector/) | **Eloquence Web**: live and file coaching, in-browser Silero voice activity detection for pauses, and an audio clipper |
| [`tools/apple-stream/`](tools/apple-stream/) | Local macOS Swift server that wraps Apple's SpeechTranscriber |
| [`tools/voxtral_stream.py`](tools/voxtral_stream.py) | Local WebSocket bridge to Mistral Voxtral Realtime |
| [`tools/replay/`](tools/replay/) | Headless replay of audio files and saved sessions through the coaching engine |
| [`Eloquence/`](Eloquence/) | iPhone prototype (SwiftUI) |
| [`tests/`](tests/) | Deterministic tests for coaching math, speaker identification, and session replay |

The research side of the project is kept out of Git on purpose: the recorded
conversations, model benchmarks, and evaluation suites used to tune the coaches.
The recordings contain private conversations, so they stay in a local,
gitignored `research/` directory.
