import assert from 'node:assert/strict';
import { SpeechSession } from '../tools/speech-inspector/assemblyai-session.js';

const word = (text, start, speaker = 'A') => ({ text, start, end: start + 200, speaker, word_is_final: true });
const turn = (words, order = 0) => ({ type: 'Turn', turn_order: order, speaker_label: words[0]?.speaker, words });
let passed = 0;
let total = 0;
const test = (name, run) => {
  total++;
  try { run(); passed++; console.log(`PASS ${name}`); }
  catch (error) { console.log(`FAIL ${name}: ${error.message}`); }
};

// Check corrections and uncertain labels, which can corrupt live coaching counts.
test('Replacement words do not accumulate', () => {
  const session = new SpeechSession();
  session.ingest(turn([word('one', 0)]), 1000, 1000);
  session.ingest(turn([word('one', 0), word('two', 500)]), 1500, 1500);
  assert.equal(session.export().coaching.snapshot.watermark_ms, 700);
  assert.equal(session.export().coaching.inputs.at(-1).word_counts.coached_final, 2);
});
test('Missing selected label does not coach another speaker', () => {
  const session = new SpeechSession({ speaker: 'B' });
  session.ingest(turn([word('one', 0)]), 1000, 1000);
  assert.equal(session.export().me_speaker_label, null);
  assert.equal(session.export().coaching.modules.pace.last_live_reading.state, 'waiting');
});
test('Late revisions change final transcript only', () => {
  const session = new SpeechSession();
  session.ingest(turn([word('um', 0)]), 1000, 1000);
  session.stop(1000);
  const before = session.export();
  session.ingest({ type: 'SpeakerRevision', revisions: [{ turn_order: 0, speaker_label: 'B', words: [{ start: 0, end: 200, speaker: 'B' }] }] }, 2000, 1000);
  session.ingest({ type: 'Termination' }, 2100, 1000);
  const after = session.export();
  assert.equal(after.words[0].speaker, 'A');
  assert.equal(after.final_transcript.words[0].speaker, 'B');
  assert.equal(after.final_transcript.complete, true);
  assert.deepEqual(after.coaching, before.coaching);
  assert.deepEqual(after.enrollment, before.enrollment);
});
test('Pending tail holds the window until a later assigned word', () => {
  const session = new SpeechSession();
  session.ingest(turn([word('one', 0), word('two', 500, 'PENDING')]), 1000, 1000);
  assert.equal(session.export().coaching.snapshot.watermark_ms, 200);
  session.tick(5000, 5000);
  assert.equal(session.export().coaching.snapshot.watermark_ms, 200);
  session.ingest(turn([word('three', 6000)], 1), 6500, 6500);
  assert.equal(session.export().coaching.snapshot.watermark_ms, 6200);
});
console.log(`${passed}/${total} session cases passed.`);
process.exitCode = passed === total ? 0 : 1;
