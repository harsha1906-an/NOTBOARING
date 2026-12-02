import {
  AlphaType,
  ColorType,
  FilterMode,
  MipmapMode,
  Skia,
  type SkImage,
  type SkRuntimeEffect,
  TileMode,
} from '@shopify/react-native-skia';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import { Camera as CameraIcon, SlidersHorizontal } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  AppState,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  type Constraint,
  type FlashMode,
  type Frame,
  useCameraDevice,
  useCameraPermission,
  usePhotoOutput,
} from 'react-native-vision-camera';
import { SkiaCamera, type SkiaCameraRef } from 'react-native-vision-camera-skia';
import { createSynchronizable, scheduleOnRN } from 'react-native-worklets';
import { DynamicLightingChassis } from '@/components/DynamicLightingChassis';
import {
  BluePlusShutter,
  HardwareCircleButton,
  HorizontalKnurledWheel,
  RedDrumCounter,
  VerticalKnurledWheel,
  VerticalSlideSwitch,
} from '@/components/HardwareControls';
import { PolaroidReviewModal } from '@/components/PolaroidReviewModal';
import { TactileButton } from '@/components/TactileButton';
import {
  CompositionGrid,
  FocusReticle,
  LiveHistogram,
} from '@/components/ViewfinderOverlays';
import { useCameraStore } from '@/context/CameraStoreContext';
import { haptics } from '@/services/haptics';
import { captureAndProcessPhoto } from '@/services/photoPipeline';
import { soundEngine } from '@/services/soundEngine';
import type {
  CapturedPhotoRecord,
  ManualControlsState,
} from '@/types/camera';
import { lutPresetToRgbaArray, MASTER_CAMERA_SKSL } from '@/utils/shaders';

type BlueWheelMode = 'ev' | 'lut' | 'focus' | 'grain';

interface WorkletRenderParams {
  lutVersion: number;
  lutSize: number;
  lutRgba: number[];
  lutIntensity: number;
  warmth: number;
  contrast: number;
  grain: number;
  showPeaking: number;
  showZebras: number;
  showHist: number;
}

