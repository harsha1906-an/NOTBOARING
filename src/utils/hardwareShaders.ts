import { Skia, type SkRuntimeEffect } from '@shopify/react-native-skia';

const KNURLED_WHEEL_SKSL = `
uniform float2 uSize;
uniform float uAngle;
uniform float uTeeth;
uniform float uIsVertical;
uniform float3 uWheelColor;
uniform float3 uWheelDark;
uniform float3 uBodyColor;
uniform float3 uPocketColor;
uniform float2 uLight;

float sdRoundBox(float2 p, float2 b, float r) {
  float2 q = abs(p) - b + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// Crisp trapezoidal gear tooth height [0..1] and analytical slope
float2 gearTooth(float phase) {
  // phase in [0..1)
  float f = phase - floor(phase);
  // Crisp flat crest [0.18..0.52], angled flank [0.06..0.18] & [0.52..0.64], valley [0.64..1.0]
  if (f < 0.06) return float2(0.0, 0.0);
  if (f < 0.18) return float2((f - 0.06) / 0.12, 1.0);
  if (f < 0.52) return float2(1.0, 0.0);
  if (f < 0.64) return float2(1.0 - (f - 0.52) / 0.12, -1.0);
  return float2(0.0, 0.0);
}

half4 main(float2 xy) {
  float2 halfSize = uSize * 0.5;
  float2 p = xy - halfSize;

  // Carved socket dimensions slightly inset from canvas bounds
  float2 sockHalf = halfSize - float2(2.0, 2.0);
  float sockR = min(halfSize.x, halfSize.y) * 0.28;
  float dSock = sdRoundBox(p, sockHalf, sockR);

  // Outer chassis surface around socket bevel
  if (dSock > 5.0) {
    return half4(half3(uBodyColor), 1.0);
  }

  // Smooth carved socket wall bevel (-8px .. +5px)
  if (dSock > -7.0) {
    float t = clamp((dSock + 7.0) / 12.0, 0.0, 1.0);
    // Approximate gradient of rounded box for bevel normal
    float2 eps = float2(1.5, 0.0);
    float gx = sdRoundBox(p + eps.xy, sockHalf, sockR) - sdRoundBox(p - eps.xy, sockHalf, sockR);
    float gy = sdRoundBox(p + eps.yx, sockHalf, sockR) - sdRoundBox(p - eps.yx, sockHalf, sockR);
    float2 grad = normalize(float2(gx, gy) + float2(0.0001));
    float3 nWall = normalize(float3(-grad.x * (1.0 - t) * 0.9, grad.y * (1.0 - t) * 0.9, 0.45 + t * 0.55));
    float3 lightDir = normalize(float3(uLight.x, -uLight.y, 1.35));
    float diff = clamp(dot(nWall, lightDir), 0.0, 1.0);
    float3 base = mix(uPocketColor * 0.55, uBodyColor, smoothstep(0.15, 0.95, t));
    float3 col = base * (0.62 + 0.52 * diff);
    return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
  }

  // Inner gear cylinder bounding box inside socket
  float2 wheelHalf = sockHalf - float2(5.5, 5.5);
  float rollCoord = uIsVertical > 0.5 ? p.y : p.x;
  float crossCoord = uIsVertical > 0.5 ? p.x : p.y;
  float rollMax = uIsVertical > 0.5 ? wheelHalf.y : wheelHalf.x;
  float crossMax = uIsVertical > 0.5 ? wheelHalf.x : wheelHalf.y;

  // Cast shadow inside pocket floor outside wheel silhouette
  float2 shadowShift = float2(-uLight.x * 5.0, uLight.y * 5.0);
  float dWheelShadow = sdRoundBox(p - shadowShift, wheelHalf + float2(1.0), 8.0);
  float floorAO = smoothstep(-2.0, 14.0, dWheelShadow);
  float3 floorCol = uPocketColor * (0.28 + 0.35 * floorAO);

  if (abs(rollCoord) > rollMax || abs(crossCoord) > crossMax) {
    return half4(half3(floorCol), 1.0);
  }

  // Cylindrical projection for visible half of gear drum
  float uNorm = clamp(rollCoord / rollMax, -0.995, 0.995);
  float zCyl = sqrt(max(0.001, 1.0 - uNorm * uNorm));
  float phi = asin(uNorm) + uAngle;

  // Crisp extruded gear teeth around circumference
  float toothPhase = (phi / 6.2831853) * uTeeth;
  float2 tooth = gearTooth(toothPhase);
  float toothH = tooth.x;
  float toothSlope = tooth.y * 0.62;

  // Rounded cross-axis bevel at top/bottom ends of gear cylinder
  float edgeDist = crossMax - abs(crossCoord);
  float bevelW = 9.0;
  float edgeT = clamp(edgeDist / bevelW, 0.0, 1.0);
  float edgeSign = crossCoord >= 0.0 ? 1.0 : -1.0;
  float crossSlope = (1.0 - edgeT) * edgeSign * 0.72;

  // Construct 3D surface normal
  float3 nLocal = uIsVertical > 0.5
    ? normalize(float3(crossSlope, uNorm + toothSlope * zCyl, zCyl * 0.85))
    : normalize(float3(uNorm + toothSlope * zCyl, -crossSlope, zCyl * 0.85));

  float3 lightDir = normalize(float3(uLight.x, -uLight.y, 1.35));
  float3 viewDir = float3(0.0, 0.0, 1.0);
  float3 halfVec = normalize(lightDir + viewDir);

  float diff = clamp(dot(nLocal, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(nLocal, halfVec), 0.0, 1.0), 34.0);
  float rim = pow(1.0 - clamp(dot(nLocal, viewDir), 0.0, 1.0), 2.5);

  // Ambient occlusion inside tooth valleys + deep cylinder edges
  float valleyAO = 0.70 + 0.30 * toothH;
  float edgeShade = smoothstep(0.0, 0.38, zCyl);
  float3 albedo = mix(uWheelDark, uWheelColor, 0.35 + 0.65 * toothH);
  float3 col = albedo * (0.28 + 0.86 * diff) * valleyAO * (0.45 + 0.55 * edgeShade);
  col += float3(1.0, 0.98, 0.92) * spec * (0.26 + 0.18 * toothH) * edgeShade;
  col += uWheelColor * rim * 0.14;

  // Anti-aliased corner rounding on gear edge
  float dEdge = sdRoundBox(p, wheelHalf, 6.0);
  float aa = 1.0 - smoothstep(-1.5, 0.5, dEdge);
  col = mix(floorCol, col, aa);

  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}
`;

