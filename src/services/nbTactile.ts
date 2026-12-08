import { requireOptionalNativeModule } from 'expo-modules-core';
import type { DialAudioProfile, HapticProfile, HapticStrength } from '@/types/camera';

export const HAPTIC_STRENGTH_VALUES: Record<HapticStrength, number> = {
  subtle: 0.45,
  balanced: 0.78,
  punchy: 1.0,
  max: 1.25,
};

export type TactileKind =
  | 'lut'
  | 'vernier'
  | 'drum'
  | 'switch'
  | 'shutter'
  | 'boundary'
  | 'focus'
  | 'advance'
  | 'success'
  | 'error'
  | 'medium';

interface NbTactileNativeSpec {
  warmUp: () => void;
  hibernate?: () => void;
  resume?: () => void;
  setAudioProfile?: (profile: string) => void;
  setHapticProfile?: (profile: string) => void;
  setHapticStrength?: (strength: number) => void;
  previewDialAudio?: (profile: string) => void;
  previewHaptic?: (profile: string, strength: number) => void;
  trigger: (kind: string, speedNorm: number, soundEnabled: boolean, hapticEnabled: boolean) => void;
}

let cachedModule: NbTactileNativeSpec | null | undefined;

function getNativeTactile(): NbTactileNativeSpec | null {
  if (cachedModule !== undefined) return cachedModule;
  try {
    cachedModule = requireOptionalNativeModule<NbTactileNativeSpec>('NbTactile') ?? null;
  } catch {
    cachedModule = null;
  }
  return cachedModule;
}

class NbTactileBridge {
  private soundEnabled = true;
  private hapticEnabled = true;

  isAvailable(): boolean {
    const mod = getNativeTactile();
    return Boolean(mod && typeof mod.trigger === 'function');
  }

  setSoundEnabled(enabled: boolean): void {
    this.soundEnabled = enabled;
  }

  setHapticEnabled(enabled: boolean): void {
    this.hapticEnabled = enabled;
  }

  isSoundEnabled(): boolean {
    return this.soundEnabled;
  }

  isHapticEnabled(): boolean {
    return this.hapticEnabled;
  }

  setAudioProfile(profile: DialAudioProfile): void {
    try {
      getNativeTactile()?.setAudioProfile?.(profile);
    } catch {
      // ignore if older native binary
    }
  }

  setHapticProfile(profile: HapticProfile): void {
    try {
      getNativeTactile()?.setHapticProfile?.(profile);
    } catch {
      // ignore if older native binary
    }
  }

  setHapticStrength(strength: HapticStrength): void {
    try {
      getNativeTactile()?.setHapticStrength?.(HAPTIC_STRENGTH_VALUES[strength] ?? 0.78);
    } catch {
      // ignore if older native binary
    }
  }

  previewDialAudio(profile: DialAudioProfile): boolean {
    const mod = getNativeTactile();
    if (!mod || typeof mod.previewDialAudio !== 'function') return false;
    try {
      mod.previewDialAudio(profile);
      return true;
    } catch {
      return false;
    }
  }

  previewHaptic(profile: HapticProfile, strength: HapticStrength): boolean {
    const mod = getNativeTactile();
    if (!mod || typeof mod.previewHaptic !== 'function') return false;
    try {
      mod.previewHaptic(profile, HAPTIC_STRENGTH_VALUES[strength] ?? 0.78);
      return true;
    } catch {
      return false;
    }
  }

  warmUp(): void {
    try {
      getNativeTactile()?.warmUp();
    } catch {
      // ignore if older native binary
    }
  }

  hibernate(): void {
    try {
      getNativeTactile()?.hibernate?.();
    } catch {
      // ignore if older native binary
    }
  }

  resume(): void {
    try {
      getNativeTactile()?.resume?.();
    } catch {
      // ignore if older native binary
    }
  }

  trigger(kind: TactileKind, speedNorm = 0, playSound = true, playHaptic = true): boolean {
    const mod = getNativeTactile();
    if (!mod) return false;
    const s = playSound && this.soundEnabled;
    const h = playHaptic && this.hapticEnabled;
    if (!s && !h) return true;
    try {
      const clamped = Math.max(0, Math.min(1, Math.abs(speedNorm)));
      mod.trigger(kind, clamped, s, h);
      return true;
    } catch {
      return false;
    }
  }
}

export const nbTactile = new NbTactileBridge();

/**
 * Triggers synchronized zero-delay audio + haptic pulse in a single synchronous native call
 * when NbTactile is linked; returns false if JS fallback (soundEngine + haptics) is needed.
 */
export function triggerNativeDetent(kind: TactileKind, speed = 0): boolean {
  const speedNorm = Math.min(1, Math.abs(speed) / 0.45);
  return nbTactile.trigger(kind, speedNorm, true, true);
}

