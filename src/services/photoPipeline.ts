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
import type {
  AppSettings,
  CapturedPhotoRecord,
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
}

/**
 * Applies the active 3D LUT + warmth/contrast/grain SkSL shader to any SkImage on an offscreen GPU surface
 * and returns encoded JPEG bytes.
 */
function renderGradedJpegBytes(
  sourceImage: SkImage,
  lut: LutPreset,
  lutStripImage: SkImage,
  settings: AppSettings,
  manual: ManualControlsState,
): Uint8Array {
  const width = sourceImage.width();
  const height = sourceImage.height();
  const surface = Skia.Surface.MakeOffscreen(width, height);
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
      frameWidth: width,
      frameHeight: height,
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
  paint.setShader(shader);
  canvas.drawRect({ x: 0, y: 0, width, height }, paint);

  const snapshot = surface.makeImageSnapshot();
  const encoded = snapshot.encodeToBytes(ImageFormat.JPEG, 95);
  snapshot.dispose();
  surface.dispose();
  return encoded;
}

function toFileUri(pathOrUri: string): string {
  return pathOrUri.startsWith('file://') ? pathOrUri : `file://${pathOrUri}`;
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
  } = params;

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
      const decoded = Skia.Image.MakeImageFromEncoded(skData);
      if (decoded) {
        width = decoded.width();
        height = decoded.height();
        gradedBytes = renderGradedJpegBytes(decoded, lut, lutStripImage, settings, manual);
        decoded.dispose();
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
