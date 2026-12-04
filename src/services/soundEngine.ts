import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { nbTactile } from '@/services/nbTactile';
import {
  generateBoundaryThudWav,
  generateDialTickWav,
  generateDrumNotchWav,
  generateFilmAdvanceWav,
  generateFocusLockWav,
  generateLutTickWav,
  generateShutterWav,
  generateSwitchWav,
  generateVernierTickWav,
} from '@/utils/soundGenerator';

interface PooledSlot {
  player: AudioPlayer;
  rate: number;
  state: 'idle' | 'playing' | 'rewinding';
  resetTimer: ReturnType<typeof setTimeout> | null;
}

interface PooledAudioBank {
  slots: PooledSlot[];
  nextIdx: number;
  rewindDelayMs: number;
}

function makeBank(uris: string[], rewindDelayMs: number, rates?: number[]): PooledAudioBank {
  const slots: PooledSlot[] = uris.map((uri, i) => {
    const rate = rates ? rates[i % rates.length] : 1;
    const player = createAudioPlayer(uri);
    try {
      player.shouldCorrectPitch = false;
      if (Math.abs(rate - 1) > 0.01) {
        player.playbackRate = rate;
      }
    } catch {
      // ignore before load
    }
    return {
      player,
      rate,
      state: 'idle',
      resetTimer: null,
    };
  });
  return { slots, nextIdx: 0, rewindDelayMs };
}

