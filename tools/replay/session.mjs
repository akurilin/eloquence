#!/usr/bin/env node
// Replay a saved session's raw AssemblyAI events (phone or web file) through the shared Coach
// (tools/speech-inspector/assemblyai-coaching.js), with no API calls. Client events in the log
// (ClientStop, ClientIdentity) are fed in order like any other event.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Coach, PACE_BUZZ_DEFAULTS, paceBuzzSeconds } from '../speech-inspector/assemblyai-coaching.js';

const COACHING_FILE = new URL('../speech-inspector/assemblyai-coaching.js', import.meta.url);

const PHONE_THRESHOLD_WPM = 120;
const MS_PER_SECOND = 1000;

const { values, positionals } = parseArgs({ allowPositionals: true, options: { speaker: { type: 'string' }, curve: { type: 'string' }, recovery: { type: 'string' }, cooldown: { type: 'string' } } });
if (positionals.length !== 1) {
  console.error('Usage: ./eloquence.py replay-session FILE [--speaker X] [--curve "10:40,25:15,50:5"] [--recovery SECONDS] [--cooldown SECONDS]');
  process.exit(2);
}
const alertOptions = {};
if (values.curve !== undefined) alertOptions.curve = values.curve.split(',').map((point) => point.split(':').map(Number));
if (values.recovery !== undefined) alertOptions.recoverySeconds = Number(values.recovery);
if (values.cooldown !== undefined) alertOptions.cooldownSeconds = Number(values.cooldown);
const curveOk = (curve) => curve.length > 0 && curve.every((point, i) => point.length === 2 && point.every(Number.isFinite) && (i === 0 || point[0] > curve[i - 1][0]));
if ((alertOptions.curve && !curveOk(alertOptions.curve)) || [alertOptions.recoverySeconds, alertOptions.cooldownSeconds].some((value) => value !== undefined && !Number.isFinite(value))) {
  console.error('--curve needs PERCENT:SECONDS points in rising percent order; --recovery and --cooldown must be numbers');
  process.exit(2);
}
const session = JSON.parse(readFileSync(positionals[0], 'utf8'));
const isPhone = session.source === 'iphone';
if (session.rules_version) {
  const current = createHash('sha256').update(readFileSync(COACHING_FILE, 'utf8')).digest('hex');
  console.log(current === session.rules_version ? 'rules: match the ones recorded in this session' : `rules: differ from the ones recorded in this session (recorded ${session.rules_version.slice(0, 8)}, now ${current.slice(0, 8)})`);
}
// Files written before coach_config existed: infer the config from the saved enrollment.
// A manual or solo web session has no setup phrase; use the label it ran with.
const enrollment = session.enrollment || {};
const inferIdentity = () => {
  const label = enrollment.me_speaker_label ?? enrollment.manual_speaker_label ?? null;
  if (enrollment.identification_basis === 'solo') return { mode: 'solo', label };
  if (enrollment.identification_basis === 'manual_selection' && label) return { mode: 'fixed', label };
  return { mode: 'phrase' };
};
const saved = session.coach_config;
const coachConfig = { ...(saved || { paceLimit: isPhone ? PHONE_THRESHOLD_WPM : session.pace?.threshold_wpm ?? PHONE_THRESHOLD_WPM, identity: inferIdentity() }) };
if (values.speaker) coachConfig.identity = { mode: 'fixed', label: values.speaker };
coachConfig.buzz = { ...saved?.buzz, ...alertOptions };
const threshold = coachConfig.paceLimit;
const tuning = { ...PACE_BUZZ_DEFAULTS, ...coachConfig.buzz };
const num = (value) => String(Number(value.toFixed(1)));
const curveText = tuning.curve.map(([percent, seconds], i) => {
  const last = i === tuning.curve.length - 1 && i > 0;
  return `${num(percent)}%${last ? '+' : ''} ${i === 0 ? 'over ' : ''}${num(seconds)} s`;
});
for (let i = 1; i < tuning.curve.length - 1; i++) {
  const middle = (tuning.curve[i - 1][0] + tuning.curve[i][0]) / 2;
  curveText.splice(i * 2 - 1, 0, `${num(middle)}% ${num(paceBuzzSeconds(middle, tuning.curve))} s`);
}
console.log(`buzz after: ${curveText.join(' · ')} · tolerance <${num(tuning.curve[0][0])}% · recovery ${num(tuning.recoverySeconds)} s · cooldown ${num(tuning.cooldownSeconds)} s`);
console.log(`at ${threshold} WPM: ${[...tuning.curve.map(([percent, seconds]) => `${num(threshold * (1 + percent / 100))} → ${num(seconds)} s`)].join(', ')}`);
const phoneReadings = [...(session.readings || [])];
let updateIndex = 0;
let previous = '';
let lines = 0;
const buzzTimes = [];
const coach = new Coach(coachConfig);
// Older web files froze at Stop without logging it; their events past live_raw_event_count are
// final-transcript only.
const events = [...session.events];
const frozenAt = session.final_transcript?.live_raw_event_count;
if (!events.some(({ event }) => event.type === 'ClientStop') && Number.isInteger(frozenAt)) events.splice(frozenAt, 0, { elapsed_ms: events[frozenAt - 1]?.elapsed_ms ?? 0, event: { type: 'ClientStop' } });

