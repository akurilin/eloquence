#!/usr/bin/env python3
"""Local bridge: Mistral Voxtral Realtime behind the AssemblyAI streaming protocol.

The bridge holds MISTRAL_API_KEY so the page and the replay need no Mistral code.
Clients get Begin, Turn and Termination events like tools/apple-stream sends."""

import argparse
import asyncio
import base64
import json
import re
import string
import sys
import time
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from websockets.asyncio.client import connect
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

sys.path.insert(0, str(Path(__file__).resolve().parent))
from local_env import env_value
from operation_logging import make_logger

LOGGER = make_logger("voxtral_stream")
MODEL = "voxtral-mini-transcribe-realtime-3-0"
UPSTREAM_URL = f"wss://api.mistral.ai/v1/audio/transcriptions/realtime?model={MODEL}"
# Only this page and the Node replay (no Origin header) may spend the key.
ORIGINS = [None, "http://127.0.0.1:8865", "http://localhost:8865"]
BYTES_PER_MS = 32  # 16 kHz * 2 bytes / 1000
DONE_TIMEOUT_SECONDS = 15
# Deltas carry no timestamps. Measured 21 October 2026 at target_streaming_delay_ms 480:
# a word's delta arrived a median 0.9 s after the word ended in Mistral's batch word
# timestamps (p10 0.8 s, p90 1.0 s, three 25 s solo runs). The API gives no word
# lengths, so a word is assumed to last WORD_MS.
WORD_DELAY_MS = 900
WORD_MS = 400
REFERENCE_PREFIX = "me_"


async def handle(client):
    query = parse_qs(urlparse(client.request.path).query)
    if urlparse(client.request.path).path != "/v3/ws" or query.get("sample_rate") != ["16000"] \
            or query.get("encoding") != ["pcm_s16le"]:
        await send(client, {"type": "Error", "error": "Only /v3/ws with sample_rate=16000 and encoding=pcm_s16le is supported"})
        return
    key = env_value("MISTRAL_API_KEY")
    if not key:
        await send(client, {"type": "Error", "error": "Set MISTRAL_API_KEY in .env or the environment"})
        return
    begun = time.monotonic()
    try:
        upstream = await connect(UPSTREAM_URL, additional_headers={"Authorization": f"Bearer {key}"})
    except Exception as error:
        status = getattr(getattr(error, "response", None), "status_code", None)
        LOGGER.warning("operation=connect status=failed error=%s http=%s", type(error).__name__, status)
        await send(client, {"type": "Error", "error": f"Cannot connect to Mistral ({status or type(error).__name__})"})
        return
    try:
        await bridge(client, upstream, begun, query.get("speaker_labels") == ["true"], query.get("references") == ["true"])
    except ConnectionClosed:
        pass
    finally:
        await upstream.close()


