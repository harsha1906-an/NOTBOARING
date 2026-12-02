import type { LutPreset } from '@/types/camera';
import { generateProceduralLut } from '@/utils/cubeParser';

const LUT_SIZE = 17;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sCurve(v: number, strength: number): number {
  const s = smoothstep(0, 1, v);
  return v + (s - v) * strength;
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export const BUILTIN_LUTS: LutPreset[] = [
  {
    id: 'superraw-natural',
    name: 'SuperRaw',
    author: 'Unbound Core',
    description: 'Clean filmic tone curve with natural highlights and zero AI oversharpening.',
    badge: 'RAW',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      // Gentle filmic shoulder & subtle toe without clipping shadows
      const cr = sCurve(r, 0.14);
      const cg = sCurve(g, 0.14);
      const cb = sCurve(b, 0.12);
      return [cr, cg, cb];
    }),
  },
  {
    id: 'mono-tokyo',
    name: 'Mono Tokyo',
    author: 'AgBr Inspired',
    description: 'High-contrast street monochrome inspired by pushed 400-speed Tokyo film.',
    badge: 'B&W',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      // Slightly red-filtered panchromatic B&W weighting for dramatic skies
      const y = 0.29 * r + 0.59 * g + 0.12 * b;
      const contrast = sCurve(Math.max(0, (y - 0.02) / 0.98), 0.58);
      // Cool selenium-silver shadow hint
      const sr = contrast * 0.99;
      const sg = contrast * 0.995;
      const sb = Math.min(1, contrast * 1.015 + 0.005);
      return [sr, sg, sb];
    }),
  },
  {
    id: 'mono-expired',
    name: 'Mono Expired',
    author: 'AgBr Inspired',
    description: 'Lifted matte blacks and warm silver-halide fade from aged film stock.',
    badge: 'FADE',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = 0.25 * r + 0.62 * g + 0.13 * b;
      const toned = sCurve(y, 0.22);
      const lifted = 0.055 + toned * 0.89;
      return [
        Math.min(1, lifted * 1.035 + 0.012),
        Math.min(1, lifted * 1.005 + 0.005),
        lifted * 0.94,
      ];
    }),
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    author: 'Editorial Lab',
    description: 'Deep teal-slate shadows paired with crisp amber highlights.',
    badge: 'CINE',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const shadowW = Math.max(0, 1 - y * 2.1);
      const highW = Math.max(0, (y - 0.45) * 1.8);
      const cr = sCurve(r, 0.32) - shadowW * 0.045 + highW * 0.045;
      const cg = sCurve(g, 0.3) + shadowW * 0.012 + highW * 0.015;
      const cb = sCurve(b, 0.26) + shadowW * 0.05 - highW * 0.055;
      return [cr, cg, cb];
    }),
  },
  {
    id: 'analog-gold',
    name: 'Analog Gold',
    author: 'Unbound Film',
    description: 'Sun-drenched golden highlights, lush greens, and nostalgic warmth.',
    badge: '200',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const warm = 0.045 * smoothstep(0.2, 0.9, y);
      const cr = sCurve(r, 0.25) + warm + 0.02;
      const cg = sCurve(g, 0.22) + warm * 0.55;
      const cb = sCurve(b, 0.18) - warm * 0.7 + 0.025 * (1 - y);
      return [cr, cg, cb];
    }),
  },
  {
    id: 'cine-teal',
    name: 'Cine 800T',
    author: 'Tungsten Night',
    description: 'Tungsten night-street look with cyan shadows and glowing warm practicals.',
    badge: '800T',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const satBoost = 1.15;
      const br = mix(y, r, satBoost);
      const bg = mix(y, g, satBoost);
      const bb = mix(y, b, satBoost);
      const coolLow = (1 - smoothstep(0, 0.55, y)) * 0.07;
      const warmHigh = smoothstep(0.55, 1.0, y) * 0.05;
      return [
        sCurve(br, 0.38) - coolLow * 0.7 + warmHigh,
        sCurve(bg, 0.35) + coolLow * 0.25 + warmHigh * 0.35,
        sCurve(bb, 0.34) + coolLow - warmHigh * 0.75,
      ];
    }),
  },
  {
    id: 'velvia-pop',
    name: 'Slide Pop',
    author: 'Reversal 50',
    description: 'Rich slide-film saturation, deep shadows, and vivid micro-contrast.',
    badge: '50D',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const boost = 1.32;
      const sr = mix(y, r, boost);
      const sg = mix(y, g, boost);
      const sb = mix(y, b, boost);
      return [sCurve(sr, 0.42), sCurve(sg, 0.42), sCurve(sb, 0.42)];
    }),
  },
];
