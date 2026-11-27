#!/usr/bin/env python3
"""Serve Eloquence Web and its AssemblyAI endpoints."""

import json
import math
import os
from pathlib import Path
import threading
import tempfile
import uuid
import sys
import time
import signal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from http import HTTPStatus
from urllib.parse import urlparse
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))
from operation_logging import LOG_DIRECTORY, make_logger, operation
from local_env import env_value
from voice_activity_assets import ASSET_DIRECTORY, ASSET_TYPES
import clipper

LOGGER = make_logger("server")
PAGE = Path(__file__).with_name("assemblyai.html")
CLOUD_FILES = {
    "/clipper": ("clipper.html", "text/html; charset=utf-8"),
    "/clipper/": ("clipper.html", "text/html; charset=utf-8"),
    "/clipper.js": ("clipper.js", "text/javascript; charset=utf-8"),
    "/clipper.css": ("clipper.css", "text/css; charset=utf-8"),
    "/assemblyai": ("assemblyai.html", "text/html; charset=utf-8"),
    "/assemblyai-results.js": ("assemblyai-results.js", "text/javascript; charset=utf-8"),
    "/assemblyai.js": ("assemblyai.js", "text/javascript; charset=utf-8"),
    "/assemblyai-coaching.js": ("assemblyai-coaching.js", "text/javascript; charset=utf-8"),
    "/assemblyai-session.js": ("assemblyai-session.js", "text/javascript; charset=utf-8"),
    "/voice-activity.js": ("voice-activity.js", "text/javascript; charset=utf-8"),
    "/voice-activity-worker.js": ("voice-activity-worker.js", "text/javascript; charset=utf-8"),
    "/assemblyai-worklet.js": ("assemblyai-worklet.js", "text/javascript; charset=utf-8"),
}
# The page reuses the iOS app icon as its favicon.
APP_ICON = ROOT / "Eloquence/Assets.xcassets/AppIcon.appiconset/AppIcon.png"
FAVICON_ROUTE = "/favicon.png"
API_KEY_NAME = "ASSEMBLYAI_API_KEY"
OPENAI_KEY_NAME = "OPENAI_API_KEY"
FILLER_DECISION_ROUTE = "/coaching/filler"
DECISIONS_URL = "https://api.openai.com/v1/decisions"
FILLER_MODEL = "gpt-6-luna"
FILLER_PREDICATE = "unnecessary_filler"
MAX_DECISION_BYTES = 64 * 1024
TOKEN_EXPIRY_SECONDS = 60
CLOUD_SESSION_SECONDS = 1800
API_TIMEOUT_SECONDS = 15
TOKEN_URL = ("https://streaming.assemblyai.com/v3/token"
             f"?expires_in_seconds={TOKEN_EXPIRY_SECONDS}"
             f"&max_session_duration_seconds={CLOUD_SESSION_SECONDS}")
HOST = "127.0.0.1"
PORT = 8865
SESSION_DIRECTORY = ROOT / ".build" / "assemblyai-sessions"
SESSION_ROUTE = "/assemblyai/sessions/"
MAX_SESSION_BYTES = 32 * 1024 * 1024
PRIVATE_DIRECTORY_MODE = 0o700
SESSION_LOCK = threading.Lock()
EXCLUDED_SESSION_FIELDS = {
    "api_key", "apikey", "authorization", "access_token", "token", "credentials",
    "raw_audio", "audio_data", "audio_bytes", "pcm", "samples",
}


# Check export data before storage; raw audio and connection secrets stay out of JSON.
def validate_session(session, session_id):
    if not isinstance(session, dict) or session.get("local_session_id") != session_id:
        raise ValueError
    if not all(isinstance(session.get(key), str) and session[key]
               for key in ("started_at", "model", "source")):
        raise ValueError
    if not all(isinstance(session.get(key), list) and
               all(isinstance(item, dict) for item in session[key])
               for key in ("events", "turns", "words")):
        raise ValueError
    pending = [session]
    while pending:
        value = pending.pop()
        if isinstance(value, dict):
            if any(key.lower() in EXCLUDED_SESSION_FIELDS for key in value):
                raise ValueError
            pending.extend(value.values())
        elif isinstance(value, list):
            pending.extend(value)
        elif isinstance(value, float) and not math.isfinite(value):
            raise ValueError


