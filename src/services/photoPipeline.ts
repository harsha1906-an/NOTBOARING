import {
  BlendMode,
  FilterMode,
  ImageFormat,
  MipmapMode,
  Skia,
  type SkImage,
  TileMode,
} from '@shopify/react-native-skia';
import { File, Paths } from 'expo-file-system';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { Platform } from 'react-native';
import type { CameraPhotoOutput, FlashMode } from 'react-native-vision-camera';
import type {
  AppSettings,
  CapturedPhotoRecord,
  DoubleExposureBlend,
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

export interface FirstExposureResult {
  fileUri: string;
  width: number;
  height: number;
}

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
 * Composites two captured frames on an offscreen Skia surface using classic darkroom blend modes
 * (Screen, Linear Add, Average ghost, or Lighten), center-cropping Frame 1 cleanly to match Frame 2.
 */
function blendDoubleExposureImages(
  firstImage: SkImage,
  secondImage: SkImage,
  blend: DoubleExposureBlend,
  balance: number,
): SkImage | null {
  const src2W = secondImage.width();
  const src2H = secondImage.height();
  const longEdge = Math.max(src2W, src2H);
  const scale = longEdge > MAX_GRADED_LONG_EDGE ? MAX_GRADED_LONG_EDGE / longEdge : 1;
  let outW = Math.max(2, Math.round(src2W * scale));
  let outH = Math.max(2, Math.round(src2H * scale));

  let surface = Skia.Surface.MakeOffscreen(outW, outH);
  if (!surface) {
    const safeScale = Math.min(1, 2048 / Math.max(1, longEdge));
    outW = Math.max(2, Math.round(src2W * safeScale));
    outH = Math.max(2, Math.round(src2H * safeScale));
    surface = Skia.Surface.MakeOffscreen(outW, outH);
  }
  if (!surface) return null;

  const canvas = surface.getCanvas();
  const basePaint = Skia.Paint();
  const mixPaint = Skia.Paint();
  const safeBalance = Math.max(0.2, Math.min(0.8, balance));

  try {
    canvas.clear(Skia.Color('#000000'));

    if (blend === 'add') {
      basePaint.setAlphaf(0.74);
    } else {
      basePaint.setAlphaf(1.0);
    }
    canvas.drawImageRect(
      secondImage,
      { x: 0, y: 0, width: src2W, height: src2H },
      { x: 0, y: 0, width: outW, height: outH },
      basePaint,
    );

    const w1 = firstImage.width();
    const h1 = firstImage.height();
    const srcAspect = w1 / Math.max(1, h1);
    const dstAspect = outW / Math.max(1, outH);
    let sx = 0;
    let sy = 0;
    let sw = w1;
    let sh = h1;
    if (srcAspect > dstAspect) {
      sw = Math.max(1, Math.round(h1 * dstAspect));
      sx = Math.max(0, Math.round((w1 - sw) * 0.5));
    } else if (srcAspect < dstAspect) {
      sh = Math.max(1, Math.round(w1 / dstAspect));
      sy = Math.max(0, Math.round((h1 - sh) * 0.5));
    }

    switch (blend) {
      case 'add':
        mixPaint.setBlendMode(BlendMode.Plus);
        mixPaint.setAlphaf(Math.min(1, safeBalance * 1.48));
        break;
      case 'average':
        mixPaint.setBlendMode(BlendMode.SrcOver);
        mixPaint.setAlphaf(safeBalance);
        break;
      case 'lighten':
        mixPaint.setBlendMode(BlendMode.Lighten);
        mixPaint.setAlphaf(Math.min(1, safeBalance * 1.65));
        break;
      default:
        mixPaint.setBlendMode(BlendMode.Screen);
        mixPaint.setAlphaf(Math.min(1, safeBalance * 1.65));
        break;
    }

    canvas.drawImageRect(
      firstImage,
      { x: sx, y: sy, width: sw, height: sh },
      { x: 0, y: 0, width: outW, height: outH },
      mixPaint,
    );

    return surface.makeImageSnapshot();
  } finally {
    basePaint.dispose();
    mixPaint.dispose();
    surface.dispose();
  }
}

/**
 * Captures Exposure 1/2 into a temporary cache JPEG (not added to gallery yet) so it can be shown
 * as a live ghost overlay while composing Exposure 2/2.
 */
export async function captureFirstExposure(params: {
  photoOutput: CameraPhotoOutput | null;
  takeViewfinderSnapshot: () => SkImage | undefined;
  settings: AppSettings;
  flashMode: FlashMode;
}): Promise<FirstExposureResult> {
  const { photoOutput, takeViewfinderSnapshot, settings, flashMode } = params;
  const cacheFile = new File(Paths.cache, `nb_dbl_exp1_${Date.now()}.jpg`);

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
      const skData = Skia.Data.fromBytes(rawBytes);
      let decoded: SkImage | null = null;
      let resized: SkImage | null = null;
      try {
        decoded = Skia.Image.MakeImageFromEncoded(skData);
        if (decoded) {
          const w = decoded.width();
          const h = decoded.height();
          const longEdge = Math.max(w, h);
          if (longEdge > MAX_GRADED_LONG_EDGE) {
            const s = MAX_GRADED_LONG_EDGE / longEdge;
            const tw = Math.max(2, Math.round(w * s));
            const th = Math.max(2, Math.round(h * s));
            const surf = Skia.Surface.MakeOffscreen(tw, th);
            if (surf) {
              const paint = Skia.Paint();
              try {
                surf.getCanvas().drawImageRect(
                  decoded,
                  { x: 0, y: 0, width: w, height: h },
                  { x: 0, y: 0, width: tw, height: th },
                  paint,
                );
                resized = surf.makeImageSnapshot();
                await cacheFile.write(resized.encodeToBytes(ImageFormat.JPEG, 94));
                return { fileUri: cacheFile.uri, width: tw, height: th };
              } finally {
                paint.dispose();
                surf.dispose();
                resized?.dispose();
              }
            }
          }
          await cacheFile.write(rawBytes);
          return { fileUri: cacheFile.uri, width: w, height: h };
        }
      } finally {
        decoded?.dispose();
        skData.dispose();
      }
    } finally {
      photo.dispose();
    }
  }

  const snap = takeViewfinderSnapshot();
  if (!snap) {
    throw new Error('Could not capture first double-exposure frame.');
  }
  try {
    const bytes = snap.encodeToBytes(ImageFormat.JPEG, 92);
    await cacheFile.write(bytes);
    return { fileUri: cacheFile.uri, width: snap.width(), height: snap.height() };
  } finally {
    snap.dispose();
  }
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

  const loadFirstExposureImage = async (): Promise<SkImage | null> => {
    if (!doubleExposureFirstUri) return null;
    try {
      const f = new File(doubleExposureFirstUri);
      if (!f.exists) return null;
      const bytes = await f.bytes();
      const data = Skia.Data.fromBytes(bytes);
      try {
        return Skia.Image.MakeImageFromEncoded(data);
      } finally {
        data.dispose();
      }
    } catch {
      return null;
    }
  };

  const cleanupFirstExposureFile = () => {
    if (!doubleExposureFirstUri) return;
    try {
      const f = new File(doubleExposureFirstUri);
      if (f.exists) f.delete();
    } catch {
      // ignore temp cleanup failure
    }
  };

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
          let sourceToGrade: SkImage = decoded;
          let blendedImg: SkImage | null = null;
          let firstImg: SkImage | null = null;
          try {
            if (isDoubleExposure) {
              firstImg = await loadFirstExposureImage();
              if (firstImg) {
                blendedImg = blendDoubleExposureImages(
                  firstImg,
                  decoded,
                  settings.doubleExposureBlend ?? 'screen',
                  settings.doubleExposureBalance ?? 0.5,
                );
                if (blendedImg) {
                  sourceToGrade = blendedImg;
                }
              }
            }
            gradedBytes = renderGradedJpegBytes(sourceToGrade, lut, lutStripImage, settings, manual);
            width = Math.min(sourceToGrade.width(), MAX_GRADED_LONG_EDGE);
            height = Math.round(
              (sourceToGrade.height() * width) / Math.max(1, sourceToGrade.width()),
            );
          } finally {
            blendedImg?.dispose();
            firstImg?.dispose();
          }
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
      let blendedImg: SkImage | null = null;
      let firstImg: SkImage | null = null;
      try {
        let finalSnap: SkImage = snap;
        if (isDoubleExposure) {
          firstImg = await loadFirstExposureImage();
          if (firstImg) {
            blendedImg = blendDoubleExposureImages(
              firstImg,
              snap,
              settings.doubleExposureBlend ?? 'screen',
              settings.doubleExposureBalance ?? 0.5,
            );
            if (blendedImg) finalSnap = blendedImg;
          }
        }
        width = width || finalSnap.width();
        height = height || finalSnap.height();
        gradedBytes = finalSnap.encodeToBytes(ImageFormat.JPEG, 92);
      } finally {
        blendedImg?.dispose();
        firstImg?.dispose();
        snap.dispose();
      }
    }
  }

  cleanupFirstExposureFile();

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
    lensLabel: isDoubleExposure ? `2X · ${lensLabel}` : lensLabel,
    cameraPosition,
  };
}
