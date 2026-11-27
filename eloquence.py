#!/usr/bin/env python3
"""One entry point for people and agents working on Eloquence."""

import argparse
import datetime
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser
import uuid
from pathlib import Path
from tools.local_env import env_value
from tools.voice_activity_assets import ensure_assets
from tools.operation_logging import LOG_DIRECTORY, make_logger, operation

ROOT = Path(__file__).resolve().parent
INSPECTOR_URL = "http://127.0.0.1:8865"
INSPECTOR_STATUS_URL = f"{INSPECTOR_URL}/status"
STARTUP_TIMEOUT_SECONDS = 20
DEFAULT_EVAL_TRIALS = 1
APPLE_STREAM_PACKAGE = "tools/apple-stream"
APPLE_STREAM_BINARY = ROOT / APPLE_STREAM_PACKAGE / ".build/release/apple-stream"
APPLE_STREAM_PORT = "8866"
VOXTRAL_STREAM_PORT = "8867"
# The page's own files are read on every request; these servers load their code once,
# so web restarts one when its sources change. A restart drops that server's live streams.
SHARED_PYTHON = ["tools/local_env.py", "tools/operation_logging.py"]
WATCHED_SOURCES = {
    "server": ["tools/speech-inspector/server.py", "tools/speech-inspector/clipper.py", "tools/voice_activity_assets.py", *SHARED_PYTHON],
    "apple": [f"{APPLE_STREAM_PACKAGE}/Package.swift", f"{APPLE_STREAM_PACKAGE}/Sources"],
    "voxtral": ["tools/voxtral_stream.py", *SHARED_PYTHON],
}
WATCH_INTERVAL_SECONDS = 1
LOGGER = make_logger("cli")
IOS_BUNDLE_ID = "dev.alex.eloquence.prototype"
API_KEY_NAME = "ASSEMBLYAI_API_KEY"
OPENAI_KEY_NAME = "OPENAI_API_KEY"
XCODEBUILD = ["xcodebuild", "-project", "Eloquence.xcodeproj", "-scheme", "Eloquence", "-derivedDataPath", ".build"]
# Keep earlier command names so saved commands still work.
COMMAND_ALIASES = {
    "inspect": "web",
    "build": "build-ios",
    "install": "install-ios",
    "simulator": "run-simulator",
}
HELP_COMMANDS = {"help", "--help", "-h"}
KNOWN_COMMANDS = ({"web", "replay", "test", "eval", "eval-restarts", "build-ios", "install-ios", "run-simulator", "generate-project",
                  "pull-ios-sessions", "replay-session"}
                  | COMMAND_ALIASES.keys() | HELP_COMMANDS)

