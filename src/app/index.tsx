import {
  FilterMode,
  MipmapMode,
  Skia,
  type SkImage,
  TileMode,
} from '@shopify/react-native-skia';
import * as DocumentPicker from 'expo-document-picker';
import { Image } from 'expo-image';
import { router, useFocusEffect } from 'expo-router';
import {
  Aperture,
  Camera as CameraIcon,
  Eye,
  FlipHorizontal2,
  Grid3x3,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sun,
  Timer,
  Zap,
  ZapOff,
} from 'lucide-react-native';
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
  type Constraint,
  type FlashMode,
  type Frame,
  useCameraDevice,
  useCameraPermission,
  usePhotoOutput,
} from 'react-native-vision-camera';
import { SkiaCamera, type SkiaCameraRef } from 'react-native-vision-camera-skia';
import { scheduleOnRN } from 'react-native-worklets';
import { DynamicLightingChassis } from '@/components/DynamicLightingChassis';
import { PolaroidReviewModal } from '@/components/PolaroidReviewModal';
import { ShutterButton } from '@/components/ShutterButton';
import { TactileButton } from '@/components/TactileButton';
import { TactileDial } from '@/components/TactileDial';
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
  CaptureFormat,
  CapturedPhotoRecord,
  ControlTab,
  GridMode,
  HdrLevel,
  ManualControlsState,
  TimerSeconds,
} from '@/types/camera';
import { getMasterCameraEffect } from '@/utils/shaders';

const INITIAL_HISTOGRAM = new Array(24).fill(0.15);

const SHUTTER_PRESETS = [
  1 / 4000,
  1 / 2000,
  1 / 1000,
  1 / 500,
  1 / 250,
  1 / 125,
  1 / 60,
  1 / 30,
  1 / 15,
  1 / 8,
  1 / 4,
  0.5,
  1,
];

function formatShutter(sec: number): string {
  if (sec >= 1) return `${sec.toFixed(1)}s`;
  return `1/${Math.round(1 / sec)}`;
}

