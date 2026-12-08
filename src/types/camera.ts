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

export type DoubleExposureBlend =
  | 'analog_film'
  | 'additive'
  | 'screen'
  | 'lighten'
  | 'multiply'
  | 'soft_light'
  | 'overlay';

export type FilmResponseProfile =
  | 'neutral_analog'
  | 'portra_warm'
  | 'cinestill_cool'
  | 'ilford_bw';

export type TonalMaskMode =
  | 'none'
  | 'luminance'
  | 'highlight_weighted'
  | 'shadow_weighted';

export interface DoubleExposureConfig {
  blendMode: DoubleExposureBlend;
  exposure1EV: number; // -3.0 .. +3.0 stops
  exposure2EV: number; // -3.0 .. +3.0 stops
  ghostOpacity: number; // 0.15 .. 0.85 viewfinder composition guide only
  filmProfile: FilmResponseProfile;
  highlightCompression: number; // 0 .. 1 film shoulder strength
  shadowDensity: number; // 0 .. 1 film toe density
  midtoneContrast: number; // -0.5 .. +0.8 S-curve contrast
  blackPoint: number; // 0 .. 0.15 linear lift/clamp
  whitePoint: number; // 0.8 .. 1.2 linear white ceiling
  masterExposureEV: number; // -1.5 .. +1.5 stops overall
  tonalMaskMode: TonalMaskMode;
  tonalMaskStrength: number; // 0 .. 1
  grainAmount: number; // 0 .. 1
  grainSize: number; // 0.5 .. 2.5
  halationAmount: number; // 0 .. 1
  offsetX: number; // -0.5 .. +0.5 normalized width
  offsetY: number; // -0.5 .. +0.5 normalized height
  scale: number; // 0.5 .. 2.5
  rotationDeg: number; // -180 .. +180
}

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
  isMaterial?: boolean;
  m3DeckCard?: string;
  m3TonalBtn?: string;
  m3PillLime?: string;
  m3Cream?: string;
  m3CreamText?: string;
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
  doubleExposureSaveOriginals: boolean;
  doubleExposure: DoubleExposureConfig;
  batterySaverEnabled: boolean;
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