const BEVELED_BUTTON_SKSL = `
uniform float2 uSize;
uniform float uPress;
uniform float uBevelRatio;
uniform float3 uButtonColor;
uniform float3 uRingColor;
uniform float3 uBodyColor;
uniform float3 uPocketColor;
uniform float2 uLight;

half4 main(float2 xy) {
  float2 center = uSize * 0.5;
  float minDim = min(uSize.x, uSize.y);
  float rOuter = minDim * 0.5 - 1.5;
  float rBtn = rOuter * 0.82;

  float2 p = xy - center;
  float dist = length(p);

  if (dist > rOuter + 2.0) {
    return half4(half3(uBodyColor), 1.0);
  }

  float3 lightDir = normalize(float3(uLight.x, -uLight.y, 1.35));
  float3 viewDir = float3(0.0, 0.0, 1.0);
  float3 halfVec = normalize(lightDir + viewDir);

  // Carved circular socket rim
  if (dist > rBtn + 1.2) {
    float2 dir = dist > 0.001 ? p / dist : float2(0.0, 1.0);
    float wallT = clamp((dist - rBtn) / max(1.0, rOuter - rBtn), 0.0, 1.0);
    float3 nWall = normalize(float3(-dir.x * (1.0 - wallT) * 0.85, dir.y * (1.0 - wallT) * 0.85, 0.5));
    float diff = clamp(dot(nWall, lightDir), 0.0, 1.0);

    // Cast shadow from 3D dome button onto pocket floor
    float2 shCenter = float2(-uLight.x * (4.0 - uPress * 2.2), uLight.y * (4.0 - uPress * 2.2));
    float dSh = length(p - shCenter) - rBtn;
    float shadow = smoothstep(-2.0, 7.0, dSh);

    float3 floorCol = uPocketColor * (0.34 + 0.36 * shadow);
    float3 rimCol = mix(floorCol, uBodyColor, smoothstep(0.35, 1.0, wallT)) * (0.65 + 0.45 * diff);
    return half4(half3(clamp(rimCol, 0.0, 1.0)), 1.0);
  }

  // Sculpted LatheGeometry-inspired circular button with rounded bevel rim
  float rFlat = rBtn * (1.0 - uBevelRatio);
  float3 nBtn = float3(0.0, 0.0, 1.0);

  if (dist > rFlat) {
    float bT = clamp((dist - rFlat) / max(0.5, rBtn - rFlat), 0.0, 1.0);
    float2 dir = dist > 0.001 ? p / dist : float2(0.0, 1.0);
    // Quarter-circle rounded bevel normal
    float sinA = bT * 0.94;
    float cosA = sqrt(max(0.01, 1.0 - sinA * sinA));
    nBtn = normalize(float3(dir.x * sinA, -dir.y * sinA, cosA));
  }

  float diff = clamp(dot(nBtn, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(nBtn, halfVec), 0.0, 1.0), 38.0);
  float rim = pow(1.0 - clamp(dot(nBtn, viewDir), 0.0, 1.0), 2.2);

  // Subtle recessed ring groove if uRingColor differs slightly
  float pressShade = 1.0 - uPress * 0.14;
  float3 col = uButtonColor * (0.45 + 0.68 * diff) * pressShade;
  col += float3(1.0) * spec * 0.38;
  col += uRingColor * rim * 0.16;

  // Soft AA edge against socket
  float aa = 1.0 - smoothstep(rBtn - 1.2, rBtn + 0.8, dist);
  float3 pocketEdge = uPocketColor * 0.35;
  col = mix(pocketEdge, col, aa);

  return half4(half3(clamp(col, 0.0, 1.0)), 1.0);
}
`;