export default function CameraScreen() {
  const {
    settings,
    updateSettings,
    skin,
    allLuts,
    activeLut,
    activeLutStrip,
    gallery,
    importCubeLut,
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

  const [activeTab, setActiveTab] = useState<ControlTab>('style');
  const [flashMode, setFlashMode] = useState<FlashMode>('off');
  const [torchOn, setTorchOn] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [isCapturing, setIsCapturing] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [histogramBins, setHistogramBins] = useState<number[]>(INITIAL_HISTOGRAM);
  const [focusPoint, setFocusPoint] = useState<{ x: number; y: number; key: number } | null>(null);
  const [polaroidItem, setPolaroidItem] = useState<CapturedPhotoRecord | null>(null);
  const [rawSessionDisabled, setRawSessionDisabled] = useState(false);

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

  // Camera switch resets happen directly in flip handler to avoid cascading effect renders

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

  // Shared values synced to the Skia worklet thread for zero-lag 60fps shader uniforms
  const lutStripSV = useSharedValue<SkImage | null>(null);
  const lutSizeSV = useSharedValue(activeLut.size);
  const lutIntensitySV = useSharedValue(settings.lutIntensity);
  const warmthSV = useSharedValue(manual.warmthAdjust);
  const contrastSV = useSharedValue(manual.contrastAdjust);
  const grainSV = useSharedValue(settings.filmGrain);
  const peakingSV = useSharedValue(settings.focusPeaking ? 1 : 0);
  const zebrasSV = useSharedValue(settings.zebraStripes ? 1 : 0);
  const showHistSV = useSharedValue(settings.showHistogram ? 1 : 0);
  const frameCounterSV = useSharedValue(0);

  useEffect(() => {
    lutStripSV.value = activeLutStrip;
    lutSizeSV.value = activeLut.size;
  }, [activeLut.size, activeLutStrip, lutSizeSV, lutStripSV]);

  useEffect(() => {
    lutIntensitySV.value = settings.lutIntensity;
    grainSV.value = settings.filmGrain;
    peakingSV.value = settings.focusPeaking ? 1 : 0;
    zebrasSV.value = settings.zebraStripes ? 1 : 0;
    showHistSV.value = settings.showHistogram ? 1 : 0;
  }, [
    grainSV,
    lutIntensitySV,
    peakingSV,
    settings.filmGrain,
    settings.focusPeaking,
    settings.lutIntensity,
    settings.showHistogram,
    settings.zebraStripes,
    showHistSV,
    zebrasSV,
  ]);

  useEffect(() => {
    warmthSV.value = manual.warmthAdjust;
    contrastSV.value = manual.contrastAdjust;
  }, [contrastSV, manual.contrastAdjust, manual.warmthAdjust, warmthSV]);

  // Compile SkSL RuntimeEffect once
  const masterEffect = useMemo(() => getMasterCameraEffect(), []);

  // Apply hardware manual controls when supported by the current CameraController
  useEffect(() => {
    const ctrl = skiaCameraRef.current?.controller;
    if (!ctrl) return;

    if (!manual.isManual) {
      ctrl.resetFocus().catch(() => {});
      return;
    }

    if (ctrl.device.supportsExposureLocking && manual.exposureLocked) {
      const clampedDuration = Math.max(
        ctrl.minExposureDuration,
        Math.min(ctrl.maxExposureDuration, manual.shutterSpeed),
      );
      const clampedIso = Math.max(ctrl.minISO, Math.min(ctrl.maxISO, manual.iso));
      ctrl.setExposureLocked(clampedDuration, clampedIso).catch(() => {});
    }
  }, [manual.exposureLocked, manual.isManual, manual.iso, manual.shutterSpeed]);

  useEffect(() => {
    const ctrl = skiaCameraRef.current?.controller;
    if (!ctrl || !manual.isManual || !manual.focusLocked) return;
    if (ctrl.device.supportsFocusLocking) {
      ctrl.setFocusLocked(manual.focusPosition).catch(() => {});
    }
  }, [manual.focusLocked, manual.focusPosition, manual.isManual]);

  useEffect(() => {
    const ctrl = skiaCameraRef.current?.controller;
    if (!ctrl || !manual.isManual || !manual.wbLocked) return;
    if (ctrl.device.supportsWhiteBalanceLocking && Platform.OS === 'ios') {
      try {
        const gains = ctrl.convertWhiteBalanceTemperatureAndTintValues({
          temperature: manual.wbTemperature,
          tint: manual.wbTint,
        });
        ctrl.setWhiteBalanceLocked(gains).catch(() => {});
      } catch {
        // ignore unsupported gains
      }
    }
  }, [manual.isManual, manual.wbLocked, manual.wbTemperature, manual.wbTint]);

  const onFrame = useCallback(
    (frame: Frame, render: (onDraw: (state: { canvas: any; frameTexture: SkImage }) => void) => void) => {
      'worklet';
      const idx = frameCounterSV.get() + 1;
      frameCounterSV.set(idx);

      // Sample luminance histogram every 8th frame from planar Y or RGB buffer
      if (showHistSV.value > 0.5 && idx % 8 === 0 && frame.hasPixelBuffer) {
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
          // ignore non-CPU pixel buffers
        }
      }

      const lutTex = lutStripSV.value;
      const lSize = lutSizeSV.value;
      const lInt = lutIntensitySV.value;
      const warm = warmthSV.value;
      const cont = contrastSV.value;
      const grain = grainSV.value;
      const peak = peakingSV.value;
      const zebra = zebrasSV.value;
      const phase = (idx * 1.4) % 14.0;
      const seed = (idx % 97) / 97.0;

      render(({ canvas, frameTexture }) => {
        if (lutTex == null) {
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
        const shader = masterEffect.makeShaderWithChildren(
          [lSize, lInt, warm, cont, grain, seed, peak, zebra, phase],
          [imageShader, lutShader],
        );
        const paint = Skia.Paint();
        paint.setShader(shader);
        canvas.drawImage(frameTexture, 0, 0, paint);
      });

      frame.dispose();
    },
    [
      contrastSV,
      frameCounterSV,
      grainSV,
      lutIntensitySV,
      lutSizeSV,
      lutStripSV,
      masterEffect,
      peakingSV,
      showHistSV,
      warmthSV,
      zebrasSV,
    ],
  );

  // Zoom options tailored to current hardware minZoom/maxZoom
  const zoomStops = useMemo(() => {
    const minZ = device?.minZoom ?? 1;
    const maxZ = device?.maxZoom ?? 8;
    const candidates = [
      { label: '0.5×', value: minZ < 0.9 ? minZ : 0.5 },
      { label: '1×', value: 1 },
      { label: '2×', value: 2 },
      { label: maxZ >= 8 ? '8×' : '5×', value: maxZ >= 8 ? 8 : Math.min(5, maxZ) },
    ];
    return candidates.filter((c) => c.value >= minZ - 0.05 && c.value <= maxZ + 0.05);
  }, [device?.maxZoom, device?.minZoom]);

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

  const handleTapFocus = useCallback((x: number, y: number) => {
    setFocusPoint({ x, y, key: Date.now() });
    haptics.lightImpact();
    soundEngine.playFocusLock();
  }, []);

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
      haptics.focusLock();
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

  const handleQuickImportCube = useCallback(async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      if (!asset.name.toLowerCase().endsWith('.cube')) {
        Alert.alert('Unsupported File', 'Please pick a valid 3D .cube LUT file.');
        return;
      }
      const preset = await importCubeLut(asset.uri, asset.name);
      haptics.focusLock();
      Alert.alert('LUT Imported', `"${preset.name}" (${preset.size}³) is now active.`);
    } catch (err) {
      Alert.alert('Import Failed', err instanceof Error ? err.message : 'Could not parse .cube LUT.');
    }
  }, [importCubeLut]);

  const cycleFormat = () => {
    const order: CaptureFormat[] = ['raw_plus_graded', 'superraw_dng', 'graded_jpeg'];
    const next = order[(order.indexOf(settings.captureFormat) + 1) % order.length];
    updateSettings({ captureFormat: next });
  };

  const cycleGrid = () => {
    const order: GridMode[] = ['thirds', 'crosshair', 'square', 'off'];
    const next = order[(order.indexOf(settings.gridMode) + 1) % order.length];
    updateSettings({ gridMode: next });
  };

  const cycleFlash = () => {
    const order: FlashMode[] = ['off', 'auto', 'on'];
    setFlashMode((prev) => order[(order.indexOf(prev) + 1) % order.length]);
  };

  const cycleTimer = () => {
    const order: TimerSeconds[] = [0, 3, 10];
    const next = order[(order.indexOf(settings.timerSeconds) + 1) % order.length];
    updateSettings({ timerSeconds: next });
  };

  const formatLabel =
    settings.captureFormat === 'raw_plus_graded'
      ? supportsRaw
        ? 'RAW+LUT'
        : 'LUT .JPG'
      : settings.captureFormat === 'superraw_dng'
        ? supportsRaw
          ? 'SUPERRAW'
          : 'NATURAL'
        : 'LUT .JPG';

  const latestThumb = gallery[0]?.gradedUri;

  if (!hasPermission) {
    return (
      <DynamicLightingChassis skin={skin}>
        <SafeAreaView style={styles.permissionWrap}>
          <View style={[styles.permissionCard, { backgroundColor: skin.bodySurface }]}>
            <CameraIcon size={42} color={skin.accent} />
            <Text style={[styles.permTitle, { color: skin.textPrimary }]}>!Camera Unbound</Text>
            <Text style={[styles.permDesc, { color: skin.textMuted }]}>
              All SuperRaw DNG, 3D LUTs, manual dials, and tactile skins unlocked with zero paywall.
              Grant camera access to power up the viewfinder.
            </Text>
            <TactileButton
              label="Power On Camera"
              active
              skin={skin}
              onPress={() => {
                requestPermission();
              }}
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
        {/* TOP HARDWARE TELEMETRY STRIP */}
        <View style={styles.topBar}>
          <View style={styles.topLeft}>
            <View style={[styles.ledDot, { backgroundColor: skin.ledColor }]} />
            <TactileButton
              label={formatLabel}
              compact
              active={settings.captureFormat !== 'graded_jpeg'}
              skin={skin}
              onPress={cycleFormat}
            />
          </View>

          {settings.showHistogram ? (
            <LiveHistogram bins={histogramBins} accentColor={skin.accent} />
          ) : (
            <Text style={[styles.brandMark, { color: skin.textMuted }]}>!CAMERA</Text>
          )}

          <View style={styles.topRight}>
            <TactileButton
              compact
              active={flashMode !== 'off'}
              skin={skin}
              onPress={cycleFlash}
              icon={
                flashMode === 'off' ? (
                  <ZapOff size={14} color={skin.textPrimary} />
                ) : (
                  <Zap size={14} color="#FFF" />
                )
              }
              label={flashMode === 'auto' ? 'A' : undefined}
            />
            <TactileButton
              compact
              active={settings.timerSeconds > 0}
              skin={skin}
              onPress={cycleTimer}
              icon={<Timer size={14} color={settings.timerSeconds > 0 ? '#FFF' : skin.textPrimary} />}
              label={settings.timerSeconds > 0 ? `${settings.timerSeconds}s` : undefined}
            />
            <TactileButton
              compact
              active={settings.gridMode !== 'off'}
              skin={skin}
              onPress={cycleGrid}
              icon={<Grid3x3 size={14} color={settings.gridMode !== 'off' ? '#FFF' : skin.textPrimary} />}
            />
          </View>
        </View>

        {/* MACHINED 3D VIEWFINDER */}
        <View
          style={[
            styles.viewfinderBezel,
            {
              borderTopColor: skin.bodyBevelDark,
              borderBottomColor: skin.bodyBevelLight,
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
                  torchMode={torchOn && device.hasTorch ? 'on' : 'off'}
                  onFrame={onFrame}
                  warnIfRenderSkipped={false}
                  onError={(err) => {
                    console.warn('Camera session error:', err);
                    if (!rawSessionDisabled) {
                      setRawSessionDisabled(true);
                    }
                  }}
                />
              ) : (
                <View style={styles.noDevice}>
                  <Text style={{ color: '#999' }}>Initializing Sensor...</Text>
                </View>
              )}

              <CompositionGrid mode={settings.gridMode} />
              <FocusReticle point={focusPoint} accentColor={skin.accent} />

              {/* Viewfinder Quick HUD Pills */}
              <View style={styles.vfTopOverlay} pointerEvents="box-none">
                <View style={styles.hudChip}>
                  <Text style={styles.hudText}>
                    {activeLut.name.toUpperCase()} • {Math.round(settings.lutIntensity * 100)}%
                  </Text>
                </View>
                <View style={styles.hudChipsRight}>
                  <Pressable
                    onPress={() => {
                      haptics.tick();
                      updateSettings({ focusPeaking: !settings.focusPeaking });
                    }}
                    style={[
                      styles.miniToggle,
                      settings.focusPeaking && { backgroundColor: skin.accent },
                    ]}
                  >
                    <Text style={styles.miniToggleText}>PEAK</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      haptics.tick();
                      updateSettings({ zebraStripes: !settings.zebraStripes });
                    }}
                    style={[
                      styles.miniToggle,
                      settings.zebraStripes && { backgroundColor: skin.accent },
                    ]}
                  >
                    <Text style={styles.miniToggleText}>ZEBRA</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      haptics.tick();
                      updateSettings({ polaroidReview: !settings.polaroidReview });
                    }}
                    style={[
                      styles.miniToggle,
                      settings.polaroidReview && { backgroundColor: skin.accent },
                    ]}
                  >
                    <Text style={styles.miniToggleText}>PRINT</Text>
                  </Pressable>
                </View>
              </View>

              {/* Zoom & Lens Bar inside bottom of viewfinder */}
              <View style={styles.vfBottomOverlay} pointerEvents="box-none">
                <View style={styles.zoomRow}>
                  {zoomStops.map((stop) => {
                    const isSelected = Math.abs(zoom - stop.value) < 0.25;
                    return (
                      <Pressable
                        key={stop.label}
                        onPress={() => {
                          haptics.tick();
                          soundEngine.playDialTick();
                          setZoom(stop.value);
                        }}
                        style={[
                          styles.zoomPill,
                          isSelected && { backgroundColor: skin.accent },
                        ]}
                      >
                        <Text
                          style={[
                            styles.zoomText,
                            isSelected && { color: '#FFFFFF' },
                          ]}
                        >
                          {stop.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>

                <View style={styles.vfRightTools}>
                  {device?.hasTorch ? (
                    <Pressable
                      onPress={() => {
                        haptics.lightImpact();
                        setTorchOn((v) => !v);
                      }}
                      style={[styles.circleTool, torchOn && { backgroundColor: skin.accent }]}
                    >
                      <Sun size={15} color="#FFF" />
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => {
                      haptics.mediumImpact();
                      soundEngine.playSwitch();
                      setRawSessionDisabled(false);
                      setZoom(1);
                      setTorchOn(false);
                      setCameraPosition((p) => (p === 'back' ? 'front' : 'back'));
                    }}
                    style={styles.circleTool}
                  >
                    <FlipHorizontal2 size={15} color="#FFF" />
                  </Pressable>
                </View>
              </View>
            </View>
          </GestureDetector>
        </View>

        {/* TACTILE 3D HARDWARE CONTROL DECK */}
        <View
          style={[
            styles.deck,
            {
              backgroundColor: skin.bodySurface,
              borderTopColor: skin.bodyBevelLight,
            },
          ]}
        >
          {/* Mode Tabs + Auto/Manual Switch */}
          <View style={styles.tabsRow}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.tabsScroll}
            >
              {(
                [
                  { id: 'style', label: 'LUT' },
                  { id: 'exposure', label: 'EXP' },
                  { id: 'focus', label: 'FOCUS' },
                  { id: 'wb', label: 'WB' },
                  { id: 'lens', label: 'FILM' },
                ] as { id: ControlTab; label: string }[]
              ).map((tab) => (
                <TactileButton
                  key={tab.id}
                  label={tab.label}
                  compact
                  active={activeTab === tab.id}
                  skin={skin}
                  onPress={() => setActiveTab(tab.id)}
                />
              ))}
            </ScrollView>

            <TactileButton
              label={manual.isManual ? 'MANUAL' : 'AUTO'}
              compact
              active={manual.isManual}
              skin={skin}
              onPress={() =>
                setManual((prev) => ({
                  ...prev,
                  isManual: !prev.isManual,
                  exposureLocked: !prev.isManual,
                  focusLocked: false,
                  wbLocked: false,
                }))
              }
            />
          </View>

          {/* Active Dial Panel */}
          <View style={styles.panelBox}>
            {activeTab === 'style' ? (
              <View style={{ gap: 10 }}>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.lutStrip}
                >
                  {allLuts.map((lut) => {
                    const selected = lut.id === activeLut.id;
                    return (
                      <Pressable
                        key={lut.id}
                        onPress={() => {
                          haptics.mediumImpact();
                          soundEngine.playDialTick();
                          updateSettings({ activeLutId: lut.id });
                        }}
                        style={[
                          styles.lutChip,
                          {
                            backgroundColor: selected ? skin.accent : skin.bodyElevated,
                            borderColor: selected ? skin.accent : skin.bodyBevelLight,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.lutBadge,
                            { color: selected ? '#FFF' : skin.accent },
                          ]}
                        >
                          {lut.badge}
                        </Text>
                        <Text
                          style={[
                            styles.lutName,
                            { color: selected ? '#FFF' : skin.textPrimary },
                          ]}
                          numberOfLines={1}
                        >
                          {lut.name}
                        </Text>
                      </Pressable>
                    );
                  })}

                  <Pressable
                    onPress={handleQuickImportCube}
                    style={[
                      styles.lutChip,
                      {
                        backgroundColor: skin.bodyBg,
                        borderColor: skin.accent,
                        borderStyle: 'dashed',
                      },
                    ]}
                  >
                    <Plus size={14} color={skin.accent} />
                    <Text style={[styles.lutName, { color: skin.accent }]}>.CUBE</Text>
                  </Pressable>
                </ScrollView>

                <TactileDial
                  label="LUT Intensity"
                  valueText={`${Math.round(settings.lutIntensity * 100)}%`}
                  value={settings.lutIntensity}
                  min={0}
                  max={1}
                  step={0.05}
                  skin={skin}
                  onChange={(v) => updateSettings({ lutIntensity: v })}
                />
              </View>
            ) : null}

            {activeTab === 'exposure' ? (
              <View style={{ gap: 10 }}>
                <TactileDial
                  label="Exposure Bias (EV)"
                  valueText={`${manual.exposureBias >= 0 ? '+' : ''}${manual.exposureBias.toFixed(1)} EV`}
                  value={manual.exposureBias}
                  min={device?.minExposureBias ?? -2}
                  max={device?.maxExposureBias ?? 2}
                  step={0.1}
                  skin={skin}
                  onChange={(v) => setManual((p) => ({ ...p, exposureBias: v }))}
                />
                {manual.isManual && device?.supportsExposureLocking ? (
                  <View style={styles.dualRow}>
                    <View style={{ flex: 1 }}>
                      <TactileDial
                        label="ISO"
                        valueText={`${Math.round(manual.iso)}`}
                        value={manual.iso}
                        min={50}
                        max={3200}
                        step={50}
                        tickCount={19}
                        skin={skin}
                        onChange={(v) =>
                          setManual((p) => ({ ...p, iso: v, exposureLocked: true }))
                        }
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <TactileDial
                        label="Shutter"
                        valueText={formatShutter(manual.shutterSpeed)}
                        value={Math.max(
                          0,
                          SHUTTER_PRESETS.findIndex((s) => s >= manual.shutterSpeed),
                        )}
                        min={0}
                        max={SHUTTER_PRESETS.length - 1}
                        step={1}
                        tickCount={SHUTTER_PRESETS.length}
                        skin={skin}
                        onChange={(idx) =>
                          setManual((p) => ({
                            ...p,
                            shutterSpeed: SHUTTER_PRESETS[Math.round(idx)] ?? 1 / 125,
                            exposureLocked: true,
                          }))
                        }
                      />
                    </View>
                  </View>
                ) : (
                  <TactileDial
                    label="Micro-Contrast"
                    valueText={`${manual.contrastAdjust >= 0 ? '+' : ''}${Math.round(manual.contrastAdjust * 100)}%`}
                    value={manual.contrastAdjust}
                    min={-0.6}
                    max={0.6}
                    step={0.05}
                    skin={skin}
                    onChange={(v) => setManual((p) => ({ ...p, contrastAdjust: v }))}
                  />
                )}
              </View>
            ) : null}

            {activeTab === 'focus' ? (
              <View style={{ gap: 10 }}>
                <TactileDial
                  label={
                    device?.supportsFocusLocking
                      ? 'Manual Focus Ring'
                      : 'Focus Assist (Tap Viewfinder)'
                  }
                  valueText={
                    manual.focusLocked
                      ? manual.focusPosition < 0.25
                        ? `MACRO (${manual.focusPosition.toFixed(2)})`
                        : manual.focusPosition > 0.85
                          ? `INF (${manual.focusPosition.toFixed(2)})`
                          : manual.focusPosition.toFixed(2)
                      : 'CONTINUOUS AF'
                  }
                  value={manual.focusPosition}
                  min={0}
                  max={1}
                  step={0.02}
                  skin={skin}
                  onChange={(v) =>
                    setManual((p) => ({
                      ...p,
                      isManual: true,
                      focusLocked: true,
                      focusPosition: v,
                    }))
                  }
                />
                <View style={styles.inlineBtns}>
                  <TactileButton
                    label="Reset AF"
                    compact
                    skin={skin}
                    onPress={() => {
                      setManual((p) => ({ ...p, focusLocked: false }));
                      skiaCameraRef.current?.resetFocus().catch(() => {});
                    }}
                    icon={<RefreshCw size={13} color={skin.textPrimary} />}
                  />
                  <TactileButton
                    label="Focus Peaking"
                    compact
                    active={settings.focusPeaking}
                    skin={skin}
                    onPress={() => updateSettings({ focusPeaking: !settings.focusPeaking })}
                    icon={<Eye size={13} color={settings.focusPeaking ? '#FFF' : skin.textPrimary} />}
                  />
                </View>
              </View>
            ) : null}

            {activeTab === 'wb' ? (
              <View style={{ gap: 10 }}>
                <TactileDial
                  label="Color Temperature"
                  valueText={`${Math.round(manual.wbTemperature)}K`}
                  value={manual.wbTemperature}
                  min={2800}
                  max={8200}
                  step={100}
                  skin={skin}
                  onChange={(v) =>
                    setManual((p) => ({
                      ...p,
                      wbTemperature: v,
                      wbLocked: true,
                      warmthAdjust: (v - 5500) / 3000,
                    }))
                  }
                />
                <TactileDial
                  label="Warmth Trim"
                  valueText={`${manual.warmthAdjust >= 0 ? '+' : ''}${Math.round(manual.warmthAdjust * 100)}`}
                  value={manual.warmthAdjust}
                  min={-1}
                  max={1}
                  step={0.05}
                  skin={skin}
                  onChange={(v) => setManual((p) => ({ ...p, warmthAdjust: v }))}
                />
              </View>
            ) : null}

            {activeTab === 'lens' ? (
              <View style={{ gap: 10 }}>
                <View style={styles.inlineBtns}>
                  {(['off', 'low', 'medium', 'high'] as HdrLevel[]).map((lvl) => (
                    <TactileButton
                      key={lvl}
                      label={`HDR ${lvl.toUpperCase()}`}
                      compact
                      active={settings.hdrLevel === lvl}
                      skin={skin}
                      onPress={() => updateSettings({ hdrLevel: lvl })}
                      style={{ flex: 1 }}
                    />
                  ))}
                </View>
                <TactileDial
                  label="Organic Film Grain"
                  valueText={`${Math.round(settings.filmGrain * 100)}%`}
                  value={settings.filmGrain}
                  min={0}
                  max={1}
                  step={0.05}
                  skin={skin}
                  onChange={(v) => updateSettings({ filmGrain: v })}
                />
              </View>
            ) : null}
          </View>

          {/* BOTTOM SHUTTER & NAVIGATION DECK */}
          <View style={styles.shutterRow}>
            <Pressable
              onPress={() => {
                haptics.lightImpact();
                router.push('/gallery');
              }}
              style={[
                styles.thumbBtn,
                {
                  backgroundColor: skin.bodyElevated,
                  borderColor: skin.bodyBevelLight,
                },
              ]}
            >
              {latestThumb ? (
                <Image
                  source={{ uri: latestThumb }}
                  style={styles.thumbImg}
                  contentFit="cover"
                />
              ) : (
                <Aperture size={22} color={skin.textMuted} />
              )}
            </Pressable>

            <ShutterButton
              skin={skin}
              isCapturing={isCapturing}
              countdown={countdown}
              onPress={handleShutterPress}
            />

            <TactileButton
              skin={skin}
              onPress={() => router.push('/settings')}
              style={styles.studioBtn}
              icon={<SlidersHorizontal size={20} color={skin.textPrimary} />}
              label="STUDIO"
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
    paddingHorizontal: 10,
    paddingBottom: 6,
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
    letterSpacing: 0.5,
  },
  permDesc: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
    minHeight: 38,
  },
  topLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ledDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  brandMark: {
    fontSize: 12,
    fontWeight: '900',
    letterSpacing: 2,
  },
  topRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  viewfinderBezel: {
    flex: 1,
    borderRadius: 22,
    borderTopWidth: 2,
    borderBottomWidth: 1.5,
    backgroundColor: '#000',
    padding: 3,
    overflow: 'hidden',
  },
  viewfinderInner: {
    flex: 1,
    borderRadius: 19,
    overflow: 'hidden',
    backgroundColor: '#050608',
  },
  noDevice: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vfTopOverlay: {
    position: 'absolute',
    top: 10,
    left: 10,
    right: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  hudChip: {
    backgroundColor: 'rgba(10,11,15,0.65)',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  hudText: {
    color: '#F4F4F5',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  hudChipsRight: {
    flexDirection: 'row',
    gap: 5,
  },
  miniToggle: {
    backgroundColor: 'rgba(10,11,15,0.65)',
    paddingHorizontal: 7,
    paddingVertical: 4,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.16)',
  },
  miniToggleText: {
    color: '#FFFFFF',
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  vfBottomOverlay: {
    position: 'absolute',
    bottom: 10,
    left: 10,
    right: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  zoomRow: {
    flexDirection: 'row',
    gap: 5,
    backgroundColor: 'rgba(10,11,15,0.65)',
    padding: 4,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  zoomPill: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 10,
  },
  zoomText: {
    color: '#D4D4D8',
    fontSize: 11,
    fontWeight: '800',
  },
  vfRightTools: {
    flexDirection: 'row',
    gap: 6,
  },
  circleTool: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(10,11,15,0.68)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  deck: {
    borderRadius: 24,
    borderTopWidth: 1.5,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 10,
  },
  tabsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  tabsScroll: {
    gap: 6,
    paddingRight: 6,
  },
  panelBox: {
    minHeight: 106,
    justifyContent: 'center',
  },
  lutStrip: {
    gap: 8,
    paddingVertical: 2,
  },
  lutChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 74,
    gap: 2,
  },
  lutBadge: {
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  lutName: {
    fontSize: 11,
    fontWeight: '700',
  },
  dualRow: {
    flexDirection: 'row',
    gap: 10,
  },
  inlineBtns: {
    flexDirection: 'row',
    gap: 8,
  },
  shutterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    marginTop: 2,
  },
  thumbBtn: {
    width: 54,
    height: 54,
    borderRadius: 14,
    borderWidth: 1.5,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbImg: {
    width: '100%',
    height: '100%',
  },
  studioBtn: {
    paddingHorizontal: 14,
    height: 48,
    borderRadius: 14,
  },
});
