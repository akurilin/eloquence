import { Coach, COACHING_MODULES, knownSpeaker, evaluateModule, validPauseSeconds } from './assemblyai-coaching.js';

const LOG_VERSION = 1;
const HISTORY_INTERVAL_MS = 2000;
const DEFAULT_MODEL = 'universal-3-6-pro';
const DEFAULT_SPEAKER = 'A';
const SAMPLE_RATE = 16000;
const timedWords = (turns) => turns.flatMap((turn) => (turn.words || []).map((word) => ({ ...word, turn_order: turn.turn_order })));

// Use the production detectors without a DOM, and retain each decision's API input.
export class SpeechSession {
  constructor({ speaker = DEFAULT_SPEAKER, solo = false, voiceActivity = false, model = DEFAULT_MODEL, settings = {}, ...metadata } = {}) {
    if (!knownSpeaker(speaker)) throw new Error('Select a known speaker label.');
    this.settings = Object.fromEntries(COACHING_MODULES.map((module) => [module.id, { enabled: true, threshold: module.defaultLimit,
      ...(module.id === 'pauses' ? { pauseSeconds: module.defaultPauseSeconds } : {}), ...settings[module.id] }]));
    // Turns, revisions, freeze and identity live in the shared Coach; this class logs around it.
    this.coach = new Coach({ identity: solo ? { mode: 'solo' } : { mode: 'fixed', label: speaker }, paceLimit: this.settings.pace.threshold, voiceActivity, pauseSeconds: this.settings.pauses.pauseSeconds });
    this.evidence = new Map();
    this.historyAt = new Map();
    this.data = { ...metadata, local_session_id: metadata.local_session_id || globalThis.crypto.randomUUID(), started_at: new Date().toISOString(), model,
      sample_rate: SAMPLE_RATE, excerpt_start_ms: metadata.excerpt_start_ms || 0, audio_sent_ms: 0, events: [], coach_config: this.coach.config,
      enrollment: this.coach.enrollment,
      coaching: { log_version: LOG_VERSION, inputs: [], watermark_ms: 0, modules: Object.fromEntries(COACHING_MODULES.map((module) => [module.id, {
        config: { ...this.settings[module.id] }, window_ms: module.windowMs || null, watermark_ms: 0, last_live_reading: null, history: [],
      }])) } };
    this.data.pace = this.data.coaching.modules.pace;
  }

  ingest(event, elapsedMs, audioSentMs = this.data.audio_sent_ms) {
    this.data.audio_sent_ms = audioSentMs;
    if (!this.coach.frozen && event.type === 'ClientPauseLength' && validPauseSeconds(event.pauseSeconds)) this.settings.pauses.pauseSeconds = event.pauseSeconds;
    const ends = (event.words || []).map((word) => word.end).filter(Number.isFinite);
    const delay = ends.length ? elapsedMs - (this.data.audio_start_elapsed_ms || 0) - Math.max(...ends) : null;
    this.record(event, elapsedMs, audioSentMs, delay);
    if (event.type === 'Begin') {
      this.data.configuration = event.configuration || null;
      this.data.session_id = event.id;
      if (event.configuration?.model && event.configuration.model !== this.data.model) throw new Error(`Requested ${this.data.model}; received ${event.configuration.model}.`);
    }
    if (event.type === 'Termination') this.data.termination = structuredClone(event);
    if (event.type === 'Error' || event.error) this.data.error = event.error || event.message || 'AssemblyAI returned an error.';
    this.tick(elapsedMs, audioSentMs);
  }

  // Log an event exactly as received, API message or client event, then feed the Coach.
  record(event, elapsedMs, audioSentMs, delay = null) {
    this.data.events.push({ received_at: new Date().toISOString(), elapsed_ms: elapsedMs, audio_sent_ms: audioSentMs, word_end_to_receipt_ms: delay, event: structuredClone(event) });
    this.coach.ingest(event, { elapsed_ms: elapsedMs, audio_end_ms: audioSentMs, receipt_delay_ms: delay });
  }

