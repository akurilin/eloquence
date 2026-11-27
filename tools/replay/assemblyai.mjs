#!/usr/bin/env node
// Replay local audio at real time so API and coaching delays remain measurable.
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { SpeechSession } from '../speech-inspector/assemblyai-session.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SAMPLE_RATE = 16000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const CHUNK_MS = 100;
const CHUNK_BYTES = BYTES_PER_SECOND * CHUNK_MS / 1000;
const WAV_HEADER_BYTES = 44;
const REFERENCE_MIN_SECONDS = 3;
const MIN_CHUNK_BYTES = BYTES_PER_SECOND * 0.05;
const CONNECT_TIMEOUT_MS = 25000;
const FINAL_TIMEOUT_MS = 15000;
const SAVE_INTERVAL_MS = 2000;
const MAX_LAG_MS = 2000;
const SOCKET_NORMAL_CLOSE = 1000;
const HTTP_OK = 200;
const STREAM_URL = 'wss://streaming.assemblyai.com/v3/ws';
const TOKEN_URL = 'https://streaming.assemblyai.com/v3/token';
const DEFAULT_MODEL = 'universal-3-6-pro';
const APPLE_MODEL = 'apple-speechtranscriber';
const VOXTRAL_MODEL = 'voxtral-mini-transcribe-realtime-3-0';
const VOXTRAL_STREAM_URL = `ws://127.0.0.1:8867/v3/ws?sample_rate=${SAMPLE_RATE}&encoding=pcm_s16le&speech_model=${VOXTRAL_MODEL}`;
// Local server from tools/apple-stream; same protocol as AssemblyAI.
const APPLE_STREAM_URL = `ws://127.0.0.1:8866/v3/ws?sample_rate=${SAMPLE_RATE}&encoding=pcm_s16le&speech_model=${APPLE_MODEL}`;

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    start: { type: 'string', default: '0' }, end: { type: 'string' },
    engine: { type: 'string', default: 'assemblyai' }, model: { type: 'string', default: DEFAULT_MODEL },
    speaker: { type: 'string' }, reference: { type: 'string', multiple: true }, 'max-speakers': { type: 'string' }, output: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log('Usage: ./eloquence.py replay FILE [--start SECONDS] [--end SECONDS] [--engine assemblyai|apple|voxtral] [--speaker X] [--reference FILE]... [--max-speakers N] [--model MODEL] [--output FILE]\nStreams at real time. Default engine: assemblyai. End is an absolute file time.\nWithout --speaker the run is solo: every word is yours. --speaker A–Z runs Group with speaker labels and coaches that label (no setup phrase); assemblyai and voxtral have labels, apple does not. --reference FILE (voxtral only, repeatable, 3–15 s of your voice each; longer files are cut to 15 s) runs Group and coaches the voice Mistral matches to the clips, as ME; do not combine with --speaker. --max-speakers (1–10) is assemblyai only.\nThe apple engine needs the local server: tools/apple-stream/.build/release/apple-stream --port 8866.\nThe voxtral engine needs the bridge: python3 tools/voxtral_stream.py --port 8867.\nWord times are relative to the excerpt; add excerpt_start_ms for file times.\nCheck outcome, error, and final_transcript.complete before treating a run as a full test.\nRequires Node.js 22+ and ffmpeg; assemblyai also needs ASSEMBLYAI_API_KEY in the environment or .env.');
    return;
  }
  if (positionals.length !== 1) throw new Error('Supply one audio file. Use replay --help.');
  const file = resolve(positionals[0]);
  const start = Number(values.start), end = values.end == null ? null : Number(values.end);
  if (!['assemblyai', 'apple', 'voxtral'].includes(values.engine)) throw new Error('Engine must be assemblyai, apple, or voxtral.');
  const apple = values.engine === 'apple', voxtral = values.engine === 'voxtral';
  const local = apple || voxtral;
  const references = values.reference ?? [];
  if (references.length && (!voxtral || values.speaker != null)) throw new Error('--reference needs --engine voxtral and cannot be combined with --speaker.');
  const speaker = references.length ? 'ME' : values.speaker?.toUpperCase();
  const maxSpeakers = values['max-speakers'] == null ? null : Number(values['max-speakers']);
  if (values.speaker != null && !/^[A-Z]$/.test(speaker)) throw new Error('Speaker must be A–Z.');
  if (speaker != null && apple) throw new Error('apple has no speaker labels.');
  if (maxSpeakers != null && (speaker == null || voxtral || !Number.isInteger(maxSpeakers) || maxSpeakers < 1 || maxSpeakers > 10)) throw new Error('Maximum speakers must be 1–10, with --speaker and assemblyai.');
  const model = apple ? APPLE_MODEL : voxtral ? VOXTRAL_MODEL : values.model;
  if (!Number.isFinite(start) || start < 0 || (end != null && (!Number.isFinite(end) || end <= start))) throw new Error('End must exceed start; times must be finite and nonnegative.');
  if (!(await stat(file)).isFile()) throw new Error('Audio input must be a file.');
  const id = randomUUID();
  const output = resolve(values.output || join(ROOT, '.build/assemblyai-sessions', `${id}.json`));
  await mkdir(dirname(output), { recursive: true });
  // Reserve a new result path; never replace an earlier test run.
  const reservation = await open(output, 'wx', 0o600); await reservation.close();
  const temp = await mkdtemp(join(tmpdir(), 'eloquence-replay-'));
  let engine, socket, saveTimer, interrupted = false, failed = null, complete = false;
  let saveChain = Promise.resolve(), sentBytes = 0;
  const started = performance.now();
  const elapsed = () => performance.now() - started;
  const audioMs = () => sentBytes / BYTES_PER_SECOND * 1000;
  const persist = () => {
    const body = JSON.stringify(engine.export(), null, 2) + '\n';
    saveChain = saveChain.then(async () => { await writeFile(`${output}.tmp`, body, { mode: 0o600 }); await rename(`${output}.tmp`, output); });
    return saveChain;
  };
  const interrupt = () => { interrupted = true; };
  process.on('SIGINT', interrupt); process.on('SIGTERM', interrupt);
  try {
    engine = new SpeechSession({ ...(speaker == null ? { solo: true } : { speaker }), model, local_session_id: id, source: 'file',
      file_name: file, sample_rate: SAMPLE_RATE, excerpt_start_ms: start * 1000,
      excerpt_end_ms: end == null ? null : end * 1000, max_speakers: maxSpeakers, runner: 'cli' });
    await persist();
    const inheritedKey = process.env.ASSEMBLYAI_API_KEY;
    try { process.loadEnvFile(join(ROOT, '.env')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const key = inheritedKey || process.env.ASSEMBLYAI_API_KEY;
    if (!local && !key) throw new Error('ASSEMBLYAI_API_KEY is missing.');
    const pcmPath = join(temp, 'audio.pcm');
    const decode = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-ss', String(start), '-i', file,
      ...(end == null ? [] : ['-t', String(end - start)]), '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', pcmPath], { stdio: ['ignore', 'ignore', 'pipe'] });
    let decodeError = ''; decode.stderr.on('data', (data) => { decodeError = (decodeError + data).slice(-2000); });
    const [decodeCode] = await once(decode, 'close');
    if (decodeCode !== 0) throw new Error(`Audio decode failed: ${decodeError}`);
    const size = (await stat(pcmPath)).size;
    if (size < MIN_CHUNK_BYTES) throw new Error('The excerpt contains less than 50 ms of audio.');
    if (interrupted) throw new Error('Replay interrupted.');
    // Mistral accepts 3–15 s per reference clip; ffmpeg cuts longer files to their first 15 s.
    const clips = [];
    for (const [index, reference] of references.entries()) {
      const clipPath = join(temp, `reference${index}.wav`);
      const clipDecode = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-i', resolve(reference), '-t', '15', '-vn', '-ac', '1', '-ar', String(SAMPLE_RATE),
        '-c:a', 'pcm_s16le', '-bitexact', '-f', 'wav', clipPath], { stdio: ['ignore', 'ignore', 'pipe'] });
      let clipError = ''; clipDecode.stderr.on('data', (data) => { clipError = (clipError + data).slice(-2000); });
      const [clipCode] = await once(clipDecode, 'close');
      if (clipCode !== 0) throw new Error(`Reference decode failed for ${reference}: ${clipError}`);
      const clip = await readFile(clipPath);
      if (clip.length < WAV_HEADER_BYTES + REFERENCE_MIN_SECONDS * BYTES_PER_SECOND) throw new Error(`Reference ${reference} is shorter than ${REFERENCE_MIN_SECONDS} s.`);
      clips.push(clip.toString('base64'));
      (engine.data.speaker_references ??= []).push({ file_name: resolve(reference), duration_ms: (clip.length - WAV_HEADER_BYTES) / BYTES_PER_SECOND * 1000 });
    }
    let streamUrl = voxtral ? `${VOXTRAL_STREAM_URL}${speaker == null ? '' : '&speaker_labels=true'}${clips.length ? '&references=true' : ''}` : APPLE_STREAM_URL;
    if (!local) {
      const tokenUrl = new URL(TOKEN_URL);
      tokenUrl.searchParams.set('expires_in_seconds', '60');
      tokenUrl.searchParams.set('max_session_duration_seconds', String(Math.max(60, Math.ceil(size / BYTES_PER_SECOND) + 30)));
      const response = await fetch(tokenUrl, { headers: { Authorization: key }, signal: AbortSignal.timeout(CONNECT_TIMEOUT_MS) });
      if (response.status !== HTTP_OK) throw new Error(`AssemblyAI token request failed (${response.status}).`);
      const { token } = await response.json();
      if (!token) throw new Error('AssemblyAI returned no streaming token.');
      const params = new URLSearchParams({ token, sample_rate: String(SAMPLE_RATE), encoding: 'pcm_s16le', speech_model: model, speaker_labels: String(speaker != null) });
      if (speaker != null) params.set('speaker_labels_revision_interval_ms', '300000');
      if (maxSpeakers != null) params.set('max_speakers', String(maxSpeakers));
      streamUrl = `${STREAM_URL}?${params}`;
    }
    let begun = false;
    socket = new WebSocket(streamUrl);
    // The bridge waits for the clips before it opens the Mistral session.
    if (clips.length) socket.addEventListener('open', () => socket.send(JSON.stringify({ type: 'SpeakerReferences', clips })));
    socket.addEventListener('error', () => { failed = apple ? 'Cannot connect to the Apple speech server. Start it with tools/apple-stream/.build/release/apple-stream --port 8866.' : voxtral ? 'Cannot connect to the Voxtral bridge. Start it with python3 tools/voxtral_stream.py --port 8867.' : 'Streaming connection failed.'; });
    socket.addEventListener('close', () => { if (!complete) failed ||= 'Connection closed before Termination.'; });
    socket.addEventListener('message', ({ data }) => {
      try {
        const event = JSON.parse(data);
        engine.ingest(event, elapsed(), audioMs());
        if (event.type === 'Begin') {
          begun = true;
          if (event.configuration?.model && event.configuration.model !== model) failed = 'The engine returned a different model.';
        }
        if (event.type === 'Termination') complete = true;
        if (event.type === 'Error' || event.error) failed = 'The engine returned an API error; see the saved events.';
      } catch { failed = 'Cannot process the streaming event.'; }
    });
    const deadline = performance.now() + CONNECT_TIMEOUT_MS;
    while (!begun && !failed && !interrupted && performance.now() < deadline) await sleep(CHUNK_MS);
    if (!begun || failed || interrupted) throw new Error(failed || (interrupted ? 'Replay interrupted.' : 'Timed out waiting for Begin.'));
    console.log(`Replay: ${file}\nEngine: ${values.engine} (${speaker == null ? 'solo' : clips.length ? `group, reference voice ME, ${clips.length} clips` : `group, speaker ${speaker}`})\nResults: ${output}`);
    saveTimer = setInterval(() => { engine.tick(elapsed(), audioMs()); void persist().catch(() => { failed = 'Cannot save the session.'; }); }, SAVE_INTERVAL_MS);
    const audioStart = performance.now();
    engine.data.audio_start_elapsed_ms = audioStart - started;
    const pcm = await open(pcmPath, 'r');
    try {
      while (sentBytes < size && !failed && !interrupted && !complete) {
        // Merge a short tail with its preceding chunk to meet the API minimum.
        const remaining = size - sentBytes;
        const length = remaining < CHUNK_BYTES + MIN_CHUNK_BYTES ? remaining : CHUNK_BYTES;
        const chunk = Buffer.alloc(length);
        await pcm.read(chunk, 0, length, sentBytes);
        const due = audioStart + (sentBytes + length) / BYTES_PER_SECOND * 1000;
        await sleep(Math.max(0, due - performance.now()));
        if (performance.now() - due > MAX_LAG_MS || socket.bufferedAmount > BYTES_PER_SECOND * 2) throw new Error('Replay fell behind real time.');
        if (failed || interrupted) break;
        socket.send(chunk); sentBytes += length;
        engine.tick(elapsed(), audioMs());
      }
    } finally { await pcm.close(); }
    if (failed) throw new Error(failed);
    if (complete && sentBytes < size) throw new Error('API session ended before the excerpt finished.');
    engine.stop(elapsed());
    socket.send(JSON.stringify({ type: 'Terminate' }));
    const finalDeadline = performance.now() + FINAL_TIMEOUT_MS;
    while (!complete && !failed && performance.now() < finalDeadline) await sleep(CHUNK_MS);
    if (!complete) throw new Error(failed || 'No Termination received; final transcript is incomplete.');
    engine.finish(interrupted ? 'Replay interrupted' : 'Stream complete', null);
    if (interrupted) process.exitCode = 130;
  } catch (error) {
    engine?.stop(elapsed()); engine?.finish('Replay failed', error.message);
    console.error(error.message); process.exitCode = interrupted ? 130 : 1;
  } finally {
    clearInterval(saveTimer);
    if (socket?.readyState === WebSocket.OPEN) { if (!complete) socket.send(JSON.stringify({ type: 'Terminate' })); socket.close(SOCKET_NORMAL_CLOSE); }
    else if (socket?.readyState === WebSocket.CONNECTING) socket.close();
    if (engine) await persist();
    await rm(temp, { recursive: true, force: true });
    process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt);
  }
  if (engine) {
    const result = engine.export();
    console.log(`Saved ${result.events.length} API events. Live transcript: ${result.words.length} words.`);
    for (const [name, module] of Object.entries(result.coaching.modules)) console.log(`${name}: ${module.last_live_reading?.state || 'waiting'}`);
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
