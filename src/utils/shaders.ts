import { Skia, type SkRuntimeEffect } from '@shopify/react-native-skia';
import type { LutPreset } from '@/types/camera';

export interface MasterShaderUniformInput {
  lutSize: number;
  lutIntensity: number;
  warmth: number;
  contrast: number;
  exposureTrim: number;
  apertureBlur: number;
  vignetteStrength: number;
  frameWidth: number;
  frameHeight: number;
  grainAmount: number;
  grainSeed: number;
  showPeaking: number;
  showZebras: number;
  zebraPhase: number;
  bloomAmount: number;
}

/**
 * Pure SkSL shader compatible with Skia RuntimeEffect across iOS Metal & Android OpenGL/Vulkan.
 * Must be drawn via `canvas.drawRect(...)` so Skia evaluates the shader (note: `canvas.drawImage(..., paint)` ignores shaders in Skia).
 */
export const MASTER_CAMERA_SKSL = `
uniform shader src;
uniform shader lutTex;
uniform float lutSize;
uniform float lutIntensity;
uniform float warmth;
uniform float contrast;
uniform float exposureTrim;
uniform float apertureBlur;
uniform float vignetteStrength;
uniform float frameWidth;
uniform float frameHeight;
uniform float grainAmount;
uniform float grainSeed;
uniform float showPeaking;
uniform float showZebras;
uniform float zebraPhase;
uniform float bloomAmount;

float hash12(float2 p) {
  float3 p3 = fract(float3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float lumaOf(float3 c) {
  return dot(c, float3(0.2126, 0.7152, 0.0722));
}

float3 sampleLut3D(float3 color) {
  float n = max(lutSize, 2.0);
  float maxIdx = n - 1.0;
  float3 c = clamp(color, 0.0, 1.0) * maxIdx;

  float b0 = floor(c.b);
  float b1 = min(b0 + 1.0, maxIdx);
  float bFrac = c.b - b0;

  float2 coord0 = float2(b0 * n + c.r + 0.5, c.g + 0.5);
  float2 coord1 = float2(b1 * n + c.r + 0.5, c.g + 0.5);

  float3 s0 = lutTex.eval(coord0).rgb;
  float3 s1 = lutTex.eval(coord1).rgb;
  return mix(s0, s1, bFrac);
}

half4 main(float2 xy) {
  half4 orig = src.eval(xy);
  float3 rgb = orig.a > 0.001
    ? clamp(float3(orig.rgb) / float(orig.a), 0.0, 1.0)
    : float3(0.0);

  // Subtle wide-aperture peripheral softness outside the center sharp zone
  if (apertureBlur > 0.01 && frameWidth > 1.0 && frameHeight > 1.0) {
    float2 uv = float2(xy.x / frameWidth, xy.y / frameHeight) - 0.5;
    float rDist = length(uv);
    float edgeMask = smoothstep(0.18, 0.56, rDist) * apertureBlur;
    if (edgeMask > 0.01) {
      float rad = 2.5 + edgeMask * 4.5;
      float3 bSum = rgb;
      bSum += clamp(float3(src.eval(xy + float2(rad, 0.0)).rgb), 0.0, 1.0);
      bSum += clamp(float3(src.eval(xy + float2(-rad, 0.0)).rgb), 0.0, 1.0);
      bSum += clamp(float3(src.eval(xy + float2(0.0, rad)).rgb), 0.0, 1.0);
      bSum += clamp(float3(src.eval(xy + float2(0.0, -rad)).rgb), 0.0, 1.0);
      rgb = mix(rgb, bSum * 0.2, edgeMask * 0.72);
    }
  }

  // Exposure stop trim with smooth filmic highlight shoulder
  if (abs(exposureTrim) > 0.005) {
    float gain = exp2(clamp(exposureTrim, -2.5, 2.0));
    float3 gained = rgb * gain;
    float3 softKnee = gained / (1.0 + max(float3(0.0), gained - 0.72) * 0.48);
    rgb = clamp(softKnee, 0.0, 1.0);
  }

  // White-balance / GPU warmth trim
  if (abs(warmth) > 0.001) {
    rgb.r = clamp(rgb.r + warmth * 0.14, 0.0, 1.0);
    rgb.b = clamp(rgb.b - warmth * 0.14, 0.0, 1.0);
  }

  // Contrast curve
  if (abs(contrast) > 0.001) {
    float cFactor = 1.0 + contrast * 0.45;
    rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
  }

  // 3D LUT Color Grading
  if (lutIntensity > 0.001) {
    float3 graded = sampleLut3D(rgb);
    rgb = mix(rgb, graded, clamp(lutIntensity, 0.0, 1.0));
  }

  // Dreamy Pro-Mist / CineBloom highlight diffusion & atmospheric mist veil
  if (bloomAmount > 0.005 && frameWidth > 1.0 && frameHeight > 1.0) {
    float bAmt = clamp(bloomAmount, 0.0, 1.0);
    float shortEdge = min(frameWidth, frameHeight);
    float r1 = max(2.0, shortEdge * 0.011);
    float r2 = max(4.5, shortEdge * 0.026);
    float3 glowSum = float3(0.0);
    float totalW = 0.0;

    for (int k = 0; k < 8; k++) {
      float2 off;
      float w;
      if (k == 0) { off = float2(r1, r1); w = 1.0; }
      else if (k == 1) { off = float2(-r1, r1); w = 1.0; }
      else if (k == 2) { off = float2(r1, -r1); w = 1.0; }
      else if (k == 3) { off = float2(-r1, -r1); w = 1.0; }
      else if (k == 4) { off = float2(r2, 0.0); w = 0.72; }
      else if (k == 5) { off = float2(-r2, 0.0); w = 0.72; }
      else if (k == 6) { off = float2(0.0, r2); w = 0.72; }
      else { off = float2(0.0, -r2); w = 0.72; }

      float3 s = clamp(float3(src.eval(xy + off).rgb), 0.0, 1.0);
      float sl = lumaOf(s);
      float hi = smoothstep(0.28, 0.96, sl);
      float hiPow = hi * sqrt(hi);
      glowSum += s * (hiPow * w);
      totalW += w;
    }

    float3 bloomGlow = (glowSum / max(totalW, 0.001)) * (bAmt * 1.18);
    // Warm tint subtly shifts highlight halation toward creamy optical glass
    bloomGlow *= float3(1.04, 1.0, 0.94);
    rgb = clamp(1.0 - (1.0 - rgb) * (1.0 - clamp(bloomGlow, 0.0, 0.92)), 0.0, 1.0);

    float lumAfter = lumaOf(rgb);
    float veil = bAmt * 0.11 * (1.0 - lumAfter * 0.45);
    rgb = clamp(mix(rgb, float3(0.95, 0.93, 0.91), veil), 0.0, 1.0);
  }

  // Optical lens vignette when shooting wide-open
  if (vignetteStrength > 0.005 && frameWidth > 1.0 && frameHeight > 1.0) {
    float2 uv = float2(xy.x / frameWidth, xy.y / frameHeight) - 0.5;
    float vDist = length(uv);
    float vig = 1.0 - smoothstep(0.32, 0.78, vDist) * vignetteStrength;
    rgb *= vig;
  }

  // Organic midtone-weighted film grain
  if (grainAmount > 0.001) {
    float lum = lumaOf(rgb);
    float midWeight = 0.35 + 2.6 * lum * (1.0 - lum);
    float noise = hash12(xy + float2(grainSeed * 17.3, grainSeed * 43.7)) - 0.5;
    rgb = clamp(rgb + noise * grainAmount * 0.16 * midWeight, 0.0, 1.0);
  }

  // Focus Peaking overlay (preview only)
  if (showPeaking > 0.5) {
    float lL = lumaOf(float3(src.eval(xy + float2(-2.0, 0.0)).rgb));
    float lR = lumaOf(float3(src.eval(xy + float2(2.0, 0.0)).rgb));
    float lU = lumaOf(float3(src.eval(xy + float2(0.0, -2.0)).rgb));
    float lD = lumaOf(float3(src.eval(xy + float2(0.0, 2.0)).rgb));
    float edge = abs(lR - lL) + abs(lD - lU);
    if (edge > 0.20) {
      float peakMix = clamp((edge - 0.20) * 3.2, 0.0, 0.92);
      rgb = mix(rgb, float3(0.15, 0.98, 0.68), peakMix);
    }
  }

  // Clipping Zebra overlay (preview only)
  if (showZebras > 0.5) {
    float lumOut = lumaOf(rgb);
    if (lumOut > 0.94) {
      float sum = xy.x + xy.y + zebraPhase;
      float stripe = sum - 14.0 * floor(sum / 14.0);
      if (stripe < 5.0) {
        rgb = mix(rgb, float3(1.0, 0.28, 0.15), 0.80);
      }
    }
  }

  return half4(half3(rgb * float(orig.a)), orig.a);
}
`;