async def bridge(client, upstream, begun, diarize, references):
    state = {"audio_bytes": 0, "terminated": False, "failed": False}
    words, turn, last_end = [], 0, 0  # last_end keeps estimated word times increasing across turns
    speakers = {}  # Mistral speaker_id -> "A", "B", ... in order of first appearance

    def speaker_letter(speaker_id):
        if not speaker_id:
            return "UNKNOWN"
        if speaker_id.startswith(REFERENCE_PREFIX):
            return "ME"  # the user's reference clips; ME takes no letter
        return speakers.setdefault(speaker_id, string.ascii_uppercase[min(len(speakers), 25)])

    def audio_ms():
        return state["audio_bytes"] // BYTES_PER_MS

    async def emit(end_of_turn):
        final = [w | {"word_is_final": end_of_turn or i < len(words) - 1} for i, w in enumerate(words)]
        await send(client, {"type": "Turn", "turn_order": turn, "turn_is_formatted": True,
                            "end_of_turn": end_of_turn, "end_of_turn_confidence": 1 if end_of_turn else 0,
                            **({"speaker_label": words[0].get("speaker", "UNKNOWN")} if diarize else {}),
                            "transcript": " ".join(w["text"] for w in words), "words": final})

    async def end_turn():
        nonlocal words, turn
        if words:
            await emit(True)
            turn += 1
            words = []

    async def add_text(text, speaker=None):
        nonlocal last_end
        pieces = re.findall(r"(\s*)(\S+)", text)
        if not pieces:
            return
        # A piece that continues the previous word keeps that word's speaker, whoever Mistral names.
        def continues(space, piece, after_word):
            return after_word and (not space or not re.search(r"\w", piece))
        if diarize and words and speaker and words[-1].get("speaker") != speaker and not continues(*pieces[0], True):
            await end_turn()
        fresh, after_word = 0, bool(words)
        for space, piece in pieces:
            fresh += not continues(space, piece, after_word)
            after_word = True
        # One event can hold several words; spread them instead of stacking them 1 ms apart.
        estimated_end = max(audio_ms() - WORD_DELAY_MS, last_end + fresh)
        span_start = max(last_end, estimated_end - WORD_MS * fresh)
        width, index = estimated_end - span_start, 0
        for space, piece in pieces:
            if continues(space, piece, bool(words)):
                words[-1]["text"] += piece
                words[-1]["end"] = max(audio_ms() - WORD_DELAY_MS, words[-1]["start"] + 1)
            else:
                start = span_start + width * index // fresh
                words.append({"text": piece, "start": start, "end": span_start + width * (index + 1) // fresh,
                              **({"speaker": speaker} if diarize and speaker else {})})
                index += 1
            last_end = words[-1]["end"]
        await emit(False)

    async def read_client():
        async for message in client:
            if isinstance(message, bytes):
                state["audio_bytes"] += len(message)
                await upstream.send(json.dumps({"type": "input_audio.append", "audio": base64.b64encode(message).decode()}))
            elif json.loads(message).get("type") == "Terminate":
                state["terminated"] = True
                await upstream.send(json.dumps({"type": "input_audio.end"}))
                await asyncio.sleep(DONE_TIMEOUT_SECONDS)
                return

    async def forward(event):
        # Never pass clip audio back to the page, whatever the session object echoes.
        echoed = event.get("session", {}).get("speaker_references") if isinstance(event.get("session"), dict) else None
        if isinstance(echoed, dict):
            event = event | {"session": event["session"] | {"speaker_references": sorted(echoed)}}
        await send(client, {"type": "VoxtralEvent", "audio_received_ms": audio_ms(), "event": event})

    # Handshake: session.created, then our settings, then session.updated.
    created = json.loads(await asyncio.wait_for(upstream.recv(), 10))
    # verbatim keeps "um"/"uh"; diarize together with verbatim makes the server close with 1011,
    # so speaker labels cost the fillers. Mistral also rejects diarize with turn_detection, so
    # with labels a turn ends only when the speaker changes.
    session = {"audio_format": {"encoding": "pcm_s16le", "sample_rate": 16000}, "target_streaming_delay_ms": 480}
    session |= {"diarize": True} if diarize else {"verbatim": True, "turn_detection": {}}
    if references:
        # Named me_1, me_2, ... because Mistral reports the key verbatim as speaker_id.
        # Mistral rejects a clip outside 3-15 s; that error becomes the client's Error below.
        try:
            message = json.loads(await asyncio.wait_for(client.recv(), 10))
            clips = message["clips"]
            if message["type"] != "SpeakerReferences" or not isinstance(clips, list) or not clips or not all(isinstance(c, str) and c for c in clips):
                raise ValueError
        except (asyncio.TimeoutError, ValueError, KeyError, TypeError):
            await send(client, {"type": "Error", "error": "Expected SpeakerReferences with at least one clip"})
            return
        session["speaker_references"] = {f"{REFERENCE_PREFIX}{i}": clip for i, clip in enumerate(clips, 1)}
    await upstream.send(json.dumps({"type": "session.update", "session": session}))
    updated = json.loads(await asyncio.wait_for(upstream.recv(), 10))
    if updated.get("type") != "session.updated":
        await send(client, {"type": "Error", "error": error_text(updated)})
        return
    # The upstream reports a suffixed model name; the page and replay compare against the requested one.
    await send(client, {"type": "Begin", "id": created.get("session", {}).get("request_id", ""),
                        "expires_at": int(time.time()) + 3600, "configuration": {"model": MODEL}})
    await forward(created)
    await forward(updated)

    async def read_upstream():
        async for message in upstream:
            event = json.loads(message)
            await forward(event)
            kind = event.get("type")
            if kind == "transcription.text.delta":
                await add_text(event.get("text", ""))
            elif kind == "transcription.segment":
                await add_text(event.get("text", ""), speaker_letter(event.get("speaker_id")))
            elif kind == "turn.end":
                await end_turn()
            elif kind == "error":
                state["failed"] = True
                await send(client, {"type": "Error", "error": error_text(event)})
                return
            elif kind == "transcription.done":
                return

    tasks = [asyncio.create_task(read_client()), asyncio.create_task(read_upstream())]
    try:
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        if tasks[1].done():
            tasks[1].result()
    finally:
        for task in tasks:
            task.cancel()
    if state["failed"]:
        return
    if not state["terminated"]:
        await send(client, {"type": "Error", "error": "Mistral closed the connection"})
        return
    await end_turn()
    wall = time.monotonic() - begun
    await send(client, {"type": "Termination", "audio_duration_seconds": state["audio_bytes"] / 32000,
                        "session_duration_seconds": wall})
    LOGGER.info("operation=session status=done audio_s=%.1f wall_s=%.1f", state["audio_bytes"] / 32000, wall)
    await client.close()


def error_text(event):
    error = event.get("error", event)
    return str(error.get("message", error) if isinstance(error, dict) else error)[:300]


async def send(socket, event):
    await socket.send(json.dumps(event))


async def main(port):
    # The SpeakerReferences message holds up to 640 KB of base64 per 15 s clip; the default limit is 1 MiB.
    async with serve(handle, "127.0.0.1", port, origins=ORIGINS, max_size=16 * 1024 * 1024):
        LOGGER.info("operation=listen status=ready port=%d", port)
        await asyncio.Future()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8867)
    try:
        asyncio.run(main(parser.parse_args().port))
    except KeyboardInterrupt:
        pass
