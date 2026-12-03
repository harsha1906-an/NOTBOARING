import { requireOptionalNativeModule } from 'expo-modules-core';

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

  warmUp(): void {
    try {
      getNativeTactile()?.warmUp();
    } catch {
      // ignore if native module unavailable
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

