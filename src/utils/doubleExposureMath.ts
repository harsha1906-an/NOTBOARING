import type {
  DoubleExposureBlend,
  DoubleExposureConfig,
  FilmResponseProfile,
  TonalMaskMode,
} from '@/types/camera';

export const DEFAULT_DOUBLE_EXPOSURE_CONFIG: DoubleExposureConfig = {
  blendMode: 'analog_film',
  exposure1EV: -0.35,
  exposure2EV: -0.35,
  ghostOpacity: 0.48,
  filmProfile: 'neutral_analog',
  highlightCompression: 0.65,
  shadowDensity: 0.28,
  midtoneContrast: 0.12,
  blackPoint: 0.012,
  whitePoint: 1.0,
  masterExposureEV: 0.0,
  tonalMaskMode: 'none',
  tonalMaskStrength: 0.45,
  grainAmount: 0.22,
  grainSize: 1.15,
  halationAmount: 0.24,
  offsetX: 0,
  offsetY: 0,
  scale: 1,
  rotationDeg: 0,
};

export type RGB = [number, number, number];

/**
 * Exact IEC 61966-2-1 sRGB EOTF (gamma -> linear light).
 */
export function srgbToLinear(c: number): number {
  const x = Math.max(0, c);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/**
 * Exact IEC 61966-2-1 sRGB OETF (linear light -> gamma-encoded display sRGB).
 */
export function linearToSrgb(c: number): number {
  const x = Math.max(0, Math.min(1, c));
  return x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

export function evToMultiplier(ev: number): number {
  return Math.pow(2, Math.max(-4, Math.min(4, ev)));
}

export function linearLuma(rgb: RGB): number {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes smooth tonal weighting [w1, w2] using optional luminance-based masking without hard cutouts.
 */
export function computeTonalMaskWeights(
  l1: RGB,
  l2: RGB,
  mode: TonalMaskMode,
  strength: number,
): [number, number] {
  const s = clamp(strength, 0, 1);
  if (mode === 'none' || s <= 0.001) return [1, 1];

  const y1 = linearLuma(l1);
  const y2 = linearLuma(l2);

  if (mode === 'highlight_weighted') {
    // Frame 1 bright highlights let Frame 2 recede smoothly; shadows carry Frame 2 cleanly
    const hi1 = smoothstep(0.18, 0.85, y1);
    const w2 = 1 - s * 0.68 * hi1;
    const w1 = 1 - s * 0.18 * (1 - hi1);
    return [w1, w2];
  }

  if (mode === 'shadow_weighted') {
    // Deep shadows of Frame 1 invite Frame 2 to bloom inside them while preserving brights of Frame 1
    const shad1 = 1 - smoothstep(0.03, 0.55, y1);
    const w2 = 1 - s * 0.55 * (1 - shad1);
    const w1 = 1 + s * 0.12 * (1 - shad1);
    return [w1, w2];
  }

  // 'luminance': reciprocal tonal deference so neither exposure overwhelms midtones evenly
  const rel = clamp((y1 - y2) * 0.85, -0.5, 0.5);
  return [1 + s * 0.25 * rel, 1 - s * 0.25 * rel];
}

/**
 * Composites two EV-scaled linear-light RGB triples using authentic linear-light blending math.
 */
export function compositeLinearExposure(
  l1: RGB,
  l2: RGB,
  blend: DoubleExposureBlend,
  w1 = 1,
  w2 = 1,
): RGB {
  const a: RGB = [l1[0] * w1, l1[1] * w1, l1[2] * w1];
  const b: RGB = [l2[0] * w2, l2[1] * w2, l2[2] * w2];

  if (blend === 'additive' || blend === 'analog_film') {
    // Physical photon accumulation in linear space (unclipped intermediate sum)
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  }

  if (blend === 'screen') {
    // Generalized soft-bounded screen so linear highlights > 1 compress instead of wrapping negative
    return [0, 1, 2].map((i) => {
      const sa = clamp(a[i], 0, 1);
      const sb = clamp(b[i], 0, 1);
      const ov = Math.max(0, a[i] - 1) + Math.max(0, b[i] - 1);
      return sa + sb - sa * sb + ov * 0.35;
    }) as RGB;
  }

  if (blend === 'lighten') {
    return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])];
  }

  if (blend === 'multiply') {
    return [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
  }

  if (blend === 'soft_light') {
    return [0, 1, 2].map((i) => {
      const ca = clamp(a[i], 0, 1.5);
      const cb = clamp(b[i], 0, 1);
      return (1 - 2 * cb) * ca * ca + 2 * cb * ca;
    }) as RGB;
  }

  // 'overlay'
  return [0, 1, 2].map((i) => {
    const ca = a[i];
    const cb = b[i];
    return ca < 0.5 ? 2 * ca * cb : 1 - 2 * (1 - clamp(ca, 0, 1)) * (1 - clamp(cb, 0, 1));
  }) as RGB;
}

/**
 * Simulates silver halide film characteristic curve in linear space:
 * blackPoint -> toe shadow density -> midtone S-contrast -> smooth highlight shoulder compression -> profile tone.
 */
export function applyFilmResponseCurve(
  linearRgb: RGB,
  cfg: Pick<
    DoubleExposureConfig,
    | 'filmProfile'
    | 'highlightCompression'
    | 'shadowDensity'
    | 'midtoneContrast'
    | 'blackPoint'
    | 'whitePoint'
    | 'masterExposureEV'
  >,
): RGB {
  const masterGain = evToMultiplier(cfg.masterExposureEV);
  const comp = clamp(cfg.highlightCompression, 0, 1);
  const toe = clamp(cfg.shadowDensity, 0, 1);
  const contrast = clamp(cfg.midtoneContrast, -0.5, 0.8);
  const bp = clamp(cfg.blackPoint, 0, 0.15);
  const wp = clamp(cfg.whitePoint, 0.75, 1.35);

  const shoulderK = 0.25 + comp * 1.45;
  const gammaPow = 1.0 + contrast * 0.55;

  const out: RGB = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    let x = Math.max(0, linearRgb[i] * masterGain);
    // 1. Film toe + black point lift/density
    if (toe > 0.001) {
      x = (x * x) / (x + toe * 0.06 + 1e-6);
    }
    x = Math.max(0, x - bp);

    // 2. Photographic shoulder roll-off compressing additive energy > 1.0 cleanly into [0..1]
    const knee = (x * (1 + 0.18 * (1 - comp))) / (1 + x * shoulderK);
    // 3. White point scaling & smooth midtone contrast around linear 0.18 middle gray
    let norm = clamp(knee / wp, 0, 1);
    if (Math.abs(contrast) > 0.001) {
      const pivot = 0.18;
      norm =
        norm <= pivot
          ? pivot * Math.pow(Math.max(0, norm / pivot), gammaPow)
          : 1 - (1 - pivot) * Math.pow(Math.max(0, (1 - norm) / (1 - pivot)), gammaPow);
    }
    out[i] = clamp(norm, 0, 1);
  }

  return applyFilmColorProfile(out, cfg.filmProfile);
}

