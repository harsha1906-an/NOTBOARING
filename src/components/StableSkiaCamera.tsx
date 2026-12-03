import { Skia, SkiaPictureView, type SkCanvas, type SkImage, type SkPaint, type SkPictureRecorder, type SkSurface } from '@shopify/react-native-skia';
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { type LayoutChangeEvent, StyleSheet, View, type ViewProps } from 'react-native';
import { type CameraController, type CameraDevice, type CameraOrientation, type CameraOutput, type CameraSessionConfig, type Constraint, type FocusOptions, type Frame, type OrientationSource, type Point, type Size, type TorchMode, useCamera, useFrameOutput, useOrientation, VisionCamera } from 'react-native-vision-camera';
import { createSynchronizable, scheduleOnRN } from 'react-native-worklets';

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
  onFrame: (frame: Frame, render: (onDraw: (state: StableSkiaOnFrameState) => void) => void) => void;
  onSessionConfigSelected?: (config: CameraSessionConfig) => void;
  onError?: (error: unknown) => void;
}

function getSkiaViewApi() {
  return (
    globalThis as unknown as {
      SkiaViewApi?: {
        setJsiProperty: <T>(nativeId: number, name: string, value: T) => void;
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
  let result = isMirrored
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
 * Drop-in replacement for VisionCamera's SkiaCamera that renders straight into a
 * SkiaPictureView via SkiaViewApi instead of pushing SkImage frames through a
 * Reanimated SharedValue (which leaks externalMemoryPressure & churns the UI
 * Hermes worklet runtime into OOM on iOS).
 */
export function StableSkiaCamera({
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
  onFrame,
  onSessionConfigSelected,
  onError,
}: StableSkiaCameraProps): React.ReactElement {
  const pictureViewRef = useRef<SkiaPictureView>(null);
  const layoutSizeRef = useRef<{ width: number; height: number }>({ width: 0, height: 0 });
  const recorderRef = useRef<SkPictureRecorder | null>(null);
  const paintRef = useRef<SkPaint | null>(null);

  const lastFrameOrientation = useMemo(
    () => createSynchronizable<CameraOrientation | undefined>(undefined),
    [],
  );
  const lastFrameIsMirrored = useMemo(
    () => createSynchronizable<boolean | undefined>(undefined),
    [],
  );
  const previewBusySync = useMemo(() => createSynchronizable<boolean>(false), []);
  const lastPreviewMsSync = useMemo(() => createSynchronizable<number>(0), []);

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
        const view = pictureViewRef.current;
        const { width: vw, height: vh } = layoutSizeRef.current;
        if (!view || vw <= 0 || vh <= 0) {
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

        const canvas = rec.beginRecording({ x: 0, y: 0, width: vw, height: vh });
        canvas.drawImageRect(
          newImage,
          { x: sx, y: sy, width: sw, height: sh },
          { x: 0, y: 0, width: vw, height: vh },
          drawPaint,
          true,
        );
        const picture = rec.finishRecordingAsPicture();

        // Dispose JsiSkImage on RN immediately after SkPicture retains C++ sk_sp<SkImage>
        disposeImageOnce();

        getSkiaViewApi()?.setJsiProperty(view.nativeId, 'picture', picture);
        picture.dispose();
      } catch {
        // Ignore transient unmount/layout frame
      } finally {
        disposeImageOnce();
        previewBusySync.setBlocking(false);
      }
    },
    [previewBusySync],
  );

  const frameOutput = useFrameOutput({
    pixelFormat: 'native',
    dropFramesWhileBusy: true,
    allowDeferredStart: false,
    enablePhysicalBufferRotation: false,
    enablePreviewSizedOutputBuffers,
    targetResolution,
    onFrame: (frame) => {
      'worklet';
      const nowMs = globalThis.performance?.now ? globalThis.performance.now() : Date.now();
      const busy = previewBusySync.getDirty();
      const elapsed = nowMs - lastPreviewMsSync.getDirty();

      const render = (onDraw: (state: StableSkiaOnFrameState) => void) => {
        // Drop backpressured or >24fps frames so only 1 snapshot is ever in flight
        if (busy || (elapsed >= 0 && elapsed < 40)) {
          return;
        }
        previewBusySync.setBlocking(true);
        lastPreviewMsSync.setBlocking(nowMs);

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

          const surface = getOrCreateWorkletSurface(outWidth, outHeight);
          nativeBuffer = frame.getNativeBuffer();
          frameTexture = Skia.Image.MakeImageFromNativeBuffer(nativeBuffer.pointer);
          const canvas = surface.getCanvas();

          canvas.save();
          try {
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
          scheduledToRN = true;
          scheduleOnRN(updatePreviewFrame, snapshotCpuCopy);
        } catch {
          // Keep preview loop alive on transient frame/GPU error
        } finally {
          snapshot?.dispose();
          frameTexture?.dispose();
          nativeBuffer?.release();
          if (!scheduledToRN) {
            previewBusySync.setBlocking(false);
          }
        }
      };

      onFrame(frame, render);
    },
  });

  const isFront =
    typeof device === 'string'
      ? device === 'front'
      : device.position === 'front';

  const camera = useCamera({
    isActive,
    outputs: [...outputs, frameOutput] as CameraOutput[],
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

  const otherOutputsOrientation =
    useOrientation(orientationSource) ?? 'up';
  const skiaFrameOutputOrientation = useOrientation('interface') ?? 'up';

  useEffect(() => {
    for (const output of outputs) {
      setOutputOrientation(output, otherOutputsOrientation);
    }
    setOutputOrientation(frameOutput, skiaFrameOutputOrientation);
  }, [frameOutput, otherOutputsOrientation, outputs, skiaFrameOutputOrientation]);

  useEffect(() => {
    const view = pictureViewRef.current;
    return () => {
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
        return pictureViewRef.current?.makeImageSnapshot();
      },
      get controller() {
        return camera;
      },
    }),
    [camera, convertViewPointToNormalizedPoint],
  );

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    if (width > 0 && height > 0) {
      layoutSizeRef.current = { width, height };
    }
  }, []);

  return (
    <View style={style} onLayout={handleLayout}>
      <SkiaPictureView
        ref={pictureViewRef}
        style={StyleSheet.absoluteFill}
        opaque={false}
      />
    </View>
  );
}
