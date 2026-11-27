const TARGET_RATE = 16000;
const CHUNK_MS = 100;
const MIN_CHUNK_MS = 50;
const MS_PER_SECOND = 1000;
const CHUNK_SAMPLES = TARGET_RATE * CHUNK_MS / MS_PER_SECOND;
const MIN_CHUNK_SAMPLES = TARGET_RATE * MIN_CHUNK_MS / MS_PER_SECOND;
const PCM_NEGATIVE_SCALE = 32768;
const PCM_POSITIVE_SCALE = 32767;

// Average input samples into 16 kHz mono packets so devices can use their native rate.
class AssemblyAudioProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.packet = new ArrayBuffer(CHUNK_SAMPLES * Int16Array.BYTES_PER_ELEMENT);
    this.view = new DataView(this.packet);
    this.count = 0;
    this.weight = 0;
    this.sum = 0;
    this.stopped = false;
    this.ratio = sampleRate / TARGET_RATE;
    this.port.onmessage = ({ data }) => {
      if (data !== "flush") return;
      this.stopped = true;
      if (this.count) this.emit(Math.max(this.count, MIN_CHUNK_SAMPLES));
      this.port.postMessage({ type: "flushed" });
    };
  }

  emit(length = CHUNK_SAMPLES) {
    const packet = this.packet.slice(0, length * Int16Array.BYTES_PER_ELEMENT);
    this.port.postMessage({ type: "audio", buffer: packet, sample_count: this.count }, [packet]);
    this.packet = new ArrayBuffer(CHUNK_SAMPLES * Int16Array.BYTES_PER_ELEMENT);
    this.view = new DataView(this.packet);
    this.count = 0;
  }

  process(inputs) {
    if (this.stopped) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0;
      for (const channel of channels) value += channel[i] / channels.length;
      let remaining = 1;
      while (remaining > 0) {
        const part = Math.min(remaining, this.ratio - this.weight);
        this.sum += value * part;
        this.weight += part;
        remaining -= part;
        if (this.weight >= this.ratio - Number.EPSILON) {
          const sample = Math.max(-1, Math.min(1, this.sum / this.ratio));
          this.view.setInt16(this.count * Int16Array.BYTES_PER_ELEMENT,
            sample * (sample < 0 ? PCM_NEGATIVE_SCALE : PCM_POSITIVE_SCALE), true);
          this.count++;
          this.weight = 0;
          this.sum = 0;
          if (this.count === CHUNK_SAMPLES) this.emit();
        }
      }
    }
    return true;
  }
}

registerProcessor("assembly-audio", AssemblyAudioProcessor);