# Replace one complete snapshot under a lock; delayed requests cannot undo newer data.
def save_session(session_id, revision, session):
    path = SESSION_DIRECTORY / f"{session_id}.json"
    with SESSION_LOCK:
        SESSION_DIRECTORY.mkdir(mode=PRIVATE_DIRECTORY_MODE, parents=True, exist_ok=True)
        if SESSION_DIRECTORY.is_symlink() or path.is_symlink():
            raise OSError("Session storage must not use symbolic links")
        SESSION_DIRECTORY.chmod(PRIVATE_DIRECTORY_MODE)
        if path.exists():
            stored_revision = json.loads(path.read_text())["save_revision"]
            if type(stored_revision) is not int or stored_revision <= 0:
                raise ValueError
            if stored_revision >= revision:
                return path.relative_to(ROOT).as_posix(), stored_revision
        temporary_path = None
        try:
            # Temporary files are private and on the same disk for atomic replacement.
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=SESSION_DIRECTORY,
                                             prefix=f".{session_id}.", suffix=".tmp", delete=False) as target:
                temporary_path = Path(target.name)
                json.dump({**session, "save_revision": revision}, target,
                          ensure_ascii=False, allow_nan=False, indent=2)
                target.write("\n")
                target.flush()
                os.fsync(target.fileno())
            os.replace(temporary_path, path)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)
    return path.relative_to(ROOT).as_posix(), revision


class Handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Status polls are frequent. Record failures without request bodies or paths.
        if len(args) > 1 and str(args[1]).isdigit() and int(args[1]) >= HTTPStatus.BAD_REQUEST:
            LOGGER.warning("operation=http status=failed method=%s code=%s", self.command, args[1])

    def send_response(self, code, message=None):
        self.response_code = code
        super().send_response(code, message)

    def handle_operation(self, action):
        path = urlparse(self.path).path
        # Tokenized routes use fixed names; logs cannot reveal source file names.
        route = path.strip("/").split("/")[0] or "page"
        if route not in {"page", "status", "assemblyai", "clipper"}:
            route = "unknown"
        started = time.monotonic()
        try:
            action()
        except Exception as error:
            LOGGER.error("operation=http_%s status=failed duration_seconds=%.3f error_type=%s",
                         route, time.monotonic() - started, type(error).__name__)
            raise
        else:
            code = getattr(self, "response_code", HTTPStatus.INTERNAL_SERVER_ERROR)
            # Omit successful health checks; retain failures for startup diagnosis.
            if route != "status" or code >= HTTPStatus.BAD_REQUEST:
                LOGGER.info("operation=http_%s status=%s duration_seconds=%.3f code=%s",
                            route, "success" if code < HTTPStatus.BAD_REQUEST else "failed",
                            time.monotonic() - started, code)

    def do_GET(self):
        self.handle_operation(self.get)

    def do_POST(self):
        self.handle_operation(self.post)

    def local_request(self):
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        return host in {f"{HOST}:{PORT}", f"localhost:{PORT}"} and (
            origin is None or origin in {f"http://{HOST}:{PORT}", f"http://localhost:{PORT}"})

    def reply(self, code, body, content_type="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def get(self):
        if not self.local_request():
            return self.reply(HTTPStatus.FORBIDDEN, {"error": "Local requests only"})
        path = urlparse(self.path).path
        if path.startswith("/clipper/api/") and clipper.handle(self, env_value(API_KEY_NAME)):
            return
        if path == "/":
            return self.reply(HTTPStatus.OK, PAGE.read_bytes(), "text/html; charset=utf-8")
        if path in CLOUD_FILES:
            filename, mime = CLOUD_FILES[path]
            return self.reply(HTTPStatus.OK, PAGE.with_name(filename).read_bytes(), mime)
        # Serve only pinned VAD assets; all other build files remain private.
        if path.startswith("/voice-activity/"):
            name = path.removeprefix("/voice-activity/")
            if name not in ASSET_TYPES:
                return self.reply(HTTPStatus.NOT_FOUND, {"error": "Not found"})
            try:
                data = (ASSET_DIRECTORY / name).read_bytes()
            except OSError:
                return self.reply(HTTPStatus.SERVICE_UNAVAILABLE,
                                  {"error": "Voice activity asset missing; restart ./eloquence.py web"})
            return self.reply(HTTPStatus.OK, data, ASSET_TYPES[name])
        if path == FAVICON_ROUTE:
            return self.reply(HTTPStatus.OK, APP_ICON.read_bytes(), "image/png")
        if path == "/status":
            return self.reply(HTTPStatus.OK, {"state": "ready", "contextual_fillers": bool(env_value(OPENAI_KEY_NAME))})
        self.reply(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    def post(self):
        if not self.local_request():
            return self.reply(HTTPStatus.FORBIDDEN, {"error": "Local requests only"})
        path = urlparse(self.path).path
        if path.startswith("/clipper/api/") and clipper.handle(self, env_value(API_KEY_NAME)):
            return
        if path == "/assemblyai/token":
            # Issue a short-lived token so the browser never receives the API key.
            try:
                key = env_value(API_KEY_NAME)
                if not key:
                    return self.reply(HTTPStatus.SERVICE_UNAVAILABLE,
                                      {"error": "Set ASSEMBLYAI_API_KEY in .env or the environment"})
                request = Request(TOKEN_URL, headers={"Authorization": key})
                with urlopen(request, timeout=API_TIMEOUT_SECONDS) as response:
                    token = json.load(response)["token"]
                return self.reply(HTTPStatus.OK, {"token": token})
            except HTTPError as error:
                return self.reply(HTTPStatus.BAD_GATEWAY,
                                  {"error": f"AssemblyAI token request failed (HTTP {error.code})"})
            except (OSError, URLError, ValueError, KeyError):
                return self.reply(HTTPStatus.BAD_GATEWAY,
                                  {"error": "Cannot get an AssemblyAI token"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Invalid length"})
        if path == FILLER_DECISION_ROUTE:
            return self.filler_decision(length)
        if path.startswith(SESSION_ROUTE):
            try:
                session_id = path.removeprefix(SESSION_ROUTE)
                if str(uuid.UUID(session_id)) != session_id:
                    raise ValueError
            except ValueError:
                return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Invalid session ID"})
            if length <= 0:
                return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Empty session request"})
            if length > MAX_SESSION_BYTES:
                return self.reply(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Session exceeds 32 MiB"})
            try:
                body = self.rfile.read(length)
                if len(body) != length:
                    raise ValueError
                data = json.loads(body)
                if not isinstance(data, dict) or type(data.get("revision")) is not int or data["revision"] <= 0:
                    raise ValueError
                session = data["session"]
                validate_session(session, session_id)
            except (OSError, ValueError, KeyError, TypeError, RecursionError):
                return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Invalid session export"})
            try:
                saved_path, revision = save_session(session_id, data["revision"], session)
            except (OSError, ValueError, KeyError, TypeError, RecursionError):
                return self.reply(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Cannot save session locally"})
            return self.reply(HTTPStatus.OK, {"path": saved_path, "revision": revision})
        self.reply(HTTPStatus.NOT_FOUND, {"error": "Not found"})

    # Keep the key on the server; return only the decision needed by the Coach.
    def filler_decision(self, length):
        if not 0 < length <= MAX_DECISION_BYTES:
            return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Invalid filler request size"})
        try:
            body = json.loads(self.rfile.read(length))
            questions = body["questions"]
            if (body.get("model") != FILLER_MODEL or not isinstance(body.get("input"), str)
                    or not isinstance(questions, list) or len(questions) != 1
                    or questions[0].get("type") != "predicate"
                    or questions[0].get("name") != FILLER_PREDICATE
                    or not isinstance(questions[0].get("instructions"), str)):
                raise ValueError
        except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
            return self.reply(HTTPStatus.BAD_REQUEST, {"error": "Invalid filler request"})
        key = env_value(OPENAI_KEY_NAME)
        if not key:
            return self.reply(HTTPStatus.SERVICE_UNAVAILABLE, {"error": "Context checks need OPENAI_API_KEY"})
        payload = {"model": FILLER_MODEL, "input": body["input"], "questions": questions}
        request = Request(DECISIONS_URL, data=json.dumps(payload).encode(),
                          headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        try:
            with urlopen(request, timeout=API_TIMEOUT_SECONDS) as response:
                result = json.load(response)
            for answer in result.get("answers", []):
                probability = answer.get("probability")
                if (answer.get("name") == FILLER_PREDICATE and type(probability) in (int, float)
                        and math.isfinite(probability) and 0 <= probability <= 1):
                    return self.reply(HTTPStatus.OK, {"probability": probability})
            return self.reply(HTTPStatus.BAD_GATEWAY, {"error": "Context check returned no decision"})
        except HTTPError as error:
            return self.reply(HTTPStatus.BAD_GATEWAY, {"error": f"Context check failed (HTTP {error.code})"})
        except (OSError, URLError, ValueError, AttributeError, TypeError):
            return self.reply(HTTPStatus.BAD_GATEWAY, {"error": "Context check failed"})

def stop_server(*_):
    raise KeyboardInterrupt


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, stop_server)
    print(f"Eloquence Web: http://{HOST}:{PORT}", flush=True)
    print(f"Logs: {LOG_DIRECTORY}", flush=True)
    with operation(LOGGER, "server_lifecycle", port=PORT):
        with ThreadingHTTPServer((HOST, PORT), Handler) as server:
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass
