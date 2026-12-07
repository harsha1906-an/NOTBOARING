import {
  FilterMode,
  ImageFormat,
  MipmapMode,
  Skia,
  type SkImage,
  TileMode,
} from '@shopify/react-native-skia';
import { File, Paths } from 'expo-file-system';
import { requireOptionalNativeModule } from 'expo-modules-core';
import type {
  AppSettings,
  DoubleExposureConfig,
  LutPreset,
  ManualControlsState,
} from '@/types/camera';
import {
  buildDoubleExposureUniforms,
  getDoubleExposureEffect,
} from '@/utils/doubleExposureShader';
import { computeApertureOpticalParams } from '@/utils/manualExposure';
import { buildMasterShaderUniforms, getMasterCameraEffect } from '@/utils/shaders';

interface NbDoubleExposureNativeSpec {
  processDoubleExposure: (
    firstUri: string,
    secondUri: string,
    outputUri: string,
    paramsJson: string,
  ) => Promise<{ uri: string; width: number; height: number; durationMs: number }>;
  renderPreview: (
    firstUri: string,
    secondUri: string,
    outputUri: string,
    paramsJson: string,
  ) => Promise<{ uri: string; width: number; height: number; durationMs: number }>;
  computeAutoAlignment: (
    firstUri: string,
    secondUri: string,
  ) => Promise<{ offsetX: number; offsetY: number }>;
  cancelProcessing: () => void;
}

let cachedNative: NbDoubleExposureNativeSpec | null | undefined;

function getNativeDoubleExposure(): NbDoubleExposureNativeSpec | null {
  if (cachedNative !== undefined) return cachedNative;
  try {
    cachedNative =
      requireOptionalNativeModule<NbDoubleExposureNativeSpec>('NbDoubleExposure') ?? null;
  } catch {
    cachedNative = null;
  }
  return cachedNative;
}

export function isNativeDoubleExposureAvailable(): boolean {
  const mod = getNativeDoubleExposure();
  return Boolean(mod && typeof mod.processDoubleExposure === 'function');
}

export function cancelDoubleExposureProcessing(): void {
  try {
    getNativeDoubleExposure()?.cancelProcessing?.();
  } catch {
    // ignore if unavailable
  }
}

export async function computeAutoAlignment(
  firstUri: string,
  secondUri: string,
): Promise<{ offsetX: number; offsetY: number }> {
  const mod = getNativeDoubleExposure();
  if (mod && typeof mod.computeAutoAlignment === 'function') {
    try {
      const res = await mod.computeAutoAlignment(firstUri, secondUri);
      return {
        offsetX: Number.isFinite(res.offsetX) ? res.offsetX : 0,
        offsetY: Number.isFinite(res.offsetY) ? res.offsetY : 0,
      };
    } catch {
      // fall through
    }
  }
  return { offsetX: 0, offsetY: 0 };
}

const MAX_SKSL_LONG_EDGE = 3200;

async function decodeSkImageFromUri(uri: string): Promise<SkImage> {
  const f = new File(uri);
  const bytes = await f.bytes();
  const data = Skia.Data.fromBytes(bytes);
  try {
    const img = Skia.Image.MakeImageFromEncoded(data);
    if (!img) throw new Error(`Unable to decode image at ${uri}`);
    return img;
  } finally {
    data.dispose();
  }
}

async function renderSkslDoubleExposureToFile(
  firstUri: string,
  secondUri: string,
  outputUri: string,
  config: DoubleExposureConfig,
  maxLongEdge: number,
  jpegQuality: number,
): Promise<{ uri: string; width: number; height: number }> {
  const img1 = await decodeSkImageFromUri(firstUri);
  const img2 = await decodeSkImageFromUri(secondUri);

  const s1W = img1.width();
  const s1H = img1.height();
  const s2W = img2.width();
  const s2H = img2.height();
  const longEdge = Math.max(s2W, s2H);
  const scale = longEdge > maxLongEdge ? maxLongEdge / longEdge : 1;
  let outW = Math.max(2, Math.round(s2W * scale));
  let outH = Math.max(2, Math.round(s2H * scale));

  let surface = Skia.Surface.MakeOffscreen(outW, outH);
  if (!surface) {
    const safeScale = Math.min(1, 2048 / Math.max(1, longEdge));
    outW = Math.max(2, Math.round(s2W * safeScale));
    outH = Math.max(2, Math.round(s2H * safeScale));
    surface = Skia.Surface.MakeOffscreen(outW, outH);
  }
  if (!surface) {
    img1.dispose();
    img2.dispose();
    throw new Error('Could not allocate GPU surface for Double Exposure.');
  }

  const effect = getDoubleExposureEffect();
  const s1Shader = img1.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );
  const s2Shader = img2.makeShaderOptions(
    TileMode.Clamp,
    TileMode.Clamp,
    FilterMode.Linear,
    MipmapMode.None,
  );
  const uniforms = buildDoubleExposureUniforms(
    outW,
    outH,
    s1W,
    s1H,
    s2W,
    s2H,
    config,
    (Date.now() % 1000) / 1000,
  );
  const shader = effect.makeShaderWithChildren(uniforms, [s1Shader, s2Shader]);
  const paint = Skia.Paint();
  let snapshot: SkImage | undefined;

  try {
    paint.setShader(shader);
    surface.getCanvas().drawRect({ x: 0, y: 0, width: outW, height: outH }, paint);
    snapshot = surface.makeImageSnapshot();
    const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, jpegQuality);
    const outFile = new File(outputUri);
    await outFile.write(bytes);
    return { uri: outFile.uri, width: outW, height: outH };
  } finally {
    snapshot?.dispose();
    paint.dispose();
    shader.dispose();
    s1Shader.dispose();
    s2Shader.dispose();
    surface.dispose();
    img1.dispose();
    img2.dispose();
  }
}

