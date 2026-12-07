import { Skia, type SkRuntimeEffect } from '@shopify/react-native-skia';
import type { DoubleExposureConfig } from '@/types/camera';
import {
  blendModeToInt,
  evToMultiplier,
  filmProfileToInt,
  tonalMaskModeToInt,
} from '@/utils/doubleExposureMath';

export interface DoubleExposureShaderUniformInput {
  outWidth: number;
  outHeight: number;
  src1Width: number;
  src1Height: number;
  src2Width: number;
  src2Height: number;
  blendMode: number;
  exp1Mult: number;
  exp2Mult: number;
  masterMult: number;
  filmProfile: number;
  highlightCompression: number;
  shadowDensity: number;
  midtoneContrast: number;
  blackPoint: number;
  whitePoint: number;
  tonalMaskMode: number;
  tonalMaskStrength: number;
  grainAmount: number;
  grainSize: number;
  grainSeed: number;
  halationAmount: number;
  offsetX: number;
  offsetY: number;
  scale: number;
  rotationRad: number;
}

/**
 * Pure SkSL linear-light Double Exposure compositor.
 * Matches the mathematical pipeline of iOS Metal `DoubleExposureEngine.swift` for cross-platform parity.
 */
export const DOUBLE_EXPOSURE_SKSL = `
uniform shader src1;
uniform shader src2;

uniform float outWidth;
uniform float outHeight;
uniform float src1Width;
uniform float src1Height;
uniform float src2Width;
uniform float src2Height;
uniform float blendMode;
uniform float exp1Mult;
uniform float exp2Mult;
uniform float masterMult;
uniform float filmProfile;
uniform float highlightCompression;
uniform float shadowDensity;
uniform float midtoneContrast;
uniform float blackPoint;
uniform float whitePoint;
uniform float tonalMaskMode;
uniform float tonalMaskStrength;
uniform float grainAmount;
uniform float grainSize;
uniform float grainSeed;
uniform float halationAmount;
uniform float offsetX;
uniform float offsetY;
uniform float scale;
uniform float rotationRad;

float srgbToLin(float c) {
  float x = max(0.0, c);
  return x <= 0.04045 ? (x / 12.92) : pow((x + 0.055) / 1.055, 2.4);
}

float3 srgbToLin3(float3 c) {
  return float3(srgbToLin(c.r), srgbToLin(c.g), srgbToLin(c.b));
}

float linToSrgb(float c) {
  float x = clamp(c, 0.0, 1.0);
  return x <= 0.0031308 ? (12.92 * x) : (1.055 * pow(x, 1.0 / 2.4) - 0.055);
}

float3 linToSrgb3(float3 c) {
  return float3(linToSrgb(c.r), linToSrgb(c.g), linToSrgb(c.b));
}

float lumaLin(float3 c) {
  return dot(c, float3(0.2126, 0.7152, 0.0722));
}

float hash12(float2 p) {
  float3 p3 = fract(float3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float3 sampleSrc2Linear(float2 outXY) {
  float2 uv = float2(outXY.x / max(outWidth, 1.0), outXY.y / max(outHeight, 1.0));
  float2 p2 = float2(uv.x * src2Width, uv.y * src2Height);
  half4 h = src2.eval(p2);
  float3 srgb = h.a > 0.001 ? clamp(float3(h.rgb) / float(h.a), 0.0, 1.0) : float3(0.0);
  return srgbToLin3(srgb) * exp2Mult;
}

float3 sampleSrc1Linear(float2 outXY, out float validMask) {
  float2 center = float2(outWidth * 0.5, outHeight * 0.5);
  float2 rel = outXY - center - float2(offsetX * outWidth, offsetY * outHeight);
  float c = cos(-rotationRad);
  float s = sin(-rotationRad);
  float2 rot = float2(rel.x * c - rel.y * s, rel.x * s + rel.y * c);
  float invScale = 1.0 / max(scale, 0.25);
  float2 regOut = rot * invScale + center;

  // Aspect-cover map from output rect into src1 rect without distortion
  float outAsp = outWidth / max(outHeight, 1.0);
  float s1Asp = src1Width / max(src1Height, 1.0);
  float fitScale = outAsp > s1Asp
    ? (src1Width / max(outWidth, 1.0))
    : (src1Height / max(outHeight, 1.0));
  float2 s1Center = float2(src1Width * 0.5, src1Height * 0.5);
  float2 p1 = (regOut - center) * fitScale + s1Center;

  if (p1.x < 0.0 || p1.y < 0.0 || p1.x >= src1Width || p1.y >= src1Height) {
    validMask = 0.0;
    return float3(0.0);
  }
  validMask = 1.0;
  half4 h = src1.eval(p1);
  float3 srgb = h.a > 0.001 ? clamp(float3(h.rgb) / float(h.a), 0.0, 1.0) : float3(0.0);
  return srgbToLin3(srgb) * exp1Mult;
}

float3 applyComposite(float3 l1, float3 l2, float w1, float w2) {
  float3 a = l1 * w1;
  float3 b = l2 * w2;
  if (blendMode < 1.5) {
    // 0 = analog_film, 1 = additive
    return a + b;
  }
  if (blendMode < 2.5) {
    // 2 = screen (soft overflow above 1.0)
    float3 sa = clamp(a, 0.0, 1.0);
    float3 sb = clamp(b, 0.0, 1.0);
    float3 ov = max(float3(0.0), a - 1.0) + max(float3(0.0), b - 1.0);
    return sa + sb - sa * sb + ov * 0.35;
  }
  if (blendMode < 3.5) {
    // 3 = lighten
    return max(a, b);
  }
  if (blendMode < 4.5) {
    // 4 = multiply
    return a * b;
  }
  if (blendMode < 5.5) {
    // 5 = soft_light
    float3 ca = clamp(a, 0.0, 1.5);
    float3 cb = clamp(b, 0.0, 1.0);
    return (1.0 - 2.0 * cb) * ca * ca + 2.0 * cb * ca;
  }
  // 6 = overlay
  float3 lo = 2.0 * a * b;
  float3 hi = 1.0 - 2.0 * (1.0 - clamp(a, 0.0, 1.0)) * (1.0 - clamp(b, 0.0, 1.0));
  return float3(
    a.r < 0.5 ? lo.r : hi.r,
    a.g < 0.5 ? lo.g : hi.g,
    a.b < 0.5 ? lo.b : hi.b
  );
}

half4 main(float2 xy) {
  float m1 = 1.0;
  float3 l1 = sampleSrc1Linear(xy, m1);
  float3 l2 = sampleSrc2Linear(xy);

  // Subtle luminance-based tonal masking
  float w1 = 1.0;
  float w2 = 1.0;
  float maskAmt = clamp(tonalMaskStrength, 0.0, 1.0) * m1;
  if (tonalMaskMode > 0.5 && maskAmt > 0.001) {
    float y1 = lumaLin(l1);
    float y2 = lumaLin(l2);
    if (tonalMaskMode < 1.5) {
      float rel = clamp((y1 - y2) * 0.85, -0.5, 0.5);
      w1 = 1.0 + maskAmt * 0.25 * rel;
      w2 = 1.0 - maskAmt * 0.25 * rel;
    } else if (tonalMaskMode < 2.5) {
      float hi1 = smoothstep(0.18, 0.85, y1);
      w2 = 1.0 - maskAmt * 0.68 * hi1;
      w1 = 1.0 - maskAmt * 0.18 * (1.0 - hi1);
    } else {
      float shad1 = 1.0 - smoothstep(0.03, 0.55, y1);
      w2 = 1.0 - maskAmt * 0.55 * (1.0 - shad1);
      w1 = 1.0 + maskAmt * 0.12 * (1.0 - shad1);
    }
  }
  w1 *= m1;

  float3 combined = applyComposite(l1, l2, w1, w2);

  // Controlled film halation around super-bright regions
  if (halationAmount > 0.005 && outWidth > 1.0 && outHeight > 1.0) {
    float hAmt = clamp(halationAmount, 0.0, 1.0);
    float shortEdge = min(outWidth, outHeight);
    float r = max(2.5, shortEdge * 0.012);
    float3 hGlow = float3(0.0);
    float tot = 0.0;
    for (int k = 0; k < 4; k++) {
      float2 off = k == 0 ? float2(r, r) : (k == 1 ? float2(-r, r) : (k == 2 ? float2(r, -r) : float2(-r, -r)));
      float mv = 1.0;
      float3 nb1 = sampleSrc1Linear(xy + off, mv);
      float3 nb2 = sampleSrc2Linear(xy + off);
      float3 nb = nb1 * mv + nb2;
      float nl = lumaLin(nb);
      float hi = smoothstep(0.55, 1.8, nl);
      hGlow += nb * hi;
      tot += 1.0;
    }
    combined += (hGlow / tot) * float3(1.0, 0.42, 0.16) * (hAmt * 0.28);
  }

  // Film Response Stage: master EV -> Toe -> Black point -> Shoulder -> White point -> Midtone S-contrast
  float shoulderK = 0.25 + clamp(highlightCompression, 0.0, 1.0) * 1.45;
  float toeAmt = clamp(shadowDensity, 0.0, 1.0);
  float bp = clamp(blackPoint, 0.0, 0.15);
  float wp = clamp(whitePoint, 0.75, 1.35);
  float gammaPow = 1.0 + clamp(midtoneContrast, -0.5, 0.8) * 0.55;

  float3 x = max(float3(0.0), combined * masterMult);
  if (toeAmt > 0.001) {
    x = (x * x) / (x + toeAmt * 0.06 + 0.00001);
  }
  x = max(float3(0.0), x - bp);
  float3 knee = (x * (1.0 + 0.18 * (1.0 - clamp(highlightCompression, 0.0, 1.0)))) / (1.0 + x * shoulderK);
  float3 norm = clamp(knee / wp, 0.0, 1.0);

  if (abs(midtoneContrast) > 0.001) {
    float p = 0.18;
    norm = float3(
      norm.r <= p ? p * pow(max(0.0, norm.r / p), gammaPow) : 1.0 - (1.0 - p) * pow(max(0.0, (1.0 - norm.r) / (1.0 - p)), gammaPow),
      norm.g <= p ? p * pow(max(0.0, norm.g / p), gammaPow) : 1.0 - (1.0 - p) * pow(max(0.0, (1.0 - norm.g) / (1.0 - p)), gammaPow),
      norm.b <= p ? p * pow(max(0.0, norm.b / p), gammaPow) : 1.0 - (1.0 - p) * pow(max(0.0, (1.0 - norm.b) / (1.0 - p)), gammaPow)
    );
  }

  // Film Tone Color Profile
  if (filmProfile > 2.5) {
    float lum = lumaLin(norm);
    norm = float3(lum, lum * 0.995, lum * 0.985);
  } else if (filmProfile > 1.5) {
    float lum = lumaLin(norm);
    float shad = 1.0 - smoothstep(0.02, 0.38, lum);
    norm = clamp(norm * float3(0.97 + 0.05 * (1.0 - shad), 1.0 + 0.015 * shad, 1.02 + 0.06 * shad), 0.0, 1.0);
  } else if (filmProfile > 0.5) {
    float lum = lumaLin(norm);
    float hi = smoothstep(0.35, 0.95, lum);
    norm = clamp(norm * float3(1.03 + 0.04 * hi, 1.005, 0.95 - 0.03 * hi), 0.0, 1.0);
  }

  // Stochastic resolution-aware film grain in linear space
  if (grainAmount > 0.001) {
    float gStep = max(1.0, outWidth / (1200.0 / max(grainSize, 0.4)));
    float2 gCoord = floor(xy / gStep);
    float lum = lumaLin(norm);
    float midW = 0.28 + 2.4 * lum * (1.0 - lum);
    float n = hash12(gCoord + float2(grainSeed * 19.3, grainSeed * 47.1)) - 0.5;
    norm = clamp(norm + n * clamp(grainAmount, 0.0, 1.0) * 0.095 * midW, 0.0, 1.0);
  }

  return half4(half3(linToSrgb3(norm)), 1.0);
}
`;

