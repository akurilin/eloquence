import { wordMarks, markForWord, renderSessionResults } from "/assemblyai-results.js";
import { Coach, COACHING_MODULES, evaluateModule, moduleReadingLabels, normalizeWord, validLimit, validPauseSeconds, speakerLabels, ENROLLMENT_PHRASE, IDENTITY_STATE, IDENTIFICATION_BASIS, PHRASE_STATUS } from "/assemblyai-coaching.js";

const SAMPLE_RATE = 16000;
const MS_PER_SECOND = 1000;
const CHUNK_MS = 100;
const COACHING_UPDATE_INTERVAL_MS = 250;
const SESSION_SAVE_INTERVAL_MS = 2000;
const SESSION_SAVE_TIMEOUT_MS = 10000;
const SESSION_KEEPALIVE_MAX_BYTES = 60 * 1024;
const JSON_CONTENT_TYPE = "application/json";
const MIN_CHUNK_MS = 50;
const CHUNK_SAMPLES = SAMPLE_RATE * CHUNK_MS / MS_PER_SECOND;
const MIN_CHUNK_SAMPLES = SAMPLE_RATE * MIN_CHUNK_MS / MS_PER_SECOND;
const MAX_BUFFER_BYTES = SAMPLE_RATE * Int16Array.BYTES_PER_ELEMENT * 2;
const CONNECT_TIMEOUT_MS = 25000;
const TERMINATION_TIMEOUT_MS = 15000;
const FLUSH_TIMEOUT_MS = 1000;
const MAX_REPLAY_LAG_MS = 2000;
const REVISION_INTERVAL_MS = 300000;
const SOCKET_NORMAL_CLOSE = 1000;
const PCM_NEGATIVE_SCALE = 32768;
const PCM_POSITIVE_SCALE = 32767;
const APPLE_MODEL = "apple-speechtranscriber";
const VOXTRAL_MODEL = "voxtral-mini-transcribe-realtime-3-0";
const STREAM_MODELS = [["universal-3-6-pro", "Universal 3.6 Pro"], ["universal-streaming-english", "Universal Streaming English"], [APPLE_MODEL, "Apple SpeechTranscriber (local)"], [VOXTRAL_MODEL, "Voxtral Realtime 3 (Mistral)"]];
// The last engine, source and preset are remembered in this browser. Storage can be missing or blocked,
// so every read and write falls back to the defaults.
const CHOICES_KEY = "eloquence-web-choices";
const savedChoices = (() => { try { return JSON.parse(localStorage.getItem(CHOICES_KEY)) || {}; } catch { return {}; } })();
const saveChoices = () => { try { localStorage.setItem(CHOICES_KEY, JSON.stringify({ model: streamModel, source: $("source").value, preset: presetId })); } catch {} };
// Reference clips (Voxtral Group) are the user's own voice, so they stay in this browser only.
// Each is { name, duration_ms, wav } with wav a base64 16 kHz mono 16-bit WAV.
const REFERENCE_KEY = "eloquence-web-reference-clips";
const REFERENCE_LABEL = "ME";
const REFERENCE_MIN_S = 3;
const REFERENCE_MAX_S = 15;
let referenceClips = (() => { try { const clips = JSON.parse(localStorage.getItem(REFERENCE_KEY)); return Array.isArray(clips) ? clips : []; } catch { return []; } })();
let streamModel = STREAM_MODELS.some(([value]) => value === savedChoices.model) ? savedChoices.model : STREAM_MODELS[0][0];
const STREAM_URL = "wss://streaming.assemblyai.com/v3/ws";
// Local Apple server (tools/apple-stream), same protocol as AssemblyAI; started by `./eloquence.py web`.
const APPLE_STREAM_URL = `ws://127.0.0.1:8866/v3/ws?sample_rate=${SAMPLE_RATE}&encoding=pcm_s16le&speech_model=${APPLE_MODEL}`;
const APPLE_NOT_RUNNING = "The Apple speech server is not running. Start it with ./eloquence.py web, or tools/apple-stream/.build/release/apple-stream --port 8866.";
// Local Voxtral bridge (tools/voxtral_stream.py), same protocol; it holds MISTRAL_API_KEY.
const VOXTRAL_STREAM_URL = `ws://127.0.0.1:8867/v3/ws?sample_rate=${SAMPLE_RATE}&encoding=pcm_s16le&speech_model=${VOXTRAL_MODEL}`;
const VOXTRAL_GROUP_NOTE = "Voxtral in Group does not transcribe um or uh, so Fillers misses them.";
const APPLE_GROUP_NOTE = "Apple has no speaker labels. Choose another engine or Solo.";
const VOXTRAL_NOT_RUNNING = "The Voxtral bridge is not running. Start it with ./eloquence.py web (needs MISTRAL_API_KEY), or python3 tools/voxtral_stream.py --port 8867.";
const PAUSES_MODULE = COACHING_MODULES.find((module) => module.id === "pauses");
const COACHING_LOG_VERSION = 1;
const UNASSIGNED = "Unattributed";
const UNKNOWN_LABELS = new Set([UNASSIGNED, "UNKNOWN", "PENDING"]);
const IDENTITY_SELECTION = Object.freeze({ AUTO: "auto", MANUAL: "manual", SELF: "self" });
const AUTO_SPEAKER_VALUE = "";
const MIN_SPEAKERS = 1;
const MAX_SPEAKERS = 6;
const SELF_SPEAKER = "SELF";
const SPEAKER_QUERY_PARAMETER = "speaker";
// A URL choice waits for its label; it must not fall back to another voice.
const requestedSpeaker = new URLSearchParams(window.location?.search || "").get(SPEAKER_QUERY_PARAMETER)?.toUpperCase();
const DEFAULT_SPEAKER = /^[A-Z]$/.test(requestedSpeaker || "") ? requestedSpeaker : null;
const FLAG_LABELS = { filler: "Filler", pace: "Pace", habit: "Awaiting context check", restart: "Possible restart", runon: "Long sentence", pause: "Speech without pauses" };
const FILLER_DECISION_ROUTE = "/coaching/filler";
const FILLER_CHECK_TIMEOUT_MS = 20000;
// Timeline colors come from the page's CSS variables.
const cssColor = (name, fallback) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
const $ = (id) => document.getElementById(id);
let active = null;
let results = null;
let previewUrl = null;
let latestSession = null;
// Turns, revisions, freeze, identity and pace/buzz all live in the shared Coach.
let coach = null;
let maxSpeakers = null;
// Presets contain only settings; the same stream and cards use either. Share and stretch need
// several speakers. Solo is the default so a browser with older saved choices behaves as before.
const PRESETS = Object.freeze({
  group: { title: "Group", speaker_labels: true, identity: IDENTITY_SELECTION.AUTO, unavailable_modules: [] },
  solo: { title: "Solo", speaker_labels: false, identity: IDENTITY_SELECTION.SELF, unavailable_modules: ["share", "stretch"] },
});
let presetId = PRESETS[savedChoices.preset] ? savedChoices.preset : "solo";
const unavailable = (module, id = presetId) => PRESETS[id].unavailable_modules.includes(module.id);
// Apple has no speaker labels, so it cannot run Group.
const groupBlocked = () => PRESETS[presetId].speaker_labels && streamModel === APPLE_MODEL;
let coachingSettings = Object.fromEntries(COACHING_MODULES.map((module) => [module.id, { enabled: true, threshold: module.defaultLimit,
  ...(module.defaultPauseSeconds != null ? { pauseSeconds: module.defaultPauseSeconds } : {}) }]));

const speaker = (word) => word.speaker || UNASSIGNED;
const known = (label) => label && !UNKNOWN_LABELS.has(label);
const seconds = (ms) => (ms / MS_PER_SECOND).toFixed(2);
const text = (tag, value, className = "") => {
  const element = document.createElement(tag);
  element.textContent = value;
  element.className = className;
  return element;
};

