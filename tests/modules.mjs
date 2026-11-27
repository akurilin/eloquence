// Feed authored word timings into the coaching modules and compare exact readings.
// Prefer timings copied from real sessions (.build/assemblyai-sessions/): idealized
// back-to-back words hid a bug where normal pauses made slow speech read as fast.
// Pair each warning case with a similar case that must not warn.
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { COACHING_MODULES, evaluateModule, wordSnapshot } from "../tools/speech-inspector/assemblyai-coaching.js";

const CASES = new URL("./module-cases.json", import.meta.url);
const FLOAT_TOLERANCE = 1e-9;
const DEFAULT_ENROLLMENT = { me_speaker_label: "A", state: "identified", identification_basis: "reference_voice" };
const MODULE_IDS = new Set(COACHING_MODULES.map((module) => module.id));

// Expand short word runs so cases show their timing and speaker boundaries.
function makeTurns(input) {
  return (input.turns || [{ runs: input.runs || [] }]).map((turn) => {
    const words = turn.words || (turn.runs || []).flatMap((run) => {
      const tokens = run.repeat == null ? run.text.split(/\s+/) : Array(run.repeat).fill(run.text);
      return tokens.map((text, index) => ({
        text, start: run.start_ms + index * run.step_ms,
        end: run.start_ms + index * run.step_ms + run.duration_ms,
        speaker: run.speaker ?? "A", word_is_final: run.final ?? true,
      }));
    });
    return { ...turn, words };
  });
}

// Compare only named fields; keep full arrays exact and allow float roundoff.
function compare(expected, actual, path, failures) {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    for (const [key, value] of Object.entries(expected)) compare(value, actual?.[key], `${path}.${key}`, failures);
    return;
  }
  const equal = typeof expected === "number" && typeof actual === "number"
    ? Math.abs(expected - actual) <= FLOAT_TOLERANCE
    : isDeepStrictEqual(expected, actual);
  if (!equal) failures.push({ field: path, expected, actual: actual ?? null });
}

const fixture = JSON.parse(await readFile(CASES, "utf8"));
if (!Array.isArray(fixture.cases) || !fixture.cases.length) throw new Error("Cases must be a nonempty array.");
const totals = Object.fromEntries(["snapshot", ...MODULE_IDS].map((id) => [id, { passed: 0, failed: 0 }]));
const seen = new Set();
let passed = 0;
for (const test of fixture.cases) {
  if (!test.id || seen.has(test.id)) throw new Error(`Missing or duplicate case ID: ${test.id}`);
  seen.add(test.id);
  if (!test.steps?.length) throw new Error(`Case ${test.id} has no steps.`);
  let watermark = 0;
  const failures = [];
  for (const [index, step] of test.steps.entries()) {
    const input = step.input || {};
    const expected = step.expected || {};
    if (!Object.keys(expected).length) throw new Error(`Case ${test.id}, step ${index + 1} has no expectations.`);
    const snapshot = wordSnapshot(makeTurns(input), { ...DEFAULT_ENROLLMENT, ...input.enrollment },
      input.previous_watermark_ms ?? watermark, input.elapsed_ms ?? 0, input.audio_end_ms ?? 0);
    watermark = snapshot.watermark_ms;
    const actual = { snapshot };
    for (const module of COACHING_MODULES) actual[module.id] = evaluateModule(module, snapshot,
      { enabled: true, threshold: module.defaultLimit, ...step.config?.[module.id] });
    for (const [id, fields] of Object.entries(expected)) {
      if (!(id in totals)) throw new Error(`Unknown module ${id} in ${test.id}.`);
      if (!fields || !Object.keys(fields).length) throw new Error(`Empty expectations for ${id} in ${test.id}.`);
      const moduleFailures = [];
      compare(fields, actual[id], id, moduleFailures);
      totals[id][moduleFailures.length ? "failed" : "passed"]++;
      failures.push(...moduleFailures.map((failure) => ({ ...failure, step: step.label || `Step ${index + 1}` })));
    }
  }
  if (!failures.length) passed++;
  console.log(`${failures.length ? "FAIL" : "PASS"} ${test.id}`);
  for (const failure of failures)
    console.log(`  ${failure.step}: ${failure.field}: expected ${JSON.stringify(failure.expected)}, got ${JSON.stringify(failure.actual)}`);
}
for (const [id, total] of Object.entries(totals)) console.log(`${id}: ${total.passed} passed, ${total.failed} failed`);
console.log(`${passed}/${fixture.cases.length} module cases passed.`);
process.exitCode = passed === fixture.cases.length ? 0 : 1;