HELP = f"""Eloquence tools

For people
  ./eloquence.py web
      Start Eloquence Web and open the page. Solo: every word is yours. Group: several
      speakers, only you coached; needs AssemblyAI or Voxtral speaker labels. Say the setup phrase
      shown on the page or pick your label under Me. With Voxtral you can add reference clips of
      your voice instead of the phrase. Voxtral Group has no um/uh; Apple has no Group.
      Stay running until Ctrl+C. If the server is running, open it and exit. Code changes need
      only a page refresh: web restarts the server, bridge or Apple server whose code changed,
      which drops that server's live streams. Changes to eloquence.py itself need a restart.
      Stream microphone audio or an audio file. File replay streams at playback speed, so it
      behaves like live input. Pick the engine on the page: AssemblyAI (needs ASSEMBLYAI_API_KEY
      in the environment or .env), Apple SpeechTranscriber (local; web builds and starts
      tools/apple-stream on port 8866, and continues without it if that fails), or Mistral
      Voxtral Realtime 3 (needs MISTRAL_API_KEY; web starts tools/voxtral_stream.py on port
      8867, which holds the key, and continues without it).
      In Solo, local Silero voice activity runs in the browser. The first start downloads verified
      model and runtime files to .build/voice-activity/; later starts use those files.
      OPENAI_API_KEY enables paid checks of complete sentences for expressions such as "like"
      and "so". Checks wait for final sentence punctuation or the end of a turn.
      Without it, Fillers counts direct fillers such as "um" only.
      Each run saves to .build/assemblyai-sessions/; exportSession() in
      tools/speech-inspector/assemblyai.js describes the file.
      Open /clipper to find speaker turns and save named audio clips. Clips stay in
      research/audio/; transcripts and offsets in .build/clipper/.

For coding agents
  ./eloquence.py replay FILE [--start SECONDS] [--end SECONDS] [--engine assemblyai|apple|voxtral] [--speaker X] [--reference FILE]... [--max-speakers N]
      Replay audio without a browser, solo; --speaker X runs Group and coaches label X (no
      setup phrase; --reference FILE, voxtral only, repeatable, 3–15 s of your voice, runs Group as
      ME; --max-speakers is assemblyai only). Saves session and module logs. apple needs the
      local server: tools/apple-stream/.build/release/apple-stream --port 8866. voxtral needs
      the bridge: python3 tools/voxtral_stream.py --port 8867.
      Use replay --help for model and output options.
  ./eloquence.py replay-session FILE [--speaker X] [--curve "10:40,25:15,50:5"] [--recovery SECONDS] [--cooldown SECONDS]
      Replay a saved session (phone or web JSON with events) through the current pace code, with
      no API calls. Prints the buzz tuning in use, then the pace timeline with the budget in
      percent; for phone files, also the WPM the phone showed and where it differs. BUZZ marks
      replayed buzzes, "phone buzzed" what the phone did (old builds used older rules).
      --curve is PERCENT_OVER:SECONDS_TO_BUZZ points; defaults live in the tuning block at the
      top of tools/speech-inspector/assemblyai-coaching.js, and the phone picks them up on
      reinstall. --speaker X skips the setup phrase, coaching label X.
  ./eloquence.py --help
      Show this guide and the supported commands.
  ./eloquence.py test
      Run the coaching module, speaker identity, and session tests. Free, no API calls.
      Run after changing coaching or page code.
  ./eloquence.py eval [--study] [--trials N] [--case CASE_ID]
      Score Luna on authored cases (paid; needs OPENAI_API_KEY and local research/evals/;
      default: {DEFAULT_EVAL_TRIALS} trial per case). Case and scoring rules:
      research/evals/luna.py docstring. --trials N changes the trial count. --study compares
      input and reasoning settings. Each run writes a standalone report.html in .build/evals/.
  ./eloquence.py eval-restarts [--schedule word|chunk|both] [--case CASE_ID]
      Score OpenAI's Decisions API as a live restart detector on a sliding window of words (paid;
      needs OPENAI_API_KEY and local research/evals/). Rules: research/evals/restarts.py docstring.
      Prints a summary table and writes restarts.json to .build/evals/<time>-restarts/. Responses
      are cached in .build/evals/decisions-cache.jsonl, so reruns are free.
  ./eloquence.py build-ios
      Build the iPhone app without signing it.
  ./eloquence.py run-simulator SIMULATOR_ID
      Build and open the app in a simulator. List IDs: xcrun simctl list devices available
      The simulator streams the Mac microphone and cannot vibrate.
  ./eloquence.py install-ios [DEVICE_ID TEAM_ID]
      Build, install, and start the app on a connected iPhone. Defaults come from
      ELOQUENCE_DEVICE_ID and ELOQUENCE_TEAM_ID in .env or the environment.
      Device ID: xcrun devicectl list devices (the "physical" row).
      Team ID: Xcode > Settings > Accounts, or the OU field of your Apple Development certificate.
      Each phone session is saved to the app's Documents folder (also visible in the Files app)
      as JSON shaped like the web sessions, plus the pace readings the phone showed, the Coach
      config and a hash of the coaching rules; the audio sent to AssemblyAI is saved beside it
      as a WAV with the same name.
      Say the phrase at the top of the screen so the app knows which voice is yours. It then
      shows your pace and buzzes twice when you stay over 120 WPM long enough (a speed budget,
      then a 60 s cooldown), after your first 10 s of speech. Pace updates when you pause,
      because speaker labels arrive at the end of a turn.
      Needs ASSEMBLYAI_API_KEY in the environment or .env; the key is built into the app,
      so do not share the build. OPENAI_API_KEY (optional, same places, also built in) turns on
      restart and context filler checks through OpenAI's Decisions API (paid).
      Without it Restarts shows off; Fillers counts direct fillers such as "um" only.
      Words such as "like" need the key for context checks. Checks wait for final sentence
      punctuation or the end of a turn, then send the complete sentence.
      First sign in to an Apple Account in Xcode, trust the phone, and enable Developer Mode.
      A free Personal Team works but needs reinstalling every seven days.
  ./eloquence.py pull-ios-sessions [DEVICE_ID]
      Copy the phone's saved sessions into .build/phone-sessions/. Default device comes from
      ELOQUENCE_DEVICE_ID. The phone must be unlocked and connected. Copies the JSON and the
      WAV of each session. Run ./eloquence.py replay .build/phone-sessions/NAME.wav to stream
      the audio through AssemblyAI again (paid).
  ./eloquence.py generate-project
      Rebuild the Xcode project after Swift source changes.

Common options
  ./eloquence.py web --no-browser
      Start Eloquence Web without opening a browser. Use this for automation.

Audio files belong in research/audio/ without subfolders. Research notes, evals,
and audio stay in research/ (ignored by Git). Model output and reports stay in .build/.

Logs: {LOG_DIRECTORY}
Logs record operation time and failures. Files rotate automatically.

Help: ./eloquence.py --help
Eloquence Web: {INSPECTOR_URL}
"""


