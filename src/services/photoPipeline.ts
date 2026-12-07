import {
  FilterMode,
  ImageFormat,
  MipmapMode,
  Skia,
  type SkImage,
  TileMode,
} from '@shopify/react-native-skia';
import { File } from 'expo-file-system';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { Platform } from 'react-native';
import type { CameraPhotoOutput, FlashMode } from 'react-native-vision-camera';
import { processDoubleExposureFullRes } from '@/services/doubleExposureEngine';
import type {
  AppSettings,
  CapturedPhotoRecord,
  DoubleExposureConfig,
  LutPreset,
  ManualControlsState,
} from '@/types/camera';
import { computeApertureOpticalParams } from '@/utils/manualExposure';
import { buildMasterShaderUniforms, getMasterCameraEffect } from '@/utils/shaders';
import { getPhotosDir } from './storage';

export interface CaptureParams {
  photoOutput: CameraPhotoOutput | null;
  rawPhotoOutput: CameraPhotoOutput | null;
  takeViewfinderSnapshot: () => SkImage | undefined;
  settings: AppSettings;
  lut: LutPreset;
  lutStripImage: SkImage;
  manual: ManualControlsState;
  flashMode: FlashMode;
  lensLabel: string;
  cameraPosition: 'back' | 'front';
  supportsRaw: boolean;
  doubleExposureFirstUri?: string;
}

export interface ExposureFrameResult {
  fileUri: string;
  width: number;
  height: number;
}

export type FirstExposureResult = ExposureFrameResult;

const MAX_GRADED_LONG_EDGE = 3200;

/**
 * Applies the active 3D LUT + warmth/contrast/grain/bloom SkSL shader to any SkImage on an offscreen GPU surface
 * and returns encoded JPEG bytes. Caps surface dimensions safely under GPU texture limits (e.g. Pixel 8a 64MP).
 */
function renderGradedJpegBytes(
  sourceImage: SkImage,
  lut: LutPreset,
  lutStripImage: SkImage,
  settings: AppSettings,
  manual: ManualControlsState,
): Uint8Array {
  const srcWidth = sourceImage.width();
  const srcHeight = sourceImage.height();
  const longEdge = Math.max(srcWidth, srcHeight);
  const baseScale = longEdge > MAX_GRADED_LONG_EDGE ? MAX_GRADED_LONG_EDGE / longEdge : 1;

  let outWidth = Math.max(2, Math.round(srcWidth * baseScale));
  let outHeight = Math.max(2, Math.round(srcHeight * baseScale));
  let surface = Skia.Surface.MakeOffscreen(outWidth, outHeight);
  if (!surface) {
    // Fallback to a conservative 2048px surface on memory-constrained devices
    const safeScale = Math.min(1, 2048 / Math.max(1, longEdge));
    outWidth = Math.max(2, Math.round(srcWidth * safeScale));
    outHeight = Math.max(2, Math.round(srcHeight * safeScale));
    surface = Skia.Surface.MakeOffscreen(outWidth, outHeight);
  }
  if (!surface) {
    throw new Error('Could not allocate offscreen Skia surface for JPEG export.');
  }

  const canvas = surface.getCanvas();
  const effect = getMasterCameraEffect();
  const srcShader = sourceImage.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );
  const lutShader = lutStripImage.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );

  const { apertureEvDelta, apertureBlur, vignetteStrength } = computeApertureOpticalParams(
    manual.aperture,
    manual.isManual,
  );
  const wbWarmth = (manual.wbTemperature - 5500) / 3000;

  const shader = effect.makeShaderWithChildren(
    buildMasterShaderUniforms({
      lutSize: lut.size,
      lutIntensity: settings.lutIntensity,
      warmth: manual.warmthAdjust + wbWarmth * 0.45,
      contrast: manual.contrastAdjust,
      exposureTrim: manual.isManual ? apertureEvDelta * 0.65 : 0,
      apertureBlur,
      vignetteStrength,
      frameWidth: srcWidth,
      frameHeight: srcHeight,
      grainAmount: settings.filmGrain,
      grainSeed: (Date.now() % 1000) / 1000,
      showPeaking: 0,
      showZebras: 0,
      zebraPhase: 0,
      bloomAmount: settings.bloomAmount ?? 0,
    }),
    [srcShader, lutShader],
  );

  const paint = Skia.Paint();
  let snapshot: SkImage | undefined;
  try {
    paint.setShader(shader);
    canvas.save();
    if (outWidth !== srcWidth || outHeight !== srcHeight) {
      canvas.scale(outWidth / srcWidth, outHeight / srcHeight);
    }
    canvas.drawRect({ x: 0, y: 0, width: srcWidth, height: srcHeight }, paint);
    canvas.restore();

    snapshot = surface.makeImageSnapshot();
    return snapshot.encodeToBytes(ImageFormat.JPEG, 94);
  } finally {
    snapshot?.dispose();
    paint.dispose();
    shader.dispose();
    lutShader.dispose();
    srcShader.dispose();
    surface.dispose();
  }
}

