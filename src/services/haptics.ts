import * as Haptics from 'expo-haptics';

class HapticEngine {
  private enabled = true;
  private lastTickAt = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Crisp mechanical wheel detent tick (throttled to prevent Taptic Engine muddiness). */
  tick(): void {
    if (!this.enabled) return;
    const now = Date.now();
    if (now - this.lastTickAt < 24) return;
    this.lastTickAt = now;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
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

  /** Heavy mechanical toggle / slide switch snap. */
  switchSnap(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }

  /** Stage 1 of physical shutter plunger depression. */
  shutterDown(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy).catch(() => {});
  }

  /** Stage 2 of shutter click release (crisp mechanical snap, no notification buzz). */
  shutterRelease(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
  }

  lightImpact(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
  }

  mediumImpact(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
  }

  focusLock(): void {
    if (!this.enabled) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Rigid).catch(() => {});
  }

  error(): void {
    if (!this.enabled) return;
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
  }
}

export const haptics = new HapticEngine();
