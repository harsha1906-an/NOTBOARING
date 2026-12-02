import { AlphaType, ColorType, Skia, type SkImage } from '@shopify/react-native-skia';
import type { LutPreset } from '@/types/camera';

export interface ParsedCubeLut {
  title: string;
  size: number;
  data: Float32Array;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Parses an Adobe/Resolve `.cube` 3D LUT string into normalized [0..1] RGB triplets.
 * Supports 17, 32, 33, and 64 cube sizes and automatically downsamples >33 to 33
 * so GPU 2D strip textures stay fast and within mobile max-texture limits.
 */
export function parseCubeLutText(content: string, fallbackName = 'Custom LUT'): ParsedCubeLut {
  const lines = content.split(/\r?\n/);
  let title = fallbackName;
  let size = 0;
  let domainMin: [number, number, number] = [0, 0, 0];
  let domainMax: [number, number, number] = [1, 1, 1];
  const rawValues: number[] = [];

  for (const rawLine of lines) {
    const commentIdx = rawLine.indexOf('#');
    const line = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!line) continue;

    if (line.startsWith('TITLE')) {
      const m = /^TITLE\s+"?([^"]+)"?/.exec(line);
      if (m?.[1]) title = m[1].trim();
      continue;
    }
    if (line.startsWith('LUT_3D_SIZE')) {
      const parts = line.split(/\s+/);
      size = parseInt(parts[1] ?? '0', 10);
      continue;
    }
    if (line.startsWith('LUT_1D_SIZE')) {
      throw new Error('1D .cube LUTs are not supported; please import a 3D .cube LUT.');
    }
    if (line.startsWith('DOMAIN_MIN')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) {
        domainMin = [p[0], p[1], p[2]];
      }
      continue;
    }
    if (line.startsWith('DOMAIN_MAX')) {
      const p = line.split(/\s+/).slice(1).map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) {
        domainMax = [p[0], p[1], p[2]];
      }
      continue;
    }
    if (/^[A-Z_]+/.test(line)) continue;

    const parts = line.split(/\s+/);
    if (parts.length >= 3) {
      const r = Number(parts[0]);
      const g = Number(parts[1]);
      const b = Number(parts[2]);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        const spanR = domainMax[0] - domainMin[0] || 1;
        const spanG = domainMax[1] - domainMin[1] || 1;
        const spanB = domainMax[2] - domainMin[2] || 1;
        rawValues.push(
          clamp01((r - domainMin[0]) / spanR),
          clamp01((g - domainMin[1]) / spanG),
          clamp01((b - domainMin[2]) / spanB),
        );
      }
    }
  }

  if (size < 2) {
    const inferred = Math.round(Math.cbrt(rawValues.length / 3));
    if (inferred >= 2 && inferred * inferred * inferred * 3 === rawValues.length) {
      size = inferred;
    } else {
      throw new Error('Invalid .cube file: missing LUT_3D_SIZE.');
    }
  }

  const expectedLen = size * size * size * 3;
  if (rawValues.length < expectedLen) {
    throw new Error(
      `Corrupted .cube file: expected ${size}^3 (${expectedLen / 3}) entries, got ${rawValues.length / 3}.`,
    );
  }

  let data = new Float32Array(rawValues.slice(0, expectedLen));

  // Downsample large 64^3 cubes to 33^3 so 33*33=1089px strip fits comfortably on every mobile GPU
  if (size > 33) {
    const target = 33;
    const downsampled = new Float32Array(target * target * target * 3);
    for (let b = 0; b < target; b++) {
      const sb = Math.round((b / (target - 1)) * (size - 1));
      for (let g = 0; g < target; g++) {
        const sg = Math.round((g / (target - 1)) * (size - 1));
        for (let r = 0; r < target; r++) {
          const sr = Math.round((r / (target - 1)) * (size - 1));
          const srcIdx = ((sb * size + sg) * size + sr) * 3;
          const dstIdx = ((b * target + g) * target + r) * 3;
          downsampled[dstIdx] = data[srcIdx];
          downsampled[dstIdx + 1] = data[srcIdx + 1];
          downsampled[dstIdx + 2] = data[srcIdx + 2];
        }
      }
    }
    data = downsampled;
    size = target;
  }

  return { title, size, data };
}

/**
 * Generates an N x N x N 3D LUT analytically from a per-pixel color transform.
 */
export function generateProceduralLut(
  size: number,
  transform: (r: number, g: number, b: number) => [number, number, number],
): Float32Array {
  const data = new Float32Array(size * size * size * 3);
  const denom = size - 1;
  let idx = 0;
  for (let bi = 0; bi < size; bi++) {
    const b = bi / denom;
    for (let gi = 0; gi < size; gi++) {
      const g = gi / denom;
      for (let ri = 0; ri < size; ri++) {
        const r = ri / denom;
        const [or, og, ob] = transform(r, g, b);
        data[idx++] = clamp01(or);
        data[idx++] = clamp01(og);
        data[idx++] = clamp01(ob);
      }
    }
  }
  return data;
}

/**
 * Packs an N x N x N 3D LUT into a 2D RGBA_8888 strip SkImage of width (N * N) and height N.
 * X coordinate = blueSlice * N + redIndex, Y coordinate = greenIndex.
 * This allows exact GPU trilinear interpolation in Skia RuntimeEffect without sampler3D.
 */
export function buildLutStripImage(preset: Pick<LutPreset, 'size' | 'data'>): SkImage | null {
  const n = preset.size;
  const width = n * n;
  const height = n;
  const pixels = new Uint8Array(width * height * 4);

  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const srcIdx = ((b * n + g) * n + r) * 3;
        const x = b * n + r;
        const y = g;
        const dstIdx = (y * width + x) * 4;
        pixels[dstIdx] = Math.round(clamp01(preset.data[srcIdx]) * 255);
        pixels[dstIdx + 1] = Math.round(clamp01(preset.data[srcIdx + 1]) * 255);
        pixels[dstIdx + 2] = Math.round(clamp01(preset.data[srcIdx + 2]) * 255);
        pixels[dstIdx + 3] = 255;
      }
    }
  }

  const skData = Skia.Data.fromBytes(pixels);
  return Skia.Image.MakeImage(
    {
      width,
      height,
      alphaType: AlphaType.Opaque,
      colorType: ColorType.RGBA_8888,
    },
    skData,
    width * 4,
  );
}
