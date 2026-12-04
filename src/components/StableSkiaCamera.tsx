import {
  Skia,
  SkiaPictureView,
  type SkCanvas,
  type SkImage,
  type SkPaint,
  type SkPictureRecorder,
  type SkSurface,
} from '@shopify/react-native-skia';
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { type LayoutChangeEvent, Platform, StyleSheet, View, type ViewProps } from 'react-native';
import {
  type CameraController,
  type CameraDevice,
  type CameraOrientation,
  type CameraOutput,
  type CameraSessionConfig,
  type Constraint,
  type FocusOptions,
  type Frame,
  type OrientationSource,
  type Point,
  type Size,
  type TargetVideoPixelFormat,
  type TorchMode,
  useCamera,
  useFrameOutput,
  useOrientation,
  VisionCamera,
} from 'react-native-vision-camera';
import { createSynchronizable, scheduleOnRN } from 'react-native-worklets';
import {
  captureNativeViewfinderSnapshot,
  ensureNbFrameBridge,
  getNbFrameSink,
  isNbPreviewSupported,
  NbLutPreviewNativeView,
  type NbLutPreviewNativeProps,
} from '@/services/nbPreview';

export interface StableSkiaOnFrameState {
  frameTexture: SkImage;
  canvas: SkCanvas;
}

export interface StableSkiaCameraRef {
  convertViewPointToNormalizedPoint: (viewPoint: Point) => Point;
  focusTo: (viewPoint: Point, options?: FocusOptions) => Promise<void>;
  resetFocus: () => Promise<void>;
  takeSnapshot: () => SkImage | undefined;
  readonly controller: CameraController | undefined;
}

export interface StableSkiaCameraProps {
  ref?: React.Ref<StableSkiaCameraRef>;
  style?: ViewProps['style'];
  device: CameraDevice | 'back' | 'front';
  isActive: boolean;
  targetResolution: Size;
  enablePreviewSizedOutputBuffers?: boolean;
  outputs?: CameraOutput[];
  constraints?: Constraint[];
  zoom?: number;
  exposure?: number;
  torchMode?: TorchMode;
  orientationSource?: OrientationSource;
  nativeGpuParams?: Omit<NbLutPreviewNativeProps, 'style' | 'mirror'>;
  onFrame: (frame: Frame, render: (onDraw: (state: StableSkiaOnFrameState) => void) => void) => void;
  onSessionConfigSelected?: (config: CameraSessionConfig) => void;
  onError?: (error: unknown) => void;
}

const DEFAULT_PIXEL_FORMAT: TargetVideoPixelFormat = Platform.select<TargetVideoPixelFormat>({
  ios: 'yuv',
  android: 'native',
}) ?? 'native';

const MAX_PREVIEW_LONG_EDGE = 360;
function getSkiaViewApi() {
  return (
    globalThis as unknown as {
      SkiaViewApi?: {
        setJsiProperty: <T>(nativeId: number, name: string, value: T) => void;
        size?: (nativeId: number) => { width: number; height: number };
      };
    }
  ).SkiaViewApi;
}

function setOutputOrientation(output: CameraOutput, orientation: CameraOrientation): void {
  output.outputOrientation = orientation;
}

function orientationToDegrees(orientation: CameraOrientation): number {
  'worklet';
  switch (orientation) {
    case 'up':
      return 0;
    case 'down':
      return 180;
    case 'left':
      return 270;
    case 'right':
      return 90;
  }
}

function transformViewPointToCamera(
  normalizedPoint: Point,
  orientation: CameraOrientation,
  isMirrored: boolean,
): Point {
  const result = isMirrored
    ? { x: 1 - normalizedPoint.x, y: normalizedPoint.y }
    : normalizedPoint;

  switch (orientation) {
    case 'up':
      return result;
    case 'down':
      return { x: 1 - result.x, y: 1 - result.y };
    case 'left':
      return { x: result.y, y: 1 - result.x };
    case 'right':
      return { x: 1 - result.y, y: result.x };
  }
}