const SLIDE_TRACK_SKSL = `
uniform float2 uSize;
uniform float uKnobY; // normalized [-1..1]
uniform float3 uKnobColor;
uniform float3 uBodyColor;
uniform float3 uPocketColor;
uniform float2 uLight;

float sdCapsule(float2 p, float2 halfBox, float r) {
  float2 q = abs(p) - halfBox + r;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

half4 main(float2 xy) {
  float2 center = uSize * 0.5;
  float2 p = xy - center;
  float r = uSize.x * 0.5 - 2.0;
  float2 halfBox = float2(r, uSize.y * 0.5 - 2.0);
  float dSlot = sdCapsule(p, halfBox, r);

  if (dSlot > 2.5) {
    return half4(half3(uBodyColor), 1.0);
  }

  float3 lightDir = normalize(float3(uLight.x, -uLight.y, 1.35));
  float3 viewDir = float3(0.0, 0.0, 1.0);
  float3 halfVec = normalize(lightDir + viewDir);

  // Vertical capsule slot wall bevel
  float slotRim = smoothstep(-7.0, 2.5, dSlot);
  float2 eps = float2(1.5, 0.0);
  float gx = sdCapsule(p + eps.xy, halfBox, r) - sdCapsule(p - eps.xy, halfBox, r);
  float gy = sdCapsule(p + eps.yx, halfBox, r) - sdCapsule(p - eps.yx, halfBox, r);
  float2 grad = normalize(float2(gx, gy) + float2(0.0001));
  float3 nWall = normalize(float3(-grad.x * (1.0 - slotRim) * 0.85, grad.y * (1.0 - slotRim) * 0.85, 0.5));
  float wallDiff = clamp(dot(nWall, lightDir), 0.0, 1.0);
  float3 slotCol = mix(uPocketColor * 0.56, uBodyColor, smoothstep(0.3, 1.0, slotRim)) * (0.68 + 0.44 * wallDiff);

  // 3D beveled circular puck inside slot
  float rPuck = r * 0.84;
  float maxTravel = (uSize.y * 0.5 - r - 1.5);
  float2 puckCenter = float2(0.0, uKnobY * maxTravel);
  float2 pk = p - puckCenter;
  float dist = length(pk);

  // Cast shadow on track floor
  float2 shP = pk - float2(-uLight.x * 4.5, uLight.y * 4.5);
  float shadow = smoothstep(-2.0, 8.0, length(shP) - rPuck);
  slotCol *= mix(0.45 + 0.55 * shadow, 1.0, slotRim);

  if (dist > rPuck + 1.0) {
    return half4(half3(clamp(slotCol, 0.0, 1.0)), 1.0);
  }

  float bevelRatio = 0.24;
  float rFlat = rPuck * (1.0 - bevelRatio);
  float3 nPuck = float3(0.0, 0.0, 1.0);
  if (dist > rFlat) {
    float bT = clamp((dist - rFlat) / max(0.5, rPuck - rFlat), 0.0, 1.0);
    float2 dir = dist > 0.001 ? pk / dist : float2(0.0, 1.0);
    float sinA = bT * 0.94;
    float cosA = sqrt(max(0.01, 1.0 - sinA * sinA));
    nPuck = normalize(float3(dir.x * sinA, -dir.y * sinA, cosA));
  }

  float diff = clamp(dot(nPuck, lightDir), 0.0, 1.0);
  float spec = pow(clamp(dot(nPuck, halfVec), 0.0, 1.0), 38.0);
  float3 puckCol = uKnobColor * (0.45 + 0.68 * diff) + float3(1.0) * spec * 0.36;

  float aa = 1.0 - smoothstep(rPuck - 1.2, rPuck + 0.8, dist);
  float3 outCol = mix(slotCol, puckCol, aa);
  return half4(half3(clamp(outCol, 0.0, 1.0)), 1.0);
}
`;

let wheelEff: SkRuntimeEffect | null = null;
let btnEff: SkRuntimeEffect | null = null;
let slideEff: SkRuntimeEffect | null = null;

export function getKnurledWheelEffect(): SkRuntimeEffect {
  if (!wheelEff) {
    const e = Skia.RuntimeEffect.Make(KNURLED_WHEEL_SKSL);
    if (!e) throw new Error('Failed to compile KNURLED_WHEEL_SKSL');
    wheelEff = e;
  }
  return wheelEff;
}

export function getBeveledButtonEffect(): SkRuntimeEffect {
  if (!btnEff) {
    const e = Skia.RuntimeEffect.Make(BEVELED_BUTTON_SKSL);
    if (!e) throw new Error('Failed to compile BEVELED_BUTTON_SKSL');
    btnEff = e;
  }
  return btnEff;
}

export function getSlideTrackEffect(): SkRuntimeEffect {
  if (!slideEff) {
    const e = Skia.RuntimeEffect.Make(SLIDE_TRACK_SKSL);
    if (!e) throw new Error('Failed to compile SLIDE_TRACK_SKSL');
    slideEff = e;
  }
  return slideEff;
}

export function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 6) {
    const num = parseInt(clean, 16);
    return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
  }
  return [0.7, 0.4, 0.38];
}