function toFileUri(pathOrUri: string): string {
  return pathOrUri.startsWith('file://') ? pathOrUri : `file://${pathOrUri}`;
}

/**
 * Saves any local file URI into iOS Photos / Android MediaStore DCIM using Scoped Storage safely.
 */
export async function saveUriToMediaLibrary(fileUri: string): Promise<string | undefined> {
  try {
    const canWriteWithoutReadPerm =
      Platform.OS === 'android' && Number(Platform.Version) >= 29;

    if (canWriteWithoutReadPerm) {
      try {
        const asset = await Asset.create(fileUri);
        return asset.id;
      } catch {
        const perm = await requestPermissionsAsync(false, ['photo']);
        if (perm.granted) {
          const asset = await Asset.create(fileUri);
          return asset.id;
        }
      }
      return undefined;
    }

    const perm = await requestPermissionsAsync(
      Platform.OS === 'ios',
      Platform.OS === 'android' ? ['photo'] : undefined,
    );
    if (perm.granted) {
      const asset = await Asset.create(fileUri);
      return asset.id;
    }
  } catch (err) {
    console.warn('MediaLibrary save warning:', err);
  }
  return undefined;
}

/**
 * Captures a single full-resolution original exposure JPEG to persistent storage (so originals remain
 * untouched for live ghost framing, alignment, re-blending, and optionally saving to Photos).
 */
export async function captureSingleOriginalExposure(params: {
  photoOutput: CameraPhotoOutput | null;
  takeViewfinderSnapshot: () => SkImage | undefined;
  settings: AppSettings;
  flashMode: FlashMode;
  slot: 1 | 2;
}): Promise<ExposureFrameResult> {
  const { photoOutput, takeViewfinderSnapshot, settings, flashMode, slot } = params;
  const photosDir = getPhotosDir();
  const outFile = new File(photosDir, `nb_de_exp${slot}_${Date.now()}.jpg`);

  if (photoOutput) {
    const photo = await photoOutput.capturePhoto(
      {
        flashMode,
        enableShutterSound: false,
        enableVirtualDeviceFusion: settings.hdrLevel !== 'off',
      },
      {},
    );
    try {
      const encodedData = await photo.getFileDataAsync();
      const rawBytes = new Uint8Array(encodedData);
      await outFile.write(rawBytes);

      let w = photo.width;
      let h = photo.height;
      if (w <= 0 || h <= 0) {
        const skData = Skia.Data.fromBytes(rawBytes);
        const decoded = Skia.Image.MakeImageFromEncoded(skData);
        if (decoded) {
          w = decoded.width();
          h = decoded.height();
          decoded.dispose();
        }
        skData.dispose();
      }

      if (settings.doubleExposureSaveOriginals) {
        await saveUriToMediaLibrary(outFile.uri);
      }
      return { fileUri: outFile.uri, width: w, height: h };
    } finally {
      photo.dispose();
    }
  }

  const snap = takeViewfinderSnapshot();
  if (!snap) {
    throw new Error(`Could not capture exposure frame ${slot}.`);
  }
  try {
    const bytes = snap.encodeToBytes(ImageFormat.JPEG, 94);
    await outFile.write(bytes);
    if (settings.doubleExposureSaveOriginals) {
      await saveUriToMediaLibrary(outFile.uri);
    }
    return { fileUri: outFile.uri, width: snap.width(), height: snap.height() };
  } finally {
    snap.dispose();
  }
}

