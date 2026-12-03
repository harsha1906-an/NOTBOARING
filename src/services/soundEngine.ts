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
  private dialBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 48 };
  private vernierBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 46 };
  private drumBank: PooledAudioBank = { slots: [], nextIdx: 0, rewindDelayMs: 68 };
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

  /** Lazily creates the pre-rewound audio pool before user interacts with dials. */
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

      const dialRates = [0.96, 1.0, 1.05, 1.1, 1.16, 1.24, 0.98, 1.04, 1.12, 1.2];
      // 10-slot pre-pitched banks never contend with in-flight seekTo(0) even during 60Hz+ fast flicks
      this.shutterBank = makeBank([this.uris.shutter], 95);
      this.dialBank = makeBank(
        Array.from({ length: 10 }, () => this.uris.dial),
        48,
        dialRates,
      );
      this.vernierBank = makeBank(
        Array.from({ length: 10 }, () => this.uris.vernier),
        46,
        dialRates,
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
    this.playFromBank(this.shutterBank, 1);
  }

  /** Continuous velocity-pitched click (matches WebAudio 1450 + min(450, |v|*900)). */
  playLutTick(speed = 0.15): void {
    const boost = Math.min(0.28, Math.abs(speed) * 1.1);
    this.playFromBank(this.dialBank, 0.96 + boost);
  }

  playVernierTick(speed = 0.12): void {
    const boost = Math.min(0.26, Math.abs(speed) * 1.1);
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
