import type { SkImage } from '@shopify/react-native-skia';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { BUILTIN_LUTS } from '@/constants/luts';
import { getSkinById } from '@/constants/skins';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import {
  appendGalleryRecord,
  DEFAULT_ACHIEVEMENTS,
  DEFAULT_SETTINGS,
  deleteCustomLut,
  importCustomCubeFile,
  loadAchievements,
  loadCustomLuts,
  loadGallery,
  loadSettings,
  removeGalleryRecord,
  saveAchievements,
  saveSettings,
} from '@/services/storage';
import type {
  AchievementProgress,
  AppSettings,
  CameraSkin,
  CapturedPhotoRecord,
  LutPreset,
} from '@/types/camera';
import { buildLutStripImage } from '@/utils/cubeParser';

interface CameraStoreValue {
  ready: boolean;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
  skin: CameraSkin;
  allLuts: LutPreset[];
  activeLut: LutPreset;
  activeLutStrip: SkImage | null;
  gallery: CapturedPhotoRecord[];
  achievements: AchievementProgress;
  importCubeLut: (uri: string, fileName: string) => Promise<LutPreset>;
  removeCustomLut: (id: string) => Promise<void>;
  addCapturedPhoto: (record: CapturedPhotoRecord) => Promise<void>;
  deletePhoto: (id: string) => Promise<void>;
}

const CameraStoreContext = createContext<CameraStoreValue | null>(null);