for (const { elapsed_ms, event } of events) {
  const out = coach.ingest(event);
  if (!out.updated) continue;
  const { me, pace: reading } = out;
  const isUpdate = event.type === 'Turn' || event.type === 'SpeakerRevision';
  const alert = { buzz: out.buzz, state: { budget: out.budget } };
  if (alert.buzz) buzzTimes.push(elapsed_ms / MS_PER_SECOND);
  // The phone logs a reading for every update the Coach makes, restart answers included.
  const shown = isPhone ? phoneReadings[updateIndex++] : undefined;

  const wpm = Number.isFinite(reading.wpm) ? Math.round(reading.wpm) : null;
  const phoneWpm = shown && Number.isFinite(shown.wpm) ? Math.round(shown.wpm) : null;
  const key = [me, wpm, reading.word_count, Math.round(reading.overall_speaking_duration_ms)].join();
  const differs = isPhone && shown && wpm !== phoneWpm;
  if (key === previous && !differs && !alert.buzz) continue;
  previous = key;
  const cell = (value) => value ?? '—';
  let line = `${(elapsed_ms / MS_PER_SECOND).toFixed(1).padStart(6)}s  ${event.type === 'Turn' ? `turn ${String(event.turn_order).padStart(3)}` : isUpdate ? 'revision ' : event.type.padEnd(9)}  me ${cell(me).toString().padEnd(4)}  wpm ${String(cell(wpm)).padStart(3)}  words ${String(cell(reading.word_count)).padStart(3)}  speaking ${(reading.overall_speaking_duration_ms / MS_PER_SECOND).toFixed(1)}s  budget ${String(Math.round(alert.state.budget * 100)).padStart(3)}%${alert.buzz ? '  replay BUZZ' : ''}`;
  if (isPhone) line += shown ? `  phone ${String(cell(phoneWpm)).padStart(3)}${differs ? '  <> differs' : ''}${shown.buzzed ? '  phone buzzed' : ''}` : '  phone n/a';
  console.log(line);
  lines++;
}
const mode = coachConfig.identity.mode;
const label = mode === 'phrase' ? (coach.enrollment.anchors ? 'phrase' : 'never identified') : coachConfig.identity.label;
console.log(`replay buzzes: ${buzzTimes.length}${buzzTimes.length ? ` at ${buzzTimes.map((time) => `${time.toFixed(1)}s`).join(', ')}` : ''} (curve ${values.curve ?? 'default'}, recovery ${values.recovery ?? 'default'}, cooldown ${values.cooldown ?? 'default'})`);
console.log(`${lines} lines, ${updateIndex} updates, threshold ${threshold} WPM, identity: ${label}${isPhone ? `, ${phoneReadings.length} phone readings` : ''}`);
