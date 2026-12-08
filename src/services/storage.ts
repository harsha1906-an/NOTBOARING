import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import type {
  AchievementProgress,
  AppSettings,
  CapturedPhotoRecord,
  CustomLutMetadata,
  LutPreset,
} from '@/types/camera';
import { parseCubeLutText } from '@/utils/cubeParser';
import { DEFAULT_DOUBLE_EXPOSURE_CONFIG } from '@/utils/doubleExposureMath';

const KEYS = {
  SETTINGS: 'nbcam_settings_v1',
  CUSTOM_LUTS: 'nbcam_custom_luts_v1',
  GALLERY: 'nbcam_gallery_v1',
  ACHIEVEMENTS: 'nbcam_achievements_v1',
};

export { DEFAULT_DOUBLE_EXPOSURE_CONFIG };

export const DEFAULT_SETTINGS: AppSettings = {
  skinId: 'classic-coral',
  activeLutId: 'superraw-natural',
  lutIntensity: 1.0,
  captureFormat: 'raw_plus_graded',
  hdrLevel: 'medium',
  gridMode: 'thirds',
  polaroidReview: false,
  filmGrain: 0.14,
  bloomAmount: 0,
  focusPeaking: false,
  zebraStripes: false,
  showHistogram: true,
  hapticsEnabled: true,
  soundEnabled: true,
  dialAudioProfile: 'soft_tap',
  hapticProfile: 'pillowy_soft',
  hapticStrength: 'balanced',
  doubleExposureEnabled: false,
  doubleExposureSaveOriginals: true,
  doubleExposure: DEFAULT_DOUBLE_EXPOSURE_CONFIG,
  batterySaverEnabled: true,
  timerSeconds: 0,
};

export const DEFAULT_ACHIEVEMENTS: AchievementProgress = {
  unlockedIds: [],
  totalShots: 0,
  rawShots: 0,
  monoShots: 0,
  importedLuts: 0,
  skinsTried: ['classic-coral'],
};

function getLutsDir(): Directory {
  const dir = new Directory(Paths.document, 'luts');
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

export function getPhotosDir(): Directory {
  const dir = new Directory(Paths.document, 'photos');
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.SETTINGS);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      doubleExposure: {
        ...DEFAULT_DOUBLE_EXPOSURE_CONFIG,
        ...(parsed.doubleExposure ?? {}),
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await AsyncStorage.setItem(KEYS.SETTINGS, JSON.stringify(settings));
}

export async function loadCustomLuts(): Promise<LutPreset[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.CUSTOM_LUTS);
    if (!raw) return [];
    const metas = JSON.parse(raw) as CustomLutMetadata[];
    const loaded: LutPreset[] = [];
    for (const meta of metas) {
      const file = new File(meta.fileUri);
      if (!file.exists) continue;
      const text = await file.text();
      const parsed = parseCubeLutText(text, meta.name);
      loaded.push({
        id: meta.id,
        name: meta.name,
        author: meta.author,
        description: meta.description,
        badge: 'LUT',
        isCustom: true,
        size: parsed.size,
        data: parsed.data,
        fileUri: meta.fileUri,
      });
    }
    return loaded;
  } catch (err) {
    console.warn('Failed to load custom LUTs:', err);
    return [];
  }
}

export async function importCustomCubeFile(sourceUri: string, fileName: string): Promise<LutPreset> {
  const srcFile = new File(sourceUri);
  const content = await srcFile.text();
  const baseName = fileName.replace(/\.cube$/i, '').replace(/[_-]+/g, ' ').trim();
  const parsed = parseCubeLutText(content, baseName || 'Custom LUT');

  const id = `custom-${Date.now()}`;
  const destFile = new File(getLutsDir(), `${id}.cube`);
  await destFile.write(content);

  const preset: LutPreset = {
    id,
    name: parsed.title.slice(0, 18),
    author: 'Imported .cube',
    description: `Custom ${parsed.size}³ 3D LUT`,
    badge: `${parsed.size}³`,
    isCustom: true,
    size: parsed.size,
    data: parsed.data,
    fileUri: destFile.uri,
  };

  const raw = await AsyncStorage.getItem(KEYS.CUSTOM_LUTS);
  const existing: CustomLutMetadata[] = raw ? JSON.parse(raw) : [];
  existing.push({
    id: preset.id,
    name: preset.name,
    author: preset.author,
    description: preset.description,
    fileUri: destFile.uri,
    size: preset.size,
  });
  await AsyncStorage.setItem(KEYS.CUSTOM_LUTS, JSON.stringify(existing));

  return preset;
}

export async function deleteCustomLut(id: string): Promise<void> {
  const raw = await AsyncStorage.getItem(KEYS.CUSTOM_LUTS);
  if (!raw) return;
  const metas: CustomLutMetadata[] = JSON.parse(raw);
  const target = metas.find((m) => m.id === id);
  if (target) {
    const file = new File(target.fileUri);
    if (file.exists) file.delete();
  }
  const next = metas.filter((m) => m.id !== id);
  await AsyncStorage.setItem(KEYS.CUSTOM_LUTS, JSON.stringify(next));
}

export async function loadGallery(): Promise<CapturedPhotoRecord[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.GALLERY);
    if (!raw) return [];
    const list = JSON.parse(raw) as CapturedPhotoRecord[];
    // Filter out entries whose local preview file no longer exists
    return list.filter((item) => new File(item.gradedUri).exists);
  } catch {
    return [];
  }
}

export async function appendGalleryRecord(record: CapturedPhotoRecord): Promise<CapturedPhotoRecord[]> {
  const existing = await loadGallery();
  const next = [record, ...existing].slice(0, 200);
  await AsyncStorage.setItem(KEYS.GALLERY, JSON.stringify(next));
  return next;
}

export async function removeGalleryRecord(id: string): Promise<CapturedPhotoRecord[]> {
  const existing = await loadGallery();
  const target = existing.find((item) => item.id === id);
  if (target) {
    const g = new File(target.gradedUri);
    if (g.exists) g.delete();
    if (target.rawDngUri) {
      const r = new File(target.rawDngUri);
      if (r.exists) r.delete();
    }
  }
  const next = existing.filter((item) => item.id !== id);
  await AsyncStorage.setItem(KEYS.GALLERY, JSON.stringify(next));
  return next;
}

export async function loadAchievements(): Promise<AchievementProgress> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.ACHIEVEMENTS);
    if (!raw) return DEFAULT_ACHIEVEMENTS;
    return { ...DEFAULT_ACHIEVEMENTS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_ACHIEVEMENTS;
  }
}

export async function saveAchievements(progress: AchievementProgress): Promise<void> {
  await AsyncStorage.setItem(KEYS.ACHIEVEMENTS, JSON.stringify(progress));
}
