const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const PERCENT = 100;
// Trial: 10 s instead of 30 s. Over 30 s of speaking time the reading trailed speech by a
// minute or more of clock time, and kept rising after the speaker slowed down.
const PACE_WINDOW_MS = 10 * MS_PER_SECOND;
const RECENT_WINDOW_MS = 30 * MS_PER_SECOND;
const SHARE_WINDOW_MS = 60 * MS_PER_SECOND;
const WORD_WAIT_MS = 100;
// Gaps up to this long count as your speaking time; longer ones are dropped so waiting
// on someone (often inaudible in solo recordings) cannot lower your pace. At 0.7 s, slow
// speech read as fast: one word per second leaves ~0.75 s gaps, so 60 WPM showed as
// 110–170 WPM. At 2 s those runs read 60 WPM and long recorded calls moved under 4 WPM.
const PACE_SHORT_PAUSE_MS = 2 * MS_PER_SECOND;
// Typical conversational speech measures 130–150 WPM; the old 120 warned almost constantly.
const PACE_DEFAULT_LIMIT_WPM = 160;
// The first seconds of speech over-read pace (up to 60% in replays, settling within about
// 10 s), so nothing is judged until this much speech. Eloquence Web
// warns from the first words.
const PACE_ALERT_MIN_SPEAKING_MS = 10 * MS_PER_SECOND;
// Pace buzz tuning. A 10 s window swings around the limit (114, 120, 102, 120, 144, 138 against a
// 120 metronome), so one noisy reading must not buzz. Instead a budget (0 to 1, buzz at 1) fills
// while you are over the limit, at a rate the curve below sets, and drains while you are under.
// Each point is [percent over the limit, seconds of speech until a buzz].
// Between points the seconds interpolate linearly; past the last point, the last value holds.
// Below the first point is tolerance: the budget neither fills nor drains.
const PACE_BUZZ_CURVE = [[10, 40], [25, 15], [50, 5]];
// Seconds of speech at or under the limit that empty a full budget.
const PACE_BUZZ_RECOVERY_SECONDS = 30;
// After a buzz, stay quiet this long (speaking time) so a sustained fast stretch is not nagged.
const PACE_BUZZ_COOLDOWN_SECONDS = 60;
export const PACE_BUZZ_DEFAULTS = { curve: PACE_BUZZ_CURVE, recoverySeconds: PACE_BUZZ_RECOVERY_SECONDS, cooldownSeconds: PACE_BUZZ_COOLDOWN_SECONDS };
// LLM restart check: each request
// shows up to CHUNK new final words plus the LOOKBACK words before them (two attempts of up to ~6
// words). A restart is reported at this probability, then muted until MUTE_WORDS more coached words.
const RESTART_LOOKBACK_WORDS = 12;
const RESTART_CHUNK_WORDS = 5;
const RESTART_THRESHOLD = 0.7;
const RESTART_MUTE_WORDS = 12;
const RESTART_SNIPPET_WORDS_PER_SIDE = 4;
// Apple's partial words carry estimated times (tools/apple-stream), so a filler's final word can sit
// just beside its partial: "um" partial 25100–25101 ms, final 24060–25080. Fillers this close count
// once; two real fillers this close also count once.
const FILLER_SAME_SPAN_MS = 500;
// Solo buzzes for a filler only if it is known within this long after the word ended. Apple often
// adds fillers only in a final result 5–16 s later; a buzz that late is not feedback on the word, so
// it is logged as filler_late and not buzzed.
const FILLER_MAX_DELAY_MS = 1000;
const CONTEXTUAL_FILLER_THRESHOLD = 0.7;
const FILLER_MODEL = "gpt-6-luna";
const FILLER_PREDICATE = "unnecessary_filler";
const FILLER_DEFINITION = "The marked candidate is an unnecessary filler: deleting only that occurrence leaves a grammatical sentence with the same meaning, and the words add only hesitation, vagueness, or an empty discourse marker. Fillers include 'like' dropped in before a word, phrase, or clause ('it was like super loud', 'and like nobody came', 'I like need a break', 'that's, like, the plan'); hedging 'kind of', 'sort of', 'kinda', or 'sorta' before a verb or statement ('I sort of guessed'); 'you know' or 'I mean' inserted as a pause or opener ('we, you know, left', 'I mean, sure'); 'so' inserted mid-sentence or trailing ('it ended, so, yeah'); and 'so' within a stack of empty openers ('So, basically, um, ...', 'So, you know, ...'). Not fillers: 'like' as a verb ('I like tea', 'would like some'), comparison or example ('looks like rain', 'tools like hammers'), approximation before a quantity ('like five hours'), or quotative ('he was like, why'); 'so' meaning therefore, very, or a single plain opener; 'just' meaning only or recently, or softening a polite request; 'kind of' meaning type, or approximating a property ('kind of green'); 'you know' or 'I mean' used as real verbs ('you know her', 'I mean Friday') or 'I mean' introducing a needed correction. Judge only the marked occurrence.";
const RESTART_MODEL = "gpt-6-luna";
const RESTART_DEFINITION = "A restart is an abandoned or restarted clause followed by a replacement clause, even with different syntax, including a redundant first introduction replaced by a second one with the same message. Not intentional rhetoric or parallel structure, quoting, a single stuttered word, or a complete sentence followed by a new thought.";
const RESTART_ANYWHERE = "Somewhere in these words the coached speaker makes a restart. " + RESTART_DEFINITION;
const RESTART_WHICH = "If the coached speaker makes a restart, which numbered word begins the second attempt? If there are several, choose the latest.";
const SHARE_MIN_WORDS = 30;
const SHARE_MIN_SPEAKERS = 2;
const FILLERS = new Set(["um", "uh", "er", "erm"]);
// Keep the old candidate counts readable in saved sessions and existing fixtures.
const POSSIBLE_HABITS = new Set(["just", "like", "sorta", "kinda"]);
const HABIT_PHRASES = new Map([["sort", "of"], ["kind", "of"]]);
const POSSIBLE_FILLERS = new Set([...POSSIBLE_HABITS, "so"]);
const FILLER_PHRASES = new Map([...HABIT_PHRASES, ["you", "know"], ["i", "mean"]]);
// A single repeated word ("very very", "had had") is usually emphasis or grammar, not a restart.
const RESTART_MIN_WORDS = 2;
const RESTART_MAX_WORDS = 6;
const RESTART_MAX_FILLERS = 2;
const RESTART_MAX_SPAN_MS = 8 * MS_PER_SECOND;
const REFORMULATION_MAX_WORDS = 8;
const REFORMULATION_MIN_SHARED_WORDS = 3;
const REFORMULATION_SUBJECTS = new Set(["i", "you", "we", "he", "she", "they"]);
const REFORMULATION_WH_WORDS = new Set(["what", "how", "why", "where", "when"]);
const REFORMULATION_DANGLING_WORDS = new Set(["to", "the", "a", "an", "of", "for", "with", "about", "into"]);
const REFORMULATION_COPULAS = new Set(["is", "are", "was", "were"]);
const REFORMULATION_FUNCTION_WORDS = new Set([...REFORMULATION_SUBJECTS, ...REFORMULATION_WH_WORDS, ...REFORMULATION_DANGLING_WORDS, "been", "have", "has", "had", "will", "would", "could", "should", "can", "do", "does", "did", "be", "am"]);
// Trial limits: word count is a sentence-length proxy; timed gaps measure pauses separately.
const RUN_ON_DEFAULT_WORD_LIMIT = 40;
const PAUSE_DEFAULT_LIMIT_SECONDS = 20;
const PAUSE_DEFAULT_SECONDS = 1;
const PAUSE_BOUNDARY_MS = PAUSE_DEFAULT_SECONDS * MS_PER_SECOND;
// A lower stop threshold prevents uncertain frames from cutting speech into small blocks.
const VOICE_ACTIVITY_START_PROBABILITY = 0.5;
const VOICE_ACTIVITY_STOP_PROBABILITY = 0.35;
const VOICE_ACTIVITY_FRAME_MS = 32;
const VOICE_ACTIVITY_SAMPLES_PER_MS = 16;
const SENTENCE_ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "eg", "ie"]);
const UNKNOWN_LABELS = new Set(["Unattributed", "UNKNOWN", "PENDING"]);
const STATE = Object.freeze({ WAITING: "waiting", BELOW: "below_limit", ABOVE: "above_limit" });

