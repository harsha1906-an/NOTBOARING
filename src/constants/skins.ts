import type { CameraSkin } from '@/types/camera';

export const CAMERA_SKINS: CameraSkin[] = [
  {
    id: 'classic-coral',
    name: '!Boring Coral',
    tagline: 'Signature coral chassis, red switches, yellow & cobalt wheels',
    bodyBg: '#DD8A84',
    bodySurface: '#D47E78',
    bodyElevated: '#C92A37',
    bodyBevelLight: 'rgba(255,255,255,0.42)',
    bodyBevelDark: 'rgba(92,32,28,0.55)',
    accent: '#C92A37',
    accentPressed: '#9E1B26',
    shutterCore: '#1E4D8C',
    shutterRing: '#13325C',
    textPrimary: '#FFFFFF',
    textMuted: '#6E2B27',
    ledColor: '#34D399',
    wheelHorizontal: '#FFC80A',
    wheelHorizontalDark: '#D97706',
    wheelVertical: '#1677FF',
    wheelVerticalDark: '#0A44A3',
    pocketDark: '#B86A64',
    pocketHighlight: 'rgba(255,235,232,0.45)',
  },
  {
    id: 'classic-orange',
    name: '!Boring Matte',
    tagline: 'Matte graphite chassis & safety orange hardware',
    bodyBg: '#181A20',
    bodySurface: '#14161B',
    bodyElevated: '#2A2D37',
    bodyBevelLight: 'rgba(255,255,255,0.18)',
    bodyBevelDark: 'rgba(0,0,0,0.82)',
    accent: '#FF5A1F',
    accentPressed: '#D9430E',
    shutterCore: '#FF5A1F',
    shutterRing: '#101216',
    textPrimary: '#F7F7F8',
    textMuted: '#8F95A3',
    ledColor: '#FF5A1F',
    wheelHorizontal: '#FACC15',
    wheelHorizontalDark: '#CA8A04',
    wheelVertical: '#38BDF8',
    wheelVerticalDark: '#0284C7',
    pocketDark: '#0D0E12',
    pocketHighlight: 'rgba(255,255,255,0.12)',
  },
  {
    id: 'retro-chrome',
    name: 'Retro Chrome',
    tagline: 'Brushed aluminum body, crimson dials & cobalt shutter',
    bodyBg: '#CFD3DA',
    bodySurface: '#C3C8D0',
    bodyElevated: '#D93829',
    bodyBevelLight: 'rgba(255,255,255,0.85)',
    bodyBevelDark: 'rgba(40,45,56,0.45)',
    accent: '#D93829',
    accentPressed: '#A82216',
    shutterCore: '#1C222D',
    shutterRing: '#8E96A4',
    textPrimary: '#FFFFFF',
    textMuted: '#4B5261',
    ledColor: '#10B981',
    isMetallic: true,
    wheelHorizontal: '#F59E0B',
    wheelHorizontalDark: '#B45309',
    wheelVertical: '#2563EB',
    wheelVerticalDark: '#1E40AF',
    pocketDark: '#A8AEB8',
    pocketHighlight: 'rgba(255,255,255,0.75)',
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    tagline: 'Midnight slate, electric cyan & amber wheel',
    bodyBg: '#0E1522',
    bodySurface: '#0B111B',
    bodyElevated: '#1D4ED8',
    bodyBevelLight: 'rgba(56,217,245,0.28)',
    bodyBevelDark: 'rgba(0,0,0,0.85)',
    accent: '#06B6D4',
    accentPressed: '#0E7490',
    shutterCore: '#06B6D4',
    shutterRing: '#09101C',
    textPrimary: '#ECFEFF',
    textMuted: '#7B93B0',
    ledColor: '#F59E0B',
    wheelHorizontal: '#F59E0B',
    wheelHorizontalDark: '#B45309',
    wheelVertical: '#22D3EE',
    wheelVerticalDark: '#0E7490',
    pocketDark: '#060A12',
    pocketHighlight: 'rgba(56,217,245,0.2)',
  },
  {
    id: 'polar-cream',
    name: 'Polar Cream',
    tagline: 'Warm ceramic ivory, forest green & brass',
    bodyBg: '#ECE6D8',
    bodySurface: '#E3DCCB',
    bodyElevated: '#15803D',
    bodyBevelLight: 'rgba(255,255,255,0.92)',
    bodyBevelDark: 'rgba(92,82,64,0.36)',
    accent: '#15803D',
    accentPressed: '#166534',
    shutterCore: '#C28A38',
    shutterRing: '#B9AF98',
    textPrimary: '#FFFFFF',
    textMuted: '#5E574A',
    ledColor: '#15803D',
    wheelHorizontal: '#EAB308',
    wheelHorizontalDark: '#A16207',
    wheelVertical: '#0F766E',
    wheelVerticalDark: '#115E59',
    pocketDark: '#CBC2AE',
    pocketHighlight: 'rgba(255,255,255,0.8)',
  },
  {
    id: 'tokyo-mono',
    name: 'Tokyo Mono',
    tagline: 'Stealth anodized black & crimson index',
    bodyBg: '#121216',
    bodySurface: '#0C0C0F',
    bodyElevated: '#DC2626',
    bodyBevelLight: 'rgba(255,255,255,0.14)',
    bodyBevelDark: 'rgba(0,0,0,0.9)',
    accent: '#DC2626',
    accentPressed: '#991B1B',
    shutterCore: '#27272A',
    shutterRing: '#DC2626',
    textPrimary: '#FAFAFA',
    textMuted: '#71717A',
    ledColor: '#EF4444',
    wheelHorizontal: '#E4E4E7',
    wheelHorizontalDark: '#71717A',
    wheelVertical: '#DC2626',
    wheelVerticalDark: '#7F1D1D',
    pocketDark: '#070709',
    pocketHighlight: 'rgba(255,255,255,0.1)',
  },
];

export function getSkinById(id: string): CameraSkin {
  return CAMERA_SKINS.find((skin) => skin.id === id) ?? CAMERA_SKINS[0];
}

export interface SharedSetupPayload {
  v: 1;
  skinId: string;
  lutId: string;
  lutIntensity: number;
  filmGrain: number;
}

export function encodeSetupCode(payload: SharedSetupPayload): string {
  return `nbcam://v1/${payload.skinId}/${payload.lutId}/${Math.round(payload.lutIntensity * 100)}/${Math.round(payload.filmGrain * 100)}`;
}

export function decodeSetupCode(code: string): SharedSetupPayload | null {
  const trimmed = code.trim();
  const match = /^nbcam:\/\/v1\/([^/]+)\/([^/]+)\/(\d{1,3})\/(\d{1,3})$/.exec(trimmed);
  if (!match) return null;
  const [, skinId, lutId, intensityStr, grainStr] = match;
  const lutIntensity = Math.min(1, Math.max(0, Number(intensityStr) / 100));
  const filmGrain = Math.min(1, Math.max(0, Number(grainStr) / 100));
  return {
    v: 1,
    skinId,
    lutId,
    lutIntensity,
    filmGrain,
  };
}