// Change the next session's settings without changing saved words or readings.
function selectPreset(id) {
  if (active || !PRESETS[id]) return;
  presetId = id;
  for (const key of Object.keys(PRESETS)) $("preset-" + key).setAttribute("aria-pressed", String(key === id));
  $("identification-controls").hidden = PRESETS[id].identity === IDENTITY_SELECTION.SELF;
  $("timeline-heading").textContent = PRESETS[id].speaker_labels ? "Speakers" : "Timeline";
  for (const module of COACHING_MODULES) {
    $(`${module.id}-enabled`).checked = !unavailable(module) && coachingSettings[module.id].enabled;
    $(`${module.id}-enabled`).disabled = unavailable(module);
    $(`${module.id}-threshold`).disabled = unavailable(module);
  }
  engineControls();
  render();
}

// Max speakers is an AssemblyAI setting only; select the active count again to clear it.
function mountSpeakerLimit() {
  for (let count = MIN_SPEAKERS; count <= MAX_SPEAKERS; count++) {
    const button = text("button", String(count));
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => {
      maxSpeakers = maxSpeakers === count ? null : count;
      for (const option of $("max-speakers").children) option.setAttribute("aria-pressed", String(Number(option.textContent) === maxSpeakers));
    });
    $("max-speakers").append(button);
  }
}

// What the engine and preset allow together.
function engineControls() {
  const group = PRESETS[presetId].speaker_labels;
  const note = !group ? "" : streamModel === APPLE_MODEL ? APPLE_GROUP_NOTE : streamModel === VOXTRAL_MODEL ? VOXTRAL_GROUP_NOTE : "";
  $("speaker-limit").hidden = !group || streamModel === APPLE_MODEL || streamModel === VOXTRAL_MODEL;
  $("engine-note").textContent = note;
  $("engine-note").hidden = !note;
  $("start").disabled = Boolean(active) || groupBlocked();
  $("reference-clips").hidden = !group || streamModel !== VOXTRAL_MODEL;
}

// Mono 16 kHz samples -> base64 WAV: the 44-byte header, then 16-bit little-endian PCM.
function wavBase64(samples) {
  const bytes = new Uint8Array(44 + samples.length * Int16Array.BYTES_PER_ELEMENT);
  const view = new DataView(bytes.buffer);
  const ascii = (offset, value) => { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); };
  ascii(0, "RIFF"); view.setUint32(4, bytes.length - 8, true); ascii(8, "WAVE"); ascii(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true); view.setUint32(28, SAMPLE_RATE * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ascii(36, "data"); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => {
    const value = Math.max(-1, Math.min(1, sample));
    view.setInt16(44 + i * 2, value * (value < 0 ? PCM_NEGATIVE_SCALE : PCM_POSITIVE_SCALE), true);
  });
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function referenceClip(file) {
  const decoded = await new OfflineAudioContext(1, 1, SAMPLE_RATE).decodeAudioData(await file.arrayBuffer());
  const length = Math.min(decoded.duration, REFERENCE_MAX_S);
  if (length < REFERENCE_MIN_S) throw new Error(`${file.name} is ${decoded.duration.toFixed(1)} s; a reference clip needs at least ${REFERENCE_MIN_S} s.`);
  const offline = new OfflineAudioContext(1, Math.ceil(length * SAMPLE_RATE), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0, 0, length);
  const rendered = await offline.startRendering();
  return { name: file.name, duration_ms: Math.round(length * MS_PER_SECOND), wav: wavBase64(rendered.getChannelData(0)) };
}

function renderReferenceClips() {
  $("reference-file").disabled = Boolean(active);
  $("reference-list").replaceChildren(...referenceClips.map((clip, index) => {
    const remove = text("button", "Remove");
    remove.type = "button";
    remove.disabled = Boolean(active);
    remove.addEventListener("click", () => { referenceClips.splice(index, 1); saveReferenceClips(); renderReferenceClips(); });
    const item = document.createElement("li");
    item.append(text("span", `${clip.name} · ${seconds(clip.duration_ms)} s`), remove);
    return item;
  }));
}

// A full or blocked store keeps the clips for this page load only.
function saveReferenceClips() {
  let note = "";
  try { localStorage.setItem(REFERENCE_KEY, JSON.stringify(referenceClips)); }
  catch { if (referenceClips.length) note = "Browser storage is full or blocked; these clips last until you refresh the page."; }
  $("reference-error").textContent = note;
}

// Export current words beside raw events to compare live values with later revisions.
// Saved files (.build/assemblyai-sessions/{uuid}.json) let you debug a run without streaming again:
// `events` holds every raw API message; `turns`, `words`, and `enrollment` are the live view frozen
// at Stop; `final_transcript` adds late turns and speaker corrections (`complete` only after
// Termination); `coaching.inputs` and module histories record every reading and its input.
// Final words alone cannot reproduce live readings after corrections; replay
// `events.slice(0, input.raw_event_count)` instead. Raw audio and API tokens are never saved.
function exportSession(data, coach) {
  const turns = coach.liveTurns();
  const timedWords = (items) => items.flatMap((turn) => (turn.words || []).map((word) => ({ ...word, turn_order: turn.turn_order })));
  const finalTurns = data.final_transcript ? coach.finalTurns() : null;
  return { ...data, me_speaker_label: data.enrollment.me_speaker_label, turns, words: timedWords(turns),
    final_transcript: finalTurns ? { ...data.final_transcript, complete: Boolean(data.termination), turns: finalTurns, words: timedWords(finalTurns) } : null };
}

function showSaveStatus(session) {
  if (latestSession !== session) return;
  const save = session.save;
  // Show failed saves so routine autosave does not distract from coaching.
  $("save-notice").hidden = !save.error;
  $("save-status").textContent = save.error ? `Save failed: ${save.error}. Retry or download results.` : "";
  $("save-retry").hidden = !save.error;
}

function dirtySession(session) {
  session.save.dirty = true;
}

// Serialize each session's saves. A new stream cannot change an older save payload.
async function saveSession(session, force = false) {
  const save = session.save;
  if (save.saving) { save.again = true; save.force ||= force; return; }
  if (!save.dirty) return;
  clearTimeout(save.timer);
  const remaining = SESSION_SAVE_INTERVAL_MS - (performance.now() - (save.attemptedAt ?? -Infinity));
  if (!force && remaining > 0) {
    save.timer = setTimeout(() => void saveSession(session), remaining);
    return;
  }
  save.attemptedAt = performance.now();
  save.saving = true;
  save.dirty = false;
  save.again = false;
  const revision = ++save.revision;
  const body = JSON.stringify({ revision, session: exportSession(session.results, session.coach) });
  showSaveStatus(session);
  try {
    const response = await fetch(`/assemblyai/sessions/${session.results.local_session_id}`, { method: "POST", headers: { "Content-Type": JSON_CONTENT_TYPE }, body, signal: AbortSignal.timeout(SESSION_SAVE_TIMEOUT_MS) });
    const data = await response.json();
    if (!response.ok || !data.path || data.revision < revision) throw new Error(data.error || "Cannot save this session");
    save.path = data.path;
    save.error = "";
  } catch (error) {
    save.error = error.message;
    save.dirty = true;
  } finally {
    save.saving = false;
    showSaveStatus(session);
    if (save.again) {
      const forceNext = save.force;
      save.again = false;
      save.force = false;
      void saveSession(session, forceNext);
    }
  }
}

function controls(running) {
  document.body.classList.toggle("is-busy", running);
  $("start").disabled = running || groupBlocked();
  $("stop").disabled = !running || Boolean(active?.stopping);
  for (const id of ["model", "source", "file", "start-seconds", "end-seconds", "listen"]) $(id).disabled = running;
  for (const button of $("max-speakers").children) button.disabled = running;
  renderReferenceClips();
  for (const id of Object.keys(PRESETS)) $("preset-" + id).disabled = running;
  $("download").disabled = !results;
}

