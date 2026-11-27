// The setup phrase decides whose speech is coached, so a wrong match coaches the wrong person.
import assert from "node:assert/strict";
import { identifyFromPhrase, ENROLLMENT_WORDS, IDENTIFICATION_BASIS, IDENTITY_STATE, PHRASE_STATUS } from "../tools/speech-inspector/assemblyai-coaching.js";

const STEP_MS = 500;
const word = (text, index, speaker, final = true) =>
  ({ text, speaker, word_is_final: final, start: index * STEP_MS, end: index * STEP_MS + 200 });
const turn = (words, order = 0) => ({ turn_order: order, words, transcript: words.map((item) => item.text).join(" ") });
const phrase = (speakers, final = true, offset = 0) =>
  ENROLLMENT_WORDS.map((text, index) => word(text, offset + index, speakers[index] ?? speakers[0], final));

const cases = [
  ["phrase_by_one_speaker", () => {
    const result = identifyFromPhrase([turn(phrase(["B"]))]);
    assert.equal(result.label, "B");
    assert.equal(result.basis, IDENTIFICATION_BASIS.PHRASE);
    assert.equal(result.state, IDENTITY_STATE.IDENTIFIED);
  }],
  ["conflicting_labels_do_not_match", () => {
    const result = identifyFromPhrase([turn(phrase(["A", "B"]))]);
    assert.equal(result.label, null);
    assert.equal(result.phrase_status, PHRASE_STATUS.CONFLICT);
  }],
  ["partial_words_wait", () => {
    const result = identifyFromPhrase([turn(phrase(["A"], false))]);
    assert.equal(result.label, null);
    assert.equal(result.phrase_status, PHRASE_STATUS.FINAL_WORDS);
  }],
  ["unassigned_phrase_between_same_speaker_words", () => {
    const before = [word("so", 0, "A"), word("well", 1, "A")];
    const end = 2 + ENROLLMENT_WORDS.length;
    const after = [word("okay", end, "A"), word("thanks", end + 1, "A")];
    const result = identifyFromPhrase([turn([...before, ...phrase(["PENDING"], true, 2), ...after])]);
    assert.equal(result.label, "A");
    assert.equal(result.basis, IDENTIFICATION_BASIS.SURROUNDING);
    assert.equal(result.evidence.length, 4);
  }],
  ["label_revision_follows_original_anchors", () => {
    const first = identifyFromPhrase([turn(phrase(["A"]))]);
    assert.equal(first.label, "A");
    // The API relabels the original words: identity follows them. A second person repeating
    // the phrase later must not enroll, because only the original anchors are re-checked.
    const later = turn(phrase(["C"], true, 20), 1);
    const revised = identifyFromPhrase([turn(phrase(["B"])), later], first.anchors);
    assert.equal(revised.label, "B");
    // Original words no longer there: no identity, and the later phrase still does not take over.
    const gone = identifyFromPhrase([later], first.anchors);
    assert.equal(gone.label, null);
    assert.equal(gone.phrase_status, PHRASE_STATUS.CHANGED);
  }],
];

let passed = 0;
for (const [id, check] of cases) {
  try { check(); passed++; console.log(`PASS ${id}`); }
  catch (error) { console.log(`FAIL ${id}: ${error.message}`); }
}
console.log(`${passed}/${cases.length} identity cases passed.`);
process.exitCode = passed === cases.length ? 0 : 1;