def run(command, env=None):
    subprocess.run(command, cwd=ROOT, env=env, check=True)


def build_ios():
    # Build without signing so compilation does not need an Apple Account.
    run([*XCODEBUILD, "-configuration", "Release", "-destination", "generic/platform=iOS",
         "CODE_SIGNING_ALLOWED=NO", "build"])
    return 0


# Info.plist reads the key as a build setting. Xcode takes build settings from the
# environment too; passing it there keeps the key out of the command line and build log.
def ios_key_environment():
    key = env_value(API_KEY_NAME)
    if not key:
        print(f"Set {API_KEY_NAME} in .env or the environment.", file=sys.stderr)
        return None
    openai_key = env_value(OPENAI_KEY_NAME)
    if not openai_key:
        print(f"{OPENAI_KEY_NAME} is not set: the app is built with restart and context filler checks off.")
    return {**os.environ, API_KEY_NAME: key, OPENAI_KEY_NAME: openai_key or ""}


def run_simulator(arguments):
    parser = argparse.ArgumentParser(prog="./eloquence.py run-simulator")
    parser.add_argument("simulator_id", help="List IDs: xcrun simctl list devices available")
    device = parser.parse_args(arguments).simulator_id
    env = ios_key_environment()
    if env is None:
        return 2
    run([*XCODEBUILD, "-destination", f"id={device}", "CODE_SIGNING_ALLOWED=NO", "build"], env)
    # Booting an already booted simulator fails; bootstatus waits either way.
    subprocess.call(["xcrun", "simctl", "boot", device], stderr=subprocess.DEVNULL)
    run(["xcrun", "simctl", "bootstatus", device, "-b"])
    run(["xcrun", "simctl", "install", device, ".build/Build/Products/Debug-iphonesimulator/Eloquence.app"])
    subprocess.call(["xcrun", "simctl", "terminate", device, IOS_BUNDLE_ID], stderr=subprocess.DEVNULL)
    run(["xcrun", "simctl", "launch", device, IOS_BUNDLE_ID])
    return 0


def install_ios(arguments):
    parser = argparse.ArgumentParser(prog="./eloquence.py install-ios")
    # Phone and Apple team differ per developer, so defaults live in .env, not Git.
    parser.add_argument("device_id", nargs="?", default=env_value("ELOQUENCE_DEVICE_ID"))
    parser.add_argument("team_id", nargs="?", default=env_value("ELOQUENCE_TEAM_ID"))
    args = parser.parse_args(arguments)
    if not args.device_id or not args.team_id:
        print("Set ELOQUENCE_DEVICE_ID and ELOQUENCE_TEAM_ID in .env, or pass them. See --help.", file=sys.stderr)
        return 2
    env = ios_key_environment()
    if env is None:
        return 2
    # Xcode manages free provisioning after the account and phone are paired.
    run([*XCODEBUILD, "-configuration", "Release", "-destination", f"id={args.device_id}",
         "-allowProvisioningUpdates", "-allowProvisioningDeviceRegistration",
         f"DEVELOPMENT_TEAM={args.team_id}", "build"], env)
    run(["xcrun", "devicectl", "device", "install", "app", "--device", args.device_id,
         ".build/Build/Products/Release-iphoneos/Eloquence.app"])
    run(["xcrun", "devicectl", "device", "process", "launch", "--device", args.device_id, IOS_BUNDLE_ID])
    return 0


def pull_ios_sessions(arguments):
    parser = argparse.ArgumentParser(prog="./eloquence.py pull-ios-sessions")
    parser.add_argument("device_id", nargs="?", default=env_value("ELOQUENCE_DEVICE_ID"))
    args = parser.parse_args(arguments)
    if not args.device_id:
        print("Set ELOQUENCE_DEVICE_ID in .env, or pass the device ID. See --help.", file=sys.stderr)
        return 2
    destination = ROOT / ".build" / "phone-sessions"
    destination.mkdir(parents=True, exist_ok=True)
    run(["xcrun", "devicectl", "device", "copy", "from", "--device", args.device_id,
         "--domain-type", "appDataContainer", "--domain-identifier", IOS_BUNDLE_ID,
         "--source", "Documents", "--destination", str(destination)])
    print(f"Copied to {destination}")
    return 0


