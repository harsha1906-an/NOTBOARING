import { requireNativeView } from 'expo';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { AlphaType, ColorType, Skia, type SkImage } from '@shopify/react-native-skia';
import type React from 'react';
import { Platform, type StyleProp, type ViewStyle } from 'react-native';

export interface NbFrameSink {
  submitFrame(
    nativeBufferPointer: bigint,
    rotCW: number,
    isMirrored: boolean,
    width: number,
    height: number,
  ): boolean;
}

export interface NbLutPreviewNativeProps {
  style?: StyleProp<ViewStyle>;
  lutBase64: string;
  lutSize: number;
  lutIntensity: number;
  warmth: number;
  contrast: number;
  exposureTrim: number;
  apertureBlur: number;
  vignetteStrength: number;
  grainAmount: number;
  bloomAmount: number;
  showPeaking: boolean;
  showZebras: boolean;
  mirror: boolean;
}

interface NbPreviewNativeModuleShape {
  installFrameBridgeSync?: () => boolean;
  ensureFrameBridge?: () => Promise<boolean>;
  captureLatestFrameSnapshotSync?: () => Uint8Array | null;
}

const nativeModule = requireOptionalNativeModule<NbPreviewNativeModuleShape>('NbPreview');

let cachedNativeView: React.ComponentType<NbLutPreviewNativeProps> | null = null;
if (nativeModule && (Platform.OS === 'ios' || Platform.OS === 'android')) {
  try {
    cachedNativeView = requireNativeView<NbLutPreviewNativeProps>('NbPreview');
  } catch {
    cachedNativeView = null;
  }
}

export const NbLutPreviewNativeView = cachedNativeView;

export function isNbPreviewSupported(): boolean {
  return nativeModule != null && NbLutPreviewNativeView != null;
}

export function getNbFrameSink(): NbFrameSink | null {
  const g = globalThis as { __nbFrameSink?: NbFrameSink };
  if (!g.__nbFrameSink && nativeModule?.installFrameBridgeSync) {
    try {
      nativeModule.installFrameBridgeSync();
    } catch {
      // Fallback to async ensureFrameBridge below
    }
  }
  return g.__nbFrameSink ?? null;
}

let bridgeInitPromise: Promise<boolean> | null = null;

export function ensureNbFrameBridge(): Promise<boolean> {
  if (getNbFrameSink()) {
    return Promise.resolve(true);
  }
  if (!nativeModule?.ensureFrameBridge) {
    return Promise.resolve(false);
  }
  if (!bridgeInitPromise) {
    bridgeInitPromise = nativeModule.ensureFrameBridge().catch(() => false);
  }
  return bridgeInitPromise;
}

// Kick off eager bridge installation right at module load so __nbFrameSink is ready before first frame.
if (nativeModule && !getNbFrameSink()) {
  void ensureNbFrameBridge();
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodeUint8ToBase64(bytes: Uint8Array): string {
  const len = bytes.length;
  let out = '';
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64_CHARS[(n >>> 18) & 63] +
      B64_CHARS[(n >>> 12) & 63] +
      B64_CHARS[(n >>> 6) & 63] +
      B64_CHARS[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i];
    out += B64_CHARS[(n >>> 2) & 63] + B64_CHARS[(n << 4) & 63] + '==';
  } else if (rem === 2) {
    const n = (bytes[i] << 8) | bytes[i + 1];
    out +=
      B64_CHARS[(n >>> 10) & 63] +
      B64_CHARS[(n >>> 4) & 63] +
      B64_CHARS[(n << 2) & 63] +
      '=';
  }
  return out;
}

export function captureNativeViewfinderSnapshot(): SkImage | undefined {
  const packed = nativeModule?.captureLatestFrameSnapshotSync?.();
  if (!packed || packed.byteLength <= 16) {
    return undefined;
  }
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const width = view.getInt32(0, true);
  const height = view.getInt32(4, true);
  if (width <= 0 || height <= 0) {
    return undefined;
  }
  const expectedBytes = width * height * 4;
  if (packed.byteLength < 16 + expectedBytes) {
    return undefined;
  }
  const pixels = packed.subarray(16, 16 + expectedBytes);
  const data = Skia.Data.fromBytes(pixels);
  return Skia.Image.MakeImage(
    {
      width,
      height,
      alphaType: AlphaType.Premul,
      colorType: ColorType.RGBA_8888,
    },
    data,
    width * 4,
  ) ?? undefined;
}