export function buildDoubleExposureUniforms(
  outW: number,
  outH: number,
  s1W: number,
  s1H: number,
  s2W: number,
  s2H: number,
  cfg: DoubleExposureConfig,
  grainSeed: number,
): number[] {
  return [
    outW,
    outH,
    s1W,
    s1H,
    s2W,
    s2H,
    blendModeToInt(cfg.blendMode),
    evToMultiplier(cfg.exposure1EV),
    evToMultiplier(cfg.exposure2EV),
    evToMultiplier(cfg.masterExposureEV),
    filmProfileToInt(cfg.filmProfile),
    cfg.highlightCompression,
    cfg.shadowDensity,
    cfg.midtoneContrast,
    cfg.blackPoint,
    cfg.whitePoint,
    tonalMaskModeToInt(cfg.tonalMaskMode),
    cfg.tonalMaskStrength,
    cfg.grainAmount,
    cfg.grainSize,
    grainSeed,
    cfg.halationAmount,
    cfg.offsetX,
    cfg.offsetY,
    cfg.scale,
    (cfg.rotationDeg * Math.PI) / 180,
  ];
}

let cachedDoubleEffect: SkRuntimeEffect | null = null;

export function getDoubleExposureEffect(): SkRuntimeEffect {
  if (!cachedDoubleEffect) {
    const eff = Skia.RuntimeEffect.Make(DOUBLE_EXPOSURE_SKSL);
    if (!eff) {
      throw new Error('Failed to compile DOUBLE_EXPOSURE_SKSL.');
    }
    cachedDoubleEffect = eff;
  }
  return cachedDoubleEffect;
}
