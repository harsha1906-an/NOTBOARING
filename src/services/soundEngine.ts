import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import {
  generateDialTickWav,
  generateFocusLockWav,
  generateShutterWav,
  generateSwitchWav,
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
  private dialBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 65 };
  private switchBank: PooledAudioBank = { players: [], nextIdx: 0, resetAfterMs: 85 };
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

        // Versioned filenames ensure old cached WAVs never linger across app updates
        const shutter1 = new File(Paths.cache, 'nb_shutter_v2_1.wav');
        const shutter2 = new File(Paths.cache, 'nb_shutter_v2_2.wav');
        const shutter3 = new File(Paths.cache, 'nb_shutter_v2_3.wav');
        const dial = new File(Paths.cache, 'nb_dial_v2.wav');
        const sw = new File(Paths.cache, 'nb_switch_v2.wav');
        const focus = new File(Paths.cache, 'nb_focus_v2.wav');

        await Promise.all([
          shutter1.write(generateShutterWav(1)),
          shutter2.write(generateShutterWav(2)),
          shutter3.write(generateShutterWav(3)),
          dial.write(generateDialTickWav()),
          sw.write(generateSwitchWav()),
          focus.write(generateFocusLockWav()),
        ]);

        // Pre-warm pooled players sitting at position 0 so `.play()` executes with zero seek delay
        this.shutterBank.players = [
          createAudioPlayer(shutter1.uri),
          createAudioPlayer(shutter2.uri),
          createAudioPlayer(shutter3.uri),
        ];
        this.dialBank.players = [
          createAudioPlayer(dial.uri),
          createAudioPlayer(dial.uri),
          createAudioPlayer(dial.uri),
          createAudioPlayer(dial.uri),
        ];
        this.switchBank.players = [
          createAudioPlayer(sw.uri),
          createAudioPlayer(sw.uri),
        ];
        this.focusBank.players = [
          createAudioPlayer(focus.uri),
          createAudioPlayer(focus.uri),
        ];

        this.initialized = true;
      } catch (err) {
        console.warn('SoundEngine init warning:', err);
      }
    })();

    return this.initPromise;
  }

  private playFromBank(bank: PooledAudioBank): void {
    if (!this.enabled || bank.players.length === 0) return;
    const player = bank.players[bank.nextIdx % bank.players.length];
    bank.nextIdx = (bank.nextIdx + 1) % bank.players.length;
    try {
      player.play();
      // Rewind AFTER the short waveform finishes so next trigger starts synchronously with 0ms seek wait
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

  playDialTick(): void {
    const now = Date.now();
    if (now - this.lastTickTime < 26) return;
    this.lastTickTime = now;
    this.playFromBank(this.dialBank);
  }

  playSwitch(): void {
    this.playFromBank(this.switchBank);
  }

  playFocusLock(): void {
    this.playFromBank(this.focusBank);
  }
}

export const soundEngine = new MechanicalSoundEngine();