const INITIAL_HISTOGRAM = new Array(24).fill(0.15);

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

  useFocusEffect(
    useCallback(() => {
      setIsScreenFocused(true);
      return () => setIsScreenFocused(false);
    }, []),
  );

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setIsAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  const device = useCameraDevice(cameraPosition);
  const skiaCameraRef = useRef<SkiaCameraRef>(null);

  const [flashMode] = useState<FlashMode>('off');
  const [zoom, setZoom] = useState(1);
  const [isCapturing, setIsCapturing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [histogramBins, setHistogramBins] = useState<number[]>(INITIAL_HISTOGRAM);
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [polaroidItem, setPolaroidItem] = useState<CapturedPhotoRecord | null>(null);
  const [rawSessionDisabled, setRawSessionDisabled] = useState(false);
  const [blueMode, setBlueMode] = useState<BlueWheelMode>('ev');
  const [hudToast, setHudToast] = useState<string | null>(null);

  const [manual, setManual] = useState<ManualControlsState>({
    isManual: false,
    exposureBias: 0,
    iso: 200,
    shutterSpeed: 1 / 125,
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

  // Configure VisionCamera v5 Photo Outputs
  const jpegOutput = usePhotoOutput({
    containerFormat: 'jpeg',
    quality: 0.96,
    qualityPrioritization: 'quality',
  });

  const dngOutput = usePhotoOutput({
    containerFormat: 'dng',
    qualityPrioritization: 'quality',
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
    if (supportsRaw && settings.captureFormat !== 'graded_jpeg') {
      return [jpegOutput, dngOutput];
    }
    return [jpegOutput];
  }, [dngOutput, jpegOutput, settings.captureFormat, supportsRaw]);

  const constraints = useMemo<Constraint[]>(() => {
    const list: Constraint[] = [];
    if (device?.supportsPhotoHDR && settings.hdrLevel !== 'off') {
      list.push({ photoHDR: true });
    }
    return list;
  }, [device?.supportsPhotoHDR, settings.hdrLevel]);

  // Cross-runtime Synchronizable for VisionCamera Worklet (avoids Reanimated SharedValue SkImage issues)
  const lutRgbaCache = useMemo(
    () => lutPresetToRgbaArray(activeLut),
    [activeLut],
  );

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
        grain: settings.filmGrain,
        showPeaking: settings.focusPeaking ? 1 : 0,
        showZebras: settings.zebraStripes ? 1 : 0,
        showHist: settings.showHistogram ? 1 : 0,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Sync LUT rgba bytes ONLY when activeLut changes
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
      warmth: manual.warmthAdjust,
      contrast: manual.contrastAdjust,
      grain: settings.filmGrain,
      showPeaking: settings.focusPeaking ? 1 : 0,
      showZebras: settings.zebraStripes ? 1 : 0,
      showHist: settings.showHistogram ? 1 : 0,
    });
  }, [
    activeLut.id,
    activeLut.size,
    lutRgbaCache,
    manual.contrastAdjust,
    manual.warmthAdjust,
    renderParamsSync,
    settings.filmGrain,
    settings.focusPeaking,
    settings.lutIntensity,
    settings.showHistogram,
    settings.zebraStripes,
  ]);

  // Apply manual focus lock when user adjusts focus via blue wheel
  useEffect(() => {
    const ctrl = skiaCameraRef.current?.controller;
    if (!ctrl) return;
    if (!manual.isManual) {
      ctrl.resetFocus().catch(() => {});
      return;
    }
    if (manual.focusLocked && ctrl.device.supportsFocusLocking) {
      ctrl.setFocusLocked(manual.focusPosition).catch(() => {});
    }
  }, [manual.focusLocked, manual.focusPosition, manual.isManual]);

  const onFrame = useCallback(
    (
      frame: Frame,
      render: (onDraw: (state: { canvas: any; frameTexture: SkImage }) => void) => void,
    ) => {
      'worklet';
      const g = globalThis as {
        __nbFrameIdx?: number;
        __nbCamEffect?: SkRuntimeEffect | null;
        __nbCamLutVersion?: number;
        __nbCamLutImg?: SkImage | null;
      };

      const idx = (g.__nbFrameIdx ?? 0) + 1;
      g.__nbFrameIdx = idx;

      const params = renderParamsSync.getDirty();

      // Compile SkSL shader directly inside VisionCamera worklet runtime once
      if (g.__nbCamEffect === undefined) {
        g.__nbCamEffect = Skia.RuntimeEffect.Make(MASTER_CAMERA_SKSL);
      }

      // Build/update 3D LUT strip SkImage inside VisionCamera worklet runtime whenever LUT switches
      if (g.__nbCamLutVersion !== params.lutVersion && params.lutRgba.length > 0) {
        const bytes = new Uint8Array(params.lutRgba);
        const skData = Skia.Data.fromBytes(bytes);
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
        if (g.__nbCamLutImg) {
          g.__nbCamLutImg.dispose();
        }
        g.__nbCamLutImg = img;
        g.__nbCamLutVersion = params.lutVersion;
      }

      // Sample luminance histogram every 8th frame
      if (params.showHist > 0.5 && idx % 8 === 0 && frame.hasPixelBuffer) {
        try {
          let bytes: Uint8Array | null = null;
          let stride = 1;
          if (frame.isPlanar) {
            const planes = frame.getPlanes();
            if (planes.length > 0) {
              bytes = new Uint8Array(planes[0].getPixelBuffer());
              stride = 1;
            }
          } else {
            bytes = new Uint8Array(frame.getPixelBuffer());
            stride = 4;
          }
          if (bytes && bytes.length > 256) {
            const bins = new Array(24).fill(0);
            const totalSamples = 180;
            const step = Math.max(stride, Math.floor(bytes.length / totalSamples));
            let maxBin = 1;
            for (let p = 0; p < bytes.length; p += step) {
              const lumaByte =
                stride === 4
                  ? Math.round(0.21 * bytes[p] + 0.72 * bytes[p + 1] + 0.07 * bytes[p + 2])
                  : bytes[p];
              const b = Math.min(23, Math.floor((lumaByte / 256) * 24));
              bins[b] += 1;
              if (bins[b] > maxBin) maxBin = bins[b];
            }
            const normalized = bins.map((v) => v / maxBin);
            scheduleOnRN(setHistogramBins, normalized);
          }
        } catch {
          // ignore non-CPU frames
        }
      }

      const effect = g.__nbCamEffect;
      const lutTex = g.__nbCamLutImg;
      const phase = (idx * 1.4) % 14.0;
      const seed = (idx % 97) / 97.0;

      render(({ canvas, frameTexture }) => {
        if (!effect || !lutTex) {
          canvas.drawImage(frameTexture, 0, 0);
          return;
        }
        const imageShader = frameTexture.makeShaderOptions(
          TileMode.Clamp,
          TileMode.Clamp,
          FilterMode.Linear,
          MipmapMode.None,
        );
        const lutShader = lutTex.makeShaderOptions(
          TileMode.Clamp,
          TileMode.Clamp,
          FilterMode.Linear,
          MipmapMode.None,
        );
        const shader = effect.makeShaderWithChildren(
          [
            params.lutSize,
            params.lutIntensity,
            params.warmth,
            params.contrast,
            params.grain,
            seed,
            params.showPeaking,
            params.showZebras,
            phase,
          ],
          [imageShader, lutShader],
        );
        const paint = Skia.Paint();
        paint.setShader(shader);
        canvas.drawImage(frameTexture, 0, 0, paint);
      });

      frame.dispose();
    },
    [renderParamsSync],
  );

  // Zoom options tailored to current hardware minZoom/maxZoom
  const zoomStops = useMemo(() => {
    const minZ = device?.minZoom ?? 1;
    const maxZ = device?.maxZoom ?? 8;
    const candidates = [
      { label: '.5', value: minZ < 0.9 ? minZ : 0.5 },
      { label: '1', value: 1 },
      { label: '2', value: 2 },
      { label: maxZ >= 8 ? '8' : '5', value: maxZ >= 8 ? 8 : Math.min(5, maxZ) },
    ];
    const filtered = candidates.filter((c) => c.value >= minZ - 0.05 && c.value <= maxZ + 0.05);
    return filtered.length > 0 ? filtered : [{ label: '1', value: 1 }];
  }, [device?.maxZoom, device?.minZoom]);

  const currentZoomIndex = useMemo(() => {
    let best = 0;
    let bestDiff = Infinity;
    zoomStops.forEach((s, i) => {
      const diff = Math.abs(s.value - zoom);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    });
    return best;
  }, [zoom, zoomStops]);

  const pinchStartZoom = useSharedValue(1);
  const applyPinchZoom = useCallback(
    (scale: number) => {
      const minZ = device?.minZoom ?? 1;
      const maxZ = Math.min(12, device?.maxZoom ?? 8);
      const next = Math.max(minZ, Math.min(maxZ, pinchStartZoom.get() * scale));
      setZoom(Number(next.toFixed(2)));
    },
    [device?.maxZoom, device?.minZoom, pinchStartZoom],
  );

  const handleTapFocus = useCallback(
    (x: number, y: number) => {
      setFocusPoint({ x, y, key: Date.now() });
      haptics.buttonDown();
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
      .catch(() => {});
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
    try {
      const record = await captureAndProcessPhoto({
        photoOutput: jpegOutput,
        rawPhotoOutput: supportsRaw ? dngOutput : null,
        takeViewfinderSnapshot: () => skiaCameraRef.current?.takeSnapshot(),
        settings,
        lut: activeLut,
        lutStripImage: activeLutStrip,
        manual,
        flashMode,
        lensLabel: `${zoom.toFixed(1).replace(/\.0$/, '')}×`,
        cameraPosition,
        supportsRaw,
      });
      await addCapturedPhoto(record);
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
    cameraPosition,
    dngOutput,
    flashMode,
    isCapturing,
    jpegOutput,
    manual,
    settings,
    showToast,
    supportsRaw,
    zoom,
  ]);

  const handleShutterPress = useCallback(() => {
    if (isCapturing || countdown != null) return;
    if (settings.timerSeconds === 0) {
      executeCapture();
      return;
    }
    let remaining: number = settings.timerSeconds;
    setCountdown(remaining);
    const timer = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        clearInterval(timer);
        setCountdown(null);
        soundEngine.playShutter();
        executeCapture();
      } else {
        haptics.tick();
        soundEngine.playDialTick();
        setCountdown(remaining);
      }
    }, 1000);
  }, [countdown, executeCapture, isCapturing, settings.timerSeconds]);

  const activeLutIndex = Math.max(
    0,
    allLuts.findIndex((l) => l.id === activeLut.id),
  );

  // Blue vertical wheel mapping
  const blueConfig = useMemo(() => {
    if (blueMode === 'ev') {
      return {
        value: manual.exposureBias,
        min: device?.minExposureBias ?? -2,
        max: device?.maxExposureBias ?? 2,
        step: 0.1,
        onChange: (v: number) => {
          setManual((p) => ({ ...p, exposureBias: v }));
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
        step: 0.02,
        onChange: (v: number) => {
          setManual((p) => ({ ...p, isManual: true, focusLocked: true, focusPosition: v }));
          showToast(`FOCUS ${v.toFixed(2)}`);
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
    manual.exposureBias,
    manual.focusPosition,
    settings.filmGrain,
    settings.lutIntensity,
    showToast,
    updateSettings,
  ]);

  const cycleBlueWheelMode = useCallback(() => {
    const order: BlueWheelMode[] = ['ev', 'lut', 'focus', 'grain'];
    const labels: Record<BlueWheelMode, string> = {
      ev: 'WHEEL: EXPOSURE (EV)',
      lut: 'WHEEL: LUT INTENSITY',
      focus: 'WHEEL: MANUAL FOCUS',
      grain: 'WHEEL: FILM GRAIN',
    };
    const next = order[(order.indexOf(blueMode) + 1) % order.length];
    haptics.buttonDown();
    soundEngine.playSwitch();
    setBlueMode(next);
    showToast(labels[next]);
  }, [blueMode, showToast]);

  const isRawSlideTop = settings.captureFormat !== 'graded_jpeg';
  const latestThumb = gallery[0]?.gradedUri;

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
    <DynamicLightingChassis skin={skin}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
        {/* TOP SCULPTED HARDWARE DECK (Matches reference screenshot 1:1) */}
        <View style={styles.topDeck}>
          {/* Top-Left: Sliders + A/M stacked circular buttons */}
          <View style={styles.leftStack}>
            <HardwareCircleButton
              skin={skin}
              size={52}
              onPress={() => router.push('/settings')}
            >
              <SlidersHorizontal size={22} color="#FFFFFF" strokeWidth={2.6} />
            </HardwareCircleButton>

            <HardwareCircleButton
              skin={skin}
              size={52}
              active={manual.isManual}
              onPress={() => {
                const next = !manual.isManual;
                setManual((p) => ({
                  ...p,
                  isManual: next,
                  focusLocked: false,
                }));
                showToast(next ? 'MANUAL MODE' : 'AUTO MODE');
              }}
            >
              <Text style={styles.circleLetter}>{manual.isManual ? 'M' : 'A'}</Text>
            </HardwareCircleButton>
          </View>

          {/* Top-Center: Chunky Yellow Horizontal Knurled LUT Wheel */}
          <View style={styles.centerWheelSlot}>
            <HorizontalKnurledWheel
              skin={skin}
              width={142}
              height={94}
              index={activeLutIndex}
              count={allLuts.length}
              onIndexChange={(nextIdx) => {
                const picked = allLuts[nextIdx];
                if (picked) {
                  updateSettings({ activeLutId: picked.id });
                  showToast(`${picked.name.toUpperCase()} • ${Math.round(settings.lutIntensity * 100)}%`);
                }
              }}
            />
          </View>

          {/* Top-Right: Vertical Pill Slide Switch (SuperRaw+DNG vs Graded JPG) */}
          <View style={styles.rightSlideSlot}>
            <VerticalSlideSwitch
              skin={skin}
              width={56}
              height={120}
              isTop={isRawSlideTop}
              onToggle={(nextTop) => {
                updateSettings({
                  captureFormat: nextTop ? 'raw_plus_graded' : 'graded_jpeg',
                });
                showToast(nextTop ? 'SUPERRAW .DNG + LUT' : 'GRADED .JPG');
              }}
            />
          </View>
        </View>

        {/* CARVED RECESSED VIEWFINDER */}
        <View
          style={[
            styles.viewfinderPocket,
            {
              backgroundColor: skin.pocketDark,
              borderTopColor: skin.bodyBevelDark,
              borderBottomColor: skin.pocketHighlight,
            },
          ]}
        >
          <GestureDetector gesture={viewfinderGesture}>
            <View style={styles.viewfinderInner}>
              {device ? (
                <SkiaCamera
                  ref={skiaCameraRef}
                  style={StyleSheet.absoluteFill}
                  device={device}
                  isActive={isScreenFocused && isAppActive}
                  outputs={activeOutputs}
                  constraints={constraints}
                  zoom={zoom}
                  exposure={manual.exposureBias}
                  torchMode="off"
                  onFrame={onFrame}
                  warnIfRenderSkipped={false}
                  onError={(err) => {
                    console.warn('Camera session error:', err);
                    if (!rawSessionDisabled) setRawSessionDisabled(true);
                  }}
                />
              ) : (
                <View style={styles.noDevice}>
                  <Text style={{ color: '#888' }}>Sensor Standby</Text>
                </View>
              )}

              <CompositionGrid mode={settings.gridMode} />
              <FocusReticle point={focusPoint} accentColor={skin.wheelHorizontal} />

              {/* Optional minimal histogram (only visible when enabled in Studio) */}
              {settings.showHistogram ? (
                <View style={styles.histCorner} pointerEvents="none">
                  <LiveHistogram bins={histogramBins} accentColor={skin.wheelHorizontal} />
                </View>
              ) : null}

              {/* Transient HUD Toast (only appears briefly when dialing controls) */}
              {hudToast ? (
                <View style={styles.toastPill} pointerEvents="none">
                  <Text style={styles.toastText}>{hudToast}</Text>
                </View>
              ) : null}
            </View>
          </GestureDetector>
        </View>

        {/* BOTTOM SCULPTED HARDWARE DECK (Matches reference screenshot 1:1) */}
        <View style={styles.bottomDeck}>
          {/* Bottom-Left: Red Drum Zoom Counter + Circular Recessed Film Roll Thumb */}
          <View style={styles.leftStack}>
            <RedDrumCounter
              skin={skin}
              width={56}
              height={50}
              label={zoomStops[currentZoomIndex]?.label ?? '1'}
              onNext={() => {
                const next = zoomStops[(currentZoomIndex + 1) % zoomStops.length];
                if (next) {
                  setZoom(next.value);
                  showToast(`LENS ${next.value}×`);
                }
              }}
              onPrev={() => {
                const prev =
                  zoomStops[(currentZoomIndex - 1 + zoomStops.length) % zoomStops.length];
                if (prev) {
                  setZoom(prev.value);
                  showToast(`LENS ${prev.value}×`);
                }
              }}
            />

            {/* Circular Recessed Gallery Pocket (Long-press flips Front/Back camera!) */}
            <Pressable
              onPress={() => {
                haptics.buttonDown();
                router.push('/gallery');
              }}
              onLongPress={() => {
                haptics.switchSnap();
                soundEngine.playSwitch();
                setRawSessionDisabled(false);
                setZoom(1);
                setCameraPosition((p) => (p === 'back' ? 'front' : 'back'));
                showToast(cameraPosition === 'back' ? 'FRONT SENSOR' : 'BACK SENSOR');
              }}
              style={[
                styles.galleryPocket,
                {
                  backgroundColor: skin.pocketDark,
                  borderTopColor: skin.bodyBevelDark,
                  borderBottomColor: skin.pocketHighlight,
                },
              ]}
            >
              <View style={styles.galleryWell}>
                {latestThumb ? (
                  <Image
                    source={{ uri: latestThumb }}
                    style={styles.galleryImg}
                    contentFit="cover"
                  />
                ) : null}
              </View>
            </Pressable>
          </View>

          {/* Bottom-Center: Large Cobalt Blue + Shutter Button */}
          <View style={styles.centerShutterSlot}>
            <BluePlusShutter
              skin={skin}
              size={104}
              isCapturing={isCapturing}
              countdown={countdown}
              onPress={handleShutterPress}
            />
          </View>

          {/* Bottom-Right: Tall Blue Vertical Knurled Wheel */}
          <View style={styles.rightWheelSlot}>
            <VerticalKnurledWheel
              skin={skin}
              width={60}
              height={112}
              value={blueConfig.value}
              min={blueConfig.min}
              max={blueConfig.max}
              step={blueConfig.step}
              onChange={blueConfig.onChange}
              onTapMode={cycleBlueWheelMode}
            />
          </View>
        </View>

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
    paddingHorizontal: 14,
    paddingTop: Platform.OS === 'android' ? 8 : 4,
    paddingBottom: 10,
    justifyContent: 'space-between',
    gap: 10,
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
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  leftStack: {
    gap: 8,
    alignItems: 'center',
  },
  circleLetter: {
    color: '#FFFFFF',
    fontSize: 22,
    fontWeight: '900',
  },
  centerWheelSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rightSlideSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewfinderPocket: {
    flex: 1,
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
    position: 'absolute',
    top: 10,
    right: 10,
    opacity: 0.88,
  },
  toastPill: {
    position: 'absolute',
    bottom: 14,
    alignSelf: 'center',
    backgroundColor: 'rgba(10, 11, 14, 0.78)',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '900',
    letterSpacing: 1,
  },
  bottomDeck: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  galleryPocket: {
    width: 64,
    height: 64,
    borderRadius: 32,
    padding: 6,
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  galleryWell: {
    width: '100%',
    height: '100%',
    borderRadius: 26,
    backgroundColor: '#040406',
    overflow: 'hidden',
  },
  galleryImg: {
    width: '100%',
    height: '100%',
  },
  centerShutterSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rightWheelSlot: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