export function applyFilmColorProfile(rgb: RGB, profile: FilmResponseProfile): RGB {
  if (profile === 'ilford_bw') {
    const lum = linearLuma(rgb);
    return [lum, lum * 0.995, lum * 0.985];
  }
  if (profile === 'portra_warm') {
    const lum = linearLuma(rgb);
    const hi = smoothstep(0.35, 0.95, lum);
    return [
      clamp(rgb[0] * (1.03 + 0.04 * hi), 0, 1),
      clamp(rgb[1] * 1.005, 0, 1),
      clamp(rgb[2] * (0.95 - 0.03 * hi), 0, 1),
    ];
  }
  if (profile === 'cinestill_cool') {
    const lum = linearLuma(rgb);
    const shad = 1 - smoothstep(0.02, 0.38, lum);
    return [
      clamp(rgb[0] * (0.97 + 0.05 * (1 - shad)), 0, 1),
      clamp(rgb[1] * (1.0 + 0.015 * shad), 0, 1),
      clamp(rgb[2] * (1.02 + 0.06 * shad), 0, 1),
    ];
  }
  return rgb;
}

/**
 * Full per-pixel reference evaluation of the Double Exposure computational pipeline.
 * Used directly by unit verification tests to prove linear-light mathematics across all modes.
 */
export function evaluateDoubleExposurePixel(
  srgb1: RGB,
  srgb2: RGB,
  cfg: DoubleExposureConfig,
): RGB {
  const m1 = evToMultiplier(cfg.exposure1EV);
  const m2 = evToMultiplier(cfg.exposure2EV);

  const lin1: RGB = [srgbToLinear(srgb1[0]) * m1, srgbToLinear(srgb1[1]) * m1, srgbToLinear(srgb1[2]) * m1];
  const lin2: RGB = [srgbToLinear(srgb2[0]) * m2, srgbToLinear(srgb2[1]) * m2, srgbToLinear(srgb2[2]) * m2];

  const [w1, w2] = computeTonalMaskWeights(lin1, lin2, cfg.tonalMaskMode, cfg.tonalMaskStrength);
  const mixed = compositeLinearExposure(lin1, lin2, cfg.blendMode, w1, w2);
  const toned = applyFilmResponseCurve(mixed, cfg);

  return [linearToSrgb(toned[0]), linearToSrgb(toned[1]), linearToSrgb(toned[2])];
}

export function blendModeToInt(mode: DoubleExposureBlend): number {
  switch (mode) {
    case 'analog_film':
      return 0;
    case 'additive':
      return 1;
    case 'screen':
      return 2;
    case 'lighten':
      return 3;
    case 'multiply':
      return 4;
    case 'soft_light':
      return 5;
    case 'overlay':
      return 6;
  }
}

export function tonalMaskModeToInt(mode: TonalMaskMode): number {
  switch (mode) {
    case 'none':
      return 0;
    case 'luminance':
      return 1;
    case 'highlight_weighted':
      return 2;
    case 'shadow_weighted':
      return 3;
  }
}

export function filmProfileToInt(profile: FilmResponseProfile): number {
  switch (profile) {
    case 'neutral_analog':
      return 0;
    case 'portra_warm':
      return 1;
    case 'cinestill_cool':
      return 2;
    case 'ilford_bw':
      return 3;
  }
}