/**
 * Applies optional active 3D LUT pass on top of the already film-toned double-exposure composite
 * without re-applying grain/bloom/exposure trim cleanly.
 */
async function applyActiveLutPostPass(
  compositeUri: string,
  lut: LutPreset,
  lutStripImage: SkImage,
  settings: AppSettings,
  manual: ManualControlsState,
): Promise<{ uri: string; width: number; height: number }> {
  const needLut = lut.id !== 'superraw-natural' && settings.lutIntensity > 0.005;
  const needManualTone =
    Math.abs(manual.warmthAdjust) > 0.005 ||
    Math.abs(manual.contrastAdjust) > 0.005 ||
    (manual.isManual && Math.abs(manual.wbTemperature - 5500) > 25);

  if (!needLut && !needManualTone) {
    const decoded = await decodeSkImageFromUri(compositeUri);
    const w = decoded.width();
    const h = decoded.height();
    decoded.dispose();
    return { uri: compositeUri, width: w, height: h };
  }

  const sourceImage = await decodeSkImageFromUri(compositeUri);
  const srcW = sourceImage.width();
  const srcH = sourceImage.height();
  const surface = Skia.Surface.MakeOffscreen(srcW, srcH);
  if (!surface) {
    sourceImage.dispose();
    return { uri: compositeUri, width: srcW, height: srcH };
  }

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
  const { vignetteStrength } = computeApertureOpticalParams(manual.aperture, manual.isManual);
  const wbWarmth = (manual.wbTemperature - 5500) / 3000;
  const shader = effect.makeShaderWithChildren(
    buildMasterShaderUniforms({
      lutSize: lut.size,
      lutIntensity: needLut ? settings.lutIntensity : 0,
      warmth: manual.warmthAdjust + wbWarmth * 0.45,
      contrast: manual.contrastAdjust,
      exposureTrim: 0,
      apertureBlur: 0,
      vignetteStrength: manual.isManual ? vignetteStrength * 0.5 : 0,
      frameWidth: srcW,
      frameHeight: srcH,
      grainAmount: 0,
      grainSeed: 0,
      showPeaking: 0,
      showZebras: 0,
      zebraPhase: 0,
      bloomAmount: 0,
    }),
    [srcShader, lutShader],
  );
  const paint = Skia.Paint();
  let snapshot: SkImage | undefined;

  try {
    paint.setShader(shader);
    surface.getCanvas().drawRect({ x: 0, y: 0, width: srcW, height: srcH }, paint);
    snapshot = surface.makeImageSnapshot();
    const bytes = snapshot.encodeToBytes(ImageFormat.JPEG, 95);
    const outFile = new File(compositeUri);
    await outFile.write(bytes);
    return { uri: outFile.uri, width: srcW, height: srcH };
  } finally {
    snapshot?.dispose();
    paint.dispose();
    shader.dispose();
    lutShader.dispose();
    srcShader.dispose();
    surface.dispose();
    sourceImage.dispose();
  }
}

export async function renderDoubleExposurePreview(
  firstUri: string,
  secondUri: string,
  config: DoubleExposureConfig,
  maxLongEdge = 860,
): Promise<{ uri: string; width: number; height: number }> {
  const previewFile = new File(Paths.cache, `nb_de_preview_${Date.now()}.jpg`);
  const nativeMod = getNativeDoubleExposure();
  if (nativeMod && typeof nativeMod.renderPreview === 'function') {
    try {
      const res = await nativeMod.renderPreview(
        firstUri,
        secondUri,
        previewFile.uri,
        JSON.stringify(config),
      );
      return { uri: res.uri, width: res.width, height: res.height };
    } catch {
      // fallback to Skia preview if native throws
    }
  }
  return renderSkslDoubleExposureToFile(firstUri, secondUri, previewFile.uri, config, maxLongEdge, 84);
}

export async function processDoubleExposureFullRes(params: {
  firstUri: string;
  secondUri: string;
  outputUri: string;
  config: DoubleExposureConfig;
  lut: LutPreset;
  lutStripImage: SkImage;
  settings: AppSettings;
  manual: ManualControlsState;
}): Promise<{ uri: string; width: number; height: number }> {
  const { firstUri, secondUri, outputUri, config, lut, lutStripImage, settings, manual } = params;
  const nativeMod = getNativeDoubleExposure();

  let rendered: { uri: string; width: number; height: number };
  if (nativeMod && typeof nativeMod.processDoubleExposure === 'function') {
    const res = await nativeMod.processDoubleExposure(
      firstUri,
      secondUri,
      outputUri,
      JSON.stringify(config),
    );
    rendered = { uri: res.uri, width: res.width, height: res.height };
  } else {
    rendered = await renderSkslDoubleExposureToFile(
      firstUri,
      secondUri,
      outputUri,
      config,
      MAX_SKSL_LONG_EDGE,
      95,
    );
  }

  return applyActiveLutPostPass(rendered.uri, lut, lutStripImage, settings, manual);
}