function getOrCreateWorkletSurface(width: number, height: number): SkSurface {
  'worklet';
  const g = globalThis as {
    __nbCamSurface?: SkSurface | null;
    __nbCamSurfaceW?: number;
    __nbCamSurfaceH?: number;
  };
  if (g.__nbCamSurface && g.__nbCamSurfaceW === width && g.__nbCamSurfaceH === height) {
    return g.__nbCamSurface;
  }
  if (g.__nbCamSurface) {
    try {
      g.__nbCamSurface.dispose();
    } catch {
      // ignore stale surface
    }
    g.__nbCamSurface = null;
  }
  const created = Skia.Surface.MakeOffscreen(width, height);
  if (!created) {
    throw new Error(`Failed to allocate ${width}x${height} offscreen Skia surface`);
  }
  g.__nbCamSurface = created;
  g.__nbCamSurfaceW = width;
  g.__nbCamSurfaceH = height;
  return created;
}

/**
 * Drop-in replacement for VisionCamera's SkiaCamera that renders directly into
 * SkiaPictureView via SkiaViewApi without pushing SkImage textures through a
 * Reanimated SharedValue (eliminating UI WorkletRuntime Hermes OOM on iOS).
 */
function StableSkiaCameraImpl({
  ref,
  style,
  device,
  isActive,
  targetResolution,
  enablePreviewSizedOutputBuffers = true,
  outputs = [],
  constraints = [],
  zoom = 1,
  exposure,
  torchMode = 'off',
  orientationSource,
  nativeGpuParams,
  onFrame,
  onSessionConfigSelected,
  onError,
}: StableSkiaCameraProps): React.ReactElement {
  const [nativeBridgeReady, setNativeBridgeReady] = useState<boolean>(
    () => isNbPreviewSupported() && getNbFrameSink() != null,
  );
  useEffect(() => {
    if (!isNbPreviewSupported() || nativeBridgeReady) return;
    let cancelled = false;
    ensureNbFrameBridge().then((ok) => {
      if (!cancelled && ok && getNbFrameSink()) {
        setNativeBridgeReady(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [nativeBridgeReady]);

  const frameSink = nativeBridgeReady ? getNbFrameSink() : null;
  const useNativeGpuPreview = Boolean(frameSink && nativeGpuParams && NbLutPreviewNativeView);

  const pictureViewRef = useRef<SkiaPictureView>(null);
  const layoutSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const recorderRef = useRef<SkPictureRecorder | null>(null);
  const paintRef = useRef<SkPaint | null>(null);
  const isMountedRef = useRef(true);

  const lastFrameOrientation = useMemo(
    () => createSynchronizable<CameraOrientation | undefined>(undefined),
    [],
  );
  const lastFrameIsMirrored = useMemo(
    () => createSynchronizable<boolean | undefined>(undefined),
    [],
  );
  // Single-slot latest-wins frame lock prevents queuing stale CPU-copied frames on the RN JS thread
  const inFlightSinceSync = useMemo(() => createSynchronizable<number>(0), []);

  useEffect(() => {
    inFlightSinceSync.setBlocking(0);
  }, [device, inFlightSinceSync, isActive]);

  const updatePreviewFrame = useCallback(
    (newImage: SkImage) => {
      let imageDisposed = false;
      const disposeImageOnce = () => {
        if (imageDisposed) return;
        imageDisposed = true;
        try {
          newImage.dispose();
        } catch {
          // ignore if already disposed
        }
      };

      try {
        if (!isMountedRef.current) return;
        const view = pictureViewRef.current;
        if (!view) return;

        const viewApi = getSkiaViewApi();
        if (!viewApi) return;

        let { width: vw, height: vh } = layoutSizeRef.current;
        if ((vw <= 0 || vh <= 0) && viewApi.size) {
          const nativeSize = viewApi.size(view.nativeId);
          if (nativeSize.width > 0 && nativeSize.height > 0) {
            vw = nativeSize.width;
            vh = nativeSize.height;
            layoutSizeRef.current = { width: vw, height: vh };
          }
        }
        if (vw <= 0 || vh <= 0) {
          return;
        }

        const iw = newImage.width();
        const ih = newImage.height();
        if (iw <= 0 || ih <= 0) {
          return;
        }

        const rec = recorderRef.current ?? (recorderRef.current = Skia.PictureRecorder());
        const drawPaint = paintRef.current ?? (paintRef.current = Skia.Paint());

        const srcAspect = iw / ih;
        const dstAspect = vw / vh;
        let sx = 0;
        let sy = 0;
        let sw = iw;
        let sh = ih;
        if (srcAspect > dstAspect) {
          sw = ih * dstAspect;
          sx = (iw - sw) * 0.5;
        } else {
          sh = iw / dstAspect;
          sy = (ih - sh) * 0.5;
        }

        const canvas = rec.beginRecording();
        canvas.drawImageRect(
          newImage,
          { x: sx, y: sy, width: sw, height: sh },
          { x: 0, y: 0, width: vw, height: vh },
          drawPaint,
          true,
        );
        const picture = rec.finishRecordingAsPicture();

        // Free JS wrapper + externalMemoryPressure immediately while SkPicture holds C++ sk_sp<SkImage>
        disposeImageOnce();

        viewApi.setJsiProperty(view.nativeId, 'picture', picture);
        picture.dispose();
      } catch {
        // Ignore transient unmount/layout frame
      } finally {
        disposeImageOnce();
        inFlightSinceSync.setBlocking(0);
      }
    },
    [inFlightSinceSync],
  );

  const workletOnFrame = useCallback(
    (frame: Frame) => {
      'worklet';
      if (useNativeGpuPreview && frameSink != null) {
        let nativeBuffer: ReturnType<Frame['getNativeBuffer']> | undefined;
        try {
          if (lastFrameOrientation.getDirty() !== frame.orientation) {
            lastFrameOrientation.setBlocking(frame.orientation);
          }
          if (lastFrameIsMirrored.getDirty() !== frame.isMirrored) {
            lastFrameIsMirrored.setBlocking(frame.isMirrored);
          }
          const rotation = orientationToDegrees(frame.orientation);
          const rotCW = (((-rotation) % 360) + 360) % 360;
          nativeBuffer = frame.getNativeBuffer();
          const ok = frameSink.submitFrame(
            nativeBuffer.pointer,
            rotCW,
            frame.isMirrored,
            frame.width,
            frame.height,
          );
          if (!ok) {
            const gDiag = globalThis as { __nbWarnedSubmitFalse?: boolean };
            if (!gDiag.__nbWarnedSubmitFalse) {
              gDiag.__nbWarnedSubmitFalse = true;
              console.warn('[NbPreview] submitFrame returned false', frame.width, frame.height);
            }
          }
        } catch (err) {
          const gDiag = globalThis as { __nbWarnedSubmitErr?: boolean };
          if (!gDiag.__nbWarnedSubmitErr) {
            gDiag.__nbWarnedSubmitErr = true;
            console.warn('[NbPreview] worklet fast-path error:', String(err));
          }
        } finally {
          nativeBuffer?.release();
          frame.dispose();
        }
        return;
      }

      const nowMs = Date.now();

      const render = (onDraw: (state: StableSkiaOnFrameState) => void) => {
        const busySince = inFlightSinceSync.getDirty();
        if (busySince > 0 && nowMs - busySince < 95) {
          return;
        }
        inFlightSinceSync.setBlocking(nowMs > 0 ? nowMs : 1);

        let nativeBuffer: ReturnType<Frame['getNativeBuffer']> | undefined;
        let frameTexture: SkImage | undefined;
        let snapshot: SkImage | undefined;
        let scheduledToRN = false;
        try {
          const isLandscape =
            frame.orientation === 'left' || frame.orientation === 'right';
          const outWidth = isLandscape ? frame.height : frame.width;
          const outHeight = isLandscape ? frame.width : frame.height;
          if (outWidth <= 0 || outHeight <= 0) {
            return;
          }

          // Rasterize offscreen LUT preview at <= 360px long-edge for sub-3ms GPU->CPU->GPU throughput
          const previewScale = Math.min(1, MAX_PREVIEW_LONG_EDGE / Math.max(outWidth, outHeight));
          const surfW = Math.max(2, Math.round(outWidth * previewScale));
          const surfH = Math.max(2, Math.round(outHeight * previewScale));

          const surface = getOrCreateWorkletSurface(surfW, surfH);
          nativeBuffer = frame.getNativeBuffer();
          frameTexture = Skia.Image.MakeImageFromNativeBuffer(nativeBuffer.pointer);
          const canvas = surface.getCanvas();

          canvas.save();
          try {
            if (previewScale < 0.999) {
              canvas.scale(surfW / outWidth, surfH / outHeight);
            }
            const rotation = orientationToDegrees(frame.orientation);
            const counterRotation = (((-rotation) % 360) + 360) % 360;
            canvas.translate(outWidth / 2, outHeight / 2);
            if (frame.isMirrored) {
              canvas.scale(-1, 1);
            }
            canvas.rotate(counterRotation, 0, 0);
            if (isLandscape) {
              canvas.translate(-(outHeight / 2), -(outWidth / 2));
            } else {
              canvas.translate(-(outWidth / 2), -(outHeight / 2));
            }
            onDraw({ frameTexture, canvas });
          } finally {
            canvas.restore();
          }

          snapshot = surface.makeImageSnapshot();
          const snapshotCpuCopy = snapshot.makeNonTextureImage();
          if (snapshotCpuCopy == null) {
            return;
          }

          lastFrameOrientation.setBlocking(frame.orientation);
          lastFrameIsMirrored.setBlocking(frame.isMirrored);
          scheduleOnRN(updatePreviewFrame, snapshotCpuCopy);
          scheduledToRN = true;
        } catch {
          // Keep preview loop alive on transient frame/GPU error
        } finally {
          snapshot?.dispose();
          frameTexture?.dispose();
          nativeBuffer?.release();
          if (!scheduledToRN) {
            inFlightSinceSync.setBlocking(0);
          }
        }
      };

      onFrame(frame, render);
    },
    [
      frameSink,
      inFlightSinceSync,
      lastFrameIsMirrored,
      lastFrameOrientation,
      onFrame,
      updatePreviewFrame,
      useNativeGpuPreview,
    ],
  );

  const frameOutput = useFrameOutput({
    // iOS delivers uncompressed 420f bi-planar IOSurfaces via 'yuv' (avoids Apple lossless compressed formats),
    // while Android uses 'native' for zero-copy AHardwareBuffer -> EGLImage binding.
    pixelFormat: DEFAULT_PIXEL_FORMAT,
    dropFramesWhileBusy: true,
    allowDeferredStart: false,
    // On iOS, let AVFoundation rotate & mirror front/rear buffers into portrait directly in hardware
    // matching PhotoOutput & native Camera so the front camera is never upside-down or un-mirrored.
    enablePhysicalBufferRotation: Platform.OS === 'ios',
    // On iOS Metal zero-copy path, keeping deliversPreviewSizedOutputBuffers false avoids
    // AVFoundation shrinking frames to 480p when no AVCaptureVideoPreviewLayer is attached.
    enablePreviewSizedOutputBuffers:
      Platform.OS === 'ios' ? false : enablePreviewSizedOutputBuffers,
    targetResolution,
    onFrame: workletOnFrame,
  });

  const isFront =
    typeof device === 'string'
      ? device === 'front'
      : device.position === 'front';

  const combinedOutputs = useMemo<CameraOutput[]>(
    () => [...outputs, frameOutput],
    [frameOutput, outputs],
  );

  const camera = useCamera({
    isActive,
    outputs: combinedOutputs,
    constraints,
    zoom,
    exposure,
    torchMode,
    device,
    orientationSource: 'custom',
    mirrorMode: isFront ? 'on' : 'auto',
    onSessionConfigSelected,
    onError,
  });

  const otherOutputsOrientation = useOrientation(orientationSource) ?? 'up';
  const skiaFrameOutputOrientation = useOrientation('interface') ?? 'up';

  useEffect(() => {
    for (const output of outputs) {
      setOutputOrientation(output, otherOutputsOrientation);
    }
    setOutputOrientation(frameOutput, skiaFrameOutputOrientation);
  }, [frameOutput, otherOutputsOrientation, outputs, skiaFrameOutputOrientation]);

  useEffect(() => {
    isMountedRef.current = true;
    const view = pictureViewRef.current;
    return () => {
      isMountedRef.current = false;
      try {
        if (view) {
          getSkiaViewApi()?.setJsiProperty(view.nativeId, 'picture', null);
        }
      } catch {
        // ignore if already unmounted natively
      }
      try {
        recorderRef.current?.dispose();
      } catch {
        // ignore
      }
      recorderRef.current = null;
      try {
        paintRef.current?.dispose();
      } catch {
        // ignore
      }
      paintRef.current = null;
    };
  }, []);

  const convertViewPointToNormalizedPoint = useCallback(
    (viewPoint: Point): Point => {
      const { width, height } = layoutSizeRef.current;
      if (width <= 0 || height <= 0) {
        throw new Error('Cannot focus - Viewfinder has not been laid out yet!');
      }
      const isMirrored = lastFrameIsMirrored.getBlocking();
      const orientation = lastFrameOrientation.getBlocking();
      if (isMirrored == null || orientation == null) {
        throw new Error('Cannot focus - no Frame has been rendered yet!');
      }
      return transformViewPointToCamera(
        { x: viewPoint.x / width, y: viewPoint.y / height },
        orientation,
        isMirrored,
      );
    },
    [lastFrameIsMirrored, lastFrameOrientation],
  );

  useImperativeHandle(
    ref,
    () => ({
      convertViewPointToNormalizedPoint,
      async focusTo(viewPoint, options = {}) {
        if (camera == null) {
          throw new Error('Cannot focus - Camera is null!');
        }
        const transformedPoint = convertViewPointToNormalizedPoint(viewPoint);
        const meteringPoint = VisionCamera.createNormalizedMeteringPoint(
          transformedPoint.x,
          transformedPoint.y,
        );
        return await camera.focusTo(meteringPoint, options);
      },
      async resetFocus() {
        if (camera == null) {
          throw new Error('Cannot reset focus - Camera is null!');
        }
        return await camera.resetFocus();
      },
      takeSnapshot() {
        if (useNativeGpuPreview) {
          return captureNativeViewfinderSnapshot();
        }
        return pictureViewRef.current?.makeImageSnapshot();
      },
      get controller() {
        return camera;
      },
    }),
    [camera, convertViewPointToNormalizedPoint, useNativeGpuPreview],
  );

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      layoutSizeRef.current = { width, height };
    }
  }, []);

  return (
    <View style={style} collapsable={false} onLayout={handleLayout}>
      {useNativeGpuPreview && NbLutPreviewNativeView && nativeGpuParams ? (
        <NbLutPreviewNativeView
          style={StyleSheet.absoluteFill}
          {...nativeGpuParams}
          mirror={false}
        />
      ) : (
        <SkiaPictureView
          ref={pictureViewRef}
          style={StyleSheet.absoluteFill}
          opaque={false}
        />
      )}
    </View>
  );
}

export const StableSkiaCamera = React.memo(StableSkiaCameraImpl);
