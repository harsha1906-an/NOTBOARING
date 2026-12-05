import type { DialAudioProfile } from '@/types/camera';
import { decodeVernierPopSamples } from '@/utils/vernierPopSample';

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
  view.setUint16(22, 1, true);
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

/** Triangle oscillator matching WebAudio `osc.type = 'triangle'` cleanly. */
function triangle(phaseRad: number): number {
  const norm = ((phaseRad / (Math.PI * 2)) % 1 + 1) % 1;
  return 1 - 4 * Math.abs(norm - 0.5);
}

/**
 * Two-stage precision mechanical leaf-shutter click (curtain open + 26ms closing thud).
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

    const freq1 = 92 + (startFreq1 - 92) * Math.exp(-t * 210);
    phase1 += Math.PI * 2 * freq1 * dt;
    const env1 = Math.exp(-t * 175) * (1 - Math.exp(-t * 2400));
    const transient1 = Math.exp(-t * 720) * Math.sin(2 * Math.PI * 1950 * t) * 0.25;
    const stage1 = (triangle(phase1) * 0.7 + transient1) * env1;

    let stage2 = 0;
    const t2 = t - 0.026;
    if (t2 > 0) {
      const freq2 = 74 + 260 * Math.exp(-t2 * 240);
      phase2 += Math.PI * 2 * freq2 * dt;
      const env2 = Math.exp(-t2 * 195) * (1 - Math.exp(-t2 * 2200));
      stage2 = triangle(phase2) * env2 * 0.52;
    }

    const tailFade = i > len - 120 ? (len - i) / 120 : 1;
    out[i] = Math.max(-0.92, Math.min(0.92, (stage1 * 0.72 + stage2 * 0.6) * tailFade));
  }
  return encodeWavPcm16(out);
}

/**
 * Chunky low-register toothed gear click for the Horizontal LUT Wheel (220Hz -> 52Hz in 30ms).
 */
export function generateLutTickWav(): Uint8Array {
  const durationSec = 0.042;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 52 * Math.pow(220 / 52, Math.max(0, 1 - t / 0.03));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.0009);
    const decay = Math.exp(-t * 120);
    const tailFade = i > len - 80 ? (len - i) / 80 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.64;
  }
  return encodeWavPcm16(out);
}

/**
 * Speed-pitched brass/ceramic ratchet click matching the Three.js WebAudio demo (`1450..1900Hz -> 110Hz` in 22ms).
 */
export function generateDialTickWav(pitchTier = 1): Uint8Array {
  const durationSec = 0.028;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  const startHz = pitchTier === 1 ? 1450 : 1320 + pitchTier * 210;
  const endHz = 110;
  let phase = 0;
  const dt = 1 / SAMPLE_RATE;
  const decayK = Math.log(0.32 / 0.001) / 0.026;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const ratio = Math.min(1, t / 0.022);
    const freq = startHz * Math.pow(endHz / startHz, ratio);
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.00035);
    const decay = Math.exp(-decayK * t);
    const tailFade = i > len - 64 ? (len - i) / 64 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.56;
  }
  return encodeWavPcm16(out);
}

/**
 * Exposure / Vernier dial SFX across selectable profiles (`soft_tap`, `soft_pop`, `decline_warm`, `brass_detent`).
 */
export function generateVernierTickWav(profile: DialAudioProfile = 'soft_tap'): Uint8Array {
  if (profile !== 'brass_detent') {
    return encodeWavPcm16(decodeVernierPopSamples(profile));
  }
  const durationSec = 0.028;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;
  const decayK = Math.log(0.3 / 0.001) / 0.026;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const ratio = Math.min(1, t / 0.022);
    const freq = 1520 * Math.pow(115 / 1520, ratio);
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.00035);
    const decay = Math.exp(-decayK * t);
    const tailFade = i > len - 64 ? (len - i) / 64 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.54;
  }
  return encodeWavPcm16(out);
}

/**
 * Two-stage bayonet notch click for the Red Lens Drum (0.5 / 1 / 2 / 5 / 8).
 */
export function generateDrumNotchWav(): Uint8Array {
  const durationSec = 0.048;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let p1 = 0;
  let p2 = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const f1 = 92 * Math.pow(420 / 92, Math.max(0, 1 - t / 0.02));
    p1 += Math.PI * 2 * f1 * dt;
    const stage1 = triangle(p1) * Math.min(1, t / 0.001) * Math.exp(-t * 170) * 0.35;

    let stage2 = 0;
    const t2 = t - 0.022;
    if (t2 > 0) {
      const f2 = 160 * Math.pow(1360 / 160, Math.max(0, 1 - t2 / 0.018));
      p2 += Math.PI * 2 * f2 * dt;
      stage2 = triangle(p2) * Math.min(1, t2 / 0.0009) * Math.exp(-t2 * 220) * 0.42;
    }

    const tailFade = i > len - 90 ? (len - i) / 90 : 1;
    out[i] = (stage1 + stage2) * tailFade * 1.25;
  }
  return encodeWavPcm16(out);
}

/**
 * Tactile resin switch clack matching the Three.js WebAudio demo (540Hz -> 85Hz triangle sweep).
 */
export function generateSwitchWav(): Uint8Array {
  const durationSec = 0.046;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 85 * Math.pow(540 / 85, Math.max(0, 1 - t / 0.036));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.0012);
    const decay = Math.exp(-t * 120);
    const tailFade = i > len - 100 ? (len - i) / 100 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.62;
  }
  return encodeWavPcm16(out);
}

/**
 * Muted solid brass end-stop knock when dialing against parameter limits.
 */
export function generateBoundaryThudWav(): Uint8Array {
  const durationSec = 0.044;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let phase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    const freq = 58 * Math.pow(240 / 58, Math.max(0, 1 - t / 0.032));
    phase += Math.PI * 2 * freq * dt;
    const attack = Math.min(1, t / 0.0012);
    const decay = Math.exp(-t * 125);
    const tailFade = i > len - 80 ? (len - i) / 80 : 1;
    out[i] = triangle(phase) * attack * decay * tailFade * 0.6;
  }
  return encodeWavPcm16(out);
}

/**
 * Subtle motorized film-advance micro-whirr after saving a frame.
 */
export function generateFilmAdvanceWav(): Uint8Array {
  const durationSec = 0.13;
  const len = Math.floor(SAMPLE_RATE * durationSec);
  const out = new Float32Array(len);

  let pulsePhase = 0;
  const dt = 1 / SAMPLE_RATE;

  for (let i = 0; i < len; i++) {
    const t = i / SAMPLE_RATE;
    // Soft geared motor hum (~185Hz ascending slightly then settling) with subtle 42Hz sprocket ripple
    const motorFreq = 165 + 48 * Math.sin(Math.min(Math.PI, (t / durationSec) * Math.PI));
    pulsePhase += Math.PI * 2 * motorFreq * dt;
    const ripple = 0.65 + 0.35 * Math.sin(2 * Math.PI * 44 * t);
    const env = Math.min(1, t / 0.018) * Math.exp(-Math.max(0, t - 0.05) * 28);
    const tailFade = i > len - 180 ? (len - i) / 180 : 1;
    out[i] = triangle(pulsePhase) * ripple * env * tailFade * 0.16;
  }
  return encodeWavPcm16(out);
}

/**
 * Delicate mechanical optic focus-confirmation micro-tap.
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