export function buildMasterShaderUniforms(u: MasterShaderUniformInput): number[] {
  'worklet';
  return [
    u.lutSize,
    u.lutIntensity,
    u.warmth,
    u.contrast,
    u.exposureTrim,
    u.apertureBlur,
    u.vignetteStrength,
    u.frameWidth,
    u.frameHeight,
    u.grainAmount,
    u.grainSeed,
    u.showPeaking,
    u.showZebras,
    u.zebraPhase,
    u.bloomAmount,
  ];
}

let cachedEffect: SkRuntimeEffect | null = null;

export function getMasterCameraEffect(): SkRuntimeEffect {
  if (!cachedEffect) {
    const effect = Skia.RuntimeEffect.Make(MASTER_CAMERA_SKSL);
    if (!effect) {
      throw new Error('Failed to compile SkSL Master Camera Shader');
    }
    cachedEffect = effect;
  }
  return cachedEffect;
}

/**
 * Serializes an N x N x N 3D LUT into a plain RGBA byte array (width = N*N, height = N)
 * so it can cross safely into VisionCamera's Worklet runtime via `createSynchronizable`.
 */
export function lutPresetToRgbaArray(preset: Pick<LutPreset, 'size' | 'data'>): number[] {
  const n = preset.size;
  const width = n * n;
  const height = n;
  const out = new Array<number>(width * height * 4);
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const srcIdx = ((b * n + g) * n + r) * 3;
        const x = b * n + r;
        const y = g;
        const dstIdx = (y * width + x) * 4;
        const rv = preset.data[srcIdx];
        const gv = preset.data[srcIdx + 1];
        const bv = preset.data[srcIdx + 2];
        out[dstIdx] = Math.round((rv < 0 ? 0 : rv > 1 ? 1 : rv) * 255);
        out[dstIdx + 1] = Math.round((gv < 0 ? 0 : gv > 1 ? 1 : gv) * 255);
        out[dstIdx + 2] = Math.round((bv < 0 ? 0 : bv > 1 ? 1 : bv) * 255);
        out[dstIdx + 3] = 255;
      }
    }
  }
  return out;
}
