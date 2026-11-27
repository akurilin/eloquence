const SAMPLE_RATE = 16000;
const FRAME_SAMPLES = 512;
const CONTEXT_SAMPLES = 64;
const PCM_SCALE = 32768;
const MILLISECONDS_PER_SECOND = 1000;
const STATE_SHAPE = [2, 1, 128];
const ASSET_PATH = '/voice-activity/';
let session;
let state;
let frameStart = null;
let filledSamples = 0;
let stopped = false;
const input = new Float32Array(CONTEXT_SAMPLES + FRAME_SAMPLES);

// Follow the official v5.1.2 wrapper: 512 new samples and 64 preceding samples.
async function infer(actualSamples) {
  const result = await session.run({
    input: new ort.Tensor('float32', input, [1, input.length]),
    state,
    sr: new ort.Tensor('int64', BigInt64Array.of(BigInt(SAMPLE_RATE)), []),
  });
  state = result.stateN;
  const probability = Number(result.output.data[0]);
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new Error('Voice activity model returned an invalid probability');
  }
  const frame = {
    start_ms: frameStart * MILLISECONDS_PER_SECOND / SAMPLE_RATE,
    end_ms: (frameStart + actualSamples) * MILLISECONDS_PER_SECOND / SAMPLE_RATE,
    probability,
  };
  // Preserve only prior audio context; do not feed a full overlapping window.
  input.copyWithin(0, FRAME_SAMPLES);
  filledSamples = 0;
  frameStart += FRAME_SAMPLES;
  return frame;
}

async function processMessage(message) {
  if (stopped) return;
  const frames = [];
  if (message.type === 'audio') {
    const samples = new Int16Array(message.buffer);
    if (frameStart === null) frameStart = message.start_sample;
    for (let offset = 0; offset < samples.length;) {
      const count = Math.min(FRAME_SAMPLES - filledSamples, samples.length - offset);
      for (let index = 0; index < count; index++) {
        input[CONTEXT_SAMPLES + filledSamples + index] = samples[offset + index] / PCM_SCALE;
      }
      offset += count;
      filledSamples += count;
      if (filledSamples === FRAME_SAMPLES) frames.push(await infer(FRAME_SAMPLES));
    }
    postMessage({ type: 'frames', frames, accepted_samples: samples.length });
  } else if (message.type === 'finish') {
    if (filledSamples > 0) {
      const actualSamples = filledSamples;
      input.fill(0, CONTEXT_SAMPLES + filledSamples);
      frames.push(await infer(actualSamples));
      postMessage({ type: 'frames', frames, accepted_samples: 0 });
    }
    stopped = true;
    await session.release();
    postMessage({ type: 'finished' });
  }
}

async function initialize() {
  importScripts(`${ASSET_PATH}ort.wasm.min.js`);
  // One WASM thread inside this worker needs no cross-origin isolation headers.
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.wasm.wasmPaths = new URL(ASSET_PATH, self.location.href).href;
  session = await ort.InferenceSession.create(`${ASSET_PATH}silero-vad.onnx`, {
    executionProviders: ['wasm'],
  });
  if (session.inputNames.join(',') !== 'input,state,sr' || session.outputNames.join(',') !== 'output,stateN') {
    throw new Error('Voice activity model inputs or outputs changed');
  }
  state = new ort.Tensor('float32', new Float32Array(STATE_SHAPE.reduce((a, b) => a * b)), STATE_SHAPE);
  postMessage({ type: 'ready' });
}

// Stateful inference must be sequential, including the final padded frame.
let pending = initialize();
self.onmessage = ({ data }) => {
  pending = pending.then(() => processMessage(data)).catch(reportError);
};
function reportError(error) {
  if (stopped) return;
  stopped = true;
  postMessage({ type: 'error', message: error.message || String(error) });
  self.close();
}
pending = pending.catch(reportError);
