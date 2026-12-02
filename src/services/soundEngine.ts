import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import {
  generateDialTickWav,
  generateFocusLockWav,
  generateShutterWav,
  generateSwitchWav,
} from '@/utils/soundGenerator';

class MechanicalSoundEngine {
  private initialized = false;
  private enabled = true;
  private shutterPlayers: AudioPlayer[] = [];
  private shutterIndex = 0;
  private dialPlayer: AudioPlayer | null = null;
  private switchPlayer: AudioPlayer | null = null;
  private focusPlayer: AudioPlayer | null = null;
  private lastTickTime = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    try {
      await setAudioModeAsync({
        playsInSilentMode: true,
        interruptionMode: 'mixWithOthers',
      });

      // Three subtle shutter variants so consecutive clicks never sound identical
      const shutter1 = new File(Paths.cache, 'nb_shutter_1.wav');
      const shutter2 = new File(Paths.cache, 'nb_shutter_2.wav');
      const shutter3 = new File(Paths.cache, 'nb_shutter_3.wav');
      const dial = new File(Paths.cache, 'nb_dial.wav');
      const sw = new File(Paths.cache, 'nb_switch.wav');
      const focus = new File(Paths.cache, 'nb_focus.wav');

      await Promise.all([
        shutter1.write(generateShutterWav(1)),
        shutter2.write(generateShutterWav(2)),
        shutter3.write(generateShutterWav(3)),
        dial.write(generateDialTickWav()),
        sw.write(generateSwitchWav()),
        focus.write(generateFocusLockWav()),
      ]);

      this.shutterPlayers = [
        createAudioPlayer(shutter1.uri),
        createAudioPlayer(shutter2.uri),
        createAudioPlayer(shutter3.uri),
      ];
      this.dialPlayer = createAudioPlayer(dial.uri);
      this.switchPlayer = createAudioPlayer(sw.uri);
      this.focusPlayer = createAudioPlayer(focus.uri);
    } catch (err) {
      console.warn('SoundEngine init warning:', err);
    }
  }

  private replay(player: AudioPlayer | null): void {
    if (!this.enabled || !player) return;
    try {
      player.seekTo(0).then(() => player.play()).catch(() => {});
    } catch {
      // ignore rapid audio contention
    }
  }

  playShutter(): void {
    if (!this.enabled || this.shutterPlayers.length === 0) return;
    const player = this.shutterPlayers[this.shutterIndex % this.shutterPlayers.length];
    this.shutterIndex++;
    this.replay(player);
  }

  playDialTick(): void {
    const now = Date.now();
    if (now - this.lastTickTime < 28) return;
    this.lastTickTime = now;
    this.replay(this.dialPlayer);
  }

  playSwitch(): void {
    this.replay(this.switchPlayer);
  }

  playFocusLock(): void {
    this.replay(this.focusPlayer);
  }
}

export const soundEngine = new MechanicalSoundEngine();
