const SAMPLE_RATE = 44100;

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Encodes mono float samples [-1..1] into a standard PCM16 RIFF/WAVE Uint8Array.
 */
function encodeWavPcm16(samples: Float32Array, sampleRate = SAMPLE_RATE): Uint8Array {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, Math.round(clamped * 32767), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/** Deterministic pseudo-random noise for crisp transient synthesis */
function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

/**
 * Synthesizes a two-stage mechanical focal-plane camera shutter click (curtain open + close).
 */
export function generateShutterWav(variantSeed = 1): Uint8Array {
  const durationSec = 0.085;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);
  const rand = createRng(918273 + variantSeed * 7919);

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    // Stage 1: sharp initial mechanical snap (t=0..18ms)
    const env1 = Math.exp(-t * 210);
    const body1 = Math.sin(2 * Math.PI * (195 + variantSeed * 7) * t) * 0.45;
    const snap1 = rand() * 0.55;

    // Stage 2: secondary curtain thud at 28ms
    const t2 = t - 0.028;
    let stage2 = 0;
    if (t2 > 0) {
      const env2 = Math.exp(-t2 * 165);
      const body2 = Math.sin(2 * Math.PI * 140 * t2) * 0.5;
      const snap2 = rand() * 0.35;
      stage2 = (body2 + snap2) * env2 * 0.72;
    }

    out[i] = Math.max(-0.95, Math.min(0.95, (body1 + snap1) * env1 * 0.85 + stage2));
  }
  return encodeWavPcm16(out);
}

/**
 * Synthesizes a crisp, subtle physical dial detent tick.
 */
export function generateDialTickWav(): Uint8Array {
  const durationSec = 0.018;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);
  const rand = createRng(44117);

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t * 420);
    const ping = Math.sin(2 * Math.PI * 1850 * t) * 0.38 + Math.sin(2 * Math.PI * 620 * t) * 0.32;
    const grit = rand() * 0.25;
    out[i] = (ping + grit) * env * 0.55;
  }
  return encodeWavPcm16(out);
}

/**
 * Synthesizes a tactile toggle switch clack.
 */
export function generateSwitchWav(): Uint8Array {
  const durationSec = 0.032;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);
  const rand = createRng(77331);

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t * 280);
    const thock = Math.sin(2 * Math.PI * 410 * t) * 0.5 + Math.sin(2 * Math.PI * 1240 * t) * 0.25;
    out[i] = (thock + rand() * 0.25) * env * 0.65;
  }
  return encodeWavPcm16(out);
}

/**
 * Synthesizes a soft two-tone focus lock confirmation beep.
 */
export function generateFocusLockWav(): Uint8Array {
  const durationSec = 0.09;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const tone1 = t < 0.04 ? Math.sin(2 * Math.PI * 1320 * t) * Math.exp(-t * 45) : 0;
    const t2 = t - 0.036;
    const tone2 = t2 >= 0 ? Math.sin(2 * Math.PI * 1760 * t2) * Math.exp(-t2 * 55) : 0;
    out[i] = (tone1 + tone2) * 0.28;
  }
  return encodeWavPcm16(out);
}
