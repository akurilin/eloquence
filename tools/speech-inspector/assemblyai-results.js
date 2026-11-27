import { COACHING_MODULES, wordSnapshot, isFiller, possibleRestartEvents, possibleRunOnSegments, speechWithoutPauseSegments, validPauseSeconds } from './assemblyai-coaching.js';

const MS_PER_SECOND = 1000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const CHART_WIDTH = 640;
const CHART_HEIGHT = 180;
const CHART_MARGIN = 35;
const wordKey = (word) => `${word.start}:${word.end}:${word.speaker}:${word.text}`;
const node = (tag, content = '', className = '') => {
  const element = document.createElement(tag);
  element.textContent = content;
  element.className = className;
  return element;
};
const number = (value, unit) => Number.isFinite(value) ? `${Math.round(value)}${unit}` : '—';
const time = (value, offset) => `${((value + offset) / MS_PER_SECOND).toFixed(1)} s`;

// Match only the current assigned words; API replacements remove obsolete marks.
export function sessionEvidence(session) {
  const turns = [...session.turns.values()].sort((a, b) => a.turn_order - b.turn_order);
  const snapshot = wordSnapshot(turns, session.enrollment);
  const pauseSeconds = session.coaching.modules.pauses?.config.pauseSeconds;
  snapshot.pause_boundary_ms = session.coaching.snapshot?.pause_boundary_ms ?? session.coaching.snapshot?.voice_activity?.pause_boundary_ms
    ?? (validPauseSeconds(pauseSeconds) ? pauseSeconds * MS_PER_SECOND : COACHING_MODULES.find((module) => module.id === 'pauses').defaultPauseSeconds * MS_PER_SECOND);
  // Acoustic spans survive ASR revisions and do not require transcript text.
  if (session.coaching.snapshot?.voice_activity?.enabled || session.coach_config?.voiceActivity) {
    snapshot.voice_activity = session.coaching.snapshot?.voice_activity || { enabled: true, status: 'unavailable', available: false, current_start_ms: null };
    snapshot.voice_activity_segments = session.coaching.voice_activity_segments || session.coaching.snapshot?.voice_activity_segments || [];
  }
  // Use saved decisions only; opening a report must not make model calls.
  const contextual = session.coaching.snapshot?.contextual_fillers || [];
  const words = new Map(snapshot.me_words.map((word) => [wordKey(word), word]));
  const confirmed = contextual.filter((event) => event.evidence.every((word) => words.has(wordKey(word))));
  const pauses = speechWithoutPauseSegments(snapshot, session.coaching.modules.pauses?.config.threshold ?? COACHING_MODULES.find((module) => module.id === 'pauses').defaultLimit).events;
  if (snapshot.voice_activity?.enabled) for (const event of pauses) event.evidence = snapshot.sequence.filter((word) => word.speaker === snapshot.me_speaker_label && word.end > event.start_ms && word.start < event.end_ms);
  return { snapshot, fillers: [...snapshot.me_words.filter(isFiller), ...confirmed].sort((a, b) => a.start - b.start), restarts: possibleRestartEvents(snapshot),
    runons: possibleRunOnSegments(snapshot, session.coaching.modules.runons?.config.threshold ?? COACHING_MODULES.find((module) => module.id === 'runons').defaultLimit).events,
    pauses };
}

export function wordMarks(session) {
  if (!session) return new Map();
  const { snapshot, fillers, restarts, runons, pauses } = sessionEvidence(session);
  const marks = new Map();
  const modules = session.coaching.modules;
  const add = (words, reason, possible = false) => {
    for (const word of words) {
      const key = wordKey(word);
      const mark = marks.get(key) || { possible: true, reasons: [] };
      mark.possible &&= possible || snapshot.provisional;
      if (snapshot.provisional && !mark.reasons.includes('Provisional speaker identity')) mark.reasons.push('Provisional speaker identity');
      if (!mark.reasons.includes(reason)) mark.reasons.push(reason);
      marks.set(key, mark);
    }
  };
  const enabled = (id) => modules[id]?.last_live_reading?.enabled && modules[id].last_live_reading.threshold_valid;
  if (enabled('fillers')) {
    for (const filler of fillers) add(filler.evidence || [filler], 'Filler detected');
  }
  if (enabled('restarts')) for (const event of restarts) add(event.evidence, 'Possible restart or reformulation', true);
  if (enabled('runons')) for (const event of runons) add(event.evidence, `Long sentence: ${event.word_count} words${event.provisional_words ? ' (estimate)' : ''}`, true);
  if (enabled('pauses')) for (const event of pauses) add(event.evidence, `Speech without pauses: ${number(event.duration_ms / MS_PER_SECOND, ' s')}${event.provisional_words ? ' (estimate)' : ''}`, Boolean(event.provisional_words));
  // Limits describe measured intervals, so never mark another speaker inside them.
  for (const id of ['pace', 'share', 'stretch']) {
    const reading = modules[id]?.last_live_reading;
    if (!reading?.warning) continue;
    const start = id === 'stretch' ? snapshot.me_words.at(-1)?.end - reading.current_ms : reading.window_start_ms;
    const end = reading.window_end_ms;
    const words = id === 'pace' ? snapshot.pace_words : snapshot.me_words;
    add(words.filter((word) => word.end > start && word.end <= end), `${COACHING_MODULES.find((module) => module.id === id).title}: above limit${reading.provisional_words ? " (estimate)" : ""}`, Boolean(reading.provisional_words));
  }
  return marks;
}

