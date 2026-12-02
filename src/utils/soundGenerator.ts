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
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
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

/** Triangle oscillator matching WebAudio `osc.type = 'triangle'` cleanly */
function triangle(phaseRad: number): number {
  const norm = ((phaseRad / (Math.PI * 2)) % 1 + 1) % 1;
  return 1 - 4 * Math.abs(norm - 0.5);
}

/**
 * Synthesizes a clean two-stage precision mechanical leaf-shutter click (without noisy static hiss).
 */
export function generateShutterWav(variantSeed = 1): Uint8Array {
  const durationSec = 0.068;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase1 = 0;
  let phase2 = 0;
  const startFreq1 = 560 + variantSeed * 22;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const dt = 1 / SAMPLE_RATE;

    // Blade open snap: fast exponential pitch drop + warm body
    const freq1 = 92 + (startFreq1 - 92) * Math.exp(-t * 210);
    phase1 += Math.PI * 2 * freq1 * dt;
    const env1 = Math.exp(-t * 175) * (1 - Math.exp(-t * 2400));
    const transient1 = Math.exp(-t * 720) * Math.sin(2 * Math.PI * 1950 * t) * 0.25;
    const stage1 = (triangle(phase1) * 0.7 + transient1) * env1;

    // Curtain return damped click at 26ms
    let stage2 = 0;
    const t2 = t - 0.026;
    if (t2 > 0) {
      const freq2 = 74 + 260 * Math.exp(-t2 * 240);
      phase2 += Math.PI * 2 * freq2 * dt;
      const env2 = Math.exp(-t2 * 195) * (1 - Math.exp(-t2 * 2200));
      stage2 = triangle(phase2) * env2 * 0.52;
    }

    // Fade trailing tail cleanly to zero so no DC pop occurs
    const tailFade = i > len - 120 ? (len - i) / 120 : 1;
    out[i] = Math.max(-0.92, Math.min(0.92, (stage1 * 0.72 + stage2 * 0.6) * tailFade));
  }
  return encodeWavPcm16(out);
}

/**
 * Matches the web demo's clean WebAudio triangle ratchet sweep (1450Hz -> 110Hz, ~26ms, zero static).
 */
export function generateDialTickWav(): Uint8Array {
  const durationSec = 0.026;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    // Exponential frequency glide matching WebAudio `exponentialRampToValueAtTime`
    const freq = 110 * Math.pow(1450 / 110, Math.max(0, 1 - t / 0.022));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.0012);
    const decay = Math.exp(-t * 185);
    const tailFade = i > len - 80 ? (len - i) / 80 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.38;
  }
  return encodeWavPcm16(out);
}

/**
 * Matches the web demo's clean tactile resin switch clack (460Hz -> 85Hz triangle sweep, ~42ms).
 */
export function generateSwitchWav(): Uint8Array {
  const durationSec = 0.044;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 85 * Math.pow(460 / 85, Math.max(0, 1 - t / 0.036));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.0015);
    const decay = Math.exp(-t * 125);
    const tailFade = i > len - 100 ? (len - i) / 100 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.45;
  }
  return encodeWavPcm16(out);
}

/**
 * Subtle mechanical focus-confirmation micro-tap (replaces jarring high-pitched dual beep).
 */
export function generateFocusLockWav(): Uint8Array {
  const durationSec = 0.022;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 220 * Math.pow(820 / 220, Math.max(0, 1 - t / 0.018));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.001);
    const decay = Math.exp(-t * 210);
    const tailFade = i > len - 64 ? (len - i) / 64 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.24;
  }
  return encodeWavPcm16(out);
}