export function CameraStoreProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [customLuts, setCustomLuts] = useState<LutPreset[]>([]);
  const [gallery, setGallery] = useState<CapturedPhotoRecord[]>([]);
  const [achievements, setAchievements] = useState<AchievementProgress>(DEFAULT_ACHIEVEMENTS);

  const [activeLutStrip, setActiveLutStrip] = useState<SkImage | null>(null);

  // Cache compiled Skia LUT strip textures by LUT id
  const lutStripCacheRef = useRef<Map<string, SkImage>>(new Map());
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await soundEngine.init();
      const [loadedSettings, loadedLuts, loadedGallery, loadedAchievements] = await Promise.all([
        loadSettings(),
        loadCustomLuts(),
        loadGallery(),
        loadAchievements(),
      ]);
      if (!mounted) return;
      haptics.setEnabled(loadedSettings.hapticsEnabled);
      haptics.setProfile(loadedSettings.hapticProfile);
      haptics.setStrength(loadedSettings.hapticStrength);
      soundEngine.setEnabled(loadedSettings.soundEnabled);
      soundEngine.setDialAudioProfile(loadedSettings.dialAudioProfile);
      setSettings(loadedSettings);
      setCustomLuts(loadedLuts);
      setGallery(loadedGallery);
      setAchievements(loadedAchievements);
      setReady(true);
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const allLuts = useMemo(() => [...BUILTIN_LUTS, ...customLuts], [customLuts]);

  const activeLut = useMemo(
    () => allLuts.find((l) => l.id === settings.activeLutId) ?? BUILTIN_LUTS[0],
    [allLuts, settings.activeLutId],
  );

  useEffect(() => {
    const cached = lutStripCacheRef.current.get(activeLut.id);
    if (cached) {
      setActiveLutStrip(cached);
      return;
    }
    const built = buildLutStripImage(activeLut);
    if (built) {
      lutStripCacheRef.current.set(activeLut.id, built);
    }
    setActiveLutStrip(built);
  }, [activeLut]);

  const skin = useMemo(() => getSkinById(settings.skinId), [settings.skinId]);

  const updateSettings = useCallback((patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      if (patch.hapticsEnabled !== undefined) {
        haptics.setEnabled(patch.hapticsEnabled);
      }
      if (patch.hapticProfile !== undefined) {
        haptics.setProfile(patch.hapticProfile);
      }
      if (patch.hapticStrength !== undefined) {
        haptics.setStrength(patch.hapticStrength);
      }
      if (patch.soundEnabled !== undefined) {
        soundEngine.setEnabled(patch.soundEnabled);
      }
      if (patch.dialAudioProfile !== undefined) {
        soundEngine.setDialAudioProfile(patch.dialAudioProfile);
      }
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = setTimeout(() => {
        saveSettings(next).catch(() => {});
      }, 280);
      return next;
    });

    if (patch.skinId) {
      setAchievements((prev) => {
        if (prev.skinsTried.includes(patch.skinId!)) return prev;
        const skinsTried = [...prev.skinsTried, patch.skinId!];
        const unlocked = new Set(prev.unlockedIds);
        if (skinsTried.length >= 3) unlocked.add('skin_collector');
        const next: AchievementProgress = {
          ...prev,
          skinsTried,
          unlockedIds: Array.from(unlocked),
        };
        saveAchievements(next).catch(() => {});
        return next;
      });
    }
  }, []);

  const importCubeLut = useCallback(async (uri: string, fileName: string) => {
    const preset = await importCustomCubeFile(uri, fileName);
    setCustomLuts((prev) => [...prev, preset]);
    updateSettings({ activeLutId: preset.id, lutIntensity: 1 });
    setAchievements((prev) => {
      const unlocked = new Set(prev.unlockedIds);
      unlocked.add('lut_alchemist');
      const next: AchievementProgress = {
        ...prev,
        importedLuts: prev.importedLuts + 1,
        unlockedIds: Array.from(unlocked),
      };
      saveAchievements(next).catch(() => {});
      return next;
    });
    return preset;
  }, [updateSettings]);

  const removeCustomLut = useCallback(
    async (id: string) => {
      await deleteCustomLut(id);
      const cached = lutStripCacheRef.current.get(id);
      if (cached) {
        cached.dispose();
        lutStripCacheRef.current.delete(id);
      }
      setCustomLuts((prev) => prev.filter((l) => l.id !== id));
      if (settings.activeLutId === id) {
        updateSettings({ activeLutId: BUILTIN_LUTS[0].id });
      }
    },
    [settings.activeLutId, updateSettings],
  );

  const addCapturedPhoto = useCallback(async (record: CapturedPhotoRecord) => {
    const nextGallery = await appendGalleryRecord(record);
    setGallery(nextGallery);

    setAchievements((prev) => {
      const totalShots = prev.totalShots + 1;
      const rawShots = prev.rawShots + (record.rawDngUri ? 1 : 0);
      const isMono =
        record.lutName.toLowerCase().includes('mono') ||
        record.lutName.toLowerCase().includes('b&w');
      const monoShots = prev.monoShots + (isMono ? 1 : 0);

      const unlocked = new Set(prev.unlockedIds);
      if (totalShots >= 1) unlocked.add('first_frame');
      if (rawShots >= 1) unlocked.add('raw_purist');
      if (monoShots >= 5) unlocked.add('tokyo_drifter');
      if (totalShots >= 50) unlocked.add('century_roll');

      const next: AchievementProgress = {
        ...prev,
        totalShots,
        rawShots,
        monoShots,
        unlockedIds: Array.from(unlocked),
      };
      saveAchievements(next).catch(() => {});
      return next;
    });
  }, []);

  const deletePhoto = useCallback(async (id: string) => {
    const next = await removeGalleryRecord(id);
    setGallery(next);
  }, []);

  const value = useMemo<CameraStoreValue>(
    () => ({
      ready,
      settings,
      updateSettings,
      skin,
      allLuts,
      activeLut,
      activeLutStrip,
      gallery,
      achievements,
      importCubeLut,
      removeCustomLut,
      addCapturedPhoto,
      deletePhoto,
    }),
    [
      ready,
      settings,
      updateSettings,
      skin,
      allLuts,
      activeLut,
      activeLutStrip,
      gallery,
      achievements,
      importCubeLut,
      removeCustomLut,
      addCapturedPhoto,
      deletePhoto,
    ],
  );

  return <CameraStoreContext.Provider value={value}>{children}</CameraStoreContext.Provider>;
}

export function useCameraStore(): CameraStoreValue {
  const ctx = useContext(CameraStoreContext);
  if (!ctx) throw new Error('useCameraStore must be used inside CameraStoreProvider');
  return ctx;
}