export const knownSpeaker = (label) => Boolean(label && !UNKNOWN_LABELS.has(label));
export const normalizeWord = (value) => String(value || "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const isFiller = (word) => FILLERS.has(normalizeWord(word.text));
export const validPauseSeconds = (seconds) => Number.isFinite(seconds) && seconds > 0;

// Auto identity: the user says this phrase and whoever the API labels as saying it is "me".
// Two words rather than a longer introduction: speech right as the stream opened came back
// as "Uh, like start eloquence." and never matched. The pair is still unusual in conversation.
export const ENROLLMENT_WORDS = ["start", "eloquence"];
export const IDENTITY_STATE = Object.freeze({ WAITING: "waiting", IDENTIFIED: "identified", UNCERTAIN: "uncertain" });
export const IDENTIFICATION_BASIS = Object.freeze({ PHRASE: "phrase_words", SURROUNDING: "surrounding_words", MANUAL: "manual_selection", SOLO: "solo" });
export const PHRASE_STATUS = Object.freeze({ MISSING: "missing", FINAL_WORDS: "waiting_for_final_words", SPEAKER: "waiting_for_speaker", CONFLICT: "conflicting_speakers", CHANGED: "original_phrase_changed", MATCHED: "matched" });
const SURROUNDING_WORDS_PER_SIDE = 2;
const MAX_ENROLLMENT_GAP_MS = 1500;

// Find the setup phrase in the turns. With previousAnchors (the first match), only those original
// words are re-checked so a later label revision cannot enroll another person.
// Returns { label, basis, evidence, anchors, state, phrase_status }; label is null without a match.
export function identifyFromPhrase(turns, previousAnchors = null) {
  const words = turns.flatMap((turn) => (turn.words || []).map((word, index) => ({ turn_order: turn.turn_order, index, word })));
  const phraseMatches = (entries) => entries.length === ENROLLMENT_WORDS.length && entries.every((entry, index) => {
    const previous = entries[index - 1];
    const adjacent = !previous || entry.turn_order === previous.turn_order || entry.turn_order === previous.turn_order + 1;
    return adjacent && normalizeWord(entry.word.text) === ENROLLMENT_WORDS[index];
  });
  const anchorFor = (entry) => ({ turn_order: entry.turn_order, word_index: entry.index, start: entry.word.start, end: entry.word.end, text: entry.word.text });
  let phraseStatus = PHRASE_STATUS.MISSING;
  const identifyPhrase = (index) => {
    const entries = words.slice(index, index + ENROLLMENT_WORDS.length);
    if (!phraseMatches(entries)) return null;
    const labels = new Set(entries.map((entry) => entry.word.speaker).filter(knownSpeaker));
    phraseStatus = labels.size > 1 ? PHRASE_STATUS.CONFLICT : entries.some((entry) => entry.word.word_is_final !== true) ? PHRASE_STATUS.FINAL_WORDS : PHRASE_STATUS.SPEAKER;
    if (entries.some((entry) => entry.word.word_is_final !== true)) return null;
    // Labeled words must agree; the rest may stay pending.
    if (labels.size === 1) return { label: [...labels][0], basis: IDENTIFICATION_BASIS.PHRASE, evidence: null };
    // An unassigned phrase takes the label of adjacent final speech in its turn. Short phrases at a
    // turn's end often stay PENDING (e.g. an opening clause labeled A, "Start Eloquence." PENDING), so
    // neighbors on one side are enough.
    if (labels.size) return null;
    const sameTurn = (entry) => entry.turn_order === entries[0].turn_order;
    const before = words.slice(Math.max(0, index - SURROUNDING_WORDS_PER_SIDE), index).filter(sameTurn);
    const after = words.slice(index + entries.length, index + entries.length + SURROUNDING_WORDS_PER_SIDE).filter(sameTurn);
    const evidence = [...before, ...after];
    if (evidence.length < SURROUNDING_WORDS_PER_SIDE) return null;
    const nearbyLabel = evidence[0].word.speaker;
    if (!knownSpeaker(nearbyLabel) || evidence.some((entry) => entry.word.speaker !== nearbyLabel)) return null;
    const span = [...before, ...entries, ...after];
    const contiguous = span.every((entry, position) => {
      const word = entry.word;
      const previous = span[position - 1]?.word;
      return entry.turn_order === entries[0].turn_order && word.word_is_final === true && normalizeWord(word.text) && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start && (!previous || (word.start >= previous.end && word.start - previous.end <= MAX_ENROLLMENT_GAP_MS));
    });
    return contiguous ? { label: nearbyLabel, basis: IDENTIFICATION_BASIS.SURROUNDING, evidence: evidence.map(anchorFor) } : null;
  };
  const result = (match, anchors, state) => ({ label: match?.label || null, basis: match?.basis || null, evidence: match?.evidence || null, anchors,
    state: match ? IDENTITY_STATE.IDENTIFIED : state, phrase_status: match ? PHRASE_STATUS.MATCHED : phraseStatus });
  if (previousAnchors) {
    const positions = previousAnchors.map((anchor) => words.findIndex((entry) => entry.turn_order === anchor.turn_order && (Number.isFinite(anchor.start) && Number.isFinite(anchor.end) ? entry.word.start === anchor.start && entry.word.end === anchor.end : entry.index === anchor.word_index) && normalizeWord(entry.word.text) === normalizeWord(anchor.text)));
    const consecutive = positions.every((position, index) => position >= 0 && (index === 0 || position === positions[index - 1] + 1));
    phraseStatus = PHRASE_STATUS.CHANGED;
    return result(consecutive ? identifyPhrase(positions[0]) : null, previousAnchors, IDENTITY_STATE.UNCERTAIN);
  }
  let state = IDENTITY_STATE.WAITING;
  let inferred = null;
  // Prefer a direct phrase match; a nearby speech match remains provisional.
  for (let index = 0; index <= words.length - ENROLLMENT_WORDS.length; index++) {
    const phrase = words.slice(index, index + ENROLLMENT_WORDS.length);
    if (!phraseMatches(phrase)) continue;
    state = IDENTITY_STATE.UNCERTAIN;
    const match = identifyPhrase(index);
    if (!match) continue;
    if (match.basis === IDENTIFICATION_BASIS.SURROUNDING) { inferred ||= { phrase, match }; continue; }
    return result(match, phrase.map(anchorFor), state);
  }
  if (inferred) return result(inferred.match, inferred.phrase.map(anchorFor), state);
  // Transcript text can arrive before its word records.
  if (state === IDENTITY_STATE.WAITING && turns.some((turn) => normalizeWord(turn.transcript).includes(ENROLLMENT_WORDS.join("")))) {
    state = IDENTITY_STATE.UNCERTAIN;
    phraseStatus = PHRASE_STATUS.FINAL_WORDS;
  }
  return result(null, null, state);
}
const recentWords = (words, end, window) => words.filter((word) => word.end > Math.max(0, end - window) && word.end <= end);
const rate = (count, duration) => duration > 0 ? count * SECONDS_PER_MINUTE * MS_PER_SECOND / duration : null;
const value = (number, unit) => Number.isFinite(number) ? `${Math.round(number)}${unit}` : `—${unit}`;
const limitState = (warning) => warning ? STATE.ABOVE : STATE.BELOW;

// Unlabeled final words between two of your words, with no other speaker between, count as
// yours for pace. Dropping them also drops the short pauses around them, so your speech read as
// dense bursts: a solo phone session spiked to 180 WPM where batch timings read 138 (findings,
// 10 October 2026).
function claimSandwiched(sequence, me) {
  const claimed = [...sequence];
  let between = [];
  let afterMe = false;
  for (const [index, word] of sequence.entries()) {
    if (word.speaker === me) {
      for (const i of between) claimed[i] = { ...sequence[i], speaker: me };
      between = [];
      afterMe = true;
    } else if (afterMe && !knownSpeaker(word.speaker) && word.word_is_final === true && normalizeWord(word.text)) between.push(index);
    else { between = []; afterMe = false; }
  }
  return claimed;
}

// Rebuild from current turns so replacements and speaker corrections cannot add duplicate words.
export function wordSnapshot(turns, enrollment, previousWatermark = 0, elapsed = 0, audioEnd = 0) {
  const unique = new Map();
  const paceUnique = new Map();
  const allWords = turns.flatMap((turn) => turn.words || []);
  // Transcript text without word records is missing speech, so it ends an adjacent run.
  const rawSequence = turns.flatMap((turn) => {
    const words = turn.words || [];
    const missingText = turn.transcript && normalizeWord(turn.transcript) !== normalizeWord(words.map((word) => word.text).join(" "));
    return missingText ? [...words, { text: "", word_is_final: false }] : words;
  });
  const rawUnique = new Map();
  for (const [index, word] of rawSequence.entries()) {
    if (Number.isFinite(word.start) && Number.isFinite(word.end)) rawUnique.set(`${word.start}:${word.end}`, index);
  }
  // Keep unknown and partial words as barriers for adjacent-word detectors.
  const sequence = rawSequence.filter((word, index) => !Number.isFinite(word.start) || !Number.isFinite(word.end) || rawUnique.get(`${word.start}:${word.end}`) === index);
  const me = knownSpeaker(enrollment.me_speaker_label) ? enrollment.me_speaker_label : null;
  const paceSequence = me ? claimSandwiched(sequence, me) : sequence;
  const valid = (word) => knownSpeaker(word.speaker) && normalizeWord(word.text) && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start;
  // Validate after replacement so a corrected unknown word cannot retain its old count.
  for (const word of sequence) {
    if (valid(word) && word.word_is_final === true) unique.set(`${word.start}:${word.end}`, { ...word, normalized: normalizeWord(word.text) });
  }
  for (const word of paceSequence) {
    if (valid(word)) paceUnique.set(`${word.start}:${word.end}`, { ...word, normalized: normalizeWord(word.text) });
  }
  const words = [...unique.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  const paceWords = [...paceUnique.values()].sort((a, b) => a.start - b.start || a.end - b.end);
  const watermark = words.reduce((end, word) => Math.max(end, word.end), previousWatermark);
  return {
    pace_words: paceWords.filter((word) => word.speaker === me), pace_sequence: paceSequence,
    words, sequence, me_words: words.filter((word) => word.speaker === me), watermark_ms: watermark,
    elapsed_ms: elapsed, audio_end_ms: audioEnd, audio_lag_ms: Math.max(0, audioEnd - watermark),
    me_speaker_label: me, identity_state: enrollment.state, identification_basis: enrollment.identification_basis,
    provisional: enrollment.identification_basis === "surrounding_words",
    pending_tail: allWords.some((word) => Number.isFinite(word.end) && word.end > watermark && (word.word_is_final !== true || !knownSpeaker(word.speaker))),
  };
}

// Break at uncertain words or overlapping times; neither can prove a repeated phrase.
function assignedRuns(snapshot, includePartial = false) {
  const runs = [];
  let run = [];
  for (const word of snapshot.sequence) {
    const normalized = normalizeWord(word.text);
    const valid = snapshot.me_speaker_label && word.speaker === snapshot.me_speaker_label && (includePartial || word.word_is_final === true) && normalized && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start;
    if (!valid || (run.length && word.start < run.at(-1).end)) {
      if (run.length) runs.push(run);
      run = [];
    }
    if (valid) run.push({ ...word, normalized });
  }
  if (run.length) runs.push(run);
  return runs;
}

// Include short gaps within assigned speech; other speech, and uncertain speech not claimed as
// yours, breaks the span.
function speakingSpans(snapshot) {
  const spans = [];
  for (const run of assignedRuns({ ...snapshot, sequence: snapshot.pace_sequence }, true)) {
    let span = null;
    for (const word of run) {
      if (span && word.start - span.end <= PACE_SHORT_PAUSE_MS) span.end = word.end;
      else { span = { start: word.start, end: word.end }; spans.push(span); }
    }
  }
  return spans.sort((a, b) => a.start - b.start || a.end - b.end);
}

// Clip to the time window and count overlapping spans once.
function speakingDuration(spans, start, end) {
  let duration = 0;
  let coveredEnd = start;
  for (const span of spans) {
    const clippedStart = Math.max(start, span.start, coveredEnd);
    const clippedEnd = Math.min(end, span.end);
    if (clippedEnd > clippedStart) duration += clippedEnd - clippedStart;
    coveredEnd = Math.max(coveredEnd, clippedEnd);
  }
  return duration;
}

// Walk backward through speech blocks so an interruption cannot age out your words.
function paceWindow(spans, end) {
  const merged = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  let remaining = PACE_WINDOW_MS;
  let start = merged[0]?.start ?? end;
  for (const span of merged.toReversed()) {
    const duration = span.end - span.start;
    if (duration >= remaining) { start = span.end - remaining; break; }
    remaining -= duration;
  }
  return { start, duration: speakingDuration(merged, start, end) };
}

export function possibleHabitEvents(snapshot) {
  const events = [];
  for (const run of assignedRuns(snapshot)) {
    for (let index = 0; index < run.length; index++) {
      const word = run[index];
      if (POSSIBLE_HABITS.has(word.normalized)) events.push(word);
      else if (HABIT_PHRASES.has(word.normalized) && HABIT_PHRASES.get(word.normalized) === run[index + 1]?.normalized) {
        events.push({ start: word.start, end: run[index + 1].end });
        index++;
      }
    }
  }
  return events;
}

// These phrases need context; a match alone must never increase the filler count.
export function possibleFillerEvents(snapshot) {
  const events = [];
  for (const run of assignedRuns(snapshot)) {
    for (let index = 0; index < run.length; index++) {
      const first = run[index];
      const phrase = !sentenceEnds(first.text) && FILLER_PHRASES.has(first.normalized) && FILLER_PHRASES.get(first.normalized) === run[index + 1]?.normalized;
      if (!phrase && !POSSIBLE_FILLERS.has(first.normalized)) continue;
      const evidence = run.slice(index, index + (phrase ? 2 : 1)).map(({ text, start, end, speaker }) => ({ text, start, end, speaker }));
      const end = evidence.at(-1).end;
      const text = evidence.map((word) => word.text).join(" ");
      const normalized = evidence.map((word) => normalizeWord(word.text)).join(" ");
      events.push({ id: `contextual-filler:${first.start}:${end}:${first.speaker}:${normalized}`, start: first.start, end,
        event_time_ms: end, speaker: first.speaker, phrase: normalized, text, evidence });
      if (phrase) index++;
    }
  }
  return events;
}

// Mark one occurrence so another use of the same phrase cannot determine its answer.
// The deleted-candidate line spells out the test for a model that does not reason.
export function fillerRequestBody(words, first, length, target, complete) {
  const shown = words.map((word, index) => `[${index + 1}] ` + (word.speaker === target ? word.text : `(${word.speaker || "?"}) ${word.text}`)).join(" ");
  const kept = words.filter((_, index) => index < first || index >= first + length).map((word) => word.text).join(" ");
  const input = `Live conversation transcript. Coached speaker: ${target}.\n${shown}\nCandidate: [${first + 1}]–[${first + length}].\nThe candidate's sentence is ${complete ? "complete" : "still in progress"}.\nThe sentence without the candidate: "${kept}"`;
  return { model: FILLER_MODEL, input, questions: [{ type: "predicate", name: FILLER_PREDICATE, instructions: FILLER_DEFINITION }] };
}

// Compare clause openings across contractions, e.g. "what I" and "what I've".
function reformulationToken(word) {
  const contraction = /^(i|you|we|he|she|they)(?:ve|d|ll|re|m|s)$/.exec(word.normalized);
  return contraction && /['’]/u.test(word.text) ? contraction[1] : word.normalized;
}

// Count shared words in order; isolated shared words cannot establish a reformulation.
function sharedWordCount(first, second) {
  let previous = Array(second.length + 1).fill(0);
  for (const token of first) {
    const next = [0];
    for (let index = 0; index < second.length; index++) {
      next.push(token === second[index] ? previous[index] + 1 : Math.max(previous[index + 1], next[index]));
    }
    previous = next;
  }
  return previous.at(-1);
}

// Use unfinished clauses and punctuation as evidence; completed parallel clauses stay unmarked.
function reformulationCandidates(run) {
  const candidates = [];
  for (let start = 0; start < run.length; start++) {
    for (let boundary = start + RESTART_MIN_WORDS; boundary <= Math.min(run.length - RESTART_MIN_WORDS, start + REFORMULATION_MAX_WORDS); boundary++) {
      const first = run.slice(start, boundary);
      if (first.some(isFiller) || first.some((word) => /[.!?]/u.test(word.text))) continue;
      const punctuation = first.at(-1).text;
      const firstTokens = first.map(reformulationToken);
      const explicitCutoff = /[-–—]$/u.test(punctuation) && REFORMULATION_SUBJECTS.has(firstTokens[0]) && REFORMULATION_DANGLING_WORDS.has(firstTokens.at(-1));
      const whFragment = /[,–—-]$/u.test(punctuation) && REFORMULATION_WH_WORDS.has(firstTokens[0]) && REFORMULATION_SUBJECTS.has(firstTokens[1]) && !firstTokens.some((token) => REFORMULATION_COPULAS.has(token));
      if (!explicitCutoff && !whFragment) continue;
      for (let length = RESTART_MIN_WORDS; length <= REFORMULATION_MAX_WORDS; length++) {
        const second = run.slice(boundary, boundary + length);
        if (second.length !== length || second.some(isFiller) || second.slice(0, -1).some((word) => /[.!?,–—]/u.test(word.text)) || second.at(-1).end - first[0].start > RESTART_MAX_SPAN_MS) break;
        const secondTokens = second.map(reformulationToken);
        const cutoffMatch = explicitCutoff && length >= REFORMULATION_MIN_SHARED_WORDS && firstTokens[0] === secondTokens[0];
        const whMatch = whFragment && firstTokens[0] === secondTokens[0] && firstTokens[1] === secondTokens[1] && firstTokens.at(-1) === secondTokens.at(-1) && !REFORMULATION_FUNCTION_WORDS.has(firstTokens.at(-1)) && sharedWordCount(firstTokens, secondTokens) >= REFORMULATION_MIN_SHARED_WORDS;
        if (!cutoffMatch && !whMatch) continue;
        candidates.push({ start_index: start, end_index: boundary + length - 1, sequence: first.map((word) => word.normalized) });
        break;
      }
    }
  }
  return candidates;
}

// Match adjacent copies, then merge shared spans: "I think I think I think" is one event.
export function possibleRestartEvents(snapshot) {
  const events = [];
  for (const run of assignedRuns(snapshot)) {
    const candidates = [];
    for (let start = 0; start < run.length; start++) {
      let match = null;
      for (let length = RESTART_MAX_WORDS; length >= RESTART_MIN_WORDS && !match; length--) {
        const first = run.slice(start, start + length);
        if (first.length !== length || first.some(isFiller) || new Set(first.map((word) => word.normalized)).size < RESTART_MIN_WORDS) continue;
        let secondStart = start + length;
        let fillers = 0;
        while (isFiller(run[secondStart] || {}) && fillers < RESTART_MAX_FILLERS) { secondStart++; fillers++; }
        const second = run.slice(secondStart, secondStart + length);
        if (second.length !== length || second.some((word, index) => word.normalized !== first[index].normalized) || second.at(-1).end - first[0].start > RESTART_MAX_SPAN_MS) continue;
        match = { start_index: start, end_index: secondStart + length - 1, sequence: first.map((word) => word.normalized) };
      }
      if (match) candidates.push(match);
    }
    candidates.push(...reformulationCandidates(run));
    candidates.sort((a, b) => a.start_index - b.start_index || a.end_index - b.end_index);
    const merged = [];
    for (const candidate of candidates) {
      const previous = merged.at(-1);
      if (previous && candidate.start_index <= previous.end_index) {
        previous.end_index = Math.max(previous.end_index, candidate.end_index);
        previous.matches.push(candidate);
      } else merged.push({ ...candidate, matches: [candidate] });
    }
    for (const event of merged) {
      const evidence = run.slice(event.start_index, event.end_index + 1).map(({ text, start, end, speaker }) => ({ text, start, end, speaker }));
      events.push({ id: `${evidence[0].start}:${event.sequence.join(" ")}`, start_ms: evidence[0].start, end_ms: evidence.at(-1).end,
        event_time_ms: evidence.at(-1).end, repeated_sequences: event.matches.map((match) => match.sequence), evidence });
    }
  }
  return events;
}

// Use sentence punctuation as a proxy; it cannot establish that a thought is complete.
function sentenceEnds(text) {
  const token = String(text).replace(/["'”’)}\]]+$/u, "");
  if (/[!?]$/u.test(token)) return true;
  if (!token.endsWith(".")) return false;
  return !SENTENCE_ABBREVIATIONS.has(normalizeWord(token)) && !/^(?:[\p{L}]\.)+$/u.test(token);
}

// Count across pauses and clause punctuation; revisions replace provisional evidence.
export function possibleRunOnSegments(snapshot, threshold) {
  const segments = [];
  let current = null;
  let previous = null;
  const finish = () => { current = null; };
  for (const word of snapshot.sequence) {
    const valid = snapshot.me_speaker_label && word.speaker === snapshot.me_speaker_label && normalizeWord(word.text) && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start;
    const overlap = previous && Number.isFinite(word.start) && word.start < previous.end;
    if (!valid || overlap) { finish(); previous = word; continue; }
    if (!current) {
      current = { id: `runons:${word.start}`, start_ms: word.start, end_ms: word.end, evidence: [] };
      segments.push(current);
    }
    current.evidence.push({ text: word.text, start: word.start, end: word.end, speaker: word.speaker, word_is_final: word.word_is_final === true });
    current.end_ms = word.end;
    current.word_count = current.evidence.length;
    current.provisional_words = current.evidence.some((item) => !item.word_is_final);
    if (current.word_count === threshold + 1) current.event_time_ms = word.end;
    previous = word;
    if (sentenceEnds(word.text)) finish();
  }
  return { segments, current, events: segments.filter((segment) => segment.word_count > threshold) };
}

// Timed gaps end a speech block; transcript punctuation cannot establish a real pause.
export function speechWithoutPauseSegments(snapshot, thresholdSeconds) {
  if (snapshot.voice_activity?.enabled) {
    const segments = snapshot.voice_activity_segments || [];
    const current = segments.find((segment) => segment.start_ms === snapshot.voice_activity.current_start_ms) || null;
    const events = segments.filter((segment) => segment.duration_ms > thresholdSeconds * MS_PER_SECOND)
      .map((segment) => ({ ...segment, evidence: [], provisional_words: false, event_time_ms: segment.end_ms }));
    return { segments, current, events };
  }
  const segments = [];
  let current = null;
  let previous = null;
  const thresholdMs = thresholdSeconds * MS_PER_SECOND;
  const pauseBoundaryMs = snapshot.pause_boundary_ms ?? PAUSE_BOUNDARY_MS;
  for (const word of snapshot.sequence) {
    const valid = snapshot.me_speaker_label && word.speaker === snapshot.me_speaker_label && normalizeWord(word.text) && Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= 0 && word.end >= word.start;
    const overlap = previous && Number.isFinite(word.start) && word.start < previous.end;
    if (!valid || overlap) { current = null; previous = word; continue; }
    if (current && word.start - current.end_ms >= pauseBoundaryMs) current = null;
    if (!current) {
      current = { id: `pauses:${word.start}`, start_ms: word.start, end_ms: word.end, duration_ms: 0, provisional_words: false, evidence: [] };
      segments.push(current);
    }
    current.evidence.push({ text: word.text, start: word.start, end: word.end, speaker: word.speaker, word_is_final: word.word_is_final === true });
    current.end_ms = word.end;
    current.duration_ms = current.end_ms - current.start_ms;
    current.provisional_words ||= word.word_is_final !== true;
    if (current.duration_ms > thresholdMs && current.event_time_ms == null) current.event_time_ms = word.end;
    previous = word;
  }
  return { segments, current, events: segments.filter((segment) => segment.duration_ms > thresholdMs) };
}

// The Decisions API request body for one check. windowWords are final
// words with speaker and text; firstNew is the 1-based number of the first new word in the window.
export function restartRequestBody(windowWords, firstNew, target, context) {
  const shown = windowWords.map((word, index) => `[${index + 1}] ` + (word.speaker === target ? word.text : `(${word.speaker || "?"}) ${word.text}`)).join(" ");
  const input = `Live conversation transcript. Coached speaker: ${target}.\nContext: ${context || "none"}\nNumbered words; a speaker label is shown when it is not ${target}:\n${shown}\nNew words in this update: [${firstNew}]–[${windowWords.length}]`;
  const choices = [{ value: "none", description: "no restart" }, ...windowWords.flatMap((word, index) => word.speaker === target ? [{ value: String(index + 1), description: word.text }] : [])];
  return { model: RESTART_MODEL, input, questions: [
    { type: "predicate", name: "restart", instructions: RESTART_ANYWHERE },
    { type: "choice", name: "second_attempt", instructions: RESTART_WHICH, choices }] };
}

export const moduleReadingLabels = (module) => module.readingLabels || [module.currentLabel, module.overallLabel];

// Legacy pause readings use timed words; new sessions use acoustic frames.
export const COACHING_MODULES = [
  {
    id: "pace", title: "Pace", limitLabel: "Limit (WPM)", defaultLimit: PACE_DEFAULT_LIMIT_WPM,
    windowMs: PACE_WINDOW_MS, currentLabel: `Current · ${PACE_WINDOW_MS / MS_PER_SECOND} s speaking`, overallLabel: "Overall",
    tooltip: `Your words per minute over your last ${PACE_WINDOW_MS / MS_PER_SECOND} s of estimated speaking time. Includes gaps up to ${PACE_SHORT_PAUSE_MS / MS_PER_SECOND} s between your adjacent timed words. Other and uncertain speech breaks each span. Interruptions hold your pace.`,
    evaluate(snapshot, threshold) {
      const end = snapshot.pace_words.reduce((latest, word) => Math.max(latest, word.end), 0);
      const spans = speakingSpans(snapshot);
      const window = paceWindow(spans, end);
      const speakingMs = window.duration;
      const overallSpeakingMs = speakingDuration(spans, 0, end);
      const count = overallSpeakingMs < PACE_WINDOW_MS ? snapshot.pace_words.length : snapshot.pace_words.filter((word) => word.end > window.start && word.end <= end).length;
      const wpm = rate(count, speakingMs);
      const provisional = snapshot.pace_words.some((word) => word.word_is_final !== true);
      // Use available speaking time so coaching starts with the first timed words.
      return { provisional_words: provisional, state: !snapshot.me_speaker_label || !overallSpeakingMs ? STATE.WAITING : limitState(wpm > threshold),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : !overallSpeakingMs ? "Waiting for your timed speech." : wpm > threshold ? "Too fast. Slow down." : "Below limit.",
        word_count: snapshot.me_speaker_label && (end > 0 || snapshot.watermark_ms > 0) ? count : null, wpm: snapshot.me_speaker_label ? wpm : null,
        overall_word_count: snapshot.me_speaker_label && (end > 0 || snapshot.watermark_ms > 0) ? snapshot.pace_words.length : null,
        overall_wpm: snapshot.me_speaker_label ? rate(snapshot.pace_words.length, overallSpeakingMs) : null,
        speaking_duration_ms: speakingMs, overall_speaking_duration_ms: overallSpeakingMs, short_pause_ms: PACE_SHORT_PAUSE_MS,
        window_start_ms: window.start, window_end_ms: end,
        window_duration_ms: speakingMs, overall_duration_ms: end, threshold_wpm: threshold };
    },
    format(reading) { return [value(reading?.wpm, " WPM"), value(reading?.overall_wpm, " WPM")]; },
  },
  {
    id: "fillers", title: "Fillers", limitLabel: "Filler limit (uses)", defaultLimit: 3,
    windowMs: RECENT_WINDOW_MS, currentLabel: "Current · 30 s", overallLabel: "Overall",
    readingLabels: ["Fillers · 30 s", "Fillers · overall", "Context checks pending"],
    tooltip: "Counts um, uh, er, erm, plus uses of just, like, sorta, kinda, sort of, kind of, you know, I mean, and so confirmed as unnecessary after a complete sentence.",
    evaluate(snapshot, threshold) {
      const contextual = snapshot.contextual_fillers || [];
      const fillers = [...snapshot.me_words.filter(isFiller), ...contextual];
      const habits = possibleHabitEvents(snapshot);
      const checks = snapshot.contextual_filler_status || { enabled: false, available: false, pending_count: 0, error: null };
      const count = recentWords(fillers, snapshot.watermark_ms, RECENT_WINDOW_MS).length;
      const contextStatus = !checks.available ? "Context checks unavailable; counts are partial." : checks.pending_count ? "Context checks pending." : "";
      const status = count >= threshold ? `Filler limit reached.${contextStatus ? ` ${contextStatus}` : ""}` : contextStatus || "Below limit.";
      return { state: !snapshot.me_speaker_label ? STATE.WAITING : limitState(count >= threshold),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : status,
        count: snapshot.me_speaker_label ? count : null, overall_count: snapshot.me_speaker_label ? fillers.length : null,
        pending_count: checks.pending_count, contextual_available: checks.available, contextual_enabled: checks.enabled, contextual_error: checks.error,
        contextual_count: snapshot.me_speaker_label ? recentWords(contextual, snapshot.watermark_ms, RECENT_WINDOW_MS).length : null,
        overall_contextual_count: snapshot.me_speaker_label ? contextual.length : null,
        possible_habit_count: snapshot.me_speaker_label ? recentWords(habits, snapshot.watermark_ms, RECENT_WINDOW_MS).length : null,
        overall_possible_habit_count: snapshot.me_speaker_label ? habits.length : null };
    },
    format(reading) { return [value(reading?.count, " uses"), value(reading?.overall_count, " uses"), value(reading?.pending_count, " checks")]; },
  },
  {
    id: "stretch", title: "Speaking stretch", limitLabel: "Limit (seconds)", defaultLimit: 45,
    currentLabel: "Current", overallLabel: "Longest",
    tooltip: "Time from your first to last word until another known speaker takes a turn. Includes gaps; does not measure continuous voice.",
    evaluate(snapshot, threshold) {
      let start = null;
      let current = 0;
      let longest = 0;
      // Unknown words are absent: they cannot invent a speaker change.
      for (const word of snapshot.words) {
        if (word.speaker !== snapshot.me_speaker_label) { start = null; current = 0; continue; }
        start ??= word.start;
        current = Math.max(current, word.end - start);
        longest = Math.max(longest, current);
      }
      const warning = current / MS_PER_SECOND > threshold;
      return { state: !snapshot.me_speaker_label ? STATE.WAITING : limitState(warning),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : warning ? "Give others a turn." : "Below limit.",
        current_ms: snapshot.me_speaker_label ? current : null, longest_ms: snapshot.me_speaker_label ? longest : null };
    },
    format(reading) { return [value(Number.isFinite(reading?.current_ms) ? reading.current_ms / MS_PER_SECOND : null, " s"), value(Number.isFinite(reading?.longest_ms) ? reading.longest_ms / MS_PER_SECOND : null, " s")]; },
  },
  {
    id: "share", title: "Word share", limitLabel: "Limit (%)", defaultLimit: 65, maxLimit: PERCENT,
    windowMs: SHARE_WINDOW_MS, currentLabel: "Current · 60 s", overallLabel: "Overall",
    tooltip: "Your share of known final words, not speaking time. Warning needs 30 s, 30 words, and two known speakers.",
    evaluate(snapshot, threshold) {
      const recent = recentWords(snapshot.words, snapshot.watermark_ms, SHARE_WINDOW_MS);
      const meCount = recent.filter((word) => word.speaker === snapshot.me_speaker_label).length;
      const speakers = new Set(recent.map((word) => word.speaker)).size;
      const ready = snapshot.me_speaker_label && snapshot.watermark_ms >= PACE_WINDOW_MS && recent.length >= SHARE_MIN_WORDS && speakers >= SHARE_MIN_SPEAKERS;
      const share = recent.length ? meCount / recent.length * PERCENT : null;
      const warning = ready && share > threshold;
      return { state: !ready ? STATE.WAITING : limitState(warning),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : !ready ? "Waiting for enough dialogue." : warning ? "Give others a turn." : "Below limit.",
        word_count: recent.length, me_word_count: meCount, speaker_count: speakers, ready: Boolean(ready),
        percent: snapshot.me_speaker_label ? share : null,
        overall_percent: snapshot.me_speaker_label && snapshot.words.length ? snapshot.me_words.length / snapshot.words.length * PERCENT : null };
    },
    format(reading) { return [value(reading?.percent, "%"), value(reading?.overall_percent, "%")]; },
  },
  {
    id: "restarts", title: "Possible restarts", limitLabel: "Limit (events)", defaultLimit: 3,
    windowMs: RECENT_WINDOW_MS, currentLabel: "Current · 30 s", overallLabel: "Overall",
    tooltip: "Repeated phrases and short clause reformulations within 8 s. Reformulations need an unfinished clause with comma or dash evidence. These can be intentional; other false starts can be missed.",
    evaluate(snapshot, threshold) {
      const events = possibleRestartEvents(snapshot);
      const recent = events.filter((event) => event.event_time_ms > Math.max(0, snapshot.watermark_ms - RECENT_WINDOW_MS) && event.event_time_ms <= snapshot.watermark_ms);
      const count = recent.length;
      return { state: !snapshot.me_speaker_label ? STATE.WAITING : limitState(count >= threshold),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : count >= threshold ? "Possible restarts. Pause before continuing." : "Below limit.",
        count: snapshot.me_speaker_label ? count : null, overall_count: snapshot.me_speaker_label ? events.length : null,
        event_ids: recent.map((event) => event.id), session_events: events };
    },
    format(reading) { return [value(reading?.count, " events"), value(reading?.overall_count, " events")]; },
  },
  {
    id: "runons", title: "Long sentences", limitLabel: "Limit (words)", defaultLimit: RUN_ON_DEFAULT_WORD_LIMIT,
    currentLabel: "Current sentence", overallLabel: "Overall",
    readingLabels: ["Current sentence", "Overall", "Longest sentence"],
    tooltip: `Words between sentence punctuation or speaker changes. Pauses, commas, and semicolons do not reset the count. Punctuation is a sentence-length proxy, not proof of a complete thought. Partial words give estimates. The ${RUN_ON_DEFAULT_WORD_LIMIT}-word default is a trial setting.`,
    evaluate(snapshot, threshold) {
      const { segments, current, events } = possibleRunOnSegments(snapshot, threshold);
      const count = current?.word_count || 0;
      const warning = count > threshold;
      return { state: !snapshot.me_speaker_label ? STATE.WAITING : limitState(warning),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : warning ? "Long sentence. Finish the sentence." : "Below limit.",
        current_word_count: snapshot.me_speaker_label ? count : null,
        overall_count: snapshot.me_speaker_label ? events.length : null,
        longest_word_count: snapshot.me_speaker_label ? Math.max(0, ...segments.map((segment) => segment.word_count)) : null,
        provisional_words: Boolean(current?.provisional_words || events.some((event) => event.provisional_words)),
        event_ids: events.map((event) => event.id), session_events: events };
    },
    format(reading) { return [value(reading?.current_word_count, " words"), value(reading?.overall_count, " events"), value(reading?.longest_word_count, " words")]; },
  },
  {
    id: "pauses", title: "Speech without pauses", limitLabel: "Limit (seconds)", defaultLimit: PAUSE_DEFAULT_LIMIT_SECONDS, defaultPauseSeconds: PAUSE_DEFAULT_SECONDS,
    currentLabel: "Current", overallLabel: "Overall",
    readingLabels: ["Current", "Overall", "Longest"],
    tooltip: `Speech time between pauses of the selected length. Acoustic readings stop during silence and reset after the pause. Old sessions use timed words. The ${PAUSE_DEFAULT_LIMIT_SECONDS} s limit is a trial setting.`,
    evaluate(snapshot, threshold) {
      const { segments, current, events } = speechWithoutPauseSegments(snapshot, threshold);
      if (snapshot.voice_activity?.enabled) {
        const activity = snapshot.voice_activity;
        const available = activity.available;
        const warning = available && activity.is_speech && activity.current_ms > threshold * MS_PER_SECOND;
        return { state: !available ? STATE.WAITING : limitState(warning),
          status: !available ? activity.error || "Voice activity is unavailable." : warning ? "Pause before you continue." : activity.is_speech ? "Below limit." : "Silence.",
          current_ms: available ? activity.current_ms : null, longest_ms: activity.longest_ms,
          overall_count: events.length, provisional_words: false, pause_boundary_ms: activity.pause_boundary_ms ?? snapshot.pause_boundary_ms ?? PAUSE_BOUNDARY_MS,
          source: "voice_activity", voice_activity_status: activity.status, voice_activity_error: activity.error,
          voice_activity_processed_ms: activity.processed_ms, is_speech: activity.is_speech,
          window_end_ms: activity.processed_ms, window_start_ms: activity.current_start_ms ?? activity.processed_ms,
          event_ids: events.map((event) => event.id), session_events: events };
      }
      const duration = current?.duration_ms || 0;
      const warning = duration / MS_PER_SECOND > threshold;
      return { state: !snapshot.me_speaker_label ? STATE.WAITING : limitState(warning),
        status: !snapshot.me_speaker_label ? "Waiting for your speaker label." : warning ? "Pause before you continue." : "Below limit.",
        current_ms: snapshot.me_speaker_label ? duration : null,
        overall_count: snapshot.me_speaker_label ? events.length : null,
        longest_ms: snapshot.me_speaker_label ? Math.max(0, ...segments.map((segment) => segment.duration_ms)) : null,
        provisional_words: Boolean(current?.provisional_words || events.some((event) => event.provisional_words)), pause_boundary_ms: snapshot.pause_boundary_ms ?? PAUSE_BOUNDARY_MS,
        event_ids: events.map((event) => event.id), session_events: events };
    },
    format(reading) { return [value(Number.isFinite(reading?.current_ms) ? reading.current_ms / MS_PER_SECOND : null, " s"), value(reading?.overall_count, " events"), value(Number.isFinite(reading?.longest_ms) ? reading.longest_ms / MS_PER_SECOND : null, " s")]; },
  },
];

export function validLimit(module, threshold) {
  return Number.isInteger(threshold) && threshold > 0 && (module.maxLimit == null || threshold <= module.maxLimit);
}

// Store the displayed reading with shared time and identity evidence for later review.
export function evaluateModule(module, snapshot, config) {
  const pauseValid = module.id !== "pauses" || !("pauseSeconds" in config) || validPauseSeconds(config.pauseSeconds);
  const valid = validLimit(module, config.threshold) && pauseValid;
  const reading = module.evaluate(snapshot, config.threshold);
  return { ...reading, elapsed_ms: snapshot.elapsed_ms, audio_end_ms: snapshot.audio_end_ms,
    window_end_ms: reading.window_end_ms ?? snapshot.watermark_ms, window_start_ms: reading.window_start_ms ?? Math.max(0, snapshot.watermark_ms - (module.windowMs || snapshot.watermark_ms)),
    audio_lag_ms: snapshot.audio_lag_ms, pending_tail: snapshot.pending_tail,
    waiting_for_api: snapshot.audio_lag_ms > WORD_WAIT_MS && snapshot.pending_tail,
    waiting_for_next_word: snapshot.audio_lag_ms > WORD_WAIT_MS,
    me_speaker_label: snapshot.me_speaker_label, identity_state: snapshot.identity_state, identification_basis: snapshot.identification_basis,
    enabled: config.enabled, threshold: config.threshold, threshold_valid: valid,
    ...(reading.source === "voice_activity" ? { audio_lag_ms: Math.max(0, snapshot.audio_end_ms - reading.voice_activity_processed_ms),
      pending_tail: false, waiting_for_api: false, waiting_for_next_word: false } : {}),
    state: !config.enabled ? "disabled" : !valid ? "invalid_limit" : reading.state,
    status: !config.enabled ? "Disabled." : !pauseValid ? "Set a positive pause length in seconds." : !valid ? module.maxLimit == null ? "Set a positive whole-number limit." : `Set a whole-number limit from 1 to ${module.maxLimit}.` : reading.status,
    warning: config.enabled && valid && reading.state === STATE.ABOVE };
}

// Seconds of speech at this percent over the limit until a buzz, or null inside the tolerance zone.
export function paceBuzzSeconds(overPercent, curve = PACE_BUZZ_CURVE) {
  if (overPercent < curve[0][0]) return null;
  for (let i = 1; i < curve.length; i++) {
    const [fromPercent, fromSeconds] = curve[i - 1];
    const [toPercent, toSeconds] = curve[i];
    if (overPercent < toPercent) return fromSeconds + (toSeconds - fromSeconds) * (overPercent - fromPercent) / (toPercent - fromPercent);
  }
  return curve[curve.length - 1][1];
}

// Buzz decision for pace. Pure: state is null at session start, then the returned state
// {budget, cooldown_end_ms, last_speaking_ms} (JSON-safe). The clock is speaking time, so silence
// neither fills nor drains the budget. The minimum only delays judging: the first judged update
// counts all speech so far at its rate, so the curve's seconds run from the start of speech.
export function paceAlert(state, reading, limit, options = {}) {
  const curve = options.curve ?? PACE_BUZZ_CURVE;
  const recoverySeconds = options.recoverySeconds ?? PACE_BUZZ_RECOVERY_SECONDS;
  const cooldownMs = (options.cooldownSeconds ?? PACE_BUZZ_COOLDOWN_SECONDS) * MS_PER_SECOND;
  const previous = state ?? { budget: 0, cooldown_end_ms: 0, last_speaking_ms: 0 };
  const now = reading?.overall_speaking_duration_ms;
  if (!Number.isFinite(reading?.wpm) || !Number.isFinite(now)) return { state: previous, buzz: false };
  if (now < PACE_ALERT_MIN_SPEAKING_MS) return { state: previous, buzz: false };
  const next = { ...previous, last_speaking_ms: Math.max(now, previous.last_speaking_ms) };
  const dtSeconds = Math.max(0, now - previous.last_speaking_ms) / MS_PER_SECOND;
  const overPercent = (reading.wpm - limit) / limit * PERCENT;
  const secondsToBuzz = overPercent > 0 ? paceBuzzSeconds(overPercent, curve) : null;
  let delta = 0;
  if (overPercent <= 0) delta = -dtSeconds / recoverySeconds;
  else if (secondsToBuzz != null) delta = dtSeconds / secondsToBuzz;
  next.budget = Math.min(1, Math.max(0, previous.budget + delta));
  if (next.budget < 1 || now < previous.cooldown_end_ms) return { state: next, buzz: false };
  return { state: { ...next, budget: 0, cooldown_end_ms: now + cooldownMs }, buzz: true };
}

// Shown wherever the user is told what to say to be identified.
export const ENROLLMENT_PHRASE = "Start Eloquence";
export const SOLO_LABEL = "SELF";
export const speakerLabels = (turns) => [...new Set(turns.flatMap((turn) => [turn.speaker_label, ...(turn.words || []).map((word) => word.speaker)]).filter(knownSpeaker))].sort();
// JSON round trips, not structuredClone: the phone's JavaScriptCore has none.
const copy = (value) => JSON.parse(JSON.stringify(value));
const byOrder = (turns) => [...turns.values()].sort((a, b) => a.turn_order - b.turn_order);

// The one implementation of "AssemblyAI event -> turns -> identity -> pace and buzz", shared by
// Eloquence Web, the CLI tools, the replay tools and (through JavaScriptCore) the phone.
// Deterministic by construction: no clock, no randomness. Everything that can change coaching
// arrives through ingest(), including client events, so a saved event list replays exactly:
//   { type: "ClientStop" }                      the user stopped; freeze live coaching
//   { type: "ClientIdentity", identity }        { mode: "phrase" } or { mode: "fixed", label }
//   { type: "ClientPaceLimit", paceLimit }      the pace limit changed mid-session
//   { type: "ClientPauseLength", pauseSeconds } the minimum silence changed mid-session
//   { type: "ClientRestartAnswer", seq, probability, choice }   the host's answer to a restart check
//   { type: "ClientFillerAnswer", seq, probability, error? }    the host's answer to a filler check
//   { type: "ClientVoiceActivityStatus", status, error? }      detector readiness or failure
//   { type: "ClientVoiceActivity", frames }                   contiguous 16 kHz acoustic probabilities
// The Coach never calls the network. It returns restart_checks and filler_checks ({ seq, body }) for the host to send
// to the Decisions API; the answer comes back through ingest, so a saved session replays the same
// restart decisions without calling the API again.
// config: { identity: { mode: "phrase" | "fixed" | "solo", label }, paceLimit, buzz: { curve,
// recoverySeconds, cooldownSeconds }, contextualFillers, voiceActivity, pauseSeconds }. Optional detectors default off for old sessions.
// Solo labels every word as the user's and ignores revisions.
export class Coach {
  constructor(config = {}) {
    // Kept unmodified so hosts can save it and rebuild an identical Coach for replay.
    this.config = copy({ identity: { mode: "phrase" }, paceLimit: PACE_DEFAULT_LIMIT_WPM, contextualFillers: false, voiceActivity: false, pauseSeconds: PAUSE_DEFAULT_SECONDS, ...config });
    this.buzzOptions = { ...PACE_BUZZ_DEFAULTS, ...this.config.buzz };
    this.paceLimit = this.config.paceLimit;
    this.pauseSeconds = validPauseSeconds(this.config.pauseSeconds) ? this.config.pauseSeconds : PAUSE_DEFAULT_SECONDS;
    this.solo = this.config.identity.mode === "solo";
    this.turns = new Map();
    this.final = null;
    this.frozen = false;
    this.watermark = 0;
    this.alertState = null;
    this.lastSnapshot = null;
    this.last = null;
    this.voiceActivity = { status: "loading", error: null, processed_ms: 0, is_speech: false, last_speech_end_ms: null, longest_ms: 0, stopped: false };
    this.voiceActivitySegments = [];
    this.voiceActivityCurrent = null;
    this.voiceActivityIntervals = [];
    this.voiceActivityInterval = null;
    // Start times (phrase mode) and time spans (solo) of filler words already logged; see evaluate.
    this.loggedFillers = new Set();
    this.loggedFillerSpans = [];
    this.fillerSeq = 0;
    this.fillerCandidates = new Map();
    this.pendingFillers = new Map();
    this.fillerAnswers = new Map();
    this.loggedContextualFillers = new Set();
    // Restart checks: start time of the last word already sent, checks awaiting an answer by seq,
    // the coached-word count before another restart may be reported, reported restart times, and
    // reported restarts not yet returned in events.
    this.restartCursor = -1;
    this.restartSeq = 0;
    this.pendingRestarts = new Map();
    this.restartMutedUntil = 0;
    this.restartTimes = [];
    this.restartEvents = [];
    // Field names are the saved session's enrollment record.
    this.enrollment = { phrase: ENROLLMENT_PHRASE, selection_mode: "auto", manual_speaker_label: null, state: IDENTITY_STATE.WAITING,
      phrase_status: PHRASE_STATUS.MISSING, anchors: null, me_speaker_label: null, identification_basis: null, evidence_anchors: null };
    this.setIdentity(this.config.identity);
  }

  setIdentity({ mode, label }) {
    const enrollment = this.enrollment;
    if (mode === "solo") {
      Object.assign(enrollment, { phrase: null, selection_mode: "self", manual_speaker_label: null, state: IDENTITY_STATE.IDENTIFIED,
        me_speaker_label: label || SOLO_LABEL, identification_basis: IDENTIFICATION_BASIS.SOLO });
    } else if (mode === "fixed") Object.assign(enrollment, { selection_mode: "manual", manual_speaker_label: label || null });
    else Object.assign(enrollment, { selection_mode: "auto", manual_speaker_label: null });
  }

  liveTurns() { return byOrder(this.turns); }
  // Null until ClientStop; then the transcript with the API's late turns and revisions applied.
  finalTurns() { return this.final ? byOrder(this.final) : null; }

  updateIdentity() {
    const enrollment = this.enrollment;
    if (enrollment.selection_mode === "self") return;
    const turns = this.liveTurns();
    if (enrollment.selection_mode === "manual") {
      // A missing label cannot identify another speaker.
      const available = speakerLabels(turns).includes(enrollment.manual_speaker_label);
      Object.assign(enrollment, { me_speaker_label: available ? enrollment.manual_speaker_label : null, identification_basis: IDENTIFICATION_BASIS.MANUAL,
        evidence_anchors: null, state: available ? IDENTITY_STATE.IDENTIFIED : IDENTITY_STATE.UNCERTAIN });
      return;
    }
    const match = identifyFromPhrase(turns, enrollment.anchors);
    Object.assign(enrollment, { me_speaker_label: match.label, identification_basis: match.basis, evidence_anchors: match.evidence,
      anchors: match.anchors, state: match.state, phrase_status: match.phrase_status });
  }

  // The words and identity every module reads. timing ({ elapsed_ms, audio_end_ms }) only feeds
  // the display lag fields; it never changes a pace decision. Frozen after ClientStop. (audio_end_ms
  // does decide whether a solo filler is late; see evaluate.)
  snapshot(timing = {}) {
    if (this.frozen && this.lastSnapshot) return this.lastSnapshot;
    const snapshot = wordSnapshot(this.liveTurns(), this.enrollment, this.watermark, timing.elapsed_ms ?? 0, timing.audio_end_ms ?? 0);
    this.watermark = snapshot.watermark_ms;
    this.syncFillers(snapshot);
    this.attachFillers(snapshot);
    snapshot.pause_boundary_ms = this.pauseSeconds * MS_PER_SECOND;
    this.attachVoiceActivity(snapshot);
    return this.lastSnapshot = snapshot;
  }

  // Keep spans, not frames, so long sessions do not rebuild acoustic history.
  finishVoiceActivity(reason) {
    if (!this.voiceActivityCurrent) return;
    this.voiceActivitySegments = [...this.voiceActivitySegments, { ...this.voiceActivityCurrent, closed: true, end_reason: reason }];
    this.voiceActivityCurrent = null;
  }

  failVoiceActivity(error) {
    this.finishVoiceActivity("unavailable");
    this.finishVoiceActivityInterval();
    Object.assign(this.voiceActivity, { status: "failed", error: String(error || "Voice activity failed."), is_speech: false });
  }

  // Preserve real speech edges for the timeline; short silence can stay inside a pause span.
  finishVoiceActivityInterval() {
    if (!this.voiceActivityInterval) return;
    this.voiceActivityIntervals = [...this.voiceActivityIntervals, this.voiceActivityInterval];
    this.voiceActivityInterval = null;
  }

  ingestVoiceActivity(event) {
    if (event.type === "ClientVoiceActivityStatus") {
      if (event.status === "ready") Object.assign(this.voiceActivity, { status: "ready", error: null });
      else this.failVoiceActivity(event.error || "Voice activity failed.");
      return;
    }
    if (!this.solo) return;
    if (this.voiceActivity.status !== "ready") { this.failVoiceActivity("Voice activity frames arrived before the detector was ready."); return; }
    let expected = this.voiceActivity.processed_ms;
    // Reject the whole batch; a lost or reordered frame cannot become a pause.
    if (!Array.isArray(event.frames)) { this.failVoiceActivity("Voice activity frames must be an array."); return; }
    for (const frame of event.frames) {
      const valid = frame && Number.isFinite(frame.start_ms) && Number.isFinite(frame.end_ms)
        && frame.start_ms === expected && frame.end_ms > frame.start_ms && frame.end_ms - frame.start_ms <= VOICE_ACTIVITY_FRAME_MS
        && Number.isInteger(frame.start_ms * VOICE_ACTIVITY_SAMPLES_PER_MS) && Number.isInteger(frame.end_ms * VOICE_ACTIVITY_SAMPLES_PER_MS)
        && Number.isFinite(frame.probability) && frame.probability >= 0 && frame.probability <= 1;
      if (!valid) { this.failVoiceActivity("Voice activity frames must be valid, ordered, and contiguous."); return; }
      expected = frame.end_ms;
    }
    for (const frame of event.frames) {
      const activity = this.voiceActivity;
      const speech = frame.probability >= (activity.is_speech ? VOICE_ACTIVITY_STOP_PROBABILITY : VOICE_ACTIVITY_START_PROBABILITY);
      if (speech) {
        this.voiceActivityInterval ||= { start_ms: frame.start_ms, end_ms: frame.end_ms, duration_ms: 0 };
        this.voiceActivityInterval.end_ms = frame.end_ms;
        this.voiceActivityInterval.duration_ms = frame.end_ms - this.voiceActivityInterval.start_ms;
        if (this.voiceActivityCurrent && frame.start_ms - activity.last_speech_end_ms >= this.pauseSeconds * MS_PER_SECOND) this.finishVoiceActivity("pause");
        this.voiceActivityCurrent ||= { id: `pauses:voice:${frame.start_ms}`, start_ms: frame.start_ms, end_ms: frame.end_ms, duration_ms: 0, source: "voice_activity", closed: false };
        const current = this.voiceActivityCurrent;
        current.end_ms = frame.end_ms;
        current.duration_ms = current.end_ms - current.start_ms;
        activity.last_speech_end_ms = frame.end_ms;
        activity.longest_ms = Math.max(activity.longest_ms, current.duration_ms);
      } else {
        this.finishVoiceActivityInterval();
        if (this.voiceActivityCurrent && frame.end_ms - activity.last_speech_end_ms >= this.pauseSeconds * MS_PER_SECOND) this.finishVoiceActivity("pause");
      }
      activity.is_speech = speech;
      activity.processed_ms = frame.end_ms;
    }
  }

  attachVoiceActivity(snapshot) {
    if (!this.config.voiceActivity) return;
    const activity = this.voiceActivity;
    const supported = this.solo;
    const current = this.voiceActivityCurrent;
    snapshot.voice_activity = { enabled: true, ...activity, available: supported && activity.status === "ready" && activity.processed_ms > 0,
      pause_boundary_ms: this.pauseSeconds * MS_PER_SECOND,
      error: supported ? activity.error : "Voice activity cannot identify your speech in a group.",
      current_start_ms: current?.start_ms ?? null, current_ms: current?.duration_ms ?? 0 };
    // Completed spans never change; copy the live span so old snapshots stay fixed.
    snapshot.voice_activity_segments = current ? [...this.voiceActivitySegments, { ...current }] : this.voiceActivitySegments;
    snapshot.voice_activity_intervals = this.voiceActivityInterval ? [...this.voiceActivityIntervals, { ...this.voiceActivityInterval }] : this.voiceActivityIntervals;
  }

  // Use complete sentences. Revisions remove answers that no longer describe this speech.
  syncFillers(snapshot) {
    const candidates = new Map();
    const sequence = snapshot.sequence;
    const finalWord = (word) => word?.word_is_final === true && knownSpeaker(word.speaker) && normalizeWord(word.text) && Number.isFinite(word.start) && Number.isFinite(word.end);
    for (const event of possibleFillerEvents(snapshot)) {
      const start = sequence.findIndex((word) => word.start === event.start && word.end === event.evidence[0].end && word.speaker === event.speaker);
      if (start < 0) continue;
      const end = start + event.evidence.length;
      const last = event.evidence.at(-1);
      const turn = this.liveTurns().filter((turn) => (turn.words || []).some((word) => word.start === last.start && word.end === last.end)).at(-1);
      const turnFirst = turn?.words?.[0];
      const turnLast = turn?.words?.at(-1);
      const turnStart = turnFirst ? sequence.findIndex((word) => word.start === turnFirst.start && word.end === turnFirst.end) : -1;
      const turnEnd = turnLast ? sequence.findIndex((word) => word.start === turnLast.start && word.end === turnLast.end) : -1;
      if (turnStart < 0 || start < turnStart || end > turnEnd + 1) continue;
      let left = start;
      let right = end;
      while (left > turnStart && !(finalWord(sequence[left - 1]) && (sentenceEnds(sequence[left - 1].text) || sequence[left - 1].speaker !== event.speaker))) left--;
      while (right <= turnEnd && !(finalWord(sequence[right - 1]) && sentenceEnds(sequence[right - 1].text))) {
        if (finalWord(sequence[right]) && sequence[right].speaker !== event.speaker) break;
        right++;
      }
      // A sentence stays fixed when later words or turns arrive, so do not check it twice.
      const missingText = turn.transcript && normalizeWord(turn.transcript) !== normalizeWord(turn.words.map((word) => word.text).join(" "));
      // Missing word records and speaker changes cannot complete an unfinished fragment.
      const complete = sentenceEnds(sequence[right - 1].text) || (turn.end_of_turn === true && right === turnEnd + 1 && !missingText);
      const sentence = sequence.slice(left, right);
      const ready = complete && sentence.every((word) => finalWord(word) && word.speaker === event.speaker);
      const words = sentence.map(({ text, speaker, start, end }) => ({ text, speaker, start, end }));
      const signature = JSON.stringify({ words, complete: ready });
      candidates.set(event.id, { event, words, first: start - left, complete: ready, ready, signature });
    }
    this.fillerCandidates = candidates;
    for (const [seq, check] of this.pendingFillers) {
      if (candidates.get(check.id)?.signature !== check.signature) this.pendingFillers.delete(seq);
    }
    for (const [id, answer] of this.fillerAnswers) {
      if (candidates.get(id)?.signature !== answer.signature) this.fillerAnswers.delete(id);
    }
  }

  attachFillers(snapshot) {
    const enabled = this.config.contextualFillers === true;
    const answers = [...this.fillerAnswers.values()];
    const errors = answers.filter((answer) => answer.error);
    snapshot.contextual_fillers = enabled ? answers.filter((answer) => answer.confirmed).map((answer) => copy(answer.event)) : [];
    snapshot.contextual_filler_status = { enabled, available: enabled && !errors.length,
      pending_count: enabled ? this.fillerCandidates.size - this.fillerAnswers.size : 0,
      pending_api_count: this.pendingFillers.size,
      waiting_context_count: enabled ? [...this.fillerCandidates.values()].filter((candidate) => !candidate.ready).length : 0,
      error_count: errors.length, error: errors[0]?.error || null };
  }

  fillerChecks(snapshot) {
    if (!this.config.contextualFillers || this.frozen || !snapshot.me_speaker_label) return [];
    const checks = [];
    const pending = new Set([...this.pendingFillers.values()].map((check) => check.id));
    for (const [id, candidate] of this.fillerCandidates) {
      if (!candidate.ready || this.fillerAnswers.has(id) || pending.has(id)) continue;
      const seq = ++this.fillerSeq;
      this.pendingFillers.set(seq, { id, signature: candidate.signature });
      checks.push({ seq, body: fillerRequestBody(candidate.words, candidate.first, candidate.event.evidence.length, snapshot.me_speaker_label, candidate.complete) });
    }
    this.attachFillers(snapshot);
    return checks;
  }

  // A failed or stale answer cannot turn a candidate into a confirmed filler.
  answerFiller(event) {
    const check = this.pendingFillers.get(event.seq);
    if (!check) return;
    this.pendingFillers.delete(event.seq);
    const candidate = this.fillerCandidates.get(check.id);
    if (!candidate || candidate.signature !== check.signature) return;
    const valid = typeof event.probability === "number" && Number.isFinite(event.probability) && event.probability >= 0 && event.probability <= 1;
    const error = event.error ? String(event.error) : valid ? null : "Invalid filler check answer.";
    this.fillerAnswers.set(check.id, { signature: check.signature, error, confirmed: !error && event.probability >= CONTEXTUAL_FILLER_THRESHOLD,
      event: { ...candidate.event, probability: valid ? event.probability : null } });
  }

  applyRevision(target, event) {
    if (this.solo) return;
    for (const revision of event.revisions || []) {
      const turn = target.get(revision.turn_order);
      if (!turn) continue;
      turn.speaker_label = revision.speaker_label;
      delete turn.speaker_confidence;
      turn.revised = true;
      // Match word times, not positions: revisions can omit unchanged words.
      turn.words = (turn.words || []).map((word) => {
        const next = { ...word };
        delete next.speaker_confidence;
        const revised = revision.words?.find((item) => item.start === word.start && item.end === word.end);
        if (revised) { if (revised.speaker) next.speaker = revised.speaker; else delete next.speaker; }
        return next;
      });
    }
  }

  // context: { elapsed_ms, audio_end_ms, receipt_delay_ms }, annotations for display and the saved
  // turn only. Returns { updated, me, provisional, identity, pace, fillers, events, buzz, budget, ready, cooldown_ms, restart_checks, filler_checks, restarts_recent }; updated
  // means live coaching state was recomputed for this event (false after ClientStop and for events
  // that carry no turns).
  ingest(event, context = {}) {
    let live = false;
    if (event.type === "ClientStop") {
      if (!this.frozen) {
        this.voiceActivity.is_speech = false;
        this.voiceActivity.stopped = true;
        this.finishVoiceActivityInterval();
        this.final = new Map([...this.turns].map(([order, turn]) => [order, copy(turn)]));
        this.snapshot(context);
        this.frozen = true;
      }
    } else if (event.type === "Turn" || event.type === "SpeakerRevision") {
      const target = this.final || this.turns;
      if (event.type === "Turn") {
        // A Turn replaces the same turn_order; appending would count partial words twice.
        const turn = copy(event);
        if ("receipt_delay_ms" in context) turn.receipt_delay_ms = context.receipt_delay_ms;
        if (this.solo) { turn.speaker_label = SOLO_LABEL; turn.words = (turn.words || []).map((word) => ({ ...word, speaker: SOLO_LABEL })); }
        target.set(event.turn_order, turn);
      } else this.applyRevision(target, event);
      live = !this.frozen;
    } else if (!this.frozen && event.type === "ClientIdentity") {
      if (event.identity?.mode !== "solo") this.setIdentity(event.identity);
      live = true;
    } else if (!this.frozen && event.type === "ClientPaceLimit") {
      this.paceLimit = event.paceLimit;
      live = true;
    } else if (!this.frozen && event.type === "ClientPauseLength" && validPauseSeconds(event.pauseSeconds)) {
      this.pauseSeconds = event.pauseSeconds;
      // Apply a shorter rule to known silence; closed spans stay closed if the rule grows.
      if (!this.voiceActivity.is_speech && this.voiceActivityCurrent
        && this.voiceActivity.processed_ms - this.voiceActivity.last_speech_end_ms >= this.pauseSeconds * MS_PER_SECOND) this.finishVoiceActivity("pause");
      live = true;
    } else if (!this.frozen && event.type === "ClientRestartAnswer") {
      this.answerRestart(event);
      live = true;
    } else if (!this.frozen && event.type === "ClientFillerAnswer") {
      this.answerFiller(event);
      live = true;
    } else if (!this.frozen && this.config.voiceActivity && (event.type === "ClientVoiceActivity" || event.type === "ClientVoiceActivityStatus")) {
      this.ingestVoiceActivity(event);
      live = true;
    }
    if (!live) return { ...(this.last || this.evaluate(context)), updated: false, buzz: false, events: [], restart_checks: [], filler_checks: [] };
    this.updateIdentity();
    return this.last = { ...this.evaluate(context), updated: true };
  }

  // Why mute instead of deduplicating by the chosen word: the window slides, so one restart is
  // seen by several checks and a mute of MUTE_WORDS coached words removed every repeat (findings).
  answerRestart(event) {
    const check = this.pendingRestarts.get(event.seq);
    if (!check) return;
    this.pendingRestarts.delete(event.seq);
    if (!(event.probability >= RESTART_THRESHOLD) || check.coached_arrived < this.restartMutedUntil) return;
    this.restartMutedUntil = check.coached_arrived + RESTART_MUTE_WORDS;
    const choice = Number(event.choice);
    const chosen = Number.isInteger(choice) && choice >= 1 && choice <= check.window.length ? choice - 1 : null;
    const at_ms = chosen === null ? check.first_new_start : check.window[chosen].start;
    const snippet = chosen === null ? "" : "… " + check.window.slice(Math.max(0, chosen - RESTART_SNIPPET_WORDS_PER_SIDE), chosen + RESTART_SNIPPET_WORDS_PER_SIDE + 1).map((word) => word.text).join(" ") + " …";
    this.restartTimes.push(at_ms);
    this.restartEvents.push({ module: "restart", at_ms, snippet });
  }

  // New final words go out in chunks of RESTART_CHUNK_WORDS, each with the words before it. The
  // decision stays here, not in the host, so replaying a saved session reproduces it.
  restartChecks(snapshot) {
    const checks = [];
    const target = snapshot.me_speaker_label;
    if (this.frozen || !target) return checks;
    const words = snapshot.words;
    const firstNew = words.findIndex((word) => word.start > this.restartCursor);
    if (firstNew < 0) return checks;
    let coached = words.slice(0, firstNew).filter((word) => word.speaker === target).length;
    for (let start = firstNew; start < words.length; start += RESTART_CHUNK_WORDS) {
      const end = Math.min(words.length, start + RESTART_CHUNK_WORDS);
      const chunk = words.slice(start, end);
      coached += chunk.filter((word) => word.speaker === target).length;
      if (!chunk.some((word) => word.speaker === target)) continue;
      const windowStart = Math.max(0, start - RESTART_LOOKBACK_WORDS);
      const window = words.slice(windowStart, end).map(({ text, speaker, start: at }) => ({ text, speaker, start: at }));
      const seq = ++this.restartSeq;
      this.pendingRestarts.set(seq, { window, coached_arrived: coached, first_new_start: chunk[0].start });
      checks.push({ seq, body: restartRequestBody(window, start - windowStart + 1, target, "") });
    }
    this.restartCursor = words.at(-1).start;
    return checks;
  }

  evaluate(context) {
    const snapshot = this.snapshot(context);
    const fillerChecks = this.fillerChecks(snapshot);
    const pace = evaluateModule(COACHING_MODULES.find((module) => module.id === "pace"), snapshot, { enabled: true, threshold: this.paceLimit });
    const alert = paceAlert(this.alertState, pace, this.paceLimit, this.buzzOptions);
    this.alertState = alert.state;
    const fillersModule = COACHING_MODULES.find((module) => module.id === "fillers");
    const fillers = evaluateModule(fillersModule, snapshot, { enabled: true, threshold: fillersModule.defaultLimit });
    // Log entries for the phone, each reported once per session: the buzz happens once, and a
    // filler word is keyed by its start time because every update rebuilds me_words (final words only).
    const events = [];
    if (alert.buzz) events.push({ module: "pace", at_ms: snapshot.watermark_ms, wpm: pace.wpm });
    // Solo buzzes on partial words too: with Apple they arrive ~2 s before finals.
    // Partials are re-sent with shifting times, so solo dedupes by overlap with logged fillers, not by start.
    for (const word of this.solo ? snapshot.pace_words : snapshot.me_words) {
      if (!isFiller(word)) continue;
      if (this.solo) {
        if (this.loggedFillerSpans.some((span) => word.start < span.end + FILLER_SAME_SPAN_MS && word.end > span.start - FILLER_SAME_SPAN_MS)) continue;
        this.loggedFillerSpans.push({ start: word.start, end: word.end });
      } else {
        if (this.loggedFillers.has(word.start)) continue;
        this.loggedFillers.add(word.start);
      }
      // Without an audio clock (the phone, replay-session) every filler counts as on time.
      const late = this.solo && Number.isFinite(context.audio_end_ms) && context.audio_end_ms - word.end > FILLER_MAX_DELAY_MS;
      events.push({ module: late ? "filler_late" : "filler", at_ms: word.start, end_ms: word.end, word: word.text, ...(word.word_is_final === true ? {} : { partial: true }) });
    }
    for (const filler of snapshot.contextual_fillers) {
      if (this.loggedContextualFillers.has(filler.id)) continue;
      this.loggedContextualFillers.add(filler.id);
      // A delayed model answer still counts, but cannot cause feedback on old speech.
      const late = Number.isFinite(context.audio_end_ms) && context.audio_end_ms - filler.end > FILLER_MAX_DELAY_MS;
      events.push({ module: late ? "filler_late" : "filler", contextual: true, at_ms: filler.start, end_ms: filler.end, word: filler.text, probability: filler.probability });
    }
    events.push(...this.restartEvents.splice(0));
    const recentRestarts = this.restartTimes.filter((time) => time > Math.max(0, snapshot.watermark_ms - RECENT_WINDOW_MS) && time <= snapshot.watermark_ms).length;
    return { me: snapshot.me_speaker_label, provisional: snapshot.provisional, identity: { ...this.enrollment }, pace, fillers, events, buzz: alert.buzz,
      restart_checks: this.restartChecks(snapshot), filler_checks: fillerChecks, restarts_recent: snapshot.me_speaker_label ? recentRestarts : null,
      budget: alert.state.budget, ready: pace.overall_speaking_duration_ms >= PACE_ALERT_MIN_SPEAKING_MS,
      // Speaking time left before another buzz is allowed.
      cooldown_ms: Math.max(0, alert.state.cooldown_end_ms - alert.state.last_speaking_ms) };
  }
}
