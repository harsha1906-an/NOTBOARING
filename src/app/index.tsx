import {
  AlphaType,
  ColorType,
  FilterMode,
  MipmapMode,
  Skia,
  type SkImage,
  type SkPaint,
  type SkRuntimeEffect,
  TileMode,
} from '@shopify/react-native-skia';
import { File } from 'expo-file-system';
import { Image as ExpoImage } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { Camera as CameraIcon, Layers, Moon, RefreshCw, Sparkles, X, Zap, ZapOff } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  type CameraDevice,
  type Constraint,
  type FlashMode,
  type Frame,
  useCameraDevice,
  useCameraDevices,
  useCameraPermission,
  usePhotoOutput,
} from 'react-native-vision-camera';
import { StableSkiaCamera, type StableSkiaCameraRef } from '@/components/StableSkiaCamera';
import { createSynchronizable } from 'react-native-worklets';
import { encodeUint8ToBase64, type NbLutPreviewNativeProps } from '@/services/nbPreview';
import { DynamicLightingChassis } from '@/components/DynamicLightingChassis';
import { DoubleExposureDarkroomModal } from '@/components/DoubleExposureDarkroomModal';
import { HardwareErrorBoundary } from '@/components/HardwareErrorBoundary';
import { PolaroidReviewModal } from '@/components/PolaroidReviewModal';
import { TactileButton } from '@/components/TactileButton';
import { ThreeBottomDeck } from '@/components/ThreeBottomDeck';
import { ThreeTopDeck } from '@/components/ThreeTopDeck';
import {
  CompositionGrid,
  FocusReticle,
  LiveHistogram,
  ShutterCurtainOverlay,
  VernierScaleHud,
} from '@/components/ViewfinderOverlays';
import { useCameraStore } from '@/context/CameraStoreContext';
import { haptics } from '@/services/haptics';
import { cancelDoubleExposureProcessing } from '@/services/doubleExposureEngine';
import {
  captureAndProcessPhoto,
  captureFirstExposure,
  captureSingleOriginalExposure,
  exportRefinedDoubleExposure,
  type ExposureFrameResult,
  type FirstExposureResult,
} from '@/services/photoPipeline';
import { soundEngine } from '@/services/soundEngine';
import type {
  CapturedPhotoRecord,
  DoubleExposureBlend,
  DoubleExposureConfig,
  ManualControlsState,
} from '@/types/camera';
import {
  APERTURE_STOPS,
  clampManualExposureForDevice,
  computeApertureOpticalParams,
  computeFallbackExposureBias,
  formatAperture,
  formatFocusPosition,
  formatShutterSpeed,
  ISO_STOPS,
  SHUTTER_STOPS,
  stepInTable,
} from '@/utils/manualExposure';
import {
  buildMasterShaderUniforms,
  lutPresetToRgbaArray,
  MASTER_CAMERA_SKSL,
} from '@/utils/shaders';

type BlueWheelMode = 'ev' | 'shutter' | 'aperture' | 'iso' | 'focus' | 'wb' | 'lut' | 'bloom' | 'grain';

interface WorkletRenderParams {
  lutVersion: number;
  lutSize: number;
  lutRgba: number[];
  lutIntensity: number;
  warmth: number;
  contrast: number;
  exposureTrim: number;
  apertureBlur: number;
  vignetteStrength: number;
  grain: number;
  bloom: number;
  showPeaking: number;
  showZebras: number;
  showHist: number;
}

const lutRgbaModuleCache = new Map<string, number[]>();
const lutBase64ModuleCache = new Map<string, string>();

const PREVIEW_RESOLUTION = { width: 1280, height: 960 };