// The page has no haptics, so a buzz plays a short low tone instead: one for a filler, two for pace
// (the phone double-buzzes on pace). Its own context outlives the session's, which closes on Stop.
let buzzContext = null;
function buzzSound(pulses) {
  if (!buzzContext) return;
  const BUZZ_SECONDS = 0.12;
  const GAP_SECONDS = 0.08;
  const now = buzzContext.currentTime;
  for (let i = 0; i < pulses; i++) {
    const at = now + i * (BUZZ_SECONDS + GAP_SECONDS);
    const tone = buzzContext.createOscillator();
    const gain = buzzContext.createGain();
    tone.type = "square";
    tone.frequency.value = 160;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.15, at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + BUZZ_SECONDS);
    tone.connect(gain).connect(buzzContext.destination);
    tone.start(at);
    tone.stop(at + BUZZ_SECONDS);
  }
}

function releaseAudio(session) {
  clearTimeout(session.replayTimer);
  session.sourceNode?.disconnect();
  session.worklet?.disconnect();
  session.mute?.disconnect();
  session.media?.getTracks().forEach((track) => track.stop());
  $("preview").pause();
  if (session.context && session.context.state !== "closed") void session.context.close().catch(() => {});
}

function finish(session, message, error = "") {
  if (active !== session) return;
  clearTimeout(session.connectTimer);
  clearTimeout(session.terminationTimer);
  clearInterval(session.saveTimer);
  session.abort.abort();
  releaseAudio(session);
  session.voiceDetector?.close();
  session.stopping = true;
  if (session.socket?.readyState === WebSocket.OPEN || session.socket?.readyState === WebSocket.CONNECTING) session.socket.close(SOCKET_NORMAL_CLOSE);
  session.rejectBegin?.(new Error(error || message));
  session.rejectBegin = null;
  results.finished_at = new Date().toISOString();
  freezeCoaching(session, results.finished_at, performance.now() - session.started);
  active = null;
  results.outcome = message;
  results.error = error || null;
  $("status").textContent = message;
  $("error").textContent = error;
  controls(false);
  render();
  dirtySession(session);
  void saveSession(session, true);
}

function sendAudio(session, buffer, sampleCount = buffer.byteLength / Int16Array.BYTES_PER_ELEMENT) {
  if (active !== session || session.socket.readyState !== WebSocket.OPEN || session.terminating) return false;
  // Stop on a stalled connection so delayed packets cannot distort a live comparison.
  if (session.socket.bufferedAmount > MAX_BUFFER_BYTES) {
    finish(session, "Stream stopped", "Connection is too slow. Audio stopped to prevent a growing delay.");
    return false;
  }
  session.audioStart ??= session.captureStarted ?? performance.now();
  session.socket.send(buffer);
  // Both engines receive the same captured audio; ASR padding is not a real pause.
  session.voiceDetector?.accept(new Int16Array(buffer, 0, sampleCount), session.voiceSamples || 0);
  session.voiceSamples = (session.voiceSamples || 0) + sampleCount;
  session.sentSamples += buffer.byteLength / Int16Array.BYTES_PER_ELEMENT;
  results.audio_sent_ms = session.sentSamples / SAMPLE_RATE * MS_PER_SECOND;
  dirtySession(session);
  // Refresh the delay display without advancing the attributed word window.
  const now = performance.now();
  if (!session.stopping && now - (session.coachingUpdatedAt ?? -Infinity) >= COACHING_UPDATE_INTERVAL_MS) updateCoaching();
  return true;
}

async function stop(session = active) {
  if (!session || session.stopping || active !== session) return;
  session.stopping = true;
  dirtySession(session);
  updateCoaching();
  render();
  $("stop").disabled = true;
  $("status").textContent = "Finishing stream…";
  if (!session.begun) { finish(session, "Cancelled"); return; }
  clearTimeout(session.replayTimer);
  if (session.worklet) {
    // Flush the last microphone packet before Terminate to keep its final words.
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, FLUSH_TIMEOUT_MS);
      session.flushed = () => { clearTimeout(timer); resolve(); };
      session.worklet.port.postMessage("flush");
    });
  }
  if (active !== session) return;
  releaseAudio(session);
  // Drain audio classification before freezing, so Stop retains the final short frame.
  try { await session.voiceDetector?.finish(); }
  catch (error) { recordVoiceActivity(session, { type: "ClientVoiceActivityStatus", status: "failed", error: error.message }); }
  if (active !== session) return;
  updateCoaching(true);
  freezeCoaching(session, new Date().toISOString(), performance.now() - session.started);
  session.voiceDetector?.close();
  session.terminating = true;
  session.socket.send(JSON.stringify({ type: "Terminate" }));
  // Revisions arrive before Termination. Do not close the socket until then.
  session.terminationTimer = setTimeout(() => finish(session, "Stream stopped", "No Termination received. Final speaker revisions may be missing."), TERMINATION_TIMEOUT_MS);
}

// Client inputs go in the same log as API messages, so the saved events replay the session exactly.
function recordClientEvent(session, event) {
  const entry = { received_at: new Date().toISOString(), elapsed_ms: performance.now() - session.started, audio_sent_ms: session.results.audio_sent_ms, word_end_to_receipt_ms: null, event };
  session.results.events.push(entry);
  session.coach.ingest(event, { elapsed_ms: entry.elapsed_ms, audio_end_ms: session.results.audio_sent_ms });
}

// Audio decisions have their own sample clock; transcript updates cannot revise them.
function recordVoiceActivity(session, event) {
  if (active !== session || session.coach.frozen) return;
  recordClientEvent(session, event);
  dirtySession(session);
  const now = performance.now();
  if (event.type === "ClientVoiceActivityStatus" || now - (session.coachingUpdatedAt || 0) >= COACHING_UPDATE_INTERVAL_MS) {
    updateCoaching(true);
    drawTimeline(session.coach.liveTurns());
  }
}

function recordEvent(session, event) {
  const now = performance.now();
  const ends = (event.words || []).map((word) => word.end).filter(Number.isFinite);
  const delay = ends.length && session.audioStart != null ? now - session.audioStart - Math.max(...ends) : null;
  const entry = {
    received_at: new Date().toISOString(),
    elapsed_ms: now - session.started,
    audio_sent_ms: results.audio_sent_ms,
    word_end_to_receipt_ms: delay,
    event,
  };
  results.events.push(entry);
  const output = session.coach.ingest(event, { elapsed_ms: entry.elapsed_ms, audio_end_ms: results.audio_sent_ms, receipt_delay_ms: delay });
  if (!session.stopping && output.buzz) { (results.coaching.modules.pace.buzzes ??= []).push({ elapsed_ms: entry.elapsed_ms, budget: output.budget }); buzzSound(2); }
  if (!session.stopping && coachingSettings.fillers.enabled && output.events.some((item) => item.module === "filler")) buzzSound(1);
  sendFillerChecks(session, output.filler_checks || []);
  // delay_ms: audio sent when the event was produced minus the word's end, both in excerpt time.
  for (const filler of output.events) if (filler.module === "filler" || filler.module === "filler_late") {
    const details = { word: filler.word, start_ms: filler.at_ms, end_ms: filler.end_ms, audio_sent_ms: results.audio_sent_ms, delay_ms: results.audio_sent_ms - filler.end_ms, partial: Boolean(filler.partial), buzz: filler.module === "filler",
      ...(filler.contextual ? { contextual: true, probability: filler.probability } : {}) };
    results.coaching.filler_events.push(details);
    const module = COACHING_MODULES.find((item) => item.id === "fillers");
    if (coachingSettings.fillers.enabled && validLimit(module, coachingSettings.fillers.threshold)) saveFlag("filler", details.start_ms, details);
  }
  if (event.type === "Begin") {
    results.configuration = event.configuration || null;
    results.session_id = event.id;
    const actualModel = event.configuration?.model;
    if (actualModel && actualModel !== results.model) {
      finish(session, "Model mismatch", `Requested ${results.model}; received ${actualModel}.`);
      return;
    }
    session.begun = true;
    clearTimeout(session.connectTimer);
    session.resolveBegin();
    session.rejectBegin = null;
  } else if (event.type === "Termination") {
    results.termination = event;
    finish(session, "Stream complete");
    return;
  } else if (event.type === "Error" || event.error && event.type !== "ClientFillerAnswer") {
    finish(session, "Stream failed", event.error || event.message || "The speech engine returned an error.");
    return;
  }
  controls(true);
  updateCoaching();
  render();
  dirtySession(session);
}

