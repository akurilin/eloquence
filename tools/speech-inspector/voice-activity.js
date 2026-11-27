// Use the captured PCM clock so VAD and transcript times remain equal.
export const VOICE_ACTIVITY_MODEL = Object.freeze({
  name: 'Silero VAD', version: '5.1.2',
  commit: '6478567951ae5c9979ad7b234185b5515f4be7a1',
  sha256: '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f',
  runtime: 'onnxruntime-web', runtime_version: '1.20.1',
  sample_rate: 16000, frame_samples: 512, context_samples: 64,
});
const MAX_PENDING_SECONDS = 5;
const MAX_PENDING_SAMPLES = VOICE_ACTIVITY_MODEL.sample_rate * MAX_PENDING_SECONDS;
const INITIALIZE_TIMEOUT_MS = 30000;
const FINISH_TIMEOUT_MS = 15000;

export class VoiceActivityDetector {
  static async create({ onFrames, onError }) {
    const detector = new VoiceActivityDetector(onFrames, onError);
    await detector.ready;
    return detector;
  }

  constructor(onFrames, onError) {
    this.model = VOICE_ACTIVITY_MODEL;
    this.onFrames = onFrames;
    this.onError = onError;
    this.pendingSamples = 0;
    this.nextSample = null;
    this.closed = false;
    this.finishing = false;
    this.worker = new Worker('/voice-activity-worker.js');
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.initializeTimer = setTimeout(() => this.fail(new Error('Voice activity model load timed out')), INITIALIZE_TIMEOUT_MS);
    this.worker.onerror = (event) => this.fail(new Error(event.message || 'Voice activity worker failed'));
    this.worker.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data.type === 'ready') {
        clearTimeout(this.initializeTimer);
        this.initialized = true;
        this.readyResolve();
      } else if (data.type === 'frames') {
        this.pendingSamples -= data.accepted_samples;
        try { this.onFrames(data.frames); } catch (error) { this.fail(error); }
      } else if (data.type === 'finished') {
        clearTimeout(this.finishTimer);
        this.finished = true;
        this.finishResolve();
      } else if (data.type === 'error') {
        this.fail(new Error(data.message));
      }
    };
  }

  // Copy before transfer: the same PCM can still be sent to the speech engine.
  accept(buffer, startSample = this.nextSample ?? 0) {
    if (this.closed || this.finishing) return;
    const samples = buffer instanceof Int16Array ? buffer : new Int16Array(buffer);
    if (!Number.isSafeInteger(startSample) || startSample < 0 ||
        (this.nextSample !== null && startSample !== this.nextSample)) {
      this.fail(new Error('Voice activity audio must have consecutive sample offsets'));
      return;
    }
    if (samples.length === 0) return;
    if (this.pendingSamples + samples.length > MAX_PENDING_SAMPLES) {
      this.fail(new Error(`Voice activity processing is more than ${MAX_PENDING_SECONDS} seconds behind`));
      return;
    }
    this.nextSample = startSample + samples.length;
    this.pendingSamples += samples.length;
    const copy = samples.slice();
    this.worker.postMessage({ type: 'audio', buffer: copy.buffer, start_sample: startSample }, [copy.buffer]);
  }

  // Drain captured samples; the last model window is padded but its time is capped.
  finish() {
    if (this.finishPromise) return this.finishPromise;
    if (this.closed) return Promise.reject(this.error || new Error('Voice activity detector is closed'));
    this.finishing = true;
    this.finishPromise = new Promise((resolve, reject) => {
      this.finishResolve = resolve;
      this.finishReject = reject;
    });
    this.finishTimer = setTimeout(() => this.fail(new Error('Voice activity processing did not finish')), FINISH_TIMEOUT_MS);
    this.worker.postMessage({ type: 'finish' });
    return this.finishPromise;
  }

  fail(error) {
    if (this.closed) return;
    this.error = error;
    this.readyReject(error);
    this.close();
    if (this.initialized) this.onError?.(error);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.initializeTimer);
    clearTimeout(this.finishTimer);
    this.worker.terminate();
    if (!this.initialized) this.readyReject(this.error || new Error('Voice activity detector is closed'));
    if (!this.finished) this.finishReject?.(this.error || new Error('Voice activity detector is closed'));
  }
}