  tick(elapsedMs, audioSentMs = this.data.audio_sent_ms) {
    this.data.audio_sent_ms = audioSentMs;
    if (this.data.final_transcript) return;
    this.coach.updateIdentity();
    const enrollment = this.data.enrollment;
    const coaching = this.data.coaching;
    const snapshot = this.coach.snapshot({ elapsed_ms: elapsedMs, audio_end_ms: audioSentMs });
    coaching.watermark_ms = snapshot.watermark_ms;
    const { words, sequence, me_words, pace_words, pace_sequence, voice_activity_segments, voice_activity_intervals, ...metadata } = snapshot;
    if (voice_activity_segments) coaching.voice_activity_segments = voice_activity_segments;
    if (voice_activity_intervals) coaching.voice_activity_intervals = voice_activity_intervals;
    coaching.snapshot = metadata;
    const input = { raw_event_count: this.data.events.length, enrollment: { ...enrollment }, ...metadata,
      word_counts: { assigned_final: words.length, coached_final: me_words.length, sequence: sequence.length, coached_timed: pace_words.length } };
    const { elapsed_ms, audio_end_ms, audio_lag_ms, ...key } = input;
    const signature = JSON.stringify(key);
    if (signature !== this.inputSignature) { this.inputSignature = signature; coaching.inputs.push({ id: coaching.inputs.length, ...input }); }
    const inputId = coaching.inputs.at(-1).id;
    for (const module of COACHING_MODULES) {
      const saved = coaching.modules[module.id];
      saved.config = { ...this.settings[module.id] };
      saved.watermark_ms = snapshot.watermark_ms;
      if (module.id === 'pace') saved.threshold_wpm = saved.config.threshold;
      const { session_events, ...reading } = evaluateModule(module, snapshot, saved.config);
      if (session_events) {
        saved.events ||= [];
        const versions = this.evidence.get(module.id) || new Map();
        this.evidence.set(module.id, versions);
        const currentIds = new Map();
        for (const event of session_events) {
          // Acoustic spans only grow; retain one span instead of one copy per frame batch.
          const signature = event.source === 'voice_activity' ? event.id : JSON.stringify(event);
          let id = versions.get(signature);
          if (!id) { id = `${module.id}:${saved.events.length}`; versions.set(signature, id); saved.events.push({ ...event, id }); }
          else if (event.source === 'voice_activity') saved.events[saved.events.findIndex((savedEvent) => savedEvent.id === id)] = { ...event, id };
          currentIds.set(event.id, id);
        }
        saved.current_event_ids = session_events.map((event) => currentIds.get(event.id));
        reading.event_ids = reading.event_ids.map((id) => currentIds.get(id));
      }
      const live = { received_at: new Date().toISOString(), input_id: inputId, config: { ...saved.config }, ...reading };
      const ignored = new Set(['received_at', 'elapsed_ms', 'audio_end_ms', 'audio_lag_ms', 'input_id']);
      const changed = !saved.last_live_reading || Object.keys(live).some((key) => !ignored.has(key) && JSON.stringify(live[key]) !== JSON.stringify(saved.last_live_reading[key]));
      if (changed || elapsedMs - (this.historyAt.get(module.id) ?? -Infinity) >= HISTORY_INTERVAL_MS) {
        saved.history.push(live); this.historyAt.set(module.id, elapsedMs);
      }
      saved.last_live_reading = live;
    }
  }

  stop(elapsedMs) {
    if (this.data.final_transcript) return;
    const at = new Date().toISOString();
    // Freeze before Terminate so the API's final revisions cannot change live coaching.
    this.data.final_transcript = { live_frozen_at: at, live_frozen_elapsed_ms: elapsedMs, live_raw_event_count: this.data.events.length };
    this.record({ type: 'ClientStop' }, elapsedMs, this.data.audio_sent_ms);
    this.data.coaching.snapshot ||= {};
    this.data.coaching.snapshot.pause_boundary_ms = this.coach.snapshot().pause_boundary_ms;
    if (this.coach.config.voiceActivity) {
      const snapshot = this.coach.snapshot();
      this.data.coaching.snapshot.voice_activity = snapshot.voice_activity;
      this.data.coaching.voice_activity_segments = snapshot.voice_activity_segments;
      this.data.coaching.voice_activity_intervals = snapshot.voice_activity_intervals;
    }
    this.data.coaching.stopped_at = at;
    this.data.coaching.stopped_elapsed_ms = elapsedMs;
    for (const saved of Object.values(this.data.coaching.modules)) { saved.stopped_at = at; saved.stopped_elapsed_ms = elapsedMs; }
  }

  finish(outcome, error = null) {
    this.data.outcome = outcome;
    this.data.finished_at = new Date().toISOString();
    if (error) this.data.error = String(error);
    return this.export();
  }

  export() {
    const turns = this.coach.liveTurns();
    const finalTurns = this.coach.finalTurns();
    const final = this.data.final_transcript;
    return structuredClone({ ...this.data, me_speaker_label: this.data.enrollment.me_speaker_label, turns, words: timedWords(turns),
      final_transcript: final ? { ...final, complete: Boolean(this.data.termination), turns: finalTurns, words: timedWords(finalTurns) } : null });
  }
}