// Keep answers in request order and save them, so replay needs no model calls.
function sendFillerChecks(session, checks) {
  if (active !== session || session.stopping) return;
  session.fillerQueue ??= [];
  session.fillerQueue.push(...checks);
  if (session.fillerWorker || !coachingSettings.fillers.enabled || !session.fillerQueue.length) return;
  session.fillerWorker = true;
  void (async () => {
    while (session.fillerQueue.length && coachingSettings.fillers.enabled && active === session && !session.stopping) {
      const check = session.fillerQueue.shift();
      // A transcript revision can replace a check before the worker sends it.
      if (!session.coach.pendingFillers.has(check.seq)) continue;
      const answer = { type: "ClientFillerAnswer", seq: check.seq, probability: null };
      try {
        const response = await fetch(FILLER_DECISION_ROUTE, { method: "POST",
          headers: { "Content-Type": "application/json" }, body: JSON.stringify(check.body),
          signal: AbortSignal.any([session.abort.signal, AbortSignal.timeout(FILLER_CHECK_TIMEOUT_MS)]) });
        const data = await response.json();
        if (response.ok && Number.isFinite(data.probability)) answer.probability = data.probability;
        else answer.error = data.error || "Context check failed";
      } catch { answer.error = "Context check failed"; }
      if (active === session && !session.stopping) recordEvent(session, answer);
    }
    session.fillerWorker = false;
  })();
}

async function connect(session) {
  const apple = results.model === APPLE_MODEL, voxtral = results.model === VOXTRAL_MODEL;
  const labels = results.preset_config.speaker_labels;
  let url = voxtral ? `${VOXTRAL_STREAM_URL}${labels ? "&speaker_labels=true" : ""}${session.references.length ? "&references=true" : ""}` : APPLE_STREAM_URL;
  if (!apple && !voxtral) {
    const response = await fetch("/assemblyai/token", { method: "POST", signal: session.abort.signal });
    const data = await response.json();
    if (!response.ok || !data.token) throw new Error(data.error || "Cannot get a streaming token.");
    if (active !== session) return;
    const params = new URLSearchParams({ token: data.token, sample_rate: SAMPLE_RATE, encoding: "pcm_s16le", speech_model: results.model, speaker_labels: String(labels) });
    if (labels) {
      params.set("speaker_labels_revision_interval_ms", REVISION_INTERVAL_MS);
      if (results.max_speakers != null) params.set("max_speakers", results.max_speakers);
    }
    url = `${STREAM_URL}?${params}`;
  }
  const engine = apple ? "the Apple speech server" : voxtral ? "the Voxtral bridge" : "AssemblyAI";
  const socket = session.socket = new WebSocket(url);
  // The bridge waits for the clips before it opens the Mistral session.
  if (session.references.length) socket.onopen = () => socket.send(JSON.stringify({ type: "SpeakerReferences", clips: session.references }));
  socket.onmessage = ({ data: message }) => {
    if (active !== session) return;
    try { recordEvent(session, JSON.parse(message)); }
    catch (error) { finish(session, "Stream failed", `Cannot read API event: ${error.message}`); }
  };
  socket.onerror = () => finish(session, "Stream failed", apple ? APPLE_NOT_RUNNING : voxtral ? VOXTRAL_NOT_RUNNING : "Cannot connect to AssemblyAI. Check the server log and network connection.");
  socket.onclose = ({ code, reason }) => {
    if (active === session) finish(session, "Connection closed", `${engine} closed the connection (${code}${reason ? `: ${reason}` : ""}). Final results may be incomplete.`);
  };
  await new Promise((resolve, reject) => {
    session.resolveBegin = resolve;
    session.rejectBegin = reject;
    session.connectTimer = setTimeout(() => finish(session, "Connection timed out", "No Begin event received."), CONNECT_TIMEOUT_MS);
  });
}

async function prepareFile(session) {
  const file = $("file").files[0];
  if (!file) throw new Error("Select an audio file.");
  const decoded = await session.context.decodeAudioData(await file.arrayBuffer());
  if (active !== session) return;
  const start = Number($("start-seconds").value);
  const end = $("end-seconds").value === "" ? decoded.duration : Number($("end-seconds").value);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > decoded.duration) throw new Error(`Use a start and end within ${decoded.duration.toFixed(2)} seconds.`);
  results.file_name = file.name;
  results.excerpt_start_ms = start * MS_PER_SECOND;
  results.excerpt_end_ms = end * MS_PER_SECOND;
  // Decode and mix the selected excerpt in the browser; the API receives only mono PCM.
  const offline = new OfflineAudioContext(1, Math.ceil((end - start) * SAMPLE_RATE), SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = decoded;
  source.connect(offline.destination);
  source.start(0, start, end - start);
  const rendered = await offline.startRendering();
  session.samples = rendered.getChannelData(0);
}

function replayFile(session) {
  let cursor = 0;
  const started = performance.now();
  session.captureStarted = started;
  if (results.listen) {
    $("preview").currentTime = results.excerpt_start_ms / MS_PER_SECOND;
    void $("preview").play().catch(() => { $("error").textContent = "Audio playback was blocked. Streaming continues."; });
  }
  function next() {
    if (active !== session || session.stopping) return;
    if (cursor >= session.samples.length) { void stop(session); return; }
    const due = started + Math.min(cursor + CHUNK_SAMPLES, session.samples.length) / SAMPLE_RATE * MS_PER_SECOND;
    if (performance.now() - due > MAX_REPLAY_LAG_MS) {
      finish(session, "Replay stopped", "Browser replay fell behind. Keep this tab active and run it again.");
      return;
    }
    const count = Math.min(CHUNK_SAMPLES, session.samples.length - cursor);
    const buffer = new ArrayBuffer(Math.max(count, MIN_CHUNK_SAMPLES) * Int16Array.BYTES_PER_ELEMENT);
    const view = new DataView(buffer);
    for (let i = 0; i < count; i++) {
      const value = Math.max(-1, Math.min(1, session.samples[cursor + i]));
      view.setInt16(i * Int16Array.BYTES_PER_ELEMENT, value * (value < 0 ? PCM_NEGATIVE_SCALE : PCM_POSITIVE_SCALE), true);
    }
    if (!sendAudio(session, buffer, count)) return;
    cursor += count;
    $("status").textContent = `Streaming file: ${seconds(results.audio_sent_ms)} s`;
    const nextSamples = Math.min(cursor + CHUNK_SAMPLES, session.samples.length);
    session.replayTimer = setTimeout(next, Math.max(0, started + nextSamples / SAMPLE_RATE * MS_PER_SECOND - performance.now()));
  }
  session.replayTimer = setTimeout(next, Math.min(CHUNK_MS, session.samples.length / SAMPLE_RATE * MS_PER_SECOND));
}

