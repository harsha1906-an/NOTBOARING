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

interface PooledAudioBank {
  players: AudioPlayer[];
  nextIdx: number;
  resetAfterMs: number;
}

class MechanicalSoundEngine {
  private initialized = false;
  private initPromise: Promise<void> | null = null;
  private enabled = true;
  private shutterBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 110 };
  private lutTickTiers: PooledAudioBank[] = [];
  private vernierBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 45 };
  private drumBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 85 };
  private switchBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 85 };
  private boundaryBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 75 };
  private advanceBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 175 };
  private focusBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 60 };
  private lastTickTime = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        await setAudioModeAsync({
          playsInSilentMode: true,
          interruptionMode: 'mixWithOthers',
        });

        const shutter1 = new File(Paths.cache, 'nb_shutter_v3_1.wav');
        const shutter2 = new File(Paths.cache, 'nb_shutter_v3_2.wav');
        const shutter3 = new File(Paths.cache, 'nb_shutter_v3_3.wav');
        const dial0 = new File(Paths.cache, 'nb_dial_v3_0.wav');
        const dial1 = new File(Paths.cache, 'nb_dial_v3_1.wav');
        const dial2 = new File(Paths.cache, 'nb_dial_v3_2.wav');
        const dial3 = new File(Paths.cache, 'nb_dial_v3_3.wav');
        const vernier = new File(Paths.cache, 'nb_vernier_v3.wav');
        const drum = new File(Paths.cache, 'nb_drum_v3.wav');
        const sw = new File(Paths.cache, 'nb_switch_v3.wav');
        const boundary = new File(Paths.cache, 'nb_boundary_v3.wav');
        const advance = new File(Paths.cache, 'nb_advance_v3.wav');
        const focus = new File(Paths.cache, 'nb_focus_v3.wav');

        await Promise.all([
          shutter1.write(generateShutterWav(1)),
          shutter2.write(generateShutterWav(2)),
          shutter3.write(generateShutterWav(3)),
          dial0.write(generateDialTickWav(0)),
          dial1.write(generateDialTickWav(1)),
          dial2.write(generateDialTickWav(2)),
          dial3.write(generateDialTickWav(3)),
          vernier.write(generateVernierTickWav()),
          drum.write(generateDrumNotchWav()),
          sw.write(generateSwitchWav()),
          boundary.write(generateBoundaryThudWav()),
          advance.write(generateFilmAdvanceWav()),
          focus.write(generateFocusLockWav()),
        ]);

        this.shutterBank.players = [
          createAudioPlayer(shutter1.uri),
          createAudioPlayer(shutter2.uri),
          createAudioPlayer(shutter3.uri),
        ];

        this.lutTickTiers = [dial0, dial1, dial2, dial3].map((f) => ({
          players: [createAudioPlayer(f.uri), createAudioPlayer(f.uri)],
          nextIdx: 0,
          resetAfterMs: 55,
        }));

        this.vernierBank.players = [
          createAudioPlayer(vernier.uri),
          createAudioPlayer(vernier.uri),
          createAudioPlayer(vernier.uri),
        ];
        this.drumBank.players = [createAudioPlayer(drum.uri), createAudioPlayer(drum.uri)];
        this.switchBank.players = [createAudioPlayer(sw.uri), createAudioPlayer(sw.uri)];
        this.boundaryBank.players = [createAudioPlayer(boundary.uri)];
        this.advanceBank.players = [createAudioPlayer(advance.uri)];
        this.focusBank.players = [createAudioPlayer(focus.uri), createAudioPlayer(focus.uri)];

        this.initialized = true;
      } catch (err) {
        console.warn('SoundEngine init warning:', err);
      }
    })();

    return this.initPromise;
  }

  private playFromBank(bank: PooledAudioBank | undefined): void {
    if (!this.enabled || !bank || bank.players.length === 0) return;
    const player = bank.players[bank.nextIdx % bank.players.length];
    bank.nextIdx = (bank.nextIdx + 1) % bank.players.length;
    try {
      player.play();
      setTimeout(() => {
        try {
          player.seekTo(0).catch(() => {});
        } catch {
          // ignore if released
        }
      }, bank.resetAfterMs);
    } catch {
      // ignore rapid contention
    }
  }

  playShutter(): void {
    this.playFromBank(this.shutterBank);
  }

  /** Pitch scales dynamically with wheel velocity (slow brass click -> bright crystal flick). */
  playLutTick(speed = 0.15): void {
    const now = Date.now();
    if (now - this.lastTickTime < 22) return;
    this.lastTickTime = now;
    const abs = Math.abs(speed);
    const tier = abs > 0.34 ? 3 : abs > 0.2 ? 2 : abs > 0.09 ? 1 : 0;
    this.playFromBank(this.lutTickTiers[tier] ?? this.lutTickTiers[0]);
  }

  playVernierTick(): void {
    const now = Date.now();
    if (now - this.lastTickTime < 20) return;
    this.lastTickTime = now;
    this.playFromBank(this.vernierBank);
  }

  playDialTick(): void {
    this.playLutTick(0.15);
  }

  playDrumNotch(): void {
    this.playFromBank(this.drumBank);
  }

  playSwitch(): void {
    this.playFromBank(this.switchBank);
  }

  playBoundaryThud(): void {
    this.playFromBank(this.boundaryBank);
  }

  playFilmAdvance(): void {
    this.playFromBank(this.advanceBank);
  }

  playFocusLock(): void {
    this.playFromBank(this.focusBank);
  }
}

export const soundEngine = new MechanicalSoundEngine();
