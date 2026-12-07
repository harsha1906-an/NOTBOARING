export type CaptureFormat = 'superraw_dng' | 'graded_jpeg' | 'raw_plus_graded';

export type GridMode = 'off' | 'thirds' | 'crosshair' | 'square';

export type HdrLevel = 'off' | 'low' | 'medium' | 'high';

export type FlashSetting = 'off' | 'auto' | 'on';

export type TimerSeconds = 0 | 3 | 10;

export type ControlTab = 'style' | 'exposure' | 'focus' | 'wb' | 'lens';

export type DialAudioProfile = 'soft_tap' | 'soft_pop' | 'decline_warm' | 'brass_detent';

export type HapticProfile =
  | 'pillowy_soft'
  | 'crisp_taptic'
  | 'mechanical_watch'
  | 'heavy_thump'
  | 'spring_detent'
  | 'off';

export type HapticStrength = 'subtle' | 'balanced' | 'punchy' | 'max';

export type DoubleExposureBlend = 'screen' | 'add' | 'average' | 'lighten';

export interface CameraSkin {
  id: string;
  name: string;
  tagline: string;
  bodyBg: string;
  bodySurface: string;
  bodyElevated: string;
  bodyBevelLight: string;
  bodyBevelDark: string;
  accent: string;
  accentPressed: string;
  shutterCore: string;
  shutterRing: string;
  textPrimary: string;
  textMuted: string;
  ledColor: string;
  isMetallic?: boolean;
  wheelHorizontal: string;
  wheelHorizontalDark: string;
  wheelVertical: string;
  wheelVerticalDark: string;
  pocketDark: string;
  pocketHighlight: string;
}

export interface LutPreset {
  id: string;
  name: string;
  author: string;
  description: string;
  badge: string;
  isCustom?: boolean;
  /** Size N of the N x N x N 3D LUT cube. */
  size: number;
  /** Flattened RGB floats [0..1] of length size^3 * 3 (r fastest, then g, then b). */
  data: Float32Array;
  /** File URI if imported from a .cube file on disk. */
  fileUri?: string;
}

export interface CustomLutMetadata {
  id: string;
  name: string;
  author: string;
  description: string;
  fileUri: string;
  size: number;
}

export interface ManualControlsState {
  isManual: boolean;
  exposureBias: number;
  iso: number;
  shutterSpeed: number; // seconds, e.g. 1/125 = 0.008
  aperture: number; // f-stop, e.g. 1.8, 2.8, 4.0, 8.0
  focusPosition: number; // 0.0 (macro) .. 1.0 (infinity)
  focusLocked: boolean;
  exposureLocked: boolean;
  wbTemperature: number; // Kelvin 2500..8500
  wbTint: number; // -150..150
  wbLocked: boolean;
  warmthAdjust: number; // -1..1 GPU micro-adjust
  contrastAdjust: number; // -1..1 GPU micro-adjust
}

export interface AppSettings {
  skinId: string;
  activeLutId: string;
  lutIntensity: number; // 0..1
  captureFormat: CaptureFormat;
  hdrLevel: HdrLevel;
  gridMode: GridMode;
  polaroidReview: boolean;
  filmGrain: number; // 0..1
  bloomAmount: number; // 0..1 Pro-Mist dreamy highlight halation
  focusPeaking: boolean;
  zebraStripes: boolean;
  showHistogram: boolean;
  hapticsEnabled: boolean;
  soundEnabled: boolean;
  dialAudioProfile: DialAudioProfile;
  hapticProfile: HapticProfile;
  hapticStrength: HapticStrength;
  doubleExposureEnabled: boolean;
  doubleExposureBlend: DoubleExposureBlend;
  doubleExposureBalance: number; // 0.2..0.8 ghost overlay & composite weight
  timerSeconds: TimerSeconds;
}

export interface CapturedPhotoRecord {
  id: string;
  createdAt: number;
  gradedUri: string;
  rawDngUri?: string;
  mediaAssetId?: string;
  width: number;
  height: number;
  lutName: string;
  lutIntensity: number;
  captureFormat: CaptureFormat;
  iso?: number;
  shutterSpeed?: number;
  aperture?: number;
  exposureBias?: number;
  lensLabel: string;
  cameraPosition: 'back' | 'front';
}

export interface AchievementDef {
  id: string;
  title: string;
  description: string;
  icon: string;
}

export interface AchievementProgress {
  unlockedIds: string[];
  totalShots: number;
  rawShots: number;
  monoShots: number;
  importedLuts: number;
  skinsTried: string[];
}