async function start() {
  if (active || groupBlocked()) return;
  const preset = PRESETS[presetId];
  // Only AssemblyAI takes a speaker limit.
  const max = preset.speaker_labels && streamModel !== VOXTRAL_MODEL ? maxSpeakers : null;
  const presetConfig = structuredClone({ ...preset, max_speakers: max });
  const references = preset.speaker_labels && streamModel === VOXTRAL_MODEL ? referenceClips.map((clip) => clip.wav) : [];
  const identity = preset.identity === IDENTITY_SELECTION.SELF ? { mode: "solo" } : references.length ? { mode: "fixed", label: REFERENCE_LABEL } : DEFAULT_SPEAKER ? { mode: "fixed", label: DEFAULT_SPEAKER } : { mode: "phrase" };
  const paceLimit = coachingSettings.pace.threshold;
  const pauseSeconds = coachingSettings.pauses.pauseSeconds;
  // Voice activity cannot tell your speech from others', so it is Solo only.
  coach = new Coach({ identity, voiceActivity: !preset.speaker_labels, paceLimit: Number.isInteger(paceLimit) && paceLimit > 0 ? paceLimit : undefined,
    pauseSeconds: validPauseSeconds(pauseSeconds) ? pauseSeconds : PAUSES_MODULE.defaultPauseSeconds });
  const session = active = latestSession = { coach, references, abort: new AbortController(), started: performance.now(), sentSamples: 0, save: { revision: 0, dirty: true, saving: false, path: null, error: "" } };
  results = session.results = { preset_id: presetId, preset_config: presetConfig, local_session_id: crypto.randomUUID(), started_at: new Date().toISOString(), model: $("model").value, source: $("source").value, listen: $("listen").checked, max_speakers: max, sample_rate: SAMPLE_RATE, excerpt_start_ms: 0, audio_sent_ms: 0, events: [], coach_config: session.coach.config, enrollment: session.coach.enrollment, coaching: createCoachingSession(),
    // File names and lengths only; the clip audio never enters the export.
    ...(references.length ? { speaker_references: referenceClips.map(({ name, duration_ms }) => ({ file_name: name, duration_ms })) } : {}) };
  // Keep the pace export key for saved-session readers; it shares the module state.
  results.pace = results.coaching.modules.pace;
  $("error").textContent = "";
  $("status").textContent = "Preparing audio…";
  controls(true);
  updateCoaching();
  render();
  void saveSession(session);
  session.saveTimer = setInterval(() => { dirtySession(session); void saveSession(session); }, SESSION_SAVE_INTERVAL_MS);
  try {
    // Created on the Start click, so the browser allows its sound.
    buzzContext ??= new AudioContext();
    void buzzContext.resume();
    session.context = new AudioContext();
    await session.context.resume();
    if (active !== session) return;
    // Check capability before speech starts; never send the server key to the page.
    let contextualFillers = false;
    try {
      const response = await fetch("/status", { signal: session.abort.signal });
      contextualFillers = response.ok && (await response.json()).contextual_fillers === true;
    } catch {}
    if (active !== session) return;
    coach = session.coach = new Coach({ ...coach.config, contextualFillers });
    results.coach_config = coach.config;
    results.enrollment = coach.enrollment;
    updateCoaching();
    if (results.coach_config.voiceActivity) try {
      // Load optional detection after the page mounts; an old server must not hide all coaching.
      const { VoiceActivityDetector } = await import("/voice-activity.js");
      const detector = await VoiceActivityDetector.create({
        onFrames: (frames) => recordVoiceActivity(session, { type: "ClientVoiceActivity", frames }),
        onError: (error) => recordVoiceActivity(session, { type: "ClientVoiceActivityStatus", status: "failed", error: error.message || String(error) }),
      });
      if (active !== session || session.stopping) { detector.close(); return; }
      session.voiceDetector = detector;
      results.voice_activity_model = detector.model;
      recordVoiceActivity(session, { type: "ClientVoiceActivityStatus", status: "ready" });
    } catch (error) {
      recordVoiceActivity(session, { type: "ClientVoiceActivityStatus", status: "failed", error: error.message });
    }
    if (active !== session || session.stopping) return;
    if (results.source === "file") await prepareFile(session);
    else {
      // Use the system default input. Mix its channels to mono in the worklet.
      const media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      if (active !== session) { media.getTracks().forEach((track) => track.stop()); return; }
      session.media = media;
      const track = media.getAudioTracks()[0];
      results.audio_input = { device_id: track.getSettings().deviceId, label: track.label || "System default" };
      const inputLabel = results.audio_input.label;
      if (track.readyState === "ended") throw new Error(`Audio input disconnected: ${inputLabel}. Check the macOS input and start again.`);
      // Stop when capture ends so a disconnected input cannot leave a silent stream.
      track.addEventListener("ended", () => finish(session, "Stream stopped", `Audio input disconnected: ${inputLabel}. Check the macOS input and start again.`));
      await session.context.audioWorklet.addModule("/assemblyai-worklet.js");
      if (active !== session) return;
      session.worklet = new AudioWorkletNode(session.context, "assembly-audio");
      session.worklet.port.onmessage = ({ data }) => {
        if (data.type === "audio") sendAudio(session, data.buffer, data.sample_count);
        else if (data.type === "flushed") session.flushed?.();
      };
      session.sourceNode = session.context.createMediaStreamSource(media);
      session.mute = session.context.createGain();
      session.mute.gain.value = 0;
      session.worklet.connect(session.mute).connect(session.context.destination);
    }
    if (active !== session) return;
    $("status").textContent = "Connecting…";
    await connect(session);
    if (active !== session) return;
    $("status").textContent = results.audio_input ? `Streaming: ${results.audio_input.label}` : "Streaming…";
    if (results.source === "file") replayFile(session);
    else {
      session.captureStarted = performance.now();
      session.sourceNode.connect(session.worklet);
    }
  } catch (error) {
    if (active === session) finish(session, "Stream failed", error.message);
  }
}

// Page settings survive a new stream; readings and history do not.
const moduleConfig = (module) => ({ ...coachingSettings[module.id], ...(unavailable(module) ? { enabled: false } : {}) });

function createCoachingSession() {
  return { log_version: COACHING_LOG_VERSION, inputs: [], watermark_ms: 0, filler_events: [], flag_events: [], modules: Object.fromEntries(COACHING_MODULES.map((module) => [module.id, {
    config: moduleConfig(module), window_ms: module.windowMs || null,
    threshold_wpm: module.id === "pace" ? coachingSettings[module.id].threshold : undefined,
    watermark_ms: 0, last_live_reading: null, history: [],
  }])) };
}

function freezeCoaching(session, at, elapsed) {
  // Preserve the live view; the Coach sends late words and revisions to a separate transcript.
  if (!results.final_transcript) {
    results.final_transcript = { live_frozen_at: at, live_frozen_elapsed_ms: elapsed, live_raw_event_count: results.events.length };
    recordClientEvent(session, { type: "ClientStop" });
    updateCoaching(true);
  }
  results.coaching.stopped_at ??= at;
  results.coaching.stopped_elapsed_ms ??= elapsed;
  for (const module of Object.values(results.coaching.modules)) {
    module.stopped_at ??= at;
    module.stopped_elapsed_ms ??= elapsed;
  }
}

// One renderer creates every card, setting control, and reading from the registry.
function mountCoaching() {
  for (const module of COACHING_MODULES) {
    const card = text("article", "", "coaching-card panel");
    card.setAttribute("aria-labelledby", `${module.id}-heading`);
    card.title = module.tooltip;
    const header = text("div", "", "coaching-heading");
    const heading = text("h2", module.title);
    heading.id = `${module.id}-heading`;
    const enabledLabel = text("label", "", "coaching-enabled");
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = coachingSettings[module.id].enabled;
    enabled.id = `${module.id}-enabled`;
    enabled.setAttribute("aria-label", `Enable ${module.title}`);
    enabledLabel.append(enabled, text("span", "On"));
    header.append(heading, enabledLabel);
    const signal = text("div", "", "coaching-signal");
    const light = text("span", "", "coaching-light");
    light.id = `${module.id}-light`;
    light.setAttribute("aria-hidden", "true");
    const status = text("span", "Start listening or replay a file.");
    status.id = `${module.id}-status`;
    status.setAttribute("role", "status");
    signal.append(light, status);
    card.append(header, signal);
    for (const [index, label] of moduleReadingLabels(module).entries()) {
      const row = text("div", "", "coaching-reading");
      const reading = text("strong", "—");
      reading.id = `${module.id}-reading-${index}`;
      row.append(text("span", label), reading);
      card.append(row);
    }
    const limit = text("label", "", "coaching-limit");
    const input = document.createElement("input");
    input.id = `${module.id}-threshold`;
    input.type = "number";
    input.min = "1";
    input.step = "1";
    input.required = true;
    if (module.maxLimit != null) input.max = module.maxLimit;
    input.value = coachingSettings[module.id].threshold;
    limit.append(text("span", module.limitLabel), input);
    card.append(limit);
    let pauseInput;
    if (module.id === "pauses") {
      const pauseLength = text("label", "", "coaching-limit");
      pauseInput = document.createElement("input");
      pauseInput.id = "pauses-pause-seconds";
      pauseInput.type = "number";
      pauseInput.min = "0";
      pauseInput.step = "any";
      pauseInput.required = true;
      pauseInput.value = coachingSettings.pauses.pauseSeconds;
      pauseLength.append(text("span", "Pause length (seconds)"), pauseInput);
      card.append(pauseLength);
    }
    const change = () => {
      if (unavailable(module)) return;
      coachingSettings[module.id] = { ...coachingSettings[module.id], enabled: enabled.checked, threshold: Number.isFinite(input.valueAsNumber) ? input.valueAsNumber : null };
      if (pauseInput) {
        const pauseSeconds = pauseInput.valueAsNumber;
        coachingSettings.pauses.pauseSeconds = Number.isFinite(pauseSeconds) ? pauseSeconds : null;
        pauseInput.setCustomValidity(validPauseSeconds(pauseSeconds) ? "" : "Set a positive pause length.");
        // Record valid changes so replay applies the same rule from this point onward.
        if (active && !active.stopping && validPauseSeconds(pauseSeconds) && active.coach.pauseSeconds !== pauseSeconds) {
          recordClientEvent(active, { type: "ClientPauseLength", pauseSeconds });
        }
      }
      const limit = coachingSettings[module.id].threshold;
      if (module.id === "pace" && active && !active.stopping && Number.isInteger(limit) && limit > 0) recordClientEvent(active, { type: "ClientPaceLimit", paceLimit: limit });
      if (module.id === "fillers" && active) sendFillerChecks(active, []);
      updateCoaching();
      render();
    };
    input.addEventListener("input", change);
    pauseInput?.addEventListener("input", change);
    enabled.addEventListener("change", change);
    $("coaching-cards").append(card);
  }
}