export default function CameraScreen() {
  const {
    settings,
    updateSettings,
    skin,
    allLuts,
    activeLut,
    activeLutStrip,
    gallery,
    addCapturedPhoto,
    deletePhoto,
  } = useCameraStore();

  const { hasPermission, requestPermission } = useCameraPermission();
  const [cameraPosition, setCameraPosition] = useState<'back' | 'front'>('back');
  const [isScreenFocused, setIsScreenFocused] = useState(true);
  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active');
  const [hibernatedByIdle, setHibernatedByIdle] = useState(false);
  const lastActivityAtRef = useRef(0);
  const countdownTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const allDevices = useCameraDevices();
  const primaryDevice = useCameraDevice(cameraPosition, {
    physicalDevices:
      cameraPosition === 'back'
        ? ['ultra-wide-angle', 'wide-angle', 'telephoto']
        : ['wide-angle', 'true-depth'],
  });
  const ultraWideBackDevice = useMemo(() => {
    return allDevices.find(
      (d) =>
        d.position === 'back' &&
        (d.type === 'ultra-wide-angle' ||
          d.physicalDevices?.some((p) => p.type === 'ultra-wide-angle')),
    );
  }, [allDevices]);

  const [useUltraWideDevice, setUseUltraWideDevice] = useState(false);
  const device: CameraDevice | undefined =
    cameraPosition === 'back' && useUltraWideDevice && ultraWideBackDevice
      ? ultraWideBackDevice
      : primaryDevice;

  const isVirtualUltraWide = useMemo(() => {
    if (!primaryDevice || cameraPosition !== 'back') return false;
    const hasUwConstituent = primaryDevice.physicalDevices?.some(
      (p) => p.type === 'ultra-wide-angle',
    );
    return (
      Boolean(hasUwConstituent) &&
      primaryDevice.minZoom >= 0.99 &&
      (primaryDevice.zoomLensSwitchFactors?.length ?? 0) > 0
    );
  }, [cameraPosition, primaryDevice]);

  const neutralBackZoom = useMemo(() => {
    if (!primaryDevice || cameraPosition !== 'back') return 1;
    if (isVirtualUltraWide && primaryDevice.zoomLensSwitchFactors.length > 0) {
      return primaryDevice.zoomLensSwitchFactors[0];
    }
    return Math.max(primaryDevice.minZoom, Math.min(primaryDevice.maxZoom, 1));
  }, [cameraPosition, isVirtualUltraWide, primaryDevice]);

  const skiaCameraRef = useRef<StableSkiaCameraRef>(null);

  const [flashMode, setFlashMode] = useState<FlashMode>('off');
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState(1);

  const lastResetDeviceIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!primaryDevice) return;
    if (lastResetDeviceIdRef.current !== primaryDevice.id) {
      lastResetDeviceIdRef.current = primaryDevice.id;
      setUseUltraWideDevice(false);
      setZoom(neutralBackZoom);
    }
  }, [neutralBackZoom, primaryDevice]);

  // Eagerly warm native tactile engine & LUT RGBA lookup tables right after boot so zero stalls happen on first spin
  useEffect(() => {
    void soundEngine.init().then(() => soundEngine.warmUp());
    const t = setTimeout(() => {
      for (const lut of allLuts) {
        if (!lutRgbaModuleCache.has(lut.id)) {
          lutRgbaModuleCache.set(lut.id, lutPresetToRgbaArray(lut));
        }
      }
    }, 600);
    return () => clearTimeout(t);
  }, [allLuts]);
  const [isCapturing, setIsCapturing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [polaroidItem, setPolaroidItem] = useState<CapturedPhotoRecord | null>(null);
  const [rawSessionDisabled, setRawSessionDisabled] = useState(false);
  const [blueMode, setBlueMode] = useState<BlueWheelMode>('ev');
  const [hudToast, setHudToast] = useState<string | null>(null);
  const [lutDrawerOpen, setLutDrawerOpen] = useState(false);
  const [sessionTick, setSessionTick] = useState(0);
  const [shutterBlinkKey, setShutterBlinkKey] = useState(0);
  const [firstExposure, setFirstExposure] = useState<FirstExposureResult | null>(null);
  const [secondExposure, setSecondExposure] = useState<ExposureFrameResult | null>(null);
  const [savingDoubleExposure, setSavingDoubleExposure] = useState(false);

  const wakeFromHibernation = useCallback(() => {
    lastActivityAtRef.current = Date.now();
    soundEngine.resume();
    if (hibernatedByIdle) {
      setHibernatedByIdle(false);
      setSessionTick((t) => t + 1);
    }
  }, [hibernatedByIdle]);

  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      lastActivityAtRef.current = Date.now();
      return () => setIsScreenFocused(false);
    }, []),
  );

  useEffect(() => {
    lastActivityAtRef.current = Date.now();
    const sub = AppState.addEventListener('change', (state) => {
      const active = state === 'active';
      setIsAppActive(active);
      if (!active) {
        // Immediate deep hibernation: cut torch, audio engine, haptics, countdowns, and pending GPU jobs
        setTorchOn(false);
        if (countdownTimerRef.current) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
          setCountdown(null);
        }
        cancelDoubleExposureProcessing();
        soundEngine.hibernate();
      } else {
        lastActivityAtRef.current = Date.now();
        setHibernatedByIdle(false);
        soundEngine.resume();
        setSessionTick((t) => t + 1);
      }
    });
    return () => {
      sub.remove();
      if (countdownTimerRef.current) {
        clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
    };
  }, []);

  const [manual, setManual] = useState<ManualControlsState>({
    isManual: false,
    exposureBias: 0,
    iso: 200,
    shutterSpeed: 1 / 125,
    aperture: 1.8,
    focusPosition: 0.5,
    focusLocked: false,
    exposureLocked: false,
    wbTemperature: 5500,
    wbTint: 0,
    wbLocked: false,
    warmthAdjust: 0,
    contrastAdjust: 0,
  });

  // Show transient floating HUD text when spinning hardware wheels
  const showToast = useCallback((text: string) => {
    setHudToast(text);
  }, []);

  useEffect(() => {
    if (!hudToast) return;
    const t = setTimeout(() => setHudToast(null), 1650);
    return () => clearTimeout(t);
  }, [hudToast]);

  // Configure VisionCamera v5 Photo Outputs (cap JPEG target near 12MP & balanced latency to avoid 64MP OOMs)
  const jpegOutput = usePhotoOutput({
    containerFormat: 'jpeg',
    targetResolution: { width: 4032, height: 3024 },
    quality: 0.94,
    qualityPrioritization: 'balanced',
  });

  const dngOutput = usePhotoOutput({
    containerFormat: 'dng',
    qualityPrioritization: 'balanced',
  });

  const supportsRaw = useMemo(() => {
    if (!device || cameraPosition === 'front' || rawSessionDisabled) return false;
    try {
      return device.supportsOutput(dngOutput);
    } catch {
      return false;
    }
  }, [cameraPosition, device, dngOutput, rawSessionDisabled]);

  const activeOutputs = useMemo(() => {
    // Keep strictly ONE PhotoOutput connected per session across both iOS (AVCaptureSession limit)
    // and Android (prevents CameraX/Pixel HAL RAW+JPEG dual-ImageCapture stream crashes).
    if (supportsRaw && settings.captureFormat === 'superraw_dng') {
      return [dngOutput];
    }
    return [jpegOutput];
  }, [dngOutput, jpegOutput, settings.captureFormat, supportsRaw]);

  const attachedJpegOutput = useMemo(
    () => (activeOutputs.includes(jpegOutput) ? jpegOutput : null),
    [activeOutputs, jpegOutput],
  );

  const attachedDngOutput = useMemo(
    () => (activeOutputs.includes(dngOutput) ? dngOutput : null),
    [activeOutputs, dngOutput],
  );

  const constraints = useMemo<Constraint[]>(
    () => [
      { fps: 60 },
      { resolutionBias: activeOutputs[0] ?? jpegOutput },
      { videoStabilizationMode: 'off' },
      { previewStabilizationMode: 'off' },
    ],
    [activeOutputs, jpegOutput],
  );

  // Cross-runtime Synchronizable for VisionCamera Worklet + cached Base64 strip for native GPU LUT
  const { lutRgbaCache, lutBase64Cache } = useMemo(() => {
    let rgba = lutRgbaModuleCache.get(activeLut.id);
    if (!rgba) {
      rgba = lutPresetToRgbaArray(activeLut);
      lutRgbaModuleCache.set(activeLut.id, rgba);
    }
    let b64 = lutBase64ModuleCache.get(activeLut.id);
    if (!b64) {
      b64 = encodeUint8ToBase64(new Uint8Array(rgba));
      lutBase64ModuleCache.set(activeLut.id, b64);
    }
    return { lutRgbaCache: rgba, lutBase64Cache: b64 };
  }, [activeLut]);

  const lutVersionRef = useRef(0);
  const renderParamsSync = useMemo(
    () =>
      createSynchronizable<WorkletRenderParams>({
        lutVersion: 0,
        lutSize: activeLut.size,
        lutRgba: lutRgbaCache,
        lutIntensity: settings.lutIntensity,
        warmth: manual.warmthAdjust,
        contrast: manual.contrastAdjust,
        exposureTrim: 0,
        apertureBlur: 0,
        vignetteStrength: 0,
        grain: settings.filmGrain,
        bloom: settings.bloomAmount ?? 0,
        showPeaking: settings.focusPeaking ? 1 : 0,
        showZebras: settings.zebraStripes ? 1 : 0,
        showHist: settings.showHistogram ? 1 : 0,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const { apertureEvDelta, apertureBlur, vignetteStrength } = useMemo(
    () => computeApertureOpticalParams(manual.aperture, manual.isManual),
    [manual.aperture, manual.isManual],
  );

  const hwSupportsExposureLock = Boolean(device?.supportsExposureLocking);
  const { computedWarmth, computedExposureTrim } = useMemo(() => {
    const wbWarmth = manual.wbLocked ? (manual.wbTemperature - 5500) / 3000 : 0;

    // On devices without hardware ISO/shutter locking, drive exposureTrim from Shutter+ISO+Aperture stops
    let gpuExposureTrim = manual.isManual ? apertureEvDelta * 0.65 : 0;
    if (manual.isManual && manual.exposureLocked && !hwSupportsExposureLock) {
      const isoEv = Math.log2(Math.max(25, manual.iso) / 200);
      const shutterEv = Math.log2(Math.max(1 / 8000, manual.shutterSpeed) / (1 / 125));
      gpuExposureTrim = (isoEv + shutterEv + apertureEvDelta) * 0.65;
    }

    return {
      computedWarmth: manual.warmthAdjust + wbWarmth * 0.45,
      computedExposureTrim: gpuExposureTrim,
    };
  }, [
    apertureEvDelta,
    hwSupportsExposureLock,
    manual.exposureLocked,
    manual.isManual,
    manual.iso,
    manual.shutterSpeed,
    manual.warmthAdjust,
    manual.wbLocked,
    manual.wbTemperature,
  ]);

  const nativeGpuParams = useMemo<Omit<NbLutPreviewNativeProps, 'style' | 'mirror'>>(
    () => ({
      lutBase64: lutBase64Cache,
      lutSize: activeLut.size,
      lutIntensity: settings.lutIntensity,
      warmth: computedWarmth,
      contrast: manual.contrastAdjust,
      exposureTrim: computedExposureTrim,
      apertureBlur,
      vignetteStrength,
      grainAmount: settings.filmGrain,
      bloomAmount: settings.bloomAmount ?? 0,
      showPeaking: settings.focusPeaking,
      showZebras: settings.zebraStripes,
    }),
    [
      activeLut.size,
      apertureBlur,
      computedExposureTrim,
      computedWarmth,
      lutBase64Cache,
      manual.contrastAdjust,
      settings.bloomAmount,
      settings.filmGrain,
      settings.focusPeaking,
      settings.lutIntensity,
      settings.zebraStripes,
      vignetteStrength,
    ],
  );

  // Sync LUT rgba bytes & live GPU optical parameters to VisionCamera worklet (Skia fallback)
  const lastSyncedLutIdRef = useRef<string>('');
  useEffect(() => {
    const lutChanged = lastSyncedLutIdRef.current !== activeLut.id;
    if (lutChanged) {
      lastSyncedLutIdRef.current = activeLut.id;
      lutVersionRef.current += 1;
    }

    renderParamsSync.setBlocking({
      lutVersion: lutVersionRef.current,
      lutSize: activeLut.size,
      lutRgba: lutChanged ? lutRgbaCache : renderParamsSync.getBlocking().lutRgba,
      lutIntensity: settings.lutIntensity,
      warmth: computedWarmth,
      contrast: manual.contrastAdjust,
      exposureTrim: computedExposureTrim,
      apertureBlur,
      vignetteStrength,
      grain: settings.filmGrain,
      bloom: settings.bloomAmount ?? 0,
      showPeaking: settings.focusPeaking ? 1 : 0,
      showZebras: settings.zebraStripes ? 1 : 0,
      showHist: settings.showHistogram ? 1 : 0,
    });
  }, [
    activeLut.id,
    activeLut.size,
    apertureBlur,
    computedExposureTrim,
    computedWarmth,
    lutRgbaCache,
    manual.contrastAdjust,
    renderParamsSync,
    settings.bloomAmount,
    settings.filmGrain,
    settings.focusPeaking,
    settings.lutIntensity,
    settings.showHistogram,
    settings.zebraStripes,
    vignetteStrength,
  ]);

  // Apply real VisionCamera v5 hardware Focus, Shutter, ISO & White Balance locks cleanly (throttled)
  const wasManualRef = useRef(false);
  useEffect(() => {
    if (!isScreenFocused || !isAppActive) return;

    const timer = setTimeout(() => {
      const ctrl = skiaCameraRef.current?.controller;
      if (!ctrl || !ctrl.isConnected || ctrl.isSuspended) return;

      if (!manual.isManual) {
        if (wasManualRef.current) {
          wasManualRef.current = false;
          ctrl.resetFocus().catch(() => { });
          if (ctrl.device.supportsExposureBias) {
            ctrl.setExposureBias(0).catch(() => { });
          }
        }
        return;
      }

      wasManualRef.current = true;

      if (manual.focusLocked && ctrl.device.supportsFocusLocking) {
        ctrl.setFocusLocked(Math.max(0, Math.min(1, manual.focusPosition))).catch(() => { });
      }

      if (manual.exposureLocked && ctrl.device.supportsExposureLocking) {
        const clamped = clampManualExposureForDevice(manual.shutterSpeed, manual.iso, ctrl);
        ctrl.setExposureLocked(clamped.duration, clamped.iso).catch(() => { });
      } else if (ctrl.device.supportsExposureBias) {
        const bias = manual.exposureLocked
          ? computeFallbackExposureBias(
            manual,
            ctrl.device.minExposureBias,
            ctrl.device.maxExposureBias,
          )
          : Math.max(
            ctrl.device.minExposureBias,
            Math.min(ctrl.device.maxExposureBias, manual.exposureBias),
          );
        ctrl.setExposureBias(bias).catch(() => { });
      }

      if (manual.wbLocked && ctrl.device.supportsWhiteBalanceLocking) {
        try {
          const gains = ctrl.convertWhiteBalanceTemperatureAndTintValues({
            temperature: manual.wbTemperature,
            tint: manual.wbTint,
          });
          ctrl.setWhiteBalanceLocked(gains).catch(() => { });
        } catch {
          // unsupported WB conversion range
        }
      }
    }, 60);

    return () => clearTimeout(timer);
  }, [
    manual,
    isScreenFocused,
    isAppActive,
    sessionTick,
  ]);

  const onFrame = useCallback(
    (
      frame: Frame,
      render: (onDraw: (state: { canvas: any; frameTexture: SkImage }) => void) => void,
    ) => {
      'worklet';
      try {
        const g = globalThis as {
          __nbFrameIdx?: number;
          __nbCamEffect?: SkRuntimeEffect | null;
          __nbCamPaint?: SkPaint | null;
          __nbCamLutVersion?: number;
          __nbCamLutImg?: SkImage | null;
        };

        const idx = (g.__nbFrameIdx ?? 0) + 1;
        g.__nbFrameIdx = idx;

        const params = renderParamsSync.getDirty();

        // Compile SkSL shader once per worklet runtime
        if (g.__nbCamEffect === undefined) {
          g.__nbCamEffect = Skia.RuntimeEffect.Make(MASTER_CAMERA_SKSL);
        }
        if (!g.__nbCamPaint) {
          g.__nbCamPaint = Skia.Paint();
        }

        // Update 3D LUT strip SkImage safely only after replacement succeeds
        if (g.__nbCamLutVersion !== params.lutVersion && params.lutRgba.length > 0) {
          let skData: ReturnType<typeof Skia.Data.fromBytes> | null = null;
          try {
            const bytes = new Uint8Array(params.lutRgba);
            skData = Skia.Data.fromBytes(bytes);
            const img = Skia.Image.MakeImage(
              {
                width: params.lutSize * params.lutSize,
                height: params.lutSize,
                alphaType: AlphaType.Opaque,
                colorType: ColorType.RGBA_8888,
              },
              skData,
              params.lutSize * params.lutSize * 4,
            );
            if (img) {
              const old = g.__nbCamLutImg;
              g.__nbCamLutImg = img;
              g.__nbCamLutVersion = params.lutVersion;
              if (old) old.dispose();
            }
          } catch {
            // keep previous LUT texture if transient allocation fails
          } finally {
            skData?.dispose();
          }
        }

        // LUT upload handled cleanly with skData disposal; no CPU FramePlane locking inside Metal preview worklet

        const effect = g.__nbCamEffect;
        const lutTex = g.__nbCamLutImg;
        const cachedPaint = g.__nbCamPaint;
        const phase = (idx * 1.4) % 14.0;
        const seed = (idx % 97) / 97.0;

        render(({ canvas, frameTexture }) => {
          if (!effect || !lutTex || !cachedPaint) {
            canvas.drawImage(frameTexture, 0, 0);
            return;
          }
          const fw = frameTexture.width();
          const fh = frameTexture.height();
          let imageShader: ReturnType<SkImage['makeShaderOptions']> | null = null;
          let lutShader: ReturnType<SkImage['makeShaderOptions']> | null = null;
          let shader: ReturnType<SkRuntimeEffect['makeShaderWithChildren']> | null = null;
          try {
            imageShader = frameTexture.makeShaderOptions(
              TileMode.Clamp,
              TileMode.Clamp,
              FilterMode.Linear,
              MipmapMode.None,
            );
            lutShader = lutTex.makeShaderOptions(
              TileMode.Clamp,
              TileMode.Clamp,
              FilterMode.Linear,
              MipmapMode.None,
            );
            shader = effect.makeShaderWithChildren(
              buildMasterShaderUniforms({
                lutSize: params.lutSize,
                lutIntensity: params.lutIntensity,
                warmth: params.warmth,
                contrast: params.contrast,
                exposureTrim: params.exposureTrim,
                apertureBlur: params.apertureBlur,
                vignetteStrength: params.vignetteStrength,
                frameWidth: fw,
                frameHeight: fh,
                grainAmount: params.grain,
                grainSeed: seed,
                showPeaking: params.showPeaking,
                showZebras: params.showZebras,
                zebraPhase: phase,
                bloomAmount: params.bloom,
              }),
              [imageShader, lutShader],
            );
            cachedPaint.setShader(shader);
            // MUST use drawRect so Skia evaluates our RuntimeEffect shader instead of ignoring paint.getShader()
            canvas.drawRect(Skia.XYWHRect(0, 0, fw, fh), cachedPaint);
          } finally {
            cachedPaint.setShader(null);
            shader?.dispose();
            lutShader?.dispose();
            imageShader?.dispose();
          }
        });
      } finally {
        try {
          frame.dispose();
        } catch {
          // ignore if already disposed
        }
      }
    },
    [renderParamsSync],
  );

  // Zoom stops tailored to hardware (supports iOS Virtual Multi-Cam 0.5x AND standalone physical Ultra-Wide)
  const zoomStops = useMemo(() => {
    if (!primaryDevice) {
      return [{ label: '1', value: 1, displayValue: 1, useUltraWideOverride: false }];
    }
    const minZ = primaryDevice.minZoom;
    const maxZ = primaryDevice.maxZoom;
    const stops: {
      label: string;
      value: number;
      displayValue: number;
      useUltraWideOverride: boolean;
    }[] = [];

    if (cameraPosition === 'back') {
      if (isVirtualUltraWide) {
        const wideBase = neutralBackZoom;
        stops.push({
          label: '0.5',
          value: minZ,
          displayValue: 0.5,
          useUltraWideOverride: false,
        });
        stops.push({
          label: '1',
          value: wideBase,
          displayValue: 1,
          useUltraWideOverride: false,
        });
        if (maxZ >= wideBase * 1.95) {
          stops.push({
            label: '2',
            value: Number(Math.min(maxZ, wideBase * 2).toFixed(2)),
            displayValue: 2,
            useUltraWideOverride: false,
          });
        }
        // Detect true hardware telephoto switch factor (e.g. 4x on iPhone 17 Pro, 5x on 15/16 Pro, 3x on 13/14 Pro)
        const switchFactors = primaryDevice.zoomLensSwitchFactors ?? [];
        const rawTeleSwitch = switchFactors.length >= 2 ? switchFactors[1] / Math.max(0.1, wideBase) : 0;
        const snappedTele = rawTeleSwitch >= 2.5 ? Math.round(rawTeleSwitch * 2) / 2 : 0;
        const primaryTeleMult =
          snappedTele >= 2.5 && maxZ >= wideBase * (snappedTele - 0.15)
            ? snappedTele
            : maxZ >= wideBase * 7.8
              ? 4
              : maxZ >= wideBase * 4.8
                ? 5
                : maxZ >= wideBase * 2.9
                  ? 3
                  : 0;
        if (primaryTeleMult > 0) {
          stops.push({
            label: `${primaryTeleMult}`,
            value: Number(Math.min(maxZ, wideBase * primaryTeleMult).toFixed(2)),
            displayValue: primaryTeleMult,
            useUltraWideOverride: false,
          });
        }
        // iPhone 17 Pro also supports 8x optical-quality 12MP telephoto crop above the 4x tetraprism
        if (maxZ >= wideBase * 7.8 && primaryTeleMult < 7.5) {
          stops.push({
            label: '8',
            value: Number(Math.min(maxZ, wideBase * 8).toFixed(2)),
            displayValue: 8,
            useUltraWideOverride: false,
          });
        }
        return stops;
      }

      if (minZ < 0.9) {
        stops.push({
          label: '0.5',
          value: Math.max(minZ, Math.min(maxZ, Number(Math.max(minZ, 0.5).toFixed(2)))),
          displayValue: 0.5,
          useUltraWideOverride: false,
        });
      } else if (ultraWideBackDevice && ultraWideBackDevice.id !== primaryDevice.id) {
        stops.push({
          label: '0.5',
          value: Math.max(
            ultraWideBackDevice.minZoom,
            Math.min(
              ultraWideBackDevice.maxZoom,
              Number(Math.max(ultraWideBackDevice.minZoom, 1).toFixed(2)),
            ),
          ),
          displayValue: 0.5,
          useUltraWideOverride: true,
        });
      }
    }

    stops.push({
      label: '1',
      value: 1,
      displayValue: 1,
      useUltraWideOverride: false,
    });
    if (maxZ >= 1.95) {
      stops.push({
        label: '2',
        value: 2,
        displayValue: 2,
        useUltraWideOverride: false,
      });
    }
    if (cameraPosition === 'back') {
      if (maxZ >= 7.8) {
        stops.push({
          label: '4',
          value: Math.min(4, maxZ),
          displayValue: 4,
          useUltraWideOverride: false,
        });
        stops.push({
          label: '8',
          value: Math.min(8, maxZ),
          displayValue: 8,
          useUltraWideOverride: false,
        });
      } else if (maxZ >= 4.8) {
        stops.push({
          label: '5',
          value: Math.min(5, maxZ),
          displayValue: 5,
          useUltraWideOverride: false,
        });
      } else if (maxZ >= 3.8) {
        stops.push({
          label: '4',
          value: Math.min(4, maxZ),
          displayValue: 4,
          useUltraWideOverride: false,
        });
      }
    }
    return stops;
  }, [cameraPosition, isVirtualUltraWide, neutralBackZoom, primaryDevice, ultraWideBackDevice]);

  const currentZoomIndex = useMemo(() => {
    if (useUltraWideDevice) {
      const uwIdx = zoomStops.findIndex((s) => s.useUltraWideOverride);
      if (uwIdx >= 0) return uwIdx;
    }
    let best = 0;
    let bestDiff = Infinity;
    zoomStops.forEach((s, i) => {
      if (s.useUltraWideOverride) return;
      const diff = Math.abs(s.value - zoom);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    });
    return best;
  }, [useUltraWideDevice, zoom, zoomStops]);

  const selectZoomStop = useCallback(
    (idx: number) => {
      const target = zoomStops[Math.max(0, Math.min(zoomStops.length - 1, idx))];
      if (!target) return;
      setUseUltraWideDevice(target.useUltraWideOverride);
      setZoom(target.value);
      showToast(target.label === '0.5' ? 'LENS 0.5× ULTRA-WIDE' : `LENS ${target.label}×`);
    },
    [showToast, zoomStops],
  );

  const toggleCameraPosition = useCallback(() => {
    haptics.cameraFlip();
    soundEngine.playSwitch();
    setRawSessionDisabled(false);
    setUseUltraWideDevice(false);
    setTorchOn(false);
    setCameraPosition((p) => {
      const next = p === 'back' ? 'front' : 'back';
      showToast(next === 'front' ? 'FRONT CAMERA' : 'REAR CAMERA');
      return next;
    });
  }, [showToast]);

  const cycleFlashMode = useCallback(() => {
    if (cameraPosition === 'front' && !device?.hasFlash) {
      haptics.boundaryBump();
      soundEngine.playBoundaryThud();
      showToast('NO FRONT FLASH');
      return;
    }
    haptics.buttonPressRelease();
    soundEngine.playSwitch();
    setFlashMode((prev) => {
      const order: FlashMode[] = ['off', 'auto', 'on'];
      const next = order[(order.indexOf(prev) + 1) % order.length];
      showToast(`FLASH ${next.toUpperCase()}`);
      return next;
    });
  }, [cameraPosition, device?.hasFlash, showToast]);

  const toggleTorch = useCallback(() => {
    if (cameraPosition !== 'back' || !device?.hasTorch) {
      haptics.boundaryBump();
      return;
    }
    haptics.slideSwitch(!torchOn);
    soundEngine.playSwitch();
    setTorchOn((prev) => {
      const next = !prev;
      showToast(next ? 'TORCH ON' : 'TORCH OFF');
      return next;
    });
  }, [cameraPosition, device?.hasTorch, showToast, torchOn]);

  const cycleBloomPreset = useCallback(() => {
    const current = settings.bloomAmount ?? 0;
    const next = current < 0.2 ? 0.5 : current < 0.7 ? 0.85 : 0;
    haptics.buttonPressRelease();
    soundEngine.playSwitch();
    updateSettings({ bloomAmount: next });
    showToast(
      next === 0 ? 'MIST BLOOM OFF' : `MIST BLOOM ${Math.round(next * 100)}%`,
    );
  }, [settings.bloomAmount, showToast, updateSettings]);

  const deleteTempUri = useCallback((uri?: string | null) => {
    if (!uri) return;
    try {
      const f = new File(uri);
      if (f.exists) f.delete();
    } catch {
      // ignore temp cleanup failure
    }
  }, []);

  const updateDoubleExposureConfig = useCallback(
    (patch: Partial<DoubleExposureConfig>) => {
      updateSettings({
        doubleExposure: {
          ...settings.doubleExposure,
          ...patch,
        },
      });
    },
    [settings.doubleExposure, updateSettings],
  );

  const discardFirstExposure = useCallback(
    (silent = false) => {
      setFirstExposure((prev) => {
        if (prev?.fileUri && !settings.doubleExposureSaveOriginals) {
          deleteTempUri(prev.fileUri);
        }
        return null;
      });
      setSecondExposure((prev) => {
        if (prev?.fileUri && !settings.doubleExposureSaveOriginals) {
          deleteTempUri(prev.fileUri);
        }
        return null;
      });
      if (!silent) {
        haptics.buttonPressRelease();
        soundEngine.playSwitch();
        showToast('EXPOSURES CLEARED • SHOOT 1/2');
      }
    },
    [deleteTempUri, settings.doubleExposureSaveOriginals, showToast],
  );

  const toggleDoubleExposure = useCallback(() => {
    const next = !settings.doubleExposureEnabled;
    haptics.buttonPressRelease();
    soundEngine.playSwitch();
    if (!next) {
      discardFirstExposure(true);
    }
    updateSettings({ doubleExposureEnabled: next });
    showToast(next ? '2X DOUBLE EXPOSURE • SHOOT 1/2' : '2X DOUBLE EXPOSURE OFF');
  }, [discardFirstExposure, settings.doubleExposureEnabled, showToast, updateSettings]);

  const cycleDoubleBlend = useCallback(() => {
    const order: DoubleExposureBlend[] = [
      'analog_film',
      'additive',
      'screen',
      'lighten',
      'multiply',
      'soft_light',
      'overlay',
    ];
    const labels: Record<DoubleExposureBlend, string> = {
      analog_film: 'ANALOG FILM',
      additive: 'ADDITIVE EV',
      screen: 'SCREEN',
      lighten: 'LIGHTEN',
      multiply: 'MULTIPLY',
      soft_light: 'SOFT LIGHT',
      overlay: 'OVERLAY',
    };
    const cur = settings.doubleExposure.blendMode ?? 'analog_film';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    haptics.lightImpact();
    soundEngine.playSwitch();
    updateDoubleExposureConfig({ blendMode: next });
    showToast(`2X MODE: ${labels[next]}`);
  }, [settings.doubleExposure.blendMode, showToast, updateDoubleExposureConfig]);

  const cycleDoubleBalance = useCallback(() => {
    const steps = [0.35, 0.48, 0.65];
    const cur = settings.doubleExposure.ghostOpacity ?? 0.48;
    const idx = steps.findIndex((v) => Math.abs(v - cur) < 0.08);
    const next = steps[(idx + 1) % steps.length];
    haptics.lightImpact();
    soundEngine.playSwitch();
    updateDoubleExposureConfig({ ghostOpacity: next });
    showToast(`GHOST GUIDE ${Math.round(next * 100)}%`);
  }, [settings.doubleExposure.ghostOpacity, showToast, updateDoubleExposureConfig]);

  const pinchStartZoom = useSharedValue(1);
  const applyPinchZoom = useCallback(
    (scale: number) => {
      const minZ = device?.minZoom ?? 1;
      const maxZ = Math.min(12, device?.maxZoom ?? 8);
      const next = Math.max(minZ, Math.min(maxZ, pinchStartZoom.get() * scale));
      const clampedRounded = Math.max(minZ, Math.min(maxZ, Number(next.toFixed(2))));
      setZoom(clampedRounded);
    },
    [device?.maxZoom, device?.minZoom, pinchStartZoom],
  );

  const handleTapFocus = useCallback(
    (x: number, y: number) => {
      setFocusPoint({ x, y, key: Date.now() });
      haptics.focusLock();
      soundEngine.playFocusLock();
      showToast('AF LOCKED');
    },
    [showToast],
  );

  useEffect(() => {
    if (!focusPoint) return;
    skiaCameraRef.current
      ?.focusTo(
        { x: focusPoint.x, y: focusPoint.y },
        { responsiveness: 'snappy', adaptiveness: 'continuous' },
      )
      .catch(() => { });
  }, [focusPoint]);

  const viewfinderGesture = useMemo(() => {
    const tap = Gesture.Tap().onEnd((e) => {
      runOnJS(handleTapFocus)(e.x, e.y);
    });
    const pinch = Gesture.Pinch()
      .onBegin(() => {
        pinchStartZoom.set(zoom);
      })
      .onUpdate((e) => {
        runOnJS(applyPinchZoom)(e.scale);
      });
    return Gesture.Simultaneous(tap, pinch);
  }, [applyPinchZoom, handleTapFocus, pinchStartZoom, zoom]);

  const executeCapture = useCallback(async () => {
    if (isCapturing || !activeLutStrip) return;
    setIsCapturing(true);
    setShutterBlinkKey((k) => k + 1);
    haptics.shutterActuate();
    soundEngine.playShutter();
    try {
      if (settings.doubleExposureEnabled) {
        if (!firstExposure) {
          const exp1 = await captureFirstExposure({
            photoOutput: attachedJpegOutput,
            takeViewfinderSnapshot: () => skiaCameraRef.current?.takeSnapshot(),
            settings,
            flashMode,
          });
          setFirstExposure(exp1);
          haptics.focusLock();
          showToast('SHOT 1/2 SAVED • ALIGN SHOT 2');
          return;
        }
        const exp2 = await captureSingleOriginalExposure({
          photoOutput: attachedJpegOutput,
          takeViewfinderSnapshot: () => skiaCameraRef.current?.takeSnapshot(),
          settings,
          flashMode,
          slot: 2,
        });
        setSecondExposure(exp2);
        haptics.focusLock();
        soundEngine.playFilmAdvance();
        showToast('DARKROOM 2X READY');
        return;
      }

      const record = await captureAndProcessPhoto({
        photoOutput: attachedJpegOutput,
        rawPhotoOutput: attachedDngOutput,
        takeViewfinderSnapshot: () => skiaCameraRef.current?.takeSnapshot(),
        settings,
        lut: activeLut,
        lutStripImage: activeLutStrip,
        manual,
        flashMode,
        lensLabel: `${zoomStops[currentZoomIndex]?.label ?? zoom.toFixed(1).replace(/\.0$/, '')}×`,
        cameraPosition,
        supportsRaw: attachedDngOutput != null,
      });
      await addCapturedPhoto(record);
      haptics.shutterSaved();
      soundEngine.playFilmAdvance();
      showToast(record.rawDngUri ? 'SAVED RAW + LUT' : `SAVED ${activeLut.name.toUpperCase()}`);
      if (settings.polaroidReview) {
        setPolaroidItem(record);
      }
    } catch (err) {
      haptics.error();
      Alert.alert('Capture Error', err instanceof Error ? err.message : 'Unable to capture frame.');
    } finally {
      setIsCapturing(false);
    }
  }, [
    activeLut,
    activeLutStrip,
    addCapturedPhoto,
    attachedDngOutput,
    attachedJpegOutput,
    cameraPosition,
    currentZoomIndex,
    firstExposure,
    flashMode,
    isCapturing,
    manual,
    settings,
    showToast,
    zoom,
    zoomStops,
  ]);

  const handleSaveDarkroomComposite = useCallback(async () => {
    if (!firstExposure || !secondExposure || !activeLutStrip || savingDoubleExposure) return;
    setSavingDoubleExposure(true);
    try {
      const record = await exportRefinedDoubleExposure({
        firstUri: firstExposure.fileUri,
        secondUri: secondExposure.fileUri,
        config: settings.doubleExposure,
        settings,
        lut: activeLut,
        lutStripImage: activeLutStrip,
        manual,
        lensLabel: `${zoomStops[currentZoomIndex]?.label ?? zoom.toFixed(1).replace(/\.0$/, '')}×`,
        cameraPosition,
      });
      await addCapturedPhoto(record);
      haptics.shutterSaved();
      soundEngine.playFilmAdvance();
      setFirstExposure(null);
      setSecondExposure(null);
      showToast(`SAVED 2X • ${settings.doubleExposure.blendMode.replace('_', ' ').toUpperCase()}`);
      if (settings.polaroidReview) {
        setPolaroidItem(record);
      }
    } catch (err) {
      haptics.error();
      Alert.alert('Double Exposure Error', err instanceof Error ? err.message : 'Unable to render 2X.');
    } finally {
      setSavingDoubleExposure(false);
    }
  }, [
    activeLut,
    activeLutStrip,
    addCapturedPhoto,
    cameraPosition,
    currentZoomIndex,
    firstExposure,
    manual,
    savingDoubleExposure,
    secondExposure,
    settings,
    showToast,
    zoom,
    zoomStops,
  ]);

  const handleShutterPress = useCallback(() => {
    if (isCapturing || countdown != null) return;
    if (settings.timerSeconds === 0) {
      executeCapture();
      return;
    }
    let remaining: number = settings.timerSeconds;
    setCountdown(remaining);
    if (countdownTimerRef.current) {
      clearInterval(countdownTimerRef.current);
    }
    countdownTimerRef.current = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (countdownTimerRef.current) {
          clearInterval(countdownTimerRef.current);
          countdownTimerRef.current = null;
        }
        setCountdown(null);
        executeCapture();
      } else {
        haptics.vernierDialTick();
        soundEngine.playDialTick();
        setCountdown(remaining);
      }
    }, 1000);
  }, [countdown, executeCapture, isCapturing, settings.timerSeconds]);

  const activeLutIndex = Math.max(
    0,
    allLuts.findIndex((l) => l.id === activeLut.id),
  );

  // Map the 3D Blue Vertical Gear Wheel cleanly to whichever Pro/Creative parameter is selected
  const blueConfig = useMemo(() => {
    if (blueMode === 'shutter') {
      const idx = SHUTTER_STOPS.indexOf(
        stepInTable(SHUTTER_STOPS, manual.shutterSpeed, 0) as (typeof SHUTTER_STOPS)[number],
      );
      return {
        value: idx >= 0 ? idx : 5,
        min: 0,
        max: SHUTTER_STOPS.length - 1,
        step: 1,
        onChange: (nextIdx: number) => {
          const picked = SHUTTER_STOPS[Math.max(0, Math.min(SHUTTER_STOPS.length - 1, Math.round(nextIdx)))];
          setManual((p) => ({
            ...p,
            isManual: true,
            exposureLocked: true,
            shutterSpeed: picked,
          }));
          showToast(`SHUTTER ${formatShutterSpeed(picked)}`);
        },
      };
    }
    if (blueMode === 'aperture') {
      const idx = APERTURE_STOPS.indexOf(
        stepInTable(APERTURE_STOPS, manual.aperture, 0) as (typeof APERTURE_STOPS)[number],
      );
      return {
        value: idx >= 0 ? idx : 1,
        min: 0,
        max: APERTURE_STOPS.length - 1,
        step: 1,
        onChange: (nextIdx: number) => {
          const picked = APERTURE_STOPS[Math.max(0, Math.min(APERTURE_STOPS.length - 1, Math.round(nextIdx)))];
          setManual((p) => ({
            ...p,
            isManual: true,
            aperture: picked,
          }));
          showToast(`APERTURE ${formatAperture(picked)}`);
        },
      };
    }
    if (blueMode === 'iso') {
      const idx = ISO_STOPS.indexOf(
        stepInTable(ISO_STOPS, manual.iso, 0) as (typeof ISO_STOPS)[number],
      );
      return {
        value: idx >= 0 ? idx : 4,
        min: 0,
        max: ISO_STOPS.length - 1,
        step: 1,
        onChange: (nextIdx: number) => {
          const picked = ISO_STOPS[Math.max(0, Math.min(ISO_STOPS.length - 1, Math.round(nextIdx)))];
          setManual((p) => ({
            ...p,
            isManual: true,
            exposureLocked: true,
            iso: picked,
          }));
          showToast(`ISO ${picked}`);
        },
      };
    }
    if (blueMode === 'wb') {
      return {
        value: manual.wbTemperature,
        min: 2500,
        max: 8500,
        step: 250,
        onChange: (v: number) => {
          const clamped = Math.max(2500, Math.min(8500, Math.round(v)));
          setManual((p) => ({
            ...p,
            isManual: true,
            wbLocked: true,
            wbTemperature: clamped,
          }));
          showToast(`WB ${clamped}K`);
        },
      };
    }
    if (blueMode === 'ev') {
      return {
        value: manual.exposureBias,
        min: device?.minExposureBias ?? -2,
        max: device?.maxExposureBias ?? 2,
        step: 0.2,
        onChange: (v: number) => {
          setManual((p) => ({ ...p, exposureLocked: false, exposureBias: v }));
          showToast(`EV ${v >= 0 ? '+' : ''}${v.toFixed(1)}`);
        },
      };
    }
    if (blueMode === 'lut') {
      return {
        value: settings.lutIntensity,
        min: 0,
        max: 1,
        step: 0.05,
        onChange: (v: number) => {
          updateSettings({ lutIntensity: v });
          showToast(`${activeLut.name.toUpperCase()} ${Math.round(v * 100)}%`);
        },
      };
    }
    if (blueMode === 'focus') {
      return {
        value: manual.focusPosition,
        min: 0,
        max: 1,
        step: 0.04,
        onChange: (v: number) => {
          setManual((p) => ({
            ...p,
            isManual: true,
            focusLocked: true,
            focusPosition: Math.max(0, Math.min(1, v)),
          }));
          showToast(`FOCUS ${formatFocusPosition(v)}`);
        },
      };
    }
    if (blueMode === 'bloom') {
      return {
        value: settings.bloomAmount ?? 0,
        min: 0,
        max: 1,
        step: 0.05,
        onChange: (v: number) => {
          updateSettings({ bloomAmount: v });
          showToast(v <= 0.01 ? 'MIST BLOOM OFF' : `MIST BLOOM ${Math.round(v * 100)}%`);
        },
      };
    }
    return {
      value: settings.filmGrain,
      min: 0,
      max: 1,
      step: 0.05,
      onChange: (v: number) => {
        updateSettings({ filmGrain: v });
        showToast(`GRAIN ${Math.round(v * 100)}%`);
      },
    };
  }, [
    activeLut.name,
    blueMode,
    device?.maxExposureBias,
    device?.minExposureBias,
    manual.aperture,
    manual.exposureBias,
    manual.focusPosition,
    manual.iso,
    manual.shutterSpeed,
    manual.wbTemperature,
    settings.bloomAmount,
    settings.filmGrain,
    settings.lutIntensity,
    showToast,
    updateSettings,
  ]);

  const cycleBlueWheelMode = useCallback(() => {
    const order: BlueWheelMode[] = manual.isManual
      ? ['shutter', 'aperture', 'iso', 'focus', 'ev', 'wb', 'lut', 'bloom', 'grain']
      : ['ev', 'lut', 'bloom', 'focus', 'grain'];
    const labels: Record<BlueWheelMode, string> = {
      shutter: 'WHEEL: SHUTTER SPEED',
      aperture: 'WHEEL: APERTURE',
      iso: 'WHEEL: ISO SENSITIVITY',
      focus: 'WHEEL: MANUAL FOCUS',
      ev: 'WHEEL: EXPOSURE (EV)',
      wb: 'WHEEL: WHITE BALANCE',
      lut: 'WHEEL: LUT INTENSITY',
      bloom: 'WHEEL: MIST BLOOM',
      grain: 'WHEEL: FILM GRAIN',
    };
    const curIdx = order.indexOf(blueMode);
    const next = order[(curIdx + 1) % order.length];
    haptics.buttonPressRelease();
    soundEngine.playSwitch();
    setBlueMode(next);
    showToast(labels[next]);
  }, [blueMode, manual.isManual, showToast]);

  const stepActiveWheelParam = useCallback(
    (dir: -1 | 1) => {
      const target = blueConfig.value + dir * blueConfig.step;
      const clamped = Math.max(blueConfig.min, Math.min(blueConfig.max, target));
      if (clamped === blueConfig.value) {
        haptics.boundaryBump();
        soundEngine.playBoundaryThud();
        return;
      }
      haptics.vernierDialTick();
      soundEngine.playVernierTick();
      blueConfig.onChange(Number(clamped.toFixed(3)));
    },
    [blueConfig],
  );

  const blueNorm = useMemo(() => {
    const span = blueConfig.max - blueConfig.min;
    return span > 0 ? (blueConfig.value - blueConfig.min) / span : 0.5;
  }, [blueConfig.max, blueConfig.min, blueConfig.value]);

  const exposureMeterBins = useMemo(() => {
    const evShift = manual.isManual
      ? manual.exposureLocked
        ? Math.log2(Math.max(25, manual.iso) / 200) +
        Math.log2(Math.max(1 / 8000, manual.shutterSpeed) / (1 / 125))
        : manual.exposureBias
      : 0;
    const center = Math.max(0.18, Math.min(0.84, 0.5 + evShift * 0.09));
    return Array.from({ length: 24 }, (_, idx) => {
      const t = idx / 23;
      const dist = (t - center) / (0.24 + (1 - Math.abs(manual.contrastAdjust)) * 0.06);
      const bell = Math.exp(-dist * dist * 2.2);
      const secondary = 0.25 * Math.exp(-Math.pow((t - (1 - center * 0.65)) / 0.2, 2));
      return Math.max(0.1, Math.min(1, bell * 0.88 + secondary));
    });
  }, [manual.contrastAdjust, manual.exposureBias, manual.exposureLocked, manual.isManual, manual.iso, manual.shutterSpeed]);

  const selectManualPill = useCallback((mode: BlueWheelMode) => {
    haptics.lightImpact();
    soundEngine.playSwitch();
    setBlueMode(mode);
    if (mode === 'shutter' || mode === 'aperture' || mode === 'iso' || mode === 'focus' || mode === 'wb') {
      setManual((p) => ({
        ...p,
        isManual: true,
        focusLocked: mode === 'focus' ? true : p.focusLocked,
        exposureLocked: mode === 'shutter' || mode === 'iso' ? true : p.exposureLocked,
        wbLocked: mode === 'wb' ? true : p.wbLocked,
      }));
    }
  }, []);

  const isRawSlideTop = settings.captureFormat !== 'graded_jpeg';
  const latestThumb = gallery[0]?.gradedUri;

  const isOverlayBlockingCamera = Boolean(
    polaroidItem || (settings.doubleExposureEnabled && firstExposure && secondExposure),
  );
  const isCameraActive =
    isScreenFocused && isAppActive && !isOverlayBlockingCamera && !hibernatedByIdle;

  // Auto-hibernate foreground optical sensor & WebGL/sensors if left idle > 60s when Battery Saver is enabled
  useEffect(() => {
    if (
      !(settings.batterySaverEnabled ?? true) ||
      !isScreenFocused ||
      !isAppActive ||
      isOverlayBlockingCamera ||
      hibernatedByIdle
    ) {
      return;
    }
    const interval = setInterval(() => {
      if (isCapturing || countdown != null) {
        lastActivityAtRef.current = Date.now();
        return;
      }
      if (Date.now() - lastActivityAtRef.current >= 60_000) {
        setTorchOn(false);
        soundEngine.hibernate();
        setHibernatedByIdle(true);
      }
    }, 10_000);
    return () => clearInterval(interval);
  }, [
    countdown,
    hibernatedByIdle,
    isAppActive,
    isCapturing,
    isOverlayBlockingCamera,
    isScreenFocused,
    settings.batterySaverEnabled,
  ]);
  const targetExposure =
    manual.isManual && manual.exposureLocked ? undefined : manual.exposureBias;
  const targetTorchMode = torchOn && cameraPosition === 'back' && device?.hasTorch ? 'on' : 'off';
  const safeTorchMode = device?.hasTorch ? targetTorchMode : undefined;
  const safeZoom = device ? Math.max(device.minZoom, Math.min(device.maxZoom, zoom)) : zoom;

  const actionsRef = useRef({
    allLuts,
    lutIntensity: settings.lutIntensity,
    currentZoomIndex,
    zoomCount: zoomStops.length,
    manualIsManual: manual.isManual,
    updateSettings,
    showToast,
    selectZoomStop,
    toggleCameraPosition,
    handleShutterPress,
    cycleBlueWheelMode,
    blueOnChange: blueConfig.onChange,
  });
  useEffect(() => {
    actionsRef.current = {
      allLuts,
      lutIntensity: settings.lutIntensity,
      currentZoomIndex,
      zoomCount: zoomStops.length,
      manualIsManual: manual.isManual,
      updateSettings,
      showToast,
      selectZoomStop,
      toggleCameraPosition,
      handleShutterPress,
      cycleBlueWheelMode,
      blueOnChange: blueConfig.onChange,
    };
  });

  const handlePressSliders = useCallback(() => {
    router.push('/settings');
  }, []);

  const handleToggleAutoManual = useCallback(() => {
    const next = !actionsRef.current.manualIsManual;
    setManual((p) => ({
      ...p,
      isManual: next,
      focusLocked: next ? p.focusLocked : false,
      exposureLocked: next ? true : false,
      wbLocked: next ? p.wbLocked : false,
      exposureBias: next ? p.exposureBias : 0,
    }));
    setBlueMode(next ? 'shutter' : 'ev');
    actionsRef.current.showToast(next ? 'MANUAL PRO MODE' : 'AUTO MODE');
  }, []);

  const handleLutIndexChange = useCallback((nextIdx: number) => {
    const a = actionsRef.current;
    const picked = a.allLuts[nextIdx];
    if (picked) {
      a.updateSettings({ activeLutId: picked.id });
      a.showToast(`${picked.name.toUpperCase()} • ${Math.round(a.lutIntensity * 100)}%`);
    }
  }, []);

  const handleToggleRawSlide = useCallback((nextTop: boolean) => {
    const a = actionsRef.current;
    a.updateSettings({
      captureFormat: nextTop ? 'raw_plus_graded' : 'graded_jpeg',
    });
    a.showToast(nextTop ? 'SUPERRAW .DNG + LUT' : 'GRADED .JPG');
  }, []);

  const handleToggleFlashSlide = useCallback((nextTop: boolean) => {
    setTorchOn(false);
    setFlashMode(nextTop ? 'on' : 'off');
    actionsRef.current.showToast(nextTop ? '⚡ FLASH ON' : 'FLASH OFF');
  }, []);

  const handleNextZoom = useCallback(() => {
    const a = actionsRef.current;
    a.selectZoomStop((a.currentZoomIndex + 1) % a.zoomCount);
  }, []);

  const handlePrevZoom = useCallback(() => {
    const a = actionsRef.current;
    a.selectZoomStop((a.currentZoomIndex - 1 + a.zoomCount) % a.zoomCount);
  }, []);

  const handlePressGallery = useCallback(() => {
    router.push('/gallery');
  }, []);

  const handleLongPressGallery = useCallback(() => {
    actionsRef.current.toggleCameraPosition();
  }, []);

  const handlePressShutter = useCallback(() => {
    actionsRef.current.handleShutterPress();
  }, []);

  const handleBlueChange = useCallback((nextVal: number) => {
    actionsRef.current.blueOnChange(nextVal);
  }, []);

  const handleTapBlueMode = useCallback(() => {
    actionsRef.current.cycleBlueWheelMode();
  }, []);

  const handleSessionConfigSelected = useCallback(() => {
    setSessionTick((t) => t + 1);
  }, []);

  const handleCameraError = useCallback((err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (
      msg.includes('Camera is not active') ||
      msg.includes('Cancelled by another') ||
      msg.includes('There is a new enableTorch')
    ) {
      return;
    }
    console.warn('Camera session error:', err);
    const lower = msg.toLowerCase();
    if (
      lower.includes('raw') ||
      lower.includes('dng') ||
      lower.includes('cannot be added to camera session') ||
      lower.includes('photooutput') ||
      lower.includes('not yet connected')
    ) {
      setRawSessionDisabled((prev) => (prev ? prev : true));
    }
  }, []);

  if (!hasPermission) {
    return (
      <DynamicLightingChassis skin={skin}>
        <SafeAreaView style={styles.permissionWrap}>
          <View style={[styles.permissionCard, { backgroundColor: skin.pocketDark }]}>
            <CameraIcon size={44} color={skin.textPrimary} />
            <Text style={[styles.permTitle, { color: skin.textPrimary }]}>!Camera Unbound</Text>
            <Text style={[styles.permDesc, { color: skin.textPrimary }]}>
              Grant camera access to activate the 3D viewfinder, SuperRaw DNG, and real-time LUTs.
            </Text>
            <TactileButton
              label="Power On Camera"
              active
              skin={skin}
              onPress={() => requestPermission()}
              style={{ width: '100%', paddingVertical: 14 }}
            />
          </View>
        </SafeAreaView>
      </DynamicLightingChassis>
    );
  }

  return (
    <DynamicLightingChassis skin={skin} isActive={isCameraActive}>
      <SafeAreaView
        style={styles.safeArea}
        edges={['top', 'bottom']}
        onTouchStartCapture={wakeFromHibernation}
      >
        {/* TOP 3D THREE.JS HARDWARE DECK */}
        <View style={styles.topDeck}>
          <HardwareErrorBoundary fallbackLabel="Top Hardware Deck">
            <ThreeTopDeck
              key={skin.isMaterial ? 'top-m3' : 'top-classic'}
              skin={skin}
              isActive={isCameraActive}
              lutIndex={activeLutIndex}
              lutCount={allLuts.length}
              isManual={manual.isManual}
              isRawSlideTop={skin.isMaterial ? flashMode !== 'off' || torchOn : isRawSlideTop}
              onPressSliders={handlePressSliders}
              onToggleAutoManual={handleToggleAutoManual}
              onLutIndexChange={handleLutIndexChange}
              onToggleRawSlide={skin.isMaterial ? handleToggleFlashSlide : handleToggleRawSlide}
            />
          </HardwareErrorBoundary>
        </View>

        {/* CARVED RECESSED VIEWFINDER */}
        <View
          style={[
            styles.viewfinderPocket,
            skin.isMaterial
              ? {
                  backgroundColor: skin.bodyBg,
                  borderRadius: 26,
                  padding: 2,
                  borderTopWidth: 1,
                  borderBottomWidth: 1,
                  borderLeftWidth: 1,
                  borderRightWidth: 1,
                  borderColor: skin.bodyBevelLight,
                }
              : {
                  backgroundColor: skin.pocketDark,
                  borderTopColor: skin.bodyBevelDark,
                  borderBottomColor: skin.pocketHighlight,
                },
          ]}
        >
          <GestureDetector gesture={viewfinderGesture}>
            <View
              style={[
                styles.viewfinderInner,
                skin.isMaterial && { borderRadius: 24 },
              ]}
            >
              {device ? (
                <HardwareErrorBoundary fallbackLabel="Viewfinder Sensor">
                  <StableSkiaCamera
                    ref={skiaCameraRef}
                    style={StyleSheet.absoluteFill}
                    device={device}
                    isActive={isCameraActive}
                    targetResolution={PREVIEW_RESOLUTION}
                    enablePreviewSizedOutputBuffers={true}
                    outputs={activeOutputs}
                    constraints={constraints}
                    zoom={safeZoom}
                    exposure={targetExposure}
                    torchMode={safeTorchMode}
                    nativeGpuParams={nativeGpuParams}
                    onFrame={onFrame}
                    onSessionConfigSelected={handleSessionConfigSelected}
                    onError={handleCameraError}
                  />
                </HardwareErrorBoundary>
              ) : (
                <View style={styles.noDevice}>
                  <Text style={{ color: '#888' }}>Sensor Standby</Text>
                </View>
              )}

              {/* Live Ghost Overlay for Double Exposure Framing (Composition Guide Only) */}
              {settings.doubleExposureEnabled && firstExposure ? (
                <ExpoImage
                  source={{ uri: firstExposure.fileUri }}
                  contentFit="cover"
                  pointerEvents="none"
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      opacity: Math.max(
                        0.15,
                        Math.min(0.85, settings.doubleExposure.ghostOpacity ?? 0.48),
                      ),
                      transform: [
                        { translateX: (settings.doubleExposure.offsetX ?? 0) * 320 },
                        { translateY: (settings.doubleExposure.offsetY ?? 0) * 380 },
                        { scale: settings.doubleExposure.scale ?? 1 },
                        { rotate: `${settings.doubleExposure.rotationDeg ?? 0}deg` },
                      ],
                    },
                  ]}
                />
              ) : null}

              <CompositionGrid mode={settings.gridMode} />
              <FocusReticle point={focusPoint} accentColor={skin.wheelHorizontal} />
              <ShutterCurtainOverlay triggerKey={shutterBlinkKey} />

              {hibernatedByIdle ? (
                <Pressable onPress={wakeFromHibernation} style={styles.hibernateOverlay}>
                  <Moon size={28} color={skin.wheelHorizontal} />
                  <Text style={styles.hibernateTitle}>HIBERNATING • POWER SAVER</Text>
                  <Text style={styles.hibernateSub}>Tap anywhere to wake camera & GPU</Text>
                </Pressable>
              ) : null}

              {/* Interactive Top LUT Pill + Quick Controls + Histogram */}
              <View style={styles.topHudOverlay}>
                <Pressable
                  onPress={() => {
                    haptics.lightImpact();
                    soundEngine.playSwitch();
                    setLutDrawerOpen((prev) => !prev);
                  }}
                  style={[
                    styles.lutBadgePill,
                    skin.isMaterial && {
                      backgroundColor: skin.m3Cream ?? '#EAE3C7',
                      borderColor: 'transparent',
                      paddingHorizontal: 10,
                      paddingVertical: 5,
                    },
                  ]}
                >
                  {!skin.isMaterial ? (
                    <View style={[styles.lutBadgeTag, { backgroundColor: skin.wheelHorizontal }]}>
                      <Text style={styles.lutBadgeTagText}>{activeLut.badge}</Text>
                    </View>
                  ) : null}
                  <Text
                    style={[
                      styles.lutBadgeName,
                      skin.isMaterial && {
                        color: skin.m3CreamText ?? '#1B1D13',
                        fontSize: 11,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {skin.isMaterial
                      ? `${activeLut.name} ${lutDrawerOpen ? '▴' : '▾'}`
                      : `${activeLut.name} • ${Math.round(settings.lutIntensity * 100)}% ${lutDrawerOpen ? '▴' : '▾'}`}
                  </Text>
                </Pressable>

                <View style={styles.topRightHud}>
                  <View style={styles.hudQuickBtns}>
                    {skin.isMaterial ? (
                      <Pressable
                        onPress={() => {
                          haptics.buttonPressRelease();
                          soundEngine.playSwitch();
                          handleToggleRawSlide(!isRawSlideTop);
                        }}
                        style={[
                          styles.hudActionBtn,
                          {
                            backgroundColor: isRawSlideTop
                              ? (skin.m3PillLime ?? skin.wheelVertical)
                              : 'rgba(22, 24, 17, 0.76)',
                            borderColor: isRawSlideTop ? 'transparent' : 'rgba(255,255,255,0.14)',
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.hudActionText,
                            isRawSlideTop && { color: skin.m3CreamText ?? '#1B1D13' },
                          ]}
                        >
                          {isRawSlideTop ? 'RAW+LUT' : 'JPEG'}
                        </Text>
                      </Pressable>
                    ) : (
                      <Pressable
                        onPress={cycleFlashMode}
                        onLongPress={toggleTorch}
                        style={[
                          styles.hudActionBtn,
                          (flashMode !== 'off' || torchOn) && {
                            borderColor: skin.wheelHorizontal,
                            backgroundColor: 'rgba(255, 200, 10, 0.22)',
                          },
                        ]}
                      >
                        {flashMode === 'off' && !torchOn ? (
                          <ZapOff size={12} color="#D4D4D8" />
                        ) : (
                          <Zap size={12} color={skin.wheelHorizontal} />
                        )}
                        <Text
                          style={[
                            styles.hudActionText,
                            (flashMode !== 'off' || torchOn) && { color: skin.wheelHorizontal },
                          ]}
                        >
                          {torchOn ? 'TORCH' : flashMode.toUpperCase()}
                        </Text>
                      </Pressable>
                    )}

                    <Pressable
                      onPress={cycleBloomPreset}
                      onLongPress={() => {
                        haptics.buttonPressRelease();
                        soundEngine.playSwitch();
                        setBlueMode('bloom');
                        showToast('DIAL: MIST BLOOM');
                      }}
                      style={[
                        styles.hudActionBtn,
                        skin.isMaterial && {
                          backgroundColor:
                            (settings.bloomAmount ?? 0) > 0.01
                              ? (skin.m3PillLime ?? skin.wheelVertical)
                              : 'rgba(22, 24, 17, 0.76)',
                          borderColor:
                            (settings.bloomAmount ?? 0) > 0.01
                              ? 'transparent'
                              : 'rgba(255,255,255,0.14)',
                        },
                        !skin.isMaterial &&
                          (settings.bloomAmount ?? 0) > 0.01 && {
                            borderColor: skin.wheelHorizontal,
                            backgroundColor: 'rgba(255, 200, 10, 0.22)',
                          },
                      ]}
                    >
                      <Sparkles
                        size={12}
                        color={
                          skin.isMaterial
                            ? (settings.bloomAmount ?? 0) > 0.01
                              ? (skin.m3CreamText ?? '#1B1D13')
                              : '#E6E4D8'
                            : (settings.bloomAmount ?? 0) > 0.01
                              ? skin.wheelHorizontal
                              : '#D4D4D8'
                        }
                      />
                      <Text
                        style={[
                          styles.hudActionText,
                          skin.isMaterial
                            ? (settings.bloomAmount ?? 0) > 0.01 && {
                                color: skin.m3CreamText ?? '#1B1D13',
                              }
                            : (settings.bloomAmount ?? 0) > 0.01 && {
                                color: skin.wheelHorizontal,
                              },
                        ]}
                      >
                        {(settings.bloomAmount ?? 0) > 0.01
                          ? `MIST ${Math.round((settings.bloomAmount ?? 0) * 100)}`
                          : 'MIST'}
                      </Text>
                    </Pressable>

                    <Pressable
                      onPress={toggleDoubleExposure}
                      onLongPress={cycleDoubleBlend}
                      style={[
                        styles.hudActionBtn,
                        skin.isMaterial && {
                          backgroundColor: settings.doubleExposureEnabled
                            ? (skin.m3PillLime ?? skin.wheelVertical)
                            : 'rgba(22, 24, 17, 0.76)',
                          borderColor: settings.doubleExposureEnabled
                            ? 'transparent'
                            : 'rgba(255,255,255,0.14)',
                        },
                        !skin.isMaterial &&
                          settings.doubleExposureEnabled && {
                            borderColor: skin.wheelHorizontal,
                            backgroundColor: 'rgba(255, 200, 10, 0.22)',
                          },
                      ]}
                    >
                      <Layers
                        size={12}
                        color={
                          skin.isMaterial
                            ? settings.doubleExposureEnabled
                              ? (skin.m3CreamText ?? '#1B1D13')
                              : '#E6E4D8'
                            : settings.doubleExposureEnabled
                              ? skin.wheelHorizontal
                              : '#D4D4D8'
                        }
                      />
                      <Text
                        style={[
                          styles.hudActionText,
                          skin.isMaterial
                            ? settings.doubleExposureEnabled && {
                                color: skin.m3CreamText ?? '#1B1D13',
                              }
                            : settings.doubleExposureEnabled && {
                                color: skin.wheelHorizontal,
                              },
                        ]}
                      >
                        {settings.doubleExposureEnabled ? (firstExposure ? '2X 2/2' : '2X 1/2') : '2X'}
                      </Text>
                    </Pressable>

                    {!skin.isMaterial ? (
                      <Pressable onPress={toggleCameraPosition} style={styles.hudActionBtn}>
                        <RefreshCw size={12} color="#FFFFFF" />
                        <Text style={styles.hudActionText}>
                          {cameraPosition === 'back' ? 'REAR' : 'FRONT'}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>

                  {settings.showHistogram ? (
                    <View style={styles.histCorner} pointerEvents="none">
                      <LiveHistogram
                        bins={exposureMeterBins}
                        accentColor={skin.isMaterial ? (skin.m3PillLime ?? skin.wheelHorizontal) : skin.wheelHorizontal}
                      />
                    </View>
                  ) : null}
                </View>
              </View>

              {/* Quick Lens Switcher Rail (0.5× / 1× / 2× / 4× / 8× + Unified Rear/Front in M3) */}
              {zoomStops.length > 0 ? (
                <View
                  style={[
                    styles.lensRail,
                    { bottom: manual.isManual ? 124 : 10 },
                    skin.isMaterial && {
                      backgroundColor: 'rgba(20, 22, 16, 0.78)',
                      borderColor: 'rgba(255,255,255,0.14)',
                      paddingHorizontal: 4,
                      paddingVertical: 3,
                      gap: 2,
                    },
                  ]}
                >
                  {zoomStops.map((stop, idx) => {
                    const active = idx === currentZoomIndex;
                    return (
                      <Pressable
                        key={stop.label}
                        onPress={() => {
                          haptics.lensDrumSnap();
                          soundEngine.playDrumNotch();
                          selectZoomStop(idx);
                        }}
                        style={[
                          styles.lensChip,
                          active &&
                            (skin.isMaterial
                              ? {
                                  backgroundColor: skin.m3PillLime ?? skin.wheelVertical,
                                  borderColor: 'transparent',
                                }
                              : {
                                  borderColor: skin.wheelHorizontal,
                                  backgroundColor: 'rgba(255, 200, 10, 0.26)',
                                }),
                        ]}
                      >
                        <Text
                          style={[
                            styles.lensChipText,
                            active && {
                              color: skin.isMaterial
                                ? (skin.m3CreamText ?? '#1B1D13')
                                : skin.wheelHorizontal,
                            },
                          ]}
                        >
                          {stop.label}×
                        </Text>
                      </Pressable>
                    );
                  })}

                  {skin.isMaterial ? (
                    <Pressable
                      onPress={toggleCameraPosition}
                      style={[
                        styles.lensChip,
                        {
                          flexDirection: 'row',
                          alignItems: 'center',
                          gap: 4,
                          borderLeftWidth: 1,
                          borderLeftColor: 'rgba(255,255,255,0.16)',
                          borderRadius: 999,
                          paddingLeft: 9,
                          marginLeft: 2,
                        },
                        cameraPosition === 'front' && {
                          backgroundColor: skin.m3PillLime ?? skin.wheelVertical,
                          borderColor: 'transparent',
                        },
                      ]}
                    >
                      <RefreshCw
                        size={11}
                        color={
                          cameraPosition === 'front'
                            ? (skin.m3CreamText ?? '#1B1D13')
                            : '#E6E4D8'
                        }
                      />
                      <Text
                        style={[
                          styles.lensChipText,
                          cameraPosition === 'front' && {
                            color: skin.m3CreamText ?? '#1B1D13',
                          },
                        ]}
                      >
                        {cameraPosition === 'back' ? 'Rear' : 'Front'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {lutDrawerOpen ? (
                <View style={styles.lutDrawerWrap}>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.lutDrawerList}
                  >
                    {allLuts.map((lut) => {
                      const selected = lut.id === activeLut.id;
                      return (
                        <Pressable
                          key={lut.id}
                          onPress={() => {
                            haptics.lutDialTick(0);
                            soundEngine.playLutTick(0.18);
                            updateSettings({ activeLutId: lut.id });
                            showToast(`${lut.name.toUpperCase()} • ${Math.round(settings.lutIntensity * 100)}%`);
                          }}
                          style={[
                            styles.lutChip,
                            selected && {
                              borderColor: skin.wheelHorizontal,
                              backgroundColor: 'rgba(255, 200, 10, 0.22)',
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.lutChipBadge,
                              { color: selected ? skin.wheelHorizontal : '#A1A1AA' },
                            ]}
                          >
                            {lut.badge}
                          </Text>
                          <Text style={styles.lutChipName} numberOfLines={1}>
                            {lut.name}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>
              ) : null}

              {/* Double Exposure Live Compose Bar */}
              {settings.doubleExposureEnabled && !lutDrawerOpen ? (
                <View style={styles.dblComposeBar}>
                  {firstExposure ? (
                    <ExpoImage
                      source={{ uri: firstExposure.fileUri }}
                      contentFit="cover"
                      style={styles.dblThumb}
                    />
                  ) : null}
                  <Text style={[styles.dblStatusText, { color: skin.wheelHorizontal }]}>
                    {firstExposure ? 'ALIGN 2/2' : 'READY 1/2'}
                  </Text>
                  <Pressable onPress={cycleDoubleBlend} style={styles.dblChip}>
                    <Text style={styles.dblChipText}>
                      {settings.doubleExposure.blendMode === 'analog_film'
                        ? 'ANALOG'
                        : settings.doubleExposure.blendMode === 'additive'
                          ? 'ADD'
                          : settings.doubleExposure.blendMode === 'soft_light'
                            ? 'SOFT'
                            : settings.doubleExposure.blendMode.toUpperCase()}
                    </Text>
                  </Pressable>
                  <Pressable onPress={cycleDoubleBalance} style={styles.dblChip}>
                    <Text style={styles.dblChipText}>
                      {Math.round((settings.doubleExposure.ghostOpacity ?? 0.48) * 100)}%
                    </Text>
                  </Pressable>
                  {firstExposure ? (
                    <Pressable onPress={() => discardFirstExposure(false)} style={styles.dblResetBtn}>
                      <X size={12} color="#FF6B6B" />
                    </Pressable>
                  ) : null}
                </View>
              ) : null}

              {/* Transient HUD Toast (only appears briefly when dialing controls) */}
              {hudToast ? (
                <View style={styles.toastPill} pointerEvents="none">
                  <Text style={styles.toastText}>{hudToast}</Text>
                </View>
              ) : null}

              {/* Pro Manual Mode Controls Bar (Shutter, Aperture, ISO, Focus, EV, WB, LUT%) */}
              {manual.isManual ? (
                <View style={styles.manualDock}>
                  <View style={styles.manualStepperRow}>
                    <Pressable
                      onPress={() => stepActiveWheelParam(-1)}
                      style={styles.stepperBtn}
                    >
                      <Text style={styles.stepperBtnText}>−</Text>
                    </Pressable>
                    <Text style={[styles.stepperActiveLabel, { color: skin.wheelHorizontal }]}>
                      {blueMode === 'shutter' && `SHUTTER  ${formatShutterSpeed(manual.shutterSpeed)}`}
                      {blueMode === 'aperture' && `APERTURE  ${formatAperture(manual.aperture)}`}
                      {blueMode === 'iso' && `ISO  ${manual.iso}`}
                      {blueMode === 'focus' && `FOCUS  ${formatFocusPosition(manual.focusPosition)}`}
                      {blueMode === 'ev' && `EV  ${manual.exposureBias >= 0 ? '+' : ''}${manual.exposureBias.toFixed(1)}`}
                      {blueMode === 'wb' && `TEMP  ${manual.wbTemperature}K`}
                      {blueMode === 'lut' && `LUT  ${Math.round(settings.lutIntensity * 100)}%`}
                      {blueMode === 'bloom' && `MIST  ${Math.round((settings.bloomAmount ?? 0) * 100)}%`}
                      {blueMode === 'grain' && `GRAIN  ${Math.round(settings.filmGrain * 100)}%`}
                    </Text>
                    <Pressable
                      onPress={() => stepActiveWheelParam(1)}
                      style={styles.stepperBtn}
                    >
                      <Text style={styles.stepperBtnText}>+</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        haptics.modeToggle(false);
                        soundEngine.playSwitch();
                        setManual((p) => ({
                          ...p,
                          isManual: false,
                          exposureLocked: false,
                          focusLocked: false,
                          wbLocked: false,
                          exposureBias: 0,
                          shutterSpeed: 1 / 125,
                          aperture: 1.8,
                          iso: 200,
                          wbTemperature: 5500,
                        }));
                        setBlueMode('ev');
                        showToast('ALL RESET TO AUTO');
                      }}
                      style={styles.autoResetBtn}
                    >
                      <Text style={styles.autoResetText}>AUTO</Text>
                    </Pressable>
                  </View>

                  <VernierScaleHud normValue={blueNorm} accentColor={skin.wheelHorizontal} />

                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.manualPillsRow}
                  >
                    {(
                      [
                        {
                          key: 'shutter',
                          label: 'SS',
                          val: formatShutterSpeed(manual.shutterSpeed),
                        },
                        {
                          key: 'aperture',
                          label: 'AP',
                          val: formatAperture(manual.aperture),
                        },
                        {
                          key: 'iso',
                          label: 'ISO',
                          val: `${manual.iso}`,
                        },
                        {
                          key: 'focus',
                          label: 'MF',
                          val: manual.focusLocked ? formatFocusPosition(manual.focusPosition) : 'AF',
                        },
                        {
                          key: 'ev',
                          label: 'EV',
                          val: `${manual.exposureBias >= 0 ? '+' : ''}${manual.exposureBias.toFixed(1)}`,
                        },
                        {
                          key: 'wb',
                          label: 'WB',
                          val: manual.wbLocked ? `${manual.wbTemperature}K` : 'AWB',
                        },
                        {
                          key: 'lut',
                          label: 'LUT',
                          val: `${Math.round(settings.lutIntensity * 100)}%`,
                        },
                        {
                          key: 'bloom',
                          label: 'MIST',
                          val: `${Math.round((settings.bloomAmount ?? 0) * 100)}%`,
                        },
                      ] as const
                    ).map((item) => {
                      const active = blueMode === item.key;
                      return (
                        <Pressable
                          key={item.key}
                          onPress={() => selectManualPill(item.key)}
                          style={[
                            styles.manualPill,
                            active && {
                              borderColor: skin.wheelHorizontal,
                              backgroundColor: 'rgba(255, 200, 10, 0.22)',
                            },
                          ]}
                        >
                          <Text style={styles.manualPillLabel}>{item.label}</Text>
                          <Text
                            style={[
                              styles.manualPillVal,
                              active && { color: skin.wheelHorizontal },
                            ]}
                          >
                            {item.val}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                </View>
              ) : null}
            </View>
          </GestureDetector>
        </View>

        {/* BOTTOM 3D THREE.JS HARDWARE DECK */}
        <View style={styles.bottomDeck}>
          <HardwareErrorBoundary fallbackLabel="Bottom Hardware Deck">
            <ThreeBottomDeck
              key={skin.isMaterial ? 'bot-m3' : 'bot-classic'}
              skin={skin}
              isActive={isCameraActive}
              zoomLabel={zoomStops[currentZoomIndex]?.label ?? '1'}
              zoomIndex={currentZoomIndex}
              zoomCount={zoomStops.length}
              latestThumb={latestThumb}
              isCapturing={isCapturing}
              countdown={countdown}
              blueKey={blueMode}
              blueValue={blueConfig.value}
              blueMin={blueConfig.min}
              blueMax={blueConfig.max}
              blueStep={blueConfig.step}
              onNextZoom={handleNextZoom}
              onPrevZoom={handlePrevZoom}
              onPressGallery={handlePressGallery}
              onLongPressGallery={handleLongPressGallery}
              onPressShutter={handlePressShutter}
              onBlueChange={handleBlueChange}
              onTapBlueMode={handleTapBlueMode}
            />
          </HardwareErrorBoundary>
        </View>

        <DoubleExposureDarkroomModal
          visible={Boolean(firstExposure && secondExposure)}
          skin={skin}
          firstUri={firstExposure?.fileUri ?? null}
          secondUri={secondExposure?.fileUri ?? null}
          config={settings.doubleExposure}
          saving={savingDoubleExposure}
          onChangeConfig={updateDoubleExposureConfig}
          onRetakeFirst={() => {
            if (firstExposure && !settings.doubleExposureSaveOriginals) {
              deleteTempUri(firstExposure.fileUri);
            }
            if (secondExposure && !settings.doubleExposureSaveOriginals) {
              deleteTempUri(secondExposure.fileUri);
            }
            setFirstExposure(null);
            setSecondExposure(null);
            showToast('RETAKE FRAME 1/2');
          }}
          onRetakeSecond={() => {
            if (secondExposure && !settings.doubleExposureSaveOriginals) {
              deleteTempUri(secondExposure.fileUri);
            }
            setSecondExposure(null);
            showToast('RETAKE FRAME 2/2 • ALIGN OVER GHOST');
          }}
          onResetBoth={() => discardFirstExposure(false)}
          onSaveFullRes={handleSaveDarkroomComposite}
        />

        <PolaroidReviewModal
          record={polaroidItem}
          skin={skin}
          onKeep={() => setPolaroidItem(null)}
          onDiscard={async (id) => {
            await deletePhoto(id);
            setPolaroidItem(null);
          }}
        />
      </SafeAreaView>
    </DynamicLightingChassis>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingHorizontal: 8,
    paddingTop: Platform.OS === 'android' ? 6 : 2,
    paddingBottom: 6,
    justifyContent: 'space-between',
    gap: 8,
  },
  permissionWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  permissionCard: {
    width: '100%',
    borderRadius: 24,
    padding: 24,
    alignItems: 'center',
    gap: 14,
  },
  permTitle: {
    fontSize: 22,
    fontWeight: '900',
  },
  permDesc: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    opacity: 0.9,
  },
  topDeck: {
    width: '100%',
  },
  viewfinderPocket: {
    flex: 1,
    marginHorizontal: 6,
    borderRadius: 20,
    padding: 4,
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
  },
  viewfinderInner: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#000000',
  },
  noDevice: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  histCorner: {
    opacity: 0.9,
  },
  topHudOverlay: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  lutBadgePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(10, 12, 16, 0.78)',
    borderRadius: 999,
    paddingRight: 10,
    paddingLeft: 4,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    maxWidth: 165,
    flexShrink: 1,
  },
  lutBadgeTag: {
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  lutBadgeTagText: {
    color: '#0D0E12',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  lutBadgeName: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    flexShrink: 1,
  },
  topRightHud: {
    alignItems: 'flex-end',
    gap: 6,
  },
  hudQuickBtns: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 5,
  },
  dblComposeBar: {
    position: 'absolute',
    top: 48,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(10, 12, 16, 0.84)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: 'rgba(255, 200, 10, 0.45)',
  },
  dblThumb: {
    width: 18,
    height: 18,
    borderRadius: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  dblStatusText: {
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  dblChip: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  dblChipText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
  },
  dblResetBtn: {
    padding: 3,
    borderRadius: 999,
    backgroundColor: 'rgba(255, 80, 80, 0.16)',
  },
  hudActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(10, 12, 16, 0.78)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  hudActionText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.5,
  },
  lensRail: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(10, 12, 16, 0.76)',
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  lensChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  lensChipText: {
    color: '#E4E4E7',
    fontSize: 10,
    fontWeight: '900',
  },
  lutDrawerWrap: {
    position: 'absolute',
    top: 44,
    left: 0,
    right: 0,
    paddingVertical: 4,
  },
  lutDrawerList: {
    paddingHorizontal: 10,
    gap: 6,
  },
  lutChip: {
    backgroundColor: 'rgba(10, 12, 16, 0.86)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
    alignItems: 'center',
    minWidth: 74,
  },
  lutChipBadge: {
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  lutChipName: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    marginTop: 1,
  },
  toastPill: {
    position: 'absolute',
    top: 46,
    alignSelf: 'center',
    backgroundColor: 'rgba(10, 11, 14, 0.82)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 1,
  },
  manualDock: {
    position: 'absolute',
    bottom: 8,
    left: 8,
    right: 8,
    backgroundColor: 'rgba(10, 12, 16, 0.84)',
    borderRadius: 14,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    gap: 6,
  },
  manualStepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  stepperBtn: {
    width: 30,
    height: 26,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.14)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '900',
    lineHeight: 18,
  },
  stepperActiveLabel: {
    flex: 1,
    textAlign: 'center',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  autoResetBtn: {
    paddingHorizontal: 9,
    height: 26,
    borderRadius: 8,
    backgroundColor: 'rgba(201, 42, 55, 0.88)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  autoResetText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  manualPillsRow: {
    gap: 6,
  },
  manualPill: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    minWidth: 50,
  },
  manualPillLabel: {
    color: '#9CA3AF',
    fontSize: 8,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  manualPillVal: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    marginTop: 1,
  },
  bottomDeck: {
    width: '100%',
  },
  hibernateOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(8, 9, 12, 0.94)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    zIndex: 25,
  },
  hibernateTitle: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 1.4,
  },
  hibernateSub: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '600',
  },
});
