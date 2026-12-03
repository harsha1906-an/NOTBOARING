import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import {
  generateBoundaryThudWav,
  generateDialTickWav,
  generateDrumNotchWav,
  generateFilmAdvanceWav,
  generateFocusLockWav,
  generateShutterWav,
  generateSwitchWav,
  generateVernierTickWav,
} from '@/utils/soundGenerator';

interface PooledSlot {
  player: AudioPlayer;
  state: 'idle' | 'playing' | 'rewinding';
  startedAt: number;
  resetTimer: ReturnType<typeof setTimeout> | null;
}

interface PooledAudioBank {
  slots: PooledSlot[];
  nextIdx: number;
  rewindDelayMs: number;
}

function makeBank(uris: string[], rewindDelayMs: number): PooledAudioBank {
  const slots: PooledSlot[] = uris.map((uri) => {
    const player = createAudioPlayer(uri);
    try {
      player.shouldCorrectPitch = false;
    } catch {
      // ignore before load
    }
    return {
      player,
      state: 'idle',
      startedAt: 0,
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
  private dialBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 44 };
  private vernierBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 42 };
  private drumBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 72 };
  private switchBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 64 };
  private boundaryBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 56 };
  private advanceBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 160 };
  private focusBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 48 };
  private lastBoundaryAt = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Pre-writes crisp WAV files to cache without eagerly allocating AVPlayers on camera boot. */
  async init(): Promise<void> {
    if (this.wavReady) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const shutterFile = new File(Paths.cache, 'nb_shutter_v5.wav');
        const dialFile = new File(Paths.cache, 'nb_dial_v5.wav');
        const vernierFile = new File(Paths.cache, 'nb_vernier_v5.wav');
        const drumFile = new File(Paths.cache, 'nb_drum_v5.wav');
        const switchFile = new File(Paths.cache, 'nb_switch_v5.wav');
        const boundaryFile = new File(Paths.cache, 'nb_boundary_v5.wav');
        const advanceFile = new File(Paths.cache, 'nb_advance_v5.wav');
        const focusFile = new File(Paths.cache, 'nb_focus_v5.wav');

        await Promise.all([
          shutterFile.write(generateShutterWav(1)),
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

  /** Lazily creates the compact 10-player pool on first user interaction (zero boot AVPlayer overhead). */
  warmUp(): void {
    if (!this.enabled || this.playersLoaded) return;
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

      // 6-slot dial & vernier pools ensure zero skipped ticks even on fast flicks
      this.shutterBank = makeBank([this.uris.shutter], 95);
      this.dialBank = makeBank(Array.from({ length: 6 }, () => this.uris.dial), 44);
      this.vernierBank = makeBank(Array.from({ length: 6 }, () => this.uris.vernier), 42);
      this.drumBank = makeBank([this.uris.drum, this.uris.drum], 64);
      this.switchBank = makeBank([this.uris.sw, this.uris.sw], 60);
      this.boundaryBank = makeBank([this.uris.boundary], 56);
      this.advanceBank = makeBank([this.uris.advance], 160);
      this.focusBank = makeBank([this.uris.focus], 48);
    } catch {
      this.playersLoaded = false;
    }
  }

  private playFromBank(bank: PooledAudioBank, playbackRate = 1): void {
    if (!this.enabled) return;
    if (!this.playersLoaded) {
      this.warmUp();
    }
    if (bank.slots.length === 0) return;

    const count = bank.slots.length;
    let chosen: PooledSlot | null = null;
    for (let i = 0; i < count; i++) {
      const idx = (bank.nextIdx + i) % count;
      const candidate = bank.slots[idx];
      if (candidate.state === 'idle') {
        chosen = candidate;
        bank.nextIdx = (idx + 1) % count;
        break;
      }
    }
    if (!chosen) {
      // Steal oldest slot rather than silently skipping a dial click during rapid flicks
      let oldest = bank.slots[0];
      for (let i = 1; i < count; i++) {
        if (bank.slots[i].startedAt < oldest.startedAt) {
          oldest = bank.slots[i];
        }
      }
      chosen = oldest;
      if (chosen.resetTimer) {
        clearTimeout(chosen.resetTimer);
        chosen.resetTimer = null;
      }
      try {
        chosen.player.pause();
        Promise.resolve(chosen.player.seekTo(0)).catch(() => {});
      } catch {
        // ignore seek error on stolen slot
      }
    }

    chosen.state = 'playing';
    chosen.startedAt = Date.now();
    try {
      const rate = Math.max(0.7, Math.min(1.55, playbackRate));
      if (Math.abs(chosen.player.playbackRate - rate) > 0.02) {
        chosen.player.shouldCorrectPitch = false;
        chosen.player.playbackRate = rate;
      }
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
      // Safety fallback in case a seek promise never settles
      setTimeout(markIdle, 60);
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
    this.playFromBank(this.shutterBank, 1);
  }

  /** Continuous velocity-pitched click (matches WebAudio 1450 + min(450, |v|*900)). */
  playLutTick(speed = 0.15): void {
    const boost = Math.min(0.32, Math.abs(speed) * 1.45);
    this.playFromBank(this.dialBank, 0.96 + boost);
  }

  playVernierTick(speed = 0.12): void {
    const boost = Math.min(0.28, Math.abs(speed) * 1.25);
    this.playFromBank(this.vernierBank, 0.98 + boost);
  }

  playDialTick(): void {
    this.playLutTick(0.15);
  }

  playDrumNotch(): void {
    this.playFromBank(this.drumBank, 1);
  }

  playSwitch(): void {
    this.playFromBank(this.switchBank, 1);
  }

  playBoundaryThud(): void {
    const now = Date.now();
    if (now - this.lastBoundaryAt < 110) return;
    this.lastBoundaryAt = now;
    this.playFromBank(this.boundaryBank, 1);
  }

  playFilmAdvance(): void {
    this.playFromBank(this.advanceBank, 1);
  }

  playFocusLock(): void {
    this.playFromBank(this.focusBank, 1);
  }
}

export const soundEngine = new MechanicalSoundEngine();
