import type { CameraSkin } from '@/types/camera';

export const CAMERA_SKINS: CameraSkin[] = [
  {
    id: 'classic-orange',
    name: '!Boring Orange',
    tagline: 'Signature matte graphite & safety orange',
    bodyBg: '#111216',
    bodySurface: '#1B1D24',
    bodyElevated: '#262933',
    bodyBevelLight: 'rgba(255,255,255,0.13)',
    bodyBevelDark: 'rgba(0,0,0,0.75)',
    accent: '#FF5A1F',
    accentPressed: '#D9430E',
    shutterCore: '#FF5A1F',
    shutterRing: '#2F333F',
    textPrimary: '#F7F7F8',
    textMuted: '#8F95A3',
    ledColor: '#FF5A1F',
  },
  {
    id: 'retro-chrome',
    name: 'Retro Chrome',
    tagline: 'Brushed aluminum top plate & obsidian grip',
    bodyBg: '#16171A',
    bodySurface: '#C9CDD4',
    bodyElevated: '#DDE0E6',
    bodyBevelLight: 'rgba(255,255,255,0.85)',
    bodyBevelDark: 'rgba(28,31,38,0.45)',
    accent: '#E03C31',
    accentPressed: '#B82A20',
    shutterCore: '#E8EAEE',
    shutterRing: '#8B929E',
    textPrimary: '#181A20',
    textMuted: '#535966',
    ledColor: '#E03C31',
    isMetallic: true,
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    tagline: 'Midnight slate, electric cyan & amber dial',
    bodyBg: '#090D14',
    bodySurface: '#111927',
    bodyElevated: '#1A2538',
    bodyBevelLight: 'rgba(56,217,245,0.22)',
    bodyBevelDark: 'rgba(0,0,0,0.8)',
    accent: '#22D3EE',
    accentPressed: '#0891B2',
    shutterCore: '#22D3EE',
    shutterRing: '#1E2D42',
    textPrimary: '#ECFEFF',
    textMuted: '#7B93B0',
    ledColor: '#F59E0B',
  },
  {
    id: 'tokyo-mono',
    name: 'Tokyo Mono',
    tagline: 'Stealth anodized black & crimson index',
    bodyBg: '#08080A',
    bodySurface: '#121215',
    bodyElevated: '#1D1D22',
    bodyBevelLight: 'rgba(255,255,255,0.1)',
    bodyBevelDark: 'rgba(0,0,0,0.9)',
    accent: '#EF4444',
    accentPressed: '#B91C1C',
    shutterCore: '#18181B',
    shutterRing: '#EF4444',
    textPrimary: '#FAFAFA',
    textMuted: '#71717A',
    ledColor: '#EF4444',
  },
  {
    id: 'polar-cream',
    name: 'Polar Cream',
    tagline: 'Warm ceramic ivory, forest green & brass',
    bodyBg: '#EAE4D7',
    bodySurface: '#F4EFE4',
    bodyElevated: '#DFD8C8',
    bodyBevelLight: 'rgba(255,255,255,0.9)',
    bodyBevelDark: 'rgba(92,82,64,0.32)',
    accent: '#15803D',
    accentPressed: '#166534',
    shutterCore: '#C28A38',
    shutterRing: '#C8BFA8',
    textPrimary: '#1F1D18',
    textMuted: '#6E6759',
    ledColor: '#15803D',
  },
  {
    id: 'acid-lime',
    name: 'Acid Studio',
    tagline: 'Dark graphite chassis & neon chartreuse',
    bodyBg: '#0D0E0B',
    bodySurface: '#181A14',
    bodyElevated: '#23261E',
    bodyBevelLight: 'rgba(190,242,100,0.2)',
    bodyBevelDark: 'rgba(0,0,0,0.8)',
    accent: '#BEF264',
    accentPressed: '#84CC16',
    shutterCore: '#BEF264',
    shutterRing: '#2E3326',
    textPrimary: '#F7FEE7',
    textMuted: '#8D967E',
    ledColor: '#BEF264',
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