function showCoachingCard(module, reading, running) {
  const settings = coachingSettings[module.id];
  const savedUnavailable = results ? unavailable(module, results.preset_id) : false;
  module.format(savedUnavailable ? null : reading).forEach((value, index) => { $(`${module.id}-reading-${index}`).textContent = value; });
  const enabled = running && reading ? reading.enabled : settings.enabled;
  $(`${module.id}-light`).classList.toggle("is-warning", Boolean(running && reading?.warning && enabled));
  const status = unavailable(module) ? "Unavailable in Solo." : !enabled ? "Disabled." : !running ? results ? "Stopped. Readings frozen." : "Start listening or replay a file." : !reading ? "Waiting for a word." : `${reading.status}${reading.provisional_words ? " Estimate." : ""}${reading.identification_basis === IDENTIFICATION_BASIS.SURROUNDING ? " Provisional." : ""}`;
  $(`${module.id}-status`).textContent = status;

}

function showCoachingProgress(snapshot, running) {
  const presetNote = results?.coaching.stopped_at && results.preset_id !== presetId ? `Stopped ${PRESETS[results.preset_id].title} readings. ${PRESETS[presetId].title} applies to the next stream. ` : "";
  $("preset-status").textContent = presetNote;
  $("preset-status").hidden = !presetNote;
  $("coaching-progress").textContent = snapshot ? `${running ? "" : "Stopped; readings frozen. "}${snapshot.provisional ? "Provisional identity. " : ""}Final-word end ${seconds(snapshot.watermark_ms)} s · Final-word lag ${seconds(snapshot.audio_lag_ms)} s${running && snapshot.audio_lag_ms > CHUNK_MS ? snapshot.pending_tail ? " · Pending final words or labels." : " · Waiting for next final word." : ""}` : "";
}

// Keep one flag per occurrence; revisions can update its evidence.
function saveFlag(type, at, details, occurrence = null) {
  const events = results.coaching.flag_events;
  const previous = occurrence == null ? null : events.find((event) => event.type === type && (
    event.occurrence === occurrence || ["restart", "runon", "pause"].includes(type) && details.start_ms < event.details.end_ms && details.end_ms > event.details.start_ms));
  if (previous && JSON.stringify(previous.details) === JSON.stringify(details)) return;
  if (previous) previous.details = details;
  else events.push({ type, at_ms: at, details, ...(occurrence == null ? {} : { occurrence }) });
  dirtySession(active);
}

function updateCoaching(drain = false) {
  const running = Boolean(active && (!active.stopping || drain));
  if (!running) { renderCoaching(); return; }
  const now = active.coachingUpdatedAt = performance.now();
  coach.updateIdentity();
  const snapshot = coach.snapshot({ elapsed_ms: now - active.started, audio_end_ms: results.audio_sent_ms });
  results.coaching.watermark_ms = snapshot.watermark_ms;
  // Store shared timing and identity once; current words are already in the session export.
  const { words, sequence, me_words, pace_words, pace_sequence, voice_activity_segments, voice_activity_intervals, ...metadata } = snapshot;
  // Save the acoustic spans once, rather than repeating them in every input record.
  if (voice_activity_segments) results.coaching.voice_activity_segments = voice_activity_segments;
  if (voice_activity_intervals) results.coaching.voice_activity_intervals = voice_activity_intervals;
  results.coaching.snapshot = metadata;
  // Link each decision to the API prefix and identity used before later revisions.
  const input = { raw_event_count: results.events.length, enrollment: { ...results.enrollment },
    ...metadata, word_counts: { assigned_final: words.length, coached_final: me_words.length, sequence: sequence.length, coached_timed: pace_words.length } };
  const { elapsed_ms, audio_end_ms, audio_lag_ms, ...inputKey } = input;
  const signature = JSON.stringify(inputKey);
  if (active.coachingInputSignature !== signature) {
    active.coachingInputSignature = signature;
    results.coaching.inputs.push({ id: results.coaching.inputs.length, ...input });
    dirtySession(active);
  }
  const inputId = results.coaching.inputs.at(-1).id;
  for (const module of COACHING_MODULES) {
    const saved = results.coaching.modules[module.id];
    saved.config = moduleConfig(module);
    saved.watermark_ms = snapshot.watermark_ms;
    if (module.id === "pace") saved.threshold_wpm = saved.config.threshold;
    // Keep each evidence version once so corrections cannot erase a past warning.
    const { session_events, ...reading } = evaluateModule(module, snapshot, saved.config);
    if (session_events && module.id === "pauses" && snapshot.voice_activity?.enabled) {
      // Acoustic spans only grow; keep one record per span rather than word-revision copies.
      saved.events ??= [];
      for (const event of session_events) {
        const index = saved.events.findIndex((previous) => previous.id === event.id);
        if (index < 0) saved.events.push(event);
        else saved.events[index] = event;
      }
      saved.current_event_ids = session_events.map((event) => event.id);
    } else if (session_events) {
      saved.events ??= [];
      active.coachingEvidence ??= {};
      const versions = active.coachingEvidence[module.id] ??= new Map();
      const currentIds = new Map();
      for (const event of session_events) {
        const signature = JSON.stringify(event);
        let id = versions.get(signature);
        if (!id) {
          id = `${module.id}:${saved.events.length}`;
          versions.set(signature, id);
          saved.events.push({ ...event, id });
        }
        currentIds.set(event.id, id);
      }
      saved.current_event_ids = session_events.map((event) => currentIds.get(event.id));
      reading.event_ids = reading.event_ids.map((id) => currentIds.get(id));
    }
    if (reading.enabled && reading.threshold_valid) {
      if (module.id === "pace" && reading.warning && !saved.last_live_reading?.warning) {
        saveFlag("pace", reading.window_end_ms, { wpm: reading.wpm, threshold: reading.threshold, provisional_words: reading.provisional_words });
      }
      for (const event of session_events || []) {
        const type = { restarts: "restart", runons: "runon", pauses: "pause" }[module.id];
        if (type) saveFlag(type, event.event_time_ms, event, event.start_ms);
      }
    }
    const live = { received_at: new Date().toISOString(), input_id: inputId, config: { ...saved.config }, ...reading };
    const previous = saved.last_live_reading;
    // A VAD input must not duplicate unchanged readings from every other module.
    const ignored = new Set(["received_at", "elapsed_ms", "audio_end_ms", "audio_lag_ms", "input_id"]);
    const changed = !previous || Object.keys(live).some((key) => !ignored.has(key) && JSON.stringify(previous[key]) !== JSON.stringify(live[key]));
    if (changed || now - (active.coachingHistoryAt?.[module.id] ?? -Infinity) >= SESSION_SAVE_INTERVAL_MS) {
      saved.history.push(live);
      active.coachingHistoryAt ??= {};
      active.coachingHistoryAt[module.id] = now;
      dirtySession(active);
    }
    saved.last_live_reading = live;
  }
  renderCoaching();
}