export async function captureFirstExposure(params: {
  photoOutput: CameraPhotoOutput | null;
  takeViewfinderSnapshot: () => SkImage | undefined;
  settings: AppSettings;
  flashMode: FlashMode;
}): Promise<FirstExposureResult> {
  return captureSingleOriginalExposure({ ...params, slot: 1 });
}

/**
 * Re-processes two preserved full-resolution original captures with updated DoubleExposureConfig
 * and saves the refined photograph to the camera gallery and device Photos library.
 */
export async function exportRefinedDoubleExposure(params: {
  firstUri: string;
  secondUri: string;
  config: DoubleExposureConfig;
  settings: AppSettings;
  lut: LutPreset;
  lutStripImage: SkImage;
  manual: ManualControlsState;
  lensLabel: string;
  cameraPosition: 'back' | 'front';
}): Promise<CapturedPhotoRecord> {
  const {
    firstUri,
    secondUri,
    config,
    settings,
    lut,
    lutStripImage,
    manual,
    lensLabel,
    cameraPosition,
  } = params;
  const timestamp = Date.now();
  const id = `photo_${timestamp}`;
  const gradedFile = new File(getPhotosDir(), `${id}.jpg`);

  const out = await processDoubleExposureFullRes({
    firstUri,
    secondUri,
    outputUri: gradedFile.uri,
    config,
    lut,
    lutStripImage,
    settings,
    manual,
  });

  const mediaAssetId = await saveUriToMediaLibrary(out.uri);
  return {
    id,
    createdAt: timestamp,
    gradedUri: out.uri,
    mediaAssetId,
    width: out.width,
    height: out.height,
    lutName: `${lut.name} · ${config.blendMode.replace('_', ' ')}`,
    lutIntensity: settings.lutIntensity,
    captureFormat: 'graded_jpeg',
    iso: manual.isManual ? Math.round(manual.iso) : undefined,
    shutterSpeed: manual.isManual ? manual.shutterSpeed : undefined,
    aperture: manual.isManual ? manual.aperture : undefined,
    exposureBias: manual.exposureBias,
    lensLabel: `2X · ${lensLabel}`,
    cameraPosition,
  };
}

