import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

const IS_ANDROID = Platform.OS === 'android';

class HapticEngine {
  private enabled = true;
  private lastLutTickAt = 0;
  private lastVernierTickAt = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private schedule(delayMs: number, fn: () => void): void {
    setTimeout(() => {
      if (this.enabled) fn();
    }, delayMs);
  }

  /** Chunky toothed steel ratchet tick for the Yellow Horizontal LUT Gear Wheel. */
  lutDialTick(speed = 0): void {
    if (!this.enabled) return;
    const now = Date.now();
    if (now - this.lastLutTickAt < 26) return;
    this.lastLutTickAt = now;

    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Clock_Tick).catch(() => {});
      return;
    }
    const style =
      Math.abs(speed) > 0.25 ? Haptics.ImpactFeedbackStyle.Rigid : Haptics.ImpactFeedbackStyle.Medium;
    Haptics.impactAsync(style).catch(() => {});
  }

  /** Fine micrometric vernier tick for the Blue Vertical Value Wheel & precision steppers. */
  vernierDialTick(): void {
    if (!this.enabled) return;
    const now = Date.now();
    if (now - this.lastVernierTickAt < 22) return;
    this.lastVernierTickAt = now;

    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Segment_Frequent_Tick).catch(
        () => {},
      );
      return;
    }
    Haptics.selectionAsync().catch(() => {});
  }

  /** Backwards-compatible dial detent alias mapped to sharp mechanical tick. */
  tick(): void {
    this.lutDialTick(0.3);
  }

  /** 2-beat cylindrical cam notch lock for the Red Lens Drum (0.5 / 1 / 2 / 5 / 8). */
  lensDrumSnap(): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Context_Click).catch(() => {});
      this.schedule(32, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Segment_Tick).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    this.schedule(34, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
  }

  /** Snappy spring-dome press + rebound for circular Red Sliders button. */
  buttonPressRelease(): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Keyboard_Press).catch(() => {});
      this.schedule(42, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Keyboard_Release).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    this.schedule(42, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
    });
  }

  /** Tactile button press-in. */
  buttonDown(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  /** Tactile button spring release. */
  buttonUp(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
  }

  /** Distinct asymmetric feel for Auto <-> Manual Pro mode switching. */
  modeToggle(enteringManual: boolean): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(
        enteringManual ? Haptics.AndroidHaptics.Toggle_On : Haptics.AndroidHaptics.Toggle_Off,
      ).catch(() => {});
      return;
    }
    if (enteringManual) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      this.schedule(48, () => {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      });
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      this.schedule(36, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
      });
    }
  }

  /** Asymmetric 2-stage mechanical travel clack for vertical Red Slide Switch (RAW+LUT / JPG). */
  slideSwitch(toTop: boolean): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Drag_Start).catch(() => {});
      this.schedule(36, () => {
        Haptics.performAndroidHapticsAsync(
          toTop ? Haptics.AndroidHaptics.Toggle_On : Haptics.AndroidHaptics.Toggle_Off,
        ).catch(() => {});
      });
      return;
    }
    if (toTop) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      this.schedule(36, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
      });
    } else {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      this.schedule(36, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
      });
    }
  }

  /** Heavy mechanical toggle / slide switch snap alias. */
  switchSnap(): void {
    this.slideSwitch(true);
  }

  /** Full 2-stage focal-plane leaf shutter actuation (synced 26ms with WAV second curtain). */
  shutterActuate(): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Confirm).catch(() => {});
      this.schedule(26, () => {
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    this.schedule(26, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
    });
  }

  /** Soft subtle film-advance settle once image finishes saving. */
  shutterSaved(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Soft).catch(() => {});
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

  /** Delicate optic focus hunt -> lock confirmation settle. */
  focusLock(): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Gesture_Start).catch(() => {});
      this.schedule(52, () => {
        Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Segment_Tick).catch(() => {});
      });
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    this.schedule(54, () => {
      Haptics.selectionAsync().catch(() => {});
    });
  }

  /** Double-thump DSLR mirror flip when swapping Front/Back sensor. */
  cameraFlip(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    this.schedule(58, () => {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
    });
  }

  /** Mechanical end-stop knock when dialing past min/max manual bounds. */
  boundaryBump(): void {
    if (!this.enabled) return;
    if (IS_ANDROID) {
      Haptics.performAndroidHapticsAsync(Haptics.AndroidHaptics.Reject).catch(() => {});
      return;
    }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  }

  lightImpact(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }

  mediumImpact(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  error(): void {
    if (!this.enabled) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  }
}

export const haptics = new HapticEngine();