def run_tests():
    node = shutil.which("node")
    if not node:
        print("Node.js 22+ is required for tests.", file=sys.stderr)
        return 2
    # Run every file so one failure does not hide another.
    results = [subprocess.call([node, str(ROOT / "tests" / name)], cwd=ROOT)
               for name in ("modules.mjs", "identity.mjs", "session.mjs")]
    return max(results)


def evaluate_coaching(arguments):
    parser = argparse.ArgumentParser(prog="./eloquence.py eval")
    parser.add_argument("--study", action="store_true", help="Compare Luna input and reasoning settings")
    parser.add_argument("--trials", type=int, default=DEFAULT_EVAL_TRIALS, help=f"Luna trials per case (default: {DEFAULT_EVAL_TRIALS})")
    parser.add_argument("--min-success", type=float, help="Optional Luna success-rate gate, from 0 to 1")
    parser.add_argument("--case", help="Run one Luna case")
    args = parser.parse_args(arguments)
    if args.trials < 1:
        parser.error("--trials must be positive")
    if args.min_success is not None and not 0 <= args.min_success <= 1:
        parser.error("--min-success must be between 0 and 1")
    if args.study and args.min_success is not None:
        parser.error("--min-success is not available for a study")
    evals_dir = ROOT / "research" / "evals"
    if not evals_dir.is_dir():
        print("Local evaluation assets were not found in research/evals/.", file=sys.stderr)
        return 2
    # Keep each run and its inputs so the HTML is independent of the workspace.
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    output = ROOT / ".build" / "evals" / f"{stamp}-{uuid.uuid4().hex[:8]}"
    output.mkdir(parents=True)
    name = "study" if args.study else "luna"
    report_path = output / f"{name}.json"
    command = [sys.executable, str(evals_dir / f"{name}.py"),
               "--trials", str(args.trials), "--output", str(report_path)]
    if not args.study:
        command.append("--live")
    if args.case:
        command.extend(["--case", args.case])
    if args.min_success is not None:
        command.extend(["--min-success", str(args.min_success)])
    code = subprocess.call(command, cwd=ROOT)
    if not report_path.exists():
        print("The eval did not produce a report.", file=sys.stderr)
        return max(code, 2)
    html_path = output / "report.html"
    code = max(code, subprocess.call([sys.executable, str(evals_dir / "report.py"),
                                      "--report", str(report_path), "--output", str(html_path)], cwd=ROOT))
    print(f"HTML report: {html_path}")
    return code


def inspector_status():
    try:
        with urllib.request.urlopen(INSPECTOR_STATUS_URL, timeout=1) as response:
            state = json.load(response)
        return state if isinstance(state, dict) and "state" in state else None
    except (OSError, ValueError, urllib.error.URLError):
        return None


def start_apple_stream():
    """Build and start the local Apple speech server; None (with a warning) if that fails."""
    if not (ROOT / APPLE_STREAM_PACKAGE / "Package.swift").exists():
        print(f"Warning: {APPLE_STREAM_PACKAGE} not found; the Apple engine is unavailable.", flush=True)
        return None
    print("Building the Apple speech server (the first build may take a minute)…", flush=True)
    build = subprocess.call(["swift", "build", "-c", "release", "--package-path", APPLE_STREAM_PACKAGE], cwd=ROOT)
    if build != 0 or not APPLE_STREAM_BINARY.exists():
        print("Warning: the Apple speech server did not build; the Apple engine is unavailable.", flush=True)
        return None
    return subprocess.Popen([str(APPLE_STREAM_BINARY), "--port", APPLE_STREAM_PORT], cwd=ROOT)


def start_web_server():
    return subprocess.Popen([sys.executable, "tools/speech-inspector/server.py"], cwd=ROOT)


# Newest modification time under the given paths; a change restarts that server.
def source_stamp(paths):
    files = [file for path in paths for file in ((ROOT / path).rglob("*") if (ROOT / path).is_dir() else [ROOT / path])]
    return max((file.stat().st_mtime_ns for file in files if file.is_file()), default=0)


def start_voxtral_stream():
    """Start the local Voxtral bridge; None (with a warning) if it cannot run."""
    try:
        import websockets  # noqa: F401
    except ImportError:
        print("Warning: the Voxtral engine is unavailable; run pip install websockets.", flush=True)
        return None
    if not env_value("MISTRAL_API_KEY"):
        print("Warning: the Voxtral engine is unavailable; set MISTRAL_API_KEY in .env or the environment.", flush=True)
        return None
    return subprocess.Popen([sys.executable, "tools/voxtral_stream.py", "--port", VOXTRAL_STREAM_PORT], cwd=ROOT)