// Draw saved readings without changing session data.
function renderCoaching() {
  const running = Boolean(active && !active.stopping);
  for (const module of COACHING_MODULES) showCoachingCard(module, results?.coaching.modules[module.id].last_live_reading, running);
  showCoachingProgress(results?.coaching.snapshot, running);
  renderFlagLog();
}

// Newest first. Apple and Voxtral partial times are estimates, so their delay has no meaning.
function renderFlagLog() {
  const offset = results?.excerpt_start_ms || 0;
  const events = results?.coaching.flag_events || [];
  $("flag-log").replaceChildren(...(events.length ? [...events].reverse().sort((a, b) => b.at_ms - a.at_ms).map((event) => {
    const detail = event.details;
    let description;
    if (event.type === "filler") {
      const estimated = detail.partial && (results.model === APPLE_MODEL || results.model === VOXTRAL_MODEL);
      description = `${detail.word} · ${detail.buzz ? "Buzz" : "No buzz, late"} · ${estimated ? "partial; this engine estimates partial times, so no delay" : `delay ${seconds(detail.delay_ms)} s${detail.partial ? " · partial" : ""}`}`;
    } else if (event.type === "pace") description = `${Math.round(detail.wpm)} WPM · limit ${detail.threshold} WPM${detail.provisional_words ? " · estimate" : ""}`;
    else description = `${detail.evidence.map((word) => word.text).join(" ")}${detail.word_count ? ` · ${detail.word_count} words` : ""}${detail.duration_ms ? ` · ${seconds(detail.duration_ms)} s` : ""}${detail.provisional_words ? " · estimate" : ""}`;
    return text("li", `${FLAG_LABELS[event.type]} · ${seconds(event.at_ms + offset)} s · ${description}`);
  }) : [text("li", "None yet.", "muted")]));
}

// Retain an unavailable choice so revisions cannot silently change Me.
function renderSpeakerChoices(labels, enrollment) {
  const select = $("me-speaker");
  const selected = enrollment?.selection_mode === IDENTITY_SELECTION.MANUAL ? enrollment.manual_speaker_label : AUTO_SPEAKER_VALUE;
  const choicesKey = JSON.stringify([labels, selected && !labels.includes(selected) ? selected : null]);
  // Keep an open dropdown stable while new words arrive with the same labels.
  if (select.dataset.choicesKey === choicesKey) {
    select.value = selected;
    select.disabled = !results || Boolean(results.final_transcript);
    return;
  }
  const automatic = text("option", "Auto (phrase)");
  automatic.value = AUTO_SPEAKER_VALUE;
  const options = labels.map((label) => {
    const option = text("option", label);
    option.value = label;
    return option;
  });
  if (selected && !labels.includes(selected)) {
    const missing = text("option", `${selected} (unavailable)`);
    missing.value = selected;
    missing.disabled = true;
    options.push(missing);
  }
  select.replaceChildren(automatic, ...options);
  select.dataset.choicesKey = choicesKey;
  select.value = selected;
  select.disabled = !results || Boolean(results.final_transcript);
}

function render() {
  const turns = results ? coach.liveTurns() : [];
  const grouped = Boolean(results?.preset_config.speaker_labels);
  const labels = speakerLabels(turns);
  const me = results?.enrollment.me_speaker_label;
  renderCoaching();
  const enrollment = results?.enrollment;
  renderSpeakerChoices(labels, enrollment);
  const provisional = enrollment?.identification_basis === IDENTIFICATION_BASIS.SURROUNDING;
  const displayLabel = (label) => known(label) && label === me ? `${label} (Me${provisional ? ", provisional" : ""})` : label;
  const phraseStatus = enrollment?.phrase_status;
  const manual = enrollment?.selection_mode === IDENTITY_SELECTION.MANUAL;
  const fromClips = manual && results.speaker_references && enrollment.manual_speaker_label === REFERENCE_LABEL;
  $("enrollment-phrase").parentElement.hidden = Boolean(results?.speaker_references);
  $("identity-status").textContent = fromClips ? me ? `Me: ${me} (reference clips).` : "Waiting for the reference voice." : manual ? me ? `Selected: ${displayLabel(me)}.` : `Selected: ${enrollment.manual_speaker_label} (unavailable). Waiting for this label. Select another label or Auto.` : enrollment?.state === IDENTITY_STATE.IDENTIFIED ? (provisional ? `Provisional: ${me} (Me). Waiting for phrase labels.` : `Identified: ${displayLabel(me)}.`) : enrollment?.state === IDENTITY_STATE.UNCERTAIN ? (phraseStatus === PHRASE_STATUS.CONFLICT ? "Phrase found, but its speaker labels conflict." : phraseStatus === PHRASE_STATUS.FINAL_WORDS ? "Phrase found. Waiting for final words." : phraseStatus === PHRASE_STATUS.CHANGED ? "Original phrase words changed. Waiting for a correction." : "Phrase found. Waiting for clear speaker labels.") + (enrollment.anchors ? " Wait for a correction or start a new stream." : " Repeat the phrase alone or select your label.") : "Say the phrase or select your label.";
  if (results?.coaching.stopped_at) $("identity-status").textContent += " Stopped.";
  $("state-heading").textContent = grouped ? "State / speaker" : "State";
  // The results panel reads turns from the session; the Coach owns them now.
  const view = results && { ...results, turns };
  const marks = wordMarks(view);
  renderSessionResults(view, $("session-results"), $("session-results-body"));
  const rows = turns.map((turn) => {
    const row = document.createElement("tr");
    const words = turn.words || [];
    const valid = words.filter((word) => Number.isFinite(word.start) && Number.isFinite(word.end));
    const times = valid.length ? `${seconds(Math.min(...valid.map((word) => word.start)) + results.excerpt_start_ms)}–${seconds(Math.max(...valid.map((word) => word.end)) + results.excerpt_start_ms)}` : "—";
    const state = turn.end_of_turn ? "Final" : "Partial";
    row.append(text("td", turn.turn_order), text("td", grouped ? `${state}${turn.revised ? " / revised" : ""} / ${displayLabel(turn.speaker_label || UNASSIGNED)}` : state), text("td", times), text("td", Number.isFinite(turn.receipt_delay_ms) ? seconds(turn.receipt_delay_ms) : "—"));
    const cell = text("td", "", "words");
    for (const word of words) {
      const mark = markForWord(marks, word);
      const label = speaker(word);
      const span = text("span", word.text, `word ${!grouped || known(label) && label === me ? "me" : ""} ${mark ? mark.possible ? "issue-possible" : "issue-detected" : ""}`);
      span.title = `${grouped ? `${displayLabel(label)} · ` : ""}${seconds(word.start + results.excerpt_start_ms)}–${seconds(word.end + results.excerpt_start_ms)} s · ${word.word_is_final === true ? "final" : "partial"}${Number.isFinite(word.speaker_confidence) ? ` · speaker confidence ${word.speaker_confidence.toFixed(3)}` : ""}`;
      if (mark) { span.title += ` · ${mark.reasons.join(" · ")}`; span.setAttribute("aria-label", `${word.text}: ${mark.reasons.join("; ")}`); }
      cell.append(span);
    }
    if (!words.length) cell.textContent = turn.transcript || "";
    // Show new transcript text even when its word records have not arrived.
    else if (turn.transcript && normalizeWord(turn.transcript) !== normalizeWord(words.map((word) => word.text).join(" "))) cell.append(text("div", turn.transcript, "muted"));
    row.append(cell);
    return row;
  });
  $("turns").replaceChildren(...rows);
  $("metrics").textContent = results ? `Audio sent: ${seconds(results.audio_sent_ms)} s · Turns: ${turns.length} · Events: ${results.events.length}${grouped ? ` · Speaker labels: ${labels.length}` : ""}` : "No audio sent.";
  $("session").textContent = JSON.stringify({ preset_id: results?.preset_id, preset_config: results?.preset_config, requested_model: results?.model, audio_input: results?.audio_input, configuration: results?.configuration, session_id: results?.session_id, enrollment, coaching: results?.coaching, pace: results?.pace, termination: results?.termination }, null, 2);
  drawTimeline(turns);
}