export async function captureAndProcessPhoto(params: CaptureParams): Promise<CapturedPhotoRecord> {
  const {
    photoOutput,
    rawPhotoOutput,
    takeViewfinderSnapshot,
    settings,
    lut,
    lutStripImage,
    manual,
    flashMode,
    lensLabel,
    cameraPosition,
    supportsRaw,
    doubleExposureFirstUri,
  } = params;

  const isDoubleExposure = Boolean(doubleExposureFirstUri);

  // If doubleExposureFirstUri is supplied via legacy single-shot caller, capture frame 2 full-res & run engine
  if (isDoubleExposure && doubleExposureFirstUri) {
    const exp2 = await captureSingleOriginalExposure({
      photoOutput,
      takeViewfinderSnapshot,
      settings,
      flashMode,
      slot: 2,
    });
    return exportRefinedDoubleExposure({
      firstUri: doubleExposureFirstUri,
      secondUri: exp2.fileUri,
      config: settings.doubleExposure,
      settings,
      lut,
      lutStripImage,
      manual,
      lensLabel,
      cameraPosition,
    });
  }

  const timestamp = Date.now();
  const id = `photo_${timestamp}`;
  const photosDir = getPhotosDir();
  const gradedFile = new File(photosDir, `${id}.jpg`);

  const captureDng =
    supportsRaw &&
    rawPhotoOutput != null &&
    (settings.captureFormat === 'superraw_dng' || settings.captureFormat === 'raw_plus_graded');

  let rawDngUri: string | undefined;
  let width = 0;
  let height = 0;
  let gradedBytes: Uint8Array | null = null;

  // 1. Capture DNG digital negative directly to file when requested (safe on both Android & iOS in VisionCamera v5)
  if (captureDng && rawPhotoOutput) {
    try {
      const rawFile = await rawPhotoOutput.capturePhotoToFile(
        {
          flashMode: flashMode === 'on' ? 'on' : 'off',
          enableShutterSound: false,
          enableVirtualDeviceFusion: false,
          enableDistortionCorrection: false,
        },
        {},
      );
      const persistentDng = new File(photosDir, `${id}.dng`);
      const tempDng = new File(toFileUri(rawFile.filePath));
      if (tempDng.exists) {
        await tempDng.copy(persistentDng);
        tempDng.delete();
        rawDngUri = persistentDng.uri;
      }
      width = rawFile.width;
      height = rawFile.height;
    } catch (err) {
      console.warn('RAW DNG capture failed, falling back to processed photo:', err);
    }
  }

  // 2. Capture high-res processed image to bake our 3D LUT onto (or use Skia snapshot if SuperRaw-only)
  if (photoOutput && (settings.captureFormat !== 'superraw_dng' || !rawDngUri)) {
    const photo = await photoOutput.capturePhoto(
      {
        flashMode,
        enableShutterSound: false,
        enableVirtualDeviceFusion: settings.hdrLevel !== 'off',
      },
      {},
    );
    try {
      const encodedData = await photo.getFileDataAsync();
      const rawBytes = new Uint8Array(encodedData);
      const skData = Skia.Data.fromBytes(rawBytes);
      let decoded: SkImage | null = null;
      try {
        decoded = Skia.Image.MakeImageFromEncoded(skData);
        if (decoded) {
          gradedBytes = renderGradedJpegBytes(decoded, lut, lutStripImage, settings, manual);
          width = Math.min(decoded.width(), MAX_GRADED_LONG_EDGE);
          height = Math.round(
            (decoded.height() * width) / Math.max(1, decoded.width()),
          );
        }
      } finally {
        decoded?.dispose();
        skData.dispose();
      }
    } finally {
      photo.dispose();
    }
  }

  // 3. Fallback preview JPEG from Skia viewfinder if only DNG was requested
  if (!gradedBytes) {
    const snap = takeViewfinderSnapshot();
    if (snap) {
      width = width || snap.width();
      height = height || snap.height();
      gradedBytes = snap.encodeToBytes(ImageFormat.JPEG, 92);
      snap.dispose();
    }
  }

  if (!gradedBytes) {
    throw new Error('Failed to capture image buffer.');
  }

  await gradedFile.write(gradedBytes);

  // 4. Save to device Photos / Media Library (both graded JPEG and DNG if present)
  let mediaAssetId: string | undefined;
  try {
    const saveAssetsToMediaLibrary = async () => {
      const asset = await Asset.create(gradedFile.uri);
      mediaAssetId = asset.id;
      if (rawDngUri) {
        await Asset.create(rawDngUri).catch(() => {});
      }
    };

    const canWriteWithoutReadPerm =
      Platform.OS === 'android' && Number(Platform.Version) >= 29;

    if (canWriteWithoutReadPerm) {
      try {
        // Android 10+ Scoped Storage inserts into MediaStore DCIM directly without requiring
        // legacy storage permissions (avoids ACCESS_MEDIA_LOCATION-only writeOnly denials on API 33+).
        await saveAssetsToMediaLibrary();
      } catch {
        const perm = await requestPermissionsAsync(false, ['photo']);
        if (perm.granted) {
          await saveAssetsToMediaLibrary();
        }
      }
    } else {
      const perm = await requestPermissionsAsync(
        Platform.OS === 'ios',
        Platform.OS === 'android' ? ['photo'] : undefined,
      );
      if (perm.granted) {
        await saveAssetsToMediaLibrary();
      }
    }
  } catch (err) {
    console.warn('MediaLibrary save warning:', err);
  }

  return {
    id,
    createdAt: timestamp,
    gradedUri: gradedFile.uri,
    rawDngUri,
    mediaAssetId,
    width,
    height,
    lutName: lut.name,
    lutIntensity: settings.lutIntensity,
    captureFormat: rawDngUri ? settings.captureFormat : 'graded_jpeg',
    iso: manual.isManual ? Math.round(manual.iso) : undefined,
    shutterSpeed: manual.isManual ? manual.shutterSpeed : undefined,
    aperture: manual.isManual ? manual.aperture : undefined,
    exposureBias: manual.exposureBias,
    lensLabel,
    cameraPosition,
  };
}
