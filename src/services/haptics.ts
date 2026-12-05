import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';
import { nbTactile } from '@/services/nbTactile';
import type { HapticProfile, HapticStrength } from '@/types/camera';

const IS_ANDROID = Platform.OS === 'android';

class HapticEngine {
  private enabled = true;
  private profile: HapticProfile = 'pillowy_soft';
  private strength: HapticStrength = 'balanced';
  private lastLutTickAt = 0;
  private lastVernierTickAt = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    nbTactile.setHapticEnabled(enabled);
  }

  setProfile(profile: HapticProfile): void {
    this.profile = profile;
    nbTactile.setHapticProfile(profile);
  }

  setStrength(strength: HapticStrength): void {
    this.strength = strength;
    nbTactile.setHapticStrength(strength);
  }

  previewProfile(profile: HapticProfile, strength: HapticStrength): void {
    if (profile === 'off') return;
    if (nbTactile.previewHaptic(profile, strength)) return;
    this.fallbackVernierFeedback(profile);
  }

  private fallbackVernierFeedback(profile: HapticProfile): void {
    if (profile === 'off') return;
    if (profile === 'crisp_taptic') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    } else if (profile === 'heavy_thump') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    } else if (profile === 'mechanical_watch') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      this.schedule(14, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
      });
    } else if (profile === 'spring_detent') {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      this.schedule(14, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      });
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
    }
  }

  private schedule(delayMs: number, fn: () => void): void {
    setTimeout(() => {
      if (this.enabled) fn();
    }, delayMs);
  }

  /** Chunky toothed steel ratchet tick for the Yellow Horizontal LUT Gear Wheel. */
  lutDialTick(speed = 0): void {
    if (!this.enabled) return;
    const speedNorm = Math.min(1, Math.abs(speed) / 0.45);
    if (nbTactile.trigger('lut', speedNorm, false, true)) return;
    const now = Date.now();
    if (now - this.lastLutTickAt < 4) return;
    this.lastLutTickAt = now;

    const fast = Math.abs(speed) > 0.14;
    if (IS_ANDROID) {
      Haptics.impactAsync(
        fast ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Rigid,
      ).catch(() => {});
      return;
    }
    Haptics.impactAsync(
      fast ? Haptics.ImpactFeedbackStyle.Heavy : Haptics.ImpactFeedbackStyle.Rigid,
    ).catch(() => {});
  }

  /** Crisp precision steel caliper tick for the Blue Vertical Value Wheel & precision steppers. */
  vernierDialTick(speed = 0): void {
    if (!this.enabled || this.profile === 'off') return;
    const speedNorm = Math.min(1, Math.abs(speed) / 0.45);
    if (nbTactile.trigger('vernier', speedNorm, false, true)) return;
    const now = Date.now();
    if (now - this.lastVernierTickAt < 38) return;
    this.lastVernierTickAt = now;
    this.fallbackVernierFeedback(this.profile);
  }

  /** Backwards-compatible dial detent alias mapped to sharp mechanical tick. */
  tick(): void {
    this.lutDialTick(0.3);
  }

  /** 2-beat cylindrical cam notch lock for the Red Lens Drum (0.5 / 1 / 2 / 5 / 8). */
  lensDrumSnap(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('drum', 0.6, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() => {});
      this.schedule(32, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    this.schedule(32, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
  }

  /** Snappy spring-dome press + rebound for circular Red Sliders button. */
  buttonPressRelease(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('switch', 0.4, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Keyboard_Press).catch(() => {});
      this.schedule(40, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    this.schedule(40, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
  }

  /** Tactile button press-in. */
  buttonDown(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('medium', 0.8, false, true)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }

  /** Tactile button spring release. */
  buttonUp(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('switch', 0.3, false, true)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  /** Distinct asymmetric feel for Auto <-> Manual Pro mode switching. */
  modeToggle(enteringManual: boolean): void {
    if (!this.enabled) return;
    if (nbTactile.trigger(enteringManual ? 'success' : 'switch', 0.7, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(
        enteringManual ? Haptics.AndroidHaptics.Toggle_On : Haptics.AndroidHaptics.Toggle_Off,
      ).catch(() => {});
      this.schedule(44, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      });
      return;
    }
    if (enteringManual) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      this.schedule(46, () => {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      });
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      this.schedule(36, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      });
    }
  }

  /** Asymmetric 2-stage mechanical travel clack for vertical Red Slide Switch (RAW+LUT / JPG). */
  slideSwitch(toTop: boolean): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('switch', toTop ? 0.8 : 0.4, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Drag_Start).catch(() => {});
      this.schedule(34, () => {
        Haptics.performAndroidHapticsAsync(
          toTop ? Haptics.AndroidHaptics.Confirm : Haptics.AndroidHaptics.Toggle_Off,
        ).catch(() => {});
      });
      return;
    }
    if (toTop) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      this.schedule(34, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      });
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      this.schedule(34, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      });
    }
  }

  /** Heavy mechanical toggle / slide switch snap alias. */
  switchSnap(): void {
    this.slideSwitch(true);
  }

  /** Full 3-stage focal-plane leaf shutter actuation (synced 24ms with WAV second curtain). */
  shutterActuate(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('shutter', 1.0, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press).catch(() => {});
      this.schedule(24, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    this.schedule(24, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
    this.schedule(48, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    });
  }

  /** Mechanical film-advance settle once image finishes saving. */
  shutterSaved(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  /** Stage 1 of physical shutter plunger depression. */
  shutterDown(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }

  /** Stage 2 of shutter click release. */
  shutterRelease(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
  }

  /** Crisp optic focus hunt -> lock confirmation settle. */
  focusLock(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('focus', 0.25, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click).catch(() => {});
      this.schedule(48, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    this.schedule(48, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
  }

  /** Double-thump DSLR mirror flip when swapping Front/Back sensor. */
  cameraFlip(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('drum', 0.8, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() => {});
      this.schedule(52, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Long_Press).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    this.schedule(52, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    });
  }

  /** Mechanical end-stop knock when dialing past min/max manual bounds. */
  boundaryBump(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('boundary', 1.0, false, true)) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Reject).catch(() => {});
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
    this.schedule(18, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    });
  }

  lightImpact(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('vernier', 0.35, false, true)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  mediumImpact(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('medium', 0.8, false, true)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }

  error(): void {
    if (!this.enabled) return;
    if (nbTactile.trigger('error', 1.0, false, true)) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  }
}

export const haptics = new HapticEngine();