class MechanicalSoundEngine {
  private wavReady = false;
  private playersLoaded = false;
  private initPromise: Promise<void> | null = null;
  private uris: Record<string, string> = {};
  private enabled = true;
  private shutterBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 95 };
  private lutBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 54 };
  private dialBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 48 };
  private vernierBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 310 };
  private drumBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 68 };
  private switchBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 64 };
  private boundaryBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 56 };
  private advanceBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 160 };
  private focusBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 48 };
  private lastBoundaryAt = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    nbTactile.setSoundEnabled(enabled);
  }

  /** Pre-warms native NbTactile synthesizer, or pre-writes fallback WAVs if native module absent. */
  async init(): Promise<void> {
    if (nbTactile.isAvailable()) {
      nbTactile.warmUp();
      this.wavReady = true;
      return;
    }
    if (this.wavReady) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const shutterFile = new File(Paths.cache, 'nb_shutter_v6.wav');
        const lutFile = new File(Paths.cache, 'nb_lut_v7.wav');
        const dialFile = new File(Paths.cache, 'nb_dial_v6.wav');
        const vernierFile = new File(Paths.cache, 'nb_vernier_v10.wav');
        const drumFile = new File(Paths.cache, 'nb_drum_v6.wav');
        const switchFile = new File(Paths.cache, 'nb_switch_v6.wav');
        const boundaryFile = new File(Paths.cache, 'nb_boundary_v6.wav');
        const advanceFile = new File(Paths.cache, 'nb_advance_v6.wav');
        const focusFile = new File(Paths.cache, 'nb_focus_v6.wav');

        await Promise.all([
          shutterFile.write(generateShutterWav(1)),
          lutFile.write(generateLutTickWav()),
          dialFile.write(generateDialTickWav(1)),
          vernierFile.write(generateVernierTickWav()),
          drumFile.write(generateDrumNotchWav()),
          switchFile.write(generateSwitchWav()),
          boundaryFile.write(generateBoundaryThudWav()),
          advanceFile.write(generateFilmAdvanceWav()),
          focusFile.write(generateFocusLockWav()),
        ]);

        this.uris = {
          shutter: shutterFile.uri,
          lut: lutFile.uri,
          dial: dialFile.uri,
          vernier: vernierFile.uri,
          drum: drumFile.uri,
          sw: switchFile.uri,
          boundary: boundaryFile.uri,
          advance: advanceFile.uri,
          focus: focusFile.uri,
        };
        this.wavReady = true;
      } catch (err) {
        console.warn('SoundEngine WAV init warning:', err);
      }
    })();

    return this.initPromise;
  }

  /** Lazily prepares zero-latency native engine (or fallback pre-rewound audio pool). */
  warmUp(): void {
    if (!this.enabled) return;
    if (nbTactile.isAvailable()) {
      nbTactile.warmUp();
      return;
    }
    if (this.playersLoaded) return;
    if (!this.wavReady) {
      void this.init().then(() => {
        if (!this.playersLoaded && this.wavReady) {
          this.ensurePlayersCreated();
        }
      });
      return;
    }
    this.ensurePlayersCreated();
  }

  private ensurePlayersCreated(): void {
    if (this.playersLoaded || !this.wavReady) return;
    try {
      this.playersLoaded = true;
      setAudioModeAsync({
        playsInSilentMode: true,
        interruptionMode: 'mixWithOthers',
      }).catch(() => {});

      const dialRates = [0.96, 1.0, 1.05, 1.1, 1.16, 1.24, 0.98, 1.04, 1.12, 1.2];
      const lutRates = [0.98, 1.0, 1.03, 1.06, 1.09, 1.12, 1.0, 1.04, 1.08, 1.11];
      // 10-slot pre-pitched banks never contend with in-flight seekTo(0) even during 60Hz+ fast flicks
      this.shutterBank = makeBank([this.uris.shutter], 95);
      this.lutBank = makeBank(
        Array.from({ length: 10 }, () => this.uris.lut),
        54,
        lutRates,
      );
      this.dialBank = makeBank(
        Array.from({ length: 10 }, () => this.uris.dial),
        48,
        dialRates,
      );
      this.vernierBank = makeBank(
        Array.from({ length: 10 }, () => this.uris.vernier),
        310,
        lutRates,
      );
      this.drumBank = makeBank([this.uris.drum, this.uris.drum, this.uris.drum], 68);
      this.switchBank = makeBank([this.uris.sw, this.uris.sw, this.uris.sw], 64);
      this.boundaryBank = makeBank([this.uris.boundary, this.uris.boundary], 56);
      this.advanceBank = makeBank([this.uris.advance], 160);
      this.focusBank = makeBank([this.uris.focus, this.uris.focus], 48);
    } catch {
      this.playersLoaded = false;
    }
  }

  private playFromBank(bank: PooledAudioBank, targetRate = 1): void {
    if (!this.enabled) return;
    if (!this.playersLoaded) {
      this.warmUp();
    }
    if (bank.slots.length === 0) return;

    const count = bank.slots.length;
    let chosen: PooledSlot | null = null;
    let bestDiff = Infinity;

    // Pick an already-idle, already-at-0 slot closest in pre-configured speed pitch (zero seek collision)
    for (let i = 0; i < count; i++) {
      const idx = (bank.nextIdx + i) % count;
      const candidate = bank.slots[idx];
      if (candidate.state === 'idle') {
        const diff = Math.abs(candidate.rate - targetRate);
        if (diff < bestDiff) {
          bestDiff = diff;
          chosen = candidate;
          if (diff < 0.03) break;
        }
      }
    }
    if (!chosen) return;
    bank.nextIdx = (bank.slots.indexOf(chosen) + 1) % count;

    chosen.state = 'playing';
    try {
      chosen.player.play();
    } catch {
      chosen.state = 'idle';
      return;
    }

    if (chosen.resetTimer) clearTimeout(chosen.resetTimer);
    chosen.resetTimer = setTimeout(() => {
      chosen.resetTimer = null;
      chosen.state = 'rewinding';
      let settled = false;
      const markIdle = () => {
        if (settled) return;
        settled = true;
        chosen.state = 'idle';
      };
      setTimeout(markIdle, 65);
      try {
        chosen.player.pause();
        Promise.resolve(chosen.player.seekTo(0))
          .catch(() => {})
          .finally(markIdle);
      } catch {
        markIdle();
      }
    }, bank.rewindDelayMs);
  }

  playShutter(): void {
    if (nbTactile.trigger('shutter', 0, true, false)) return;
    this.playFromBank(this.shutterBank, 1);
  }

  /** Deep toothed gear detent click for the LUT Wheel (matches end-gear heavy mechanical thunk). */
  playLutTick(speed = 0.15): void {
    const speedNorm = Math.min(1, Math.abs(speed) / 0.45);
    if (nbTactile.trigger('lut', speedNorm, true, false)) return;
    const boost = Math.min(0.14, Math.abs(speed) * 0.55);
    this.playFromBank(this.lutBank, 0.98 + boost);
  }

  playVernierTick(speed = 0.12): void {
    const speedNorm = Math.min(1, Math.abs(speed) / 0.45);
    if (nbTactile.trigger('vernier', speedNorm, true, false)) return;
    const boost = Math.min(0.05, Math.abs(speed) * 0.12);
    this.playFromBank(this.vernierBank, 0.98 + boost);
  }

  playDialTick(): void {
    this.playLutTick(0.15);
  }

  playDrumNotch(): void {
    if (nbTactile.trigger('drum', 0.5, true, false)) return;
    this.playFromBank(this.drumBank, 1);
  }

  playSwitch(): void {
    if (nbTactile.trigger('switch', 0.4, true, false)) return;
    this.playFromBank(this.switchBank, 1);
  }

  playBoundaryThud(): void {
    const now = Date.now();
    if (now - this.lastBoundaryAt < 110) return;
    this.lastBoundaryAt = now;
    if (nbTactile.trigger('boundary', 1, true, false)) return;
    this.playFromBank(this.boundaryBank, 1);
  }

  playFilmAdvance(): void {
    if (nbTactile.trigger('advance', 0, true, false)) return;
    this.playFromBank(this.advanceBank, 1);
  }

  playFocusLock(): void {
    if (nbTactile.trigger('focus', 0.2, true, false)) return;
    this.playFromBank(this.focusBank, 1);
  }
}

export const soundEngine = new MechanicalSoundEngine();
