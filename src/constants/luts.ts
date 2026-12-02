import type { LutPreset } from '@/types/camera';
import { generateProceduralLut } from '@/utils/cubeParser';

const LUT_SIZE = 17;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function sCurve(v: number, strength: number): number {
  const s = smoothstep(0, 1, clamp01(v));
  return v + (s - v) * strength;
}

function luma(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function saturate(r: number, g: number, b: number, amount: number): [number, number, number] {
  const y = luma(r, g, b);
  return [mix(y, r, amount), mix(y, g, amount), mix(y, b, amount)];
}

export const BUILTIN_LUTS: LutPreset[] = [
  {
    id: 'superraw-natural',
    name: 'SuperRaw',
    author: '!Camera Core',
    description: 'Clean neutral filmic shoulder with zero digital oversharpening.',
    badge: 'RAW',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => [
      sCurve(r, 0.14),
      sCurve(g, 0.14),
      sCurve(b, 0.12),
    ]),
  },
  {
    id: 'polaroid-sx70',
    name: 'Polaroid SX-70',
    author: 'Instant 72',
    description: 'Creamy vintage instant film with lifted mint-cyan shadows and warm ivory highlights.',
    badge: 'SX70',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 0.86);
      const y = luma(sr, sg, sb);
      const low = 1 - smoothstep(0.05, 0.52, y);
      const high = smoothstep(0.45, 1.0, y);
      const outR = 0.058 + sCurve(sr, 0.24) * 0.87 - low * 0.014 + high * 0.065;
      const outG = 0.062 + sCurve(sg, 0.22) * 0.88 + low * 0.022 + high * 0.035;
      const outB = 0.058 + sCurve(sb, 0.2) * 0.85 + low * 0.032 - high * 0.05;
      return [outR, outG, outB];
    }),
  },
  {
    id: 'polaroid-600',
    name: 'Polaroid 600',
    author: 'Instant 81',
    description: 'Retro 80s integral Polaroid with signature magenta shadow veil and warm golden glow.',
    badge: 'P600',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 0.94);
      const y = luma(sr, sg, sb);
      const low = 1 - smoothstep(0.0, 0.45, y);
      const high = smoothstep(0.55, 1.0, y);
      const outR = 0.065 + sCurve(sr, 0.28) * 0.88 + low * 0.032 + high * 0.04;
      const outG = 0.058 + sCurve(sg, 0.24) * 0.89 - low * 0.012 + high * 0.025;
      const outB = 0.065 + sCurve(sb, 0.22) * 0.86 + low * 0.036 - high * 0.04;
      return [outR, outG, outB];
    }),
  },
  {
    id: 'polaroid-spectra',
    name: 'Instant Fade',
    author: 'Spectra 86',
    description: 'Washed-out sun-faded Polaroid border look with olive lows and soft peach whites.',
    badge: 'SPEC',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 0.72);
      const y = luma(sr, sg, sb);
      const warm = smoothstep(0.3, 1.0, y);
      return [
        0.08 + sr * 0.82 + warm * 0.05,
        0.08 + sg * 0.82 + warm * 0.025,
        0.065 + sb * 0.78 - warm * 0.045,
      ];
    }),
  },
  {
    id: 'kodak-portra-400',
    name: 'Portra 400',
    author: 'Color Neg',
    description: 'Luminous skin tones, airy warm highlights, and fine smooth shadow latitude.',
    badge: 'P400',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const [sr, sg, sb] = saturate(r, g, b, 1.08);
      const skinPull = smoothstep(0.15, 0.85, r - b * 0.5);
      return [
        clamp01(0.015 + sCurve(sr, 0.2) * 0.96 + skinPull * 0.025),
        clamp01(0.015 + sCurve(sg, 0.19) * 0.955 + y * 0.012),
        clamp01(0.02 + sCurve(sb, 0.16) * 0.92 - y * 0.018),
      ];
    }),
  },
  {
    id: 'analog-gold',
    name: 'Kodak Gold 200',
    author: 'Rochester 200',
    description: 'Sun-drenched amber warmth, vibrant reds, and nostalgic summer grain energy.',
    badge: 'GOLD',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 1.12);
      const y = luma(sr, sg, sb);
      const warm = 0.055 * smoothstep(0.18, 0.92, y);
      return [
        sCurve(sr, 0.28) + warm + 0.02,
        sCurve(sg, 0.25) + warm * 0.52,
        sCurve(sb, 0.2) - warm * 0.75 + 0.025 * (1 - y),
      ];
    }),
  },
  {
    id: 'kodachrome-64',
    name: 'Kodachrome 64',
    author: 'Slide Archive',
    description: 'Iconic 1960s archival reversal film: crimson punch, deep cobalt skies, crisp contrast.',
    badge: 'K64',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 1.24);
      const warmRed = Math.max(0, sr - sg * 0.5 - sb * 0.4) * 0.12;
      const y = luma(sr, sg, sb);
      return [
        sCurve(sr * 0.98 + warmRed, 0.44),
        sCurve(sg * 0.97 + 0.008 * y, 0.4),
        sCurve(sb * 1.02 - warmRed * 0.4, 0.46),
      ];
    }),
  },
  {
    id: 'cine-teal',
    name: 'Cine 800T',
    author: 'Tungsten Night',
    description: 'Tungsten motion-picture negative with cool cyan-blue night shadows and warm practicals.',
    badge: '800T',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const [br, bg, bb] = saturate(r, g, b, 1.16);
      const coolLow = (1 - smoothstep(0, 0.55, y)) * 0.085;
      const warmHigh = smoothstep(0.52, 1.0, y) * 0.06;
      return [
        sCurve(br, 0.38) - coolLow * 0.75 + warmHigh,
        sCurve(bg, 0.35) + coolLow * 0.25 + warmHigh * 0.3,
        sCurve(bb, 0.34) + coolLow - warmHigh * 0.8,
      ];
    }),
  },
  {
    id: 'kodak-2383',
    name: 'Cinema 2383',
    author: '35mm Print',
    description: 'Theatrical 35mm print film LUT: ink-deep shadows, teal-emerald mids, golden highlights.',
    badge: '2383',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const [sr, sg, sb] = saturate(r, g, b, 1.1);
      const low = 1 - smoothstep(0.05, 0.48, y);
      const high = smoothstep(0.45, 0.95, y);
      return [
        sCurve(sr, 0.55) - low * 0.04 + high * 0.055,
        sCurve(sg, 0.52) + low * 0.015 + high * 0.025,
        sCurve(sb, 0.5) + low * 0.035 - high * 0.065,
      ];
    }),
  },
  {
    id: 'bleach-bypass',
    name: 'Bleach Bypass',
    author: 'Silver Retention',
    description: 'Gritty 35mm lab silver-retention look: harsh micro-contrast and steely desaturated color.',
    badge: 'SLVR',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const [sr, sg, sb] = saturate(r, g, b, 0.42);
      const punch = sCurve(y, 0.78);
      const blend = 0.55;
      return [
        mix(sCurve(sr, 0.6), punch * 0.98, blend),
        mix(sCurve(sg, 0.6), punch * 0.99, blend),
        mix(sCurve(sb, 0.6), punch * 1.02, blend),
      ];
    }),
  },
  {
    id: 'teal-orange-35mm',
    name: 'Technicolor 2-Strip',
    author: 'Vintage Cine',
    description: 'Classic 1930s two-strip dye transfer separating emerald-cyan blues and coral reds.',
    badge: '2STR',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const cool = (g + b) * 0.5;
      const tr = sCurve(mix(r, Math.max(r, g * 0.8), 0.25) * 1.06, 0.36);
      const tg = sCurve(mix(g, cool, 0.48), 0.34);
      const tb = sCurve(mix(b, cool, 0.62) * 0.95, 0.34);
      return [tr, tg, tb];
    }),
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    author: '!Camera Studio',
    description: 'Signature !(Not Boring) deep teal-slate shadows paired with warm amber highlights.',
    badge: '!CUR',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = luma(r, g, b);
      const shadowW = Math.max(0, 1 - y * 2.0);
      const highW = Math.max(0, (y - 0.42) * 1.8);
      return [
        sCurve(r, 0.34) - shadowW * 0.05 + highW * 0.055,
        sCurve(g, 0.32) + shadowW * 0.015 + highW * 0.02,
        sCurve(b, 0.28) + shadowW * 0.06 - highW * 0.065,
      ];
    }),
  },
  {
    id: 'velvia-pop',
    name: 'Velvia 50',
    author: 'Reversal 50',
    description: 'Electric saturation, deep velvety shadows, and vivid landscape contrast.',
    badge: 'V50',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 1.38);
      return [sCurve(sr, 0.46), sCurve(sg, 0.46), sCurve(sb, 0.46)];
    }),
  },
  {
    id: 'fuji-pro-400h',
    name: 'Pro 400H',
    author: 'Pastel Green',
    description: 'Luminous cool-mint foliage, porcelain skin tones, and airy highlight bloom.',
    badge: '400H',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const [sr, sg, sb] = saturate(r, g, b, 0.92);
      const y = luma(sr, sg, sb);
      const low = 1 - smoothstep(0.0, 0.5, y);
      return [
        0.025 + sCurve(sr, 0.16) * 0.94 - low * 0.01,
        0.03 + sCurve(sg, 0.18) * 0.96 + low * 0.022,
        0.03 + sCurve(sb, 0.16) * 0.94 + low * 0.018,
      ];
    }),
  },
  {
    id: 'mono-tokyo',
    name: 'Mono Tokyo',
    author: 'AgBr 400',
    description: 'Pushed 400-speed street monochrome with red-filter sky drama and selenium shadows.',
    badge: 'B&W',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = 0.31 * r + 0.58 * g + 0.11 * b;
      const contrast = sCurve(Math.max(0, (y - 0.02) / 0.98), 0.64);
      return [contrast * 0.99, contrast * 0.995, Math.min(1, contrast * 1.02 + 0.005)];
    }),
  },
  {
    id: 'mono-expired',
    name: 'Mono Expired',
    author: 'Champagne Fade',
    description: 'Faded matte blacks and warm champagne silver-halide emulsion from expired roll.',
    badge: 'FADE',
    size: LUT_SIZE,
    data: generateProceduralLut(LUT_SIZE, (r, g, b) => {
      const y = 0.25 * r + 0.62 * g + 0.13 * b;
      const toned = sCurve(y, 0.22);
      const lifted = 0.06 + toned * 0.87;
      return [
        Math.min(1, lifted * 1.045 + 0.014),
        Math.min(1, lifted * 1.01 + 0.006),
        lifted * 0.92,
      ];
    }),
  },
];