def open_inspector(no_browser=False):
    page_url = INSPECTOR_URL
    if inspector_status() is not None:
        print(f"Eloquence Web is already running: {page_url}")
        print("Stop it in the terminal that started it.")
        if not no_browser:
            webbrowser.open(page_url)
        return 0

    print("Starting Eloquence Web…", flush=True)
    try:
        ensure_assets()
    except (OSError, ValueError) as error:
        print(f"Warning: voice activity is unavailable: {error}. Restart web to retry.", flush=True)
    stamps = {name: source_stamp(paths) for name, paths in WATCHED_SOURCES.items()}
    starters = {"server": start_web_server, "apple": start_apple_stream, "voxtral": start_voxtral_stream}
    children = {name: start() for name, start in starters.items()}
    server = children["server"]
    try:
        deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
        while time.monotonic() < deadline:
            if server.poll() is not None:
                print("The Eloquence Web server stopped during startup.", file=sys.stderr)
                return server.returncode or 1
            if inspector_status() is not None:
                break
            time.sleep(0.25)
        else:
            print("The server did not start. Check that port 8865 is free.", file=sys.stderr)
            return 1

        print(f"Eloquence Web is ready: {page_url}", flush=True)
        if not no_browser:
            if not webbrowser.open(page_url):
                print("Open that address in your browser.", flush=True)
        print("Press Ctrl+C to stop the server. Code changes restart the affected server; refresh the page.", flush=True)
        stopped = set()
        while True:
            time.sleep(WATCH_INTERVAL_SECONDS)
            for name, paths in WATCHED_SOURCES.items():
                stamp = source_stamp(paths)
                if stamp != stamps[name]:
                    stamps[name] = stamp
                    print(f"{name} code changed; restarting it.", flush=True)
                    stop_process(children[name])
                    children[name] = starters[name]()
                    stopped.discard(name)
                elif children[name] is not None and children[name].poll() is not None and name not in stopped:
                    stopped.add(name)
                    print(f"Warning: {name} stopped; it restarts when its code changes.", flush=True)
    except KeyboardInterrupt:
        print("\nStopping Eloquence Web…", flush=True)
        return 0
    finally:
        for process in children.values():
            stop_process(process)


def stop_process(process):
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def main(arguments):
    if not arguments or arguments[0] in HELP_COMMANDS:
        print(HELP)
        return 0

    command, *rest = arguments
    command = COMMAND_ALIASES.get(command, command)
    if command == "replay":
        node = shutil.which("node")
        if not node:
            print("Node.js 22+ is required for replay.", file=sys.stderr)
            return 2
        return subprocess.call([node, str(ROOT / "tools/replay/assemblyai.mjs"), *rest], cwd=ROOT)
    if command == "replay-session":
        node = shutil.which("node")
        if not node:
            print("Node.js 22+ is required for replay-session.", file=sys.stderr)
            return 2
        return subprocess.call([node, str(ROOT / "tools/replay/session.mjs"), *rest], cwd=ROOT)
    if command == "test":
        return run_tests()
    if command == "eval":
        return evaluate_coaching(rest)
    if command == "eval-restarts":
        script = ROOT / "research/evals/restarts.py"
        if not script.is_file():
            print("Local evaluation assets were not found in research/evals/.", file=sys.stderr)
            return 2
        return subprocess.call([sys.executable, str(script), *rest], cwd=ROOT)
    if command == "web":
        parser = argparse.ArgumentParser(prog="./eloquence.py web")
        parser.add_argument("--no-browser", action="store_true", help="Print the page URL without opening it")
        args = parser.parse_args(rest)
        return open_inspector(args.no_browser)

    if command == "build-ios":
        return build_ios()
    if command == "run-simulator":
        return run_simulator(rest)
    if command == "install-ios":
        return install_ios(rest)
    if command == "pull-ios-sessions":
        return pull_ios_sessions(rest)
    if command == "generate-project":
        return subprocess.call([sys.executable, str(ROOT / "scripts/generate-project.py"), *rest], cwd=ROOT)

    print(f"Unknown command: {command}\n", file=sys.stderr)
    print(HELP, file=sys.stderr)
    return 2


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "help"
    try:
        with operation(LOGGER, "command", command=command if command in KNOWN_COMMANDS else "unknown"):
            code = main(sys.argv[1:])
            if code:
                raise subprocess.CalledProcessError(code, "command")
    except subprocess.CalledProcessError as error:
        code = error.returncode
    raise SystemExit(code)