function drawTimeline(turns) {
  const canvas = $("timeline");
  const rowHeight = 34;
  const barHeight = 18;
  const labelWidth = results?.enrollment.identification_basis === IDENTIFICATION_BASIS.SURROUNDING ? 150 : 110;
  const acoustic = results?.coach_config.voiceActivity;
  const grouped = Boolean(results?.preset_config.speaker_labels);
  const labels = speakerLabels(turns);
  const me = results?.enrollment.me_speaker_label;
  const words = acoustic ? (results.coaching.voice_activity_intervals || []).map((span) => ({ start: span.start_ms, end: span.end_ms }))
    : turns.flatMap((turn) => turn.words || []).filter((word) => Number.isFinite(word.start) && Number.isFinite(word.end));
  const lanes = grouped ? [...labels, ...[...UNKNOWN_LABELS].filter((label) => words.some((word) => speaker(word) === label))] : [acoustic ? "Speech" : "Words"];
  canvas.setAttribute("aria-label", grouped ? "Word intervals by speaker" : acoustic ? "Detected speech intervals" : "Transcribed word intervals");
  const height = Math.max(70, (lanes.length + 1) * rowHeight);
  const width = canvas.parentElement.clientWidth;
  const scale = window.devicePixelRatio || 1;
  canvas.width = width * scale;
  canvas.height = height * scale;
  canvas.style.height = `${height}px`;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const font = cssColor("--sans", "system-ui");
  const colors = { me: cssColor("--me", "#2f78b0"), other: cssColor("--other", "#d2b48a"), track: cssColor("--track", "#f3ece0"), axis: cssColor("--axis", "#8a6a4f"), ink: cssColor("--ink", "#311d12") };
  const end = Math.max(MS_PER_SECOND, results?.audio_sent_ms || 0, ...words.map((word) => word.end));
  const available = Math.max(1, width - labelWidth - 4);
  const pill = (x, y, w, h) => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, Math.min(h / 2, w / 2)) : ctx.rect(x, y, w, h); ctx.fill(); };
  lanes.forEach((label, index) => {
    const y = index * rowHeight + 8;
    const isMe = !grouped || known(label) && label === me;
    ctx.font = `${isMe ? 600 : 500} 13px ${font}`;
    ctx.fillStyle = isMe ? colors.ink : colors.axis;
    ctx.fillText(grouped && isMe ? `${label} (Me${labelWidth > 110 ? ", provisional" : ""})` : label, 0, y + 13);
    ctx.fillStyle = colors.track;
    pill(labelWidth, y, available, barHeight);
    ctx.fillStyle = isMe ? colors.me : colors.other;
    (grouped ? words.filter((word) => speaker(word) === label) : words).forEach((word) => pill(labelWidth + word.start / end * available, y + 3, Math.max(2, (word.end - word.start) / end * available), barHeight - 6));
  });
  ctx.font = `500 12px ${font}`;
  ctx.fillStyle = colors.axis;
  const offset = results?.excerpt_start_ms || 0;
  ctx.fillText(`${seconds(offset)} s`, labelWidth, height - 4);
  ctx.textAlign = "right";
  ctx.fillText(`${seconds(end + offset)} s`, width - 4, height - 4);
}

$("start").addEventListener("click", () => void start());
$("stop").addEventListener("click", () => void stop());
$("save-retry").addEventListener("click", () => { if (latestSession) void saveSession(latestSession, true); });
$("session-open").addEventListener("click", () => { render(); $("session-dialog").showModal(); });
$("session-close").addEventListener("click", () => $("session-dialog").close());
function sourceControls() {
  const isFile = $("source").value === "file";
  $("file-fields").hidden = !isFile;
  $("file-note").hidden = !isFile;
  $("preview-fields").hidden = !isFile;
  $("replay-fields").hidden = !isFile;
  $("preview").hidden = !isFile || !$("file").files[0];
  $("start").textContent = isFile ? "Replay file" : "Start listening";
  $("stop").textContent = isFile ? "Stop replay" : "Stop listening";
  const model = $("model");
  model.replaceChildren(...STREAM_MODELS.map(([value, label]) => { const option = text("option", label); option.value = value; return option; }));
  model.value = streamModel;
  model.disabled = Boolean(active);
  engineControls();
}
$("source").addEventListener("change", () => { sourceControls(); saveChoices(); });
$("model").addEventListener("change", () => { streamModel = $("model").value; engineControls(); saveChoices(); });
$("me-speaker").addEventListener("change", () => {
  if (!results || results.final_transcript || results.preset_config.identity === IDENTITY_SELECTION.SELF) return;
  const label = $("me-speaker").value;
  if (label !== AUTO_SPEAKER_VALUE && !speakerLabels(coach.liveTurns()).includes(label)) return;
  recordClientEvent(latestSession, { type: "ClientIdentity", identity: label === AUTO_SPEAKER_VALUE ? { mode: "phrase" } : { mode: "fixed", label } });
  updateCoaching();
  render();
  // Save each live identity choice for later review.
  if (latestSession) {
    dirtySession(latestSession);
    void saveSession(latestSession, true);
  }
});
$("reference-file").addEventListener("change", async () => {
  const files = [...$("reference-file").files];
  $("reference-file").value = "";
  const errors = [];
  for (const file of files) {
    try { referenceClips.push(await referenceClip(file)); }
    catch (error) { errors.push(error.name === "EncodingError" ? `Cannot decode ${file.name}.` : error.message); }
  }
  saveReferenceClips();
  if (errors.length) $("reference-error").textContent = errors.join(" ");
  renderReferenceClips();
});
$("file").addEventListener("change", () => {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const file = $("file").files[0];
  previewUrl = file ? URL.createObjectURL(file) : null;
  sourceControls();
  if (previewUrl) $("preview").src = previewUrl;
});
$("download").addEventListener("click", () => {
  if (!results) return;
  const output = exportSession(results, coach);
  const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2)], { type: JSON_CONTENT_TYPE }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `assemblyai-${results.started_at.replaceAll(":", "-")}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), MS_PER_SECOND);
});
window.addEventListener("resize", render);
// Redraw the canvas timeline once the page fonts arrive.
document.fonts?.ready.then(render);
window.addEventListener("pagehide", () => {
  // Keepalive has a shared browser size limit. Large sessions need normal saves.
  if (latestSession?.save.dirty || latestSession?.save.saving) {
    const session = latestSession;
    const body = JSON.stringify({ revision: ++session.save.revision, session: exportSession(session.results, session.coach) });
    if (new Blob([body]).size <= SESSION_KEEPALIVE_MAX_BYTES) void fetch(`/assemblyai/sessions/${session.results.local_session_id}`, { method: "POST", headers: { "Content-Type": JSON_CONTENT_TYPE }, body, keepalive: true }).catch(() => {});
  }
  if (active) {
    releaseAudio(active);
    if (active.socket?.readyState === WebSocket.OPEN) active.socket.send(JSON.stringify({ type: "Terminate" }));
    active.socket?.close(SOCKET_NORMAL_CLOSE);
  }
});
$("enrollment-phrase").textContent = ENROLLMENT_PHRASE;
mountSpeakerLimit();
mountCoaching();
renderReferenceClips();
for (const id of Object.keys(PRESETS)) $("preset-" + id).addEventListener("click", () => { selectPreset(id); saveChoices(); });
selectPreset(presetId);
if ([...$("source").options].some((option) => option.value === savedChoices.source)) $("source").value = savedChoices.source;
sourceControls();
render();
