export const SHUTTER_STOPS = [
  1 / 4000,
  1 / 2000,
  1 / 1000,
  1 / 500,
  1 / 250,
  1 / 125,
  1 / 60,
  1 / 30,
  1 / 15,
  1 / 8,
  1 / 4,
  1 / 2,
  1,
] as const;

export const APERTURE_STOPS = [1.4, 1.8, 2.0, 2.8, 4.0, 5.6, 8.0, 11, 16] as const;

export const ISO_STOPS = [
  50, 64, 100, 125, 200, 320, 400, 640, 800, 1250, 1600, 2500, 3200,
] as const;

export const WB_STOPS = [2800, 3200, 4000, 4800, 5500, 6200, 7000, 8000] as const;

export const NATIVE_PHONE_APERTURE = 1.8;

export function formatShutterSpeed(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '1/125s';
  if (seconds >= 0.75) {
    return `${seconds.toFixed(seconds >= 2 ? 0 : 1)}s`;
  }
  const denom = Math.max(1, Math.round(1 / seconds));
  return `1/${denom}s`;
}

export function formatAperture(fStop: number): string {
  return fStop >= 10 ? `f/${Math.round(fStop)}` : `f/${fStop.toFixed(1)}`;
}

export function formatFocusPosition(pos: number): string {
  if (pos <= 0.12) return 'MACRO';
  if (pos >= 0.92) return 'INF';
  return pos.toFixed(2);
}

export function stepInTable(stops: readonly number[], current: number, delta: number): number {
  let bestIdx = 0;
  let bestDiff = Infinity;
  stops.forEach((v, idx) => {
    const d = Math.abs(v - current);
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = idx;
    }
  });
  const nextIdx = Math.max(0, Math.min(stops.length - 1, bestIdx + delta));
  return stops[nextIdx];
}

export interface DeviceExposureLimits {
  minExposureDuration: number;
  maxExposureDuration: number;
  minISO: number;
  maxISO: number;
}

/**
 * Clamp requested shutter speed (seconds) and ISO safely into the active hardware sensor bounds.
 */
export function clampManualExposureForDevice(
  requestedShutter: number,
  requestedIso: number,
  limits: DeviceExposureLimits,
): { duration: number; iso: number } {
  const minDur = limits.minExposureDuration > 0 ? limits.minExposureDuration : 1 / 8000;
  const maxDur = limits.maxExposureDuration > minDur ? limits.maxExposureDuration : 1;
  const minIso = limits.minISO > 0 ? limits.minISO : 25;
  const maxIso = limits.maxISO > minIso ? limits.maxISO : 6400;

  return {
    duration: Math.max(minDur, Math.min(maxDur, requestedShutter)),
    iso: Math.max(minIso, Math.min(maxIso, requestedIso)),
  };
}

/**
 * Computes exposure stop delta contributed by virtual aperture relative to fixed smartphone f/1.8 lens,
 * plus optical vignette & shallow-DoF edge softness cues for GPU simulation.
 */
export function computeApertureOpticalParams(aperture: number, isManual: boolean): {
  apertureEvDelta: number;
  apertureBlur: number;
  vignetteStrength: number;
} {
  if (!isManual) {
    return { apertureEvDelta: 0, apertureBlur: 0, vignetteStrength: 0 };
  }
  const safeF = Math.max(1.2, Math.min(22, aperture));
  // Each stop doubling f/1.8 -> f/3.6 reduces light by ~2 stops: log2((native/safeF)^2)
  const apertureEvDelta = Math.log2((NATIVE_PHONE_APERTURE / safeF) * (NATIVE_PHONE_APERTURE / safeF));
  // Wide aperture (f/1.4 - f/2.0) yields gentle creamy peripheral falloff; stopped down (>= f/5.6) stays crisp edge-to-edge
  const apertureBlur = safeF < 2.8 ? ((2.8 - safeF) / 1.4) * 0.65 : 0;
  const vignetteStrength = safeF <= 2.2 ? (2.4 - safeF) * 0.14 : 0;
  return {
    apertureEvDelta: Math.max(-4, Math.min(1.5, apertureEvDelta)),
    apertureBlur: Math.max(0, Math.min(1, apertureBlur)),
    vignetteStrength: Math.max(0, Math.min(0.28, vignetteStrength)),
  };
}

/**
 * Fallback EV bias on Android / devices where `supportsExposureLocking` is false,
 * combining shutter, ISO, aperture stop delta, and manual exposureBias relative to baseline (ISO 200 @ 1/125s, f/1.8).
 */
export function computeFallbackExposureBias(
  manual: {
    iso: number;
    shutterSpeed: number;
    aperture: number;
    exposureBias: number;
  },
  minBias: number,
  maxBias: number,
): number {
  const isoEv = Math.log2(Math.max(25, manual.iso) / 200);
  const shutterEv = Math.log2(Math.max(1 / 8000, manual.shutterSpeed) / (1 / 125));
  const { apertureEvDelta } = computeApertureOpticalParams(manual.aperture, true);
  const total = manual.exposureBias + isoEv + shutterEv + apertureEvDelta;
  return Math.max(minBias, Math.min(maxBias, total));
}