export const markForWord = (marks, word) => marks.get(wordKey(word));

// Plot recorded live readings on audio time; WPM still uses only your speech.
function chart(saved, field, unit, offset) {
  const byTime = new Map();
  for (const reading of saved.history) if (reading.enabled && reading.threshold_valid && Number.isFinite(reading[field])) {
    const audioTime = Math.max(reading.audio_end_ms || 0, reading.window_end_ms);
    byTime.set(audioTime, { ...reading, audioTime });
  }
  const samples = [...byTime.values()].sort((a, b) => a.audioTime - b.audioTime);
  if (!samples.length) return node('p', 'No readings.', 'muted');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Recorded ${unit} readings over audio time`);
  const maxTime = Math.max(MS_PER_SECOND, ...samples.map((reading) => reading.audioTime));
  const maxValue = Math.max(1, ...samples.flatMap((reading) => [reading[field], reading.threshold || 0]));
  const x = (reading) => CHART_MARGIN + reading.audioTime / maxTime * (CHART_WIDTH - CHART_MARGIN * 2);
  const y = (reading) => CHART_HEIGHT - CHART_MARGIN - reading[field] / maxValue * (CHART_HEIGHT - CHART_MARGIN * 2);
  for (const fraction of [0, 0.5, 1]) {
    const height = y({ [field]: maxValue * fraction });
    const grid = document.createElementNS(SVG_NS, 'line');
    grid.setAttribute('x1', CHART_MARGIN); grid.setAttribute('x2', CHART_WIDTH - CHART_MARGIN);
    grid.setAttribute('y1', height); grid.setAttribute('y2', height); grid.setAttribute('class', 'chart-grid');
    const tick = document.createElementNS(SVG_NS, 'text');
    tick.setAttribute('x', CHART_MARGIN - 5); tick.setAttribute('y', height + 4);
    tick.setAttribute('text-anchor', 'end'); tick.setAttribute('font-size', '11');
    tick.textContent = Math.round(maxValue * fraction);
    svg.append(grid, tick);
  }
  const path = document.createElementNS(SVG_NS, 'polyline');
  path.setAttribute('points', samples.map((reading) => `${x(reading)},${y(reading)}`).join(' '));
  path.setAttribute('class', 'chart-line');
  const limit = document.createElementNS(SVG_NS, 'polyline');
  limit.setAttribute('points', samples.map((reading) => `${x(reading)},${y({ ...reading, [field]: reading.threshold })}`).join(' '));
  limit.setAttribute('class', 'chart-limit');
  const limitTitle = document.createElementNS(SVG_NS, 'title');
  limitTitle.textContent = 'Configured limit'; limit.append(limitTitle);
  svg.append(limit, path);
  for (const reading of samples) {
    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', x(reading)); dot.setAttribute('cy', y(reading)); dot.setAttribute('r', '2.5');
    dot.setAttribute('class', reading.warning ? 'chart-dot is-warning' : 'chart-dot');
    const title = document.createElementNS(SVG_NS, 'title');
    title.textContent = `${time(reading.audioTime, offset)} · ${number(reading[field], ` ${unit}`)} · Limit ${reading.threshold} ${unit}${reading.provisional_words ? " · Estimate" : ""}`;
    dot.append(title); svg.append(dot);
  }
  for (const [label, left, top] of [[unit, CHART_MARGIN, 18], [time(0, offset), CHART_MARGIN, CHART_HEIGHT - 5], [time(maxTime, offset), CHART_WIDTH - CHART_MARGIN * 2, CHART_HEIGHT - 5], ['Audio time', CHART_WIDTH / 2 - CHART_MARGIN, CHART_HEIGHT - 5]]) {
    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', left); text.setAttribute('y', top); text.setAttribute('font-size', '12');
    text.textContent = label; svg.append(text);
  }
  const figure = node('figure', '', 'result-chart');
  figure.append(svg, node('figcaption', 'Recorded readings · dashed line: limit', 'muted'));
  return figure;
}

function eventList(events, offset, phrase) {
  if (!events.length) return node('p', 'None detected.', 'muted');
  const list = node('ul', '', 'result-events');
  for (const event of events) list.append(node('li', `${time(event.start_ms ?? event.start, offset)}${Number.isFinite(event.end_ms) ? `–${time(event.end_ms, offset)}` : ''} · ${phrase(event)}`));
  return list;
}

// Totals use the frozen live transcript; history shows what the user saw live.
export function renderSessionResults(session, pane, body) {
  const stopped = Boolean(session?.coaching.stopped_at);
  pane.hidden = !stopped;
  if (!stopped) { delete pane.dataset.session; return; }
  if (pane.dataset.session !== session.local_session_id) { pane.open = true; pane.dataset.session = session.local_session_id; }
  const { snapshot, fillers, restarts, runons, pauses } = sessionEvidence(session);
  const offset = session.excerpt_start_ms || 0;
  const sections = [node('p', 'Results at Stop. Graphs show recorded readings.', 'muted')];
  if (session.coaching.snapshot?.pending_tail) sections.push(node('p', 'Some words or speaker labels were pending at Stop.', 'muted'));
  for (const module of COACHING_MODULES) {
    const saved = session.coaching.modules[module.id];
    if (!saved) continue;
    const reading = saved.last_live_reading;
    const section = node('article', '', 'result-module');
    section.append(node('h3', module.title));
    const unavailable = session.preset_config?.unavailable_modules?.includes(module.id);
    const hadEnabledReadings = saved.history.some((item) => item.enabled && item.threshold_valid);
    if (unavailable || !reading || !hadEnabledReadings) {
      section.append(node('p', unavailable ? 'Unavailable in Solo.' : !reading ? 'No readings.' : reading.status, 'muted'));
    } else {
      if (!reading.enabled || !reading.threshold_valid) section.append(node('p', `At Stop: ${reading.status}`, 'muted'));
      section.append(node('p', module.format(reading).map((value, index) => `${(module.readingLabels || [module.currentLabel, module.overallLabel])[index]}: ${value}`).join(' · ')));
      if (reading.provisional_words) section.append(node('p', 'Estimate.', 'muted'));
      if (reading.state === 'waiting') section.append(node('p', reading.status, 'muted'));
      if (module.id === 'pace') section.append(chart(saved, 'wpm', 'WPM', offset));
      if (module.id === 'share') section.append(chart(saved, 'percent', '%', offset));
      if (module.id === 'stretch') section.append(chart({ ...saved, history: saved.history.map((item) => ({ ...item, stretch_seconds: Number.isFinite(item.current_ms) ? item.current_ms / MS_PER_SECOND : null })) }, 'stretch_seconds', 's', offset));
      if (module.id === 'pauses') section.append(chart({ ...saved, history: saved.history.map((item) => ({ ...item, pause_seconds: Number.isFinite(item.current_ms) ? item.current_ms / MS_PER_SECOND : null })) }, 'pause_seconds', 's', offset));
      if (module.id === 'stretch') {
        const stretches = [];
        let stretch = null;
        for (const word of snapshot.words) {
          if (word.speaker !== snapshot.me_speaker_label) { stretch = null; continue; }
          if (!stretch) { stretch = { start_ms: word.start, end_ms: word.end }; stretches.push(stretch); }
          else stretch.end_ms = Math.max(stretch.end_ms, word.end);
        }
        section.append(eventList(stretches, offset, (event) => number((event.end_ms - event.start_ms) / MS_PER_SECOND, ' s')));
      }
      if (module.id === 'fillers') {
        section.append(node('h4', `Fillers (${fillers.length})`), eventList(fillers, offset, (word) => word.text));
        if (!reading.contextual_available || reading.pending_count || reading.contextual_error) section.append(node('p', reading.status, 'muted'));
      }
      if (module.id === 'runons') section.append(eventList(runons, offset, (event) => `${event.word_count} words${event.provisional_words ? ' · Estimate' : ''} · ${event.evidence.map((word) => word.text).join(' ')}`));
      if (module.id === 'pauses') section.append(eventList(pauses, offset, (event) => `${number(event.duration_ms / MS_PER_SECOND, ' s')}${event.provisional_words ? ' · Estimate' : ''}${event.evidence.length ? ` · ${event.evidence.map((word) => word.text).join(' ')}` : ''}`));
      if (module.id === 'restarts') section.append(eventList(restarts, offset, (event) => event.evidence.map((word) => word.text).join(' ')));
    }
    sections.push(section);
  }
  body.replaceChildren(...sections);
}
