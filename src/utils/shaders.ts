import { Skia, type SkRuntimeEffect } from '@shopify/react-native-skia';

const MASTER_CAMERA_SKSL = `
uniform shader src;
uniform shader lutTex;
uniform float lutSize;
uniform float lutIntensity;
uniform float warmth;
uniform float contrast;
uniform float grainAmount;
uniform float grainSeed;
uniform float showPeaking;
uniform float showZebras;
uniform float zebraPhase;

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

  // +0.5 places coordinate at exact pixel center; FilterMode.Linear interpolates R & G cleanly inside each slice
  float2 coord0 = float2(b0 * n + c.r + 0.5, c.g + 0.5);
  float2 coord1 = float2(b1 * n + c.r + 0.5, c.g + 0.5);

  float3 s0 = lutTex.eval(coord0).rgb;
  float3 s1 = lutTex.eval(coord1).rgb;
  return mix(s0, s1, bFrac);
}

half4 main(float2 xy) {
  half4 orig = src.eval(xy);
  float3 rgb = clamp(float3(orig.rgb), 0.0, 1.0);

  // Subtle creative contrast & warmth controls
  if (abs(warmth) > 0.001) {
    rgb.r = clamp(rgb.r + warmth * 0.10, 0.0, 1.0);
    rgb.b = clamp(rgb.b - warmth * 0.10, 0.0, 1.0);
  }
  if (abs(contrast) > 0.001) {
    float cFactor = 1.0 + contrast * 0.45;
    rgb = clamp((rgb - 0.5) * cFactor + 0.5, 0.0, 1.0);
  }

  // Real-time 3D LUT trilinear grading
  if (lutIntensity > 0.001) {
    float3 graded = sampleLut3D(rgb);
    rgb = mix(rgb, graded, clamp(lutIntensity, 0.0, 1.0));
  }

  // Organic silver-halide film grain (peaks in midtones)
  if (grainAmount > 0.001) {
    float lum = lumaOf(rgb);
    float midWeight = 0.35 + 2.6 * lum * (1.0 - lum);
    float noise = hash12(xy + float2(grainSeed * 17.3, grainSeed * 43.7)) - 0.5;
    rgb = clamp(rgb + noise * grainAmount * 0.16 * midWeight, 0.0, 1.0);
  }

  // Viewfinder-only Focus Peaking overlay (Sobel gradient edge highlight)
  if (showPeaking > 0.5) {
    float lL = lumaOf(float3(src.eval(xy + float2(-2.0, 0.0)).rgb));
    float lR = lumaOf(float3(src.eval(xy + float2(2.0, 0.0)).rgb));
    float lU = lumaOf(float3(src.eval(xy + float2(0.0, -2.0)).rgb));
    float lD = lumaOf(float3(src.eval(xy + float2(0.0, 2.0)).rgb));
    float edge = abs(lR - lL) + abs(lD - lU);
    if (edge > 0.22) {
      float peakMix = clamp((edge - 0.22) * 3.0, 0.0, 0.9);
      rgb = mix(rgb, float3(0.15, 0.98, 0.68), peakMix);
    }
  }

  // Viewfinder-only Zebra highlight clipping indicator
  if (showZebras > 0.5) {
    float lumOut = lumaOf(rgb);
    if (lumOut > 0.94) {
      float stripe = mod(xy.x + xy.y + zebraPhase, 14.0);
      if (stripe < 5.0) {
        rgb = mix(rgb, float3(1.0, 0.28, 0.15), 0.78);
      }
    }
  }

  return half4(half3(rgb), orig.a);
}
`;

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
