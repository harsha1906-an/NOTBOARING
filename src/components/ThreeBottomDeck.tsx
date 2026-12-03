import { Image } from 'expo-image';
import { type ExpoWebGLRenderingContext, GLView } from 'expo-gl';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import * as THREE from 'three';
import {
  getChassisLightSnapshot,
  subscribeChassisLight,
} from '@/components/DynamicLightingChassis';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';
import {
  build3DCapCylinder,
  buildCircleHole,
  buildCrispGearGeometry,
  buildRoundedRectHole,
  buildRoundedRectShape,
  createExpoThreeRenderer,
} from '@/utils/threeHardwareBuilder';
import {
  createCircleCapTexture,
  createDrumLabelTexture,
  createMicroGrainDataTexture,
} from '@/utils/threeTextures';

const DRUM_LABELS = ['0.5', '1', '2', '5', '8'];
const TEETH = 28;
const WHEEL_STEP_RAD = (Math.PI * 2) / TEETH;
const MAX_WHEEL_VEL_RAD = WHEEL_STEP_RAD * 0.72;
const MAX_DRAG_WHEEL_STEP_RAD = WHEEL_STEP_RAD * 2.2;
const PLATE_W = 6.95;
const PLATE_H = 3.12;

function syncBottomWheelSteps(engine: BottomDeckEngine, speedHint: number): void {
  const sim = engine.sim;
  const p = engine.props;
  const safeStep = Math.max(0.0001, p.blueStep);
  const maxSteps = Math.max(0, Math.round((p.blueMax - p.blueMin) / safeStep));
  const currentStep = Math.max(
    0,
    Math.min(maxSteps, Math.round(-sim.wheelAngle / WHEEL_STEP_RAD)),
  );
  if (currentStep === sim.lastWheelStep) return;

  const diff = currentStep - sim.lastWheelStep;
  const clicks = Math.min(3, Math.abs(diff));
  const clickSpeed = Math.max(Math.abs(speedHint), clicks * 0.16);
  for (let i = 0; i < clicks; i++) {
    const delayMs = i * 9;
    if (delayMs === 0) {
      haptics.vernierDialTick(clickSpeed);
      soundEngine.playVernierTick(clickSpeed);
    } else {
      setTimeout(() => {
        haptics.vernierDialTick(clickSpeed);
        soundEngine.playVernierTick(clickSpeed);
      }, delayMs);
    }
  }
  sim.lastWheelStep = currentStep;
  sim.needsSettle = true;
  const snapped = Math.max(p.blueMin, Math.min(p.blueMax, p.blueMin + currentStep * p.blueStep));
  p.onBlueChange(Number(snapped.toFixed(3)));
}

function getDrumAngleForLabel(label: string): number {
  const norm = label === '.5' ? '0.5' : label;
  const idx = Math.max(0, DRUM_LABELS.indexOf(norm));
  return ((idx + 0.5) / DRUM_LABELS.length) * Math.PI * 2;
}

function getBlueStepIndex(val: number, min: number, max: number, step: number): number {
  const safeStep = Math.max(0.0001, step);
  const maxIdx = Math.max(0, Math.round((max - min) / safeStep));
  const rawIdx = Math.round((val - min) / safeStep);
  return Math.max(0, Math.min(maxIdx, rawIdx));
}

interface ThreeBottomDeckProps {
  skin: CameraSkin;
  isActive: boolean;
  zoomLabel: string;
  zoomIndex: number;
  zoomCount: number;
  latestThumb?: string;
  isCapturing: boolean;
  countdown: number | null;
  blueKey: string;
  blueValue: number;
  blueMin: number;
  blueMax: number;
  blueStep: number;
  onNextZoom: () => void;
  onPrevZoom: () => void;
  onPressGallery: () => void;
  onLongPressGallery: () => void;
  onPressShutter: () => void;
  onBlueChange: (nextVal: number) => void;
  onTapBlueMode: () => void;
}

interface BottomDeckEngine {
  props: ThreeBottomDeckProps;
  layoutSize: { width: number; height: number };
  mounted: boolean;
  rafId: number | null;
  dirtyFrames: number;
  sim: {
    wheelAngle: number;
    wheelVelocity: number;
    draggingWheel: boolean;
    atStopBoundary: boolean;
    needsSettle: boolean;
    lastWheelStep: number;
    drumAngle: number;
    drumTargetAngle: number;
    drumDragAccum: number;
    draggingDrum: boolean;
    atDrumBoundary: boolean;
    lastPanY: number;
    shutterPress: number;
  };
  glRefs: {
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    keyLight: THREE.DirectionalLight;
    fitCameraToPlate: (c: THREE.PerspectiveCamera, w: number, h: number) => void;
    chassisMat: THREE.MeshStandardMaterial;
    pocketMat: THREE.MeshStandardMaterial;
    wheelMat: THREE.MeshStandardMaterial;
    shutterBodyMat: THREE.MeshStandardMaterial;
    shutterTopMat: THREE.MeshStandardMaterial;
    drumMat: THREE.MeshStandardMaterial;
    shutterTex: THREE.DataTexture;
    drumTex: THREE.DataTexture;
    btnShutter: THREE.Group;
    drumHolder: THREE.Group;
    wheelHolder: THREE.Group;
    galleryHit: THREE.Mesh;
    raycaster: THREE.Raycaster;
    scheduleLoop: () => void;
  } | null;
}

const bottomEngines = new Map<string, BottomDeckEngine>();

function hitTestBottomDeck(
  engine: BottomDeckEngine | undefined,
  localX: number,
  localY: number,
): 'drum' | 'gallery' | 'shutter' | 'wheel' | null {
  if (!engine?.glRefs) return null;
  const { width, height } = engine.layoutSize;
  if (width <= 0 || height <= 0) return null;

  const ndc = new THREE.Vector2((localX / width) * 2 - 1, -(localY / height) * 2 + 1);
  const refs = engine.glRefs;
  refs.raycaster.setFromCamera(ndc, refs.camera);

  const hits = refs.raycaster.intersectObjects(
    [refs.drumHolder, refs.galleryHit, refs.btnShutter, refs.wheelHolder],
    true,
  );
  for (const hit of hits) {
    let obj: THREE.Object3D | null = hit.object;
    while (obj) {
      const ctrl = obj.userData?.control as 'drum' | 'gallery' | 'shutter' | 'wheel' | undefined;
      if (ctrl) return ctrl;
      obj = obj.parent;
    }
  }
  return null;
}

export function ThreeBottomDeck(props: ThreeBottomDeckProps) {
  const { skin, zoomLabel, latestThumb, countdown } = props;
  const deckId = useId();
  const [layoutSize, setLayoutSize] = useState({ width: 360, height: 146 });
  const [galleryRect, setGalleryRect] = useState<{ left: number; top: number; size: number } | null>(
    null,
  );

  useEffect(() => {
    let engine = bottomEngines.get(deckId);
    if (!engine) {
      const initAngle = getDrumAngleForLabel(props.zoomLabel);
      const initStep = getBlueStepIndex(
        props.blueValue,
        props.blueMin,
        props.blueMax,
        props.blueStep,
      );
      engine = {
        props,
        layoutSize,
        mounted: true,
        rafId: null,
        dirtyFrames: 3,
        sim: {
          wheelAngle: -initStep * WHEEL_STEP_RAD,
          wheelVelocity: 0,
          draggingWheel: false,
          atStopBoundary: false,
          needsSettle: false,
          lastWheelStep: initStep,
          drumAngle: initAngle,
          drumTargetAngle: initAngle,
          drumDragAccum: 0,
          draggingDrum: false,
          atDrumBoundary: false,
          lastPanY: 0,
          shutterPress: 0,
        },
        glRefs: null,
      };
      bottomEngines.set(deckId, engine);
    } else {
      engine.props = props;
      engine.layoutSize = layoutSize;
    }
  });

  // Reset blue wheel mechanical position cleanly when mode or range changes
  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    const curVal = engine.props.blueValue;
    const stepIdx = getBlueStepIndex(curVal, props.blueMin, props.blueMax, props.blueStep);
    engine.sim.lastWheelStep = stepIdx;
    engine.sim.wheelAngle = -stepIdx * WHEEL_STEP_RAD;
    engine.sim.wheelVelocity = 0;
    engine.sim.atStopBoundary = false;
  }, [deckId, props.blueKey, props.blueMin, props.blueMax, props.blueStep]);

  // Sync external stepper taps without fighting coasting inertia
  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    const stepIdx = getBlueStepIndex(props.blueValue, props.blueMin, props.blueMax, props.blueStep);
    if (
      !engine.sim.draggingWheel &&
      Math.abs(engine.sim.wheelVelocity) < 0.002 &&
      engine.sim.lastWheelStep !== stepIdx
    ) {
      engine.sim.lastWheelStep = stepIdx;
      engine.sim.wheelAngle = -stepIdx * WHEEL_STEP_RAD;
      engine.sim.atStopBoundary = false;
    }
  }, [deckId, props.blueValue, props.blueMin, props.blueMax, props.blueStep]);

  const updateGalleryOverlayRect = useCallback(
    (camera: THREE.PerspectiveCamera, width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const center = new THREE.Vector3(-2.42, -0.7, -0.18).project(camera);
      const edge = new THREE.Vector3(-2.42 + 0.48, -0.7, -0.18).project(camera);
      const cx = (center.x * 0.5 + 0.5) * width;
      const cy = (-center.y * 0.5 + 0.5) * height;
      const ex = (edge.x * 0.5 + 0.5) * width;
      const radiusPx = Math.abs(ex - cx);
      const size = Math.max(24, radiusPx * 2);
      setGalleryRect({
        left: cx - size / 2,
        top: cy - size / 2,
        size,
      });
    },
    [],
  );

  // Update drum target angle whenever zoomLabel changes
  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    const target = getDrumAngleForLabel(zoomLabel);
    const current = engine.sim.drumTargetAngle;
    let diff = (target - (current % (Math.PI * 2)) + Math.PI * 3) % (Math.PI * 2) - Math.PI;
    if (Math.abs(diff) < 0.001) diff = 0;
    engine.sim.drumTargetAngle = current + diff;
  }, [deckId, zoomLabel]);

  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
    if (props.isActive) {
      engine.glRefs?.scheduleLoop();
    }
  }, [
    deckId,
    props.isActive,
    props.skin,
    props.zoomLabel,
    props.isCapturing,
    props.blueKey,
    props.blueValue,
  ]);

  useEffect(() => {
    return subscribeChassisLight(() => {
      const engine = bottomEngines.get(deckId);
      if (engine?.props.isActive && engine.glRefs) {
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
        engine.glRefs.scheduleLoop();
      }
    });
  }, [deckId]);

  useEffect(() => {
    return () => {
      const engine = bottomEngines.get(deckId);
      if (engine) {
        engine.mounted = false;
        if (engine.rafId != null) {
          cancelAnimationFrame(engine.rafId);
          engine.rafId = null;
        }
        // Native GLView destroys EAGLContext on removeFromSuperview; avoid post-destroy GL delete calls
        engine.glRefs = null;
        bottomEngines.delete(deckId);
      }
    };
  }, [deckId]);

  // Keep materials synced with active skin
  useEffect(() => {
    const refs = bottomEngines.get(deckId)?.glRefs;
    if (!refs) return;

    refs.scene.background = new THREE.Color(skin.bodyBg);
    refs.chassisMat.color.set(skin.bodyBg);
    refs.chassisMat.metalness = skin.isMetallic ? 0.42 : 0.05;
    refs.chassisMat.roughness = skin.isMetallic ? 0.34 : 0.6;
    refs.chassisMat.needsUpdate = true;

    refs.pocketMat.color.set(skin.pocketDark);
    refs.pocketMat.needsUpdate = true;

    refs.wheelMat.color.set(skin.wheelVertical);
    refs.wheelMat.needsUpdate = true;

    refs.shutterBodyMat.color.set(skin.shutterCore);
    refs.shutterBodyMat.needsUpdate = true;

    const prevShutter = refs.shutterTex;
    const prevDrum = refs.drumTex;
    refs.shutterTex = createCircleCapTexture('plus', skin.shutterCore);
    refs.drumTex = createDrumLabelTexture(skin.accent);
    refs.shutterTopMat.map = refs.shutterTex;
    refs.shutterTopMat.needsUpdate = true;
    refs.drumMat.map = refs.drumTex;
    refs.drumMat.needsUpdate = true;
    prevShutter.dispose();
    prevDrum.dispose();
  }, [deckId, skin]);

  useEffect(() => {
    const refs = bottomEngines.get(deckId)?.glRefs;
    if (!refs) return;
    refs.fitCameraToPlate(refs.camera, PLATE_W, PLATE_H);
  }, [deckId, layoutSize.height, layoutSize.width]);

  const onContextCreate = useCallback(
    (gl: ExpoWebGLRenderingContext) => {
      const engine = bottomEngines.get(deckId);
      if (!engine) return;
      const cur = engine.props;
      const { renderer, scene, keyLight, fitCameraToPlate } = createExpoThreeRenderer(
        gl,
        cur.skin.bodyBg,
      );

      const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
      fitCameraToPlate(camera, PLATE_W, PLATE_H);
      updateGalleryOverlayRect(camera, engine.layoutSize.width, engine.layoutSize.height);

      const microGrainTex = createMicroGrainDataTexture();

      const chassisMat = new THREE.MeshStandardMaterial({
        color: cur.skin.bodyBg,
        roughness: cur.skin.isMetallic ? 0.32 : 0.56,
        metalness: cur.skin.isMetallic ? 0.45 : 0.06,
        bumpMap: microGrainTex,
        bumpScale: 0.008,
      });

      const pocketMat = new THREE.MeshStandardMaterial({
        color: cur.skin.pocketDark,
        roughness: 0.72,
        metalness: 0.04,
        bumpMap: microGrainTex,
        bumpScale: 0.01,
      });

      const shutterBodyMat = new THREE.MeshStandardMaterial({
        color: cur.skin.shutterCore,
        roughness: 0.26,
        metalness: 0.14,
      });

      const shutterTex = createCircleCapTexture('plus', cur.skin.shutterCore);
      const shutterTopMat = new THREE.MeshStandardMaterial({
        map: shutterTex,
        roughness: 0.26,
        metalness: 0.14,
      });

      const drumTex = createDrumLabelTexture(cur.skin.accent);
      const drumMat = new THREE.MeshStandardMaterial({
        map: drumTex,
        roughness: 0.26,
        metalness: 0.14,
      });

      const wheelMat = new THREE.MeshStandardMaterial({
        color: cur.skin.wheelVertical,
        metalness: 0.18,
        roughness: 0.28,
      });

      const chassisGroup = new THREE.Group();
      scene.add(chassisGroup);

      const plateShape = buildRoundedRectShape(PLATE_W, PLATE_H, 0.48);
      plateShape.holes.push(buildRoundedRectHole(-2.42, 0.72, 1.24, 0.96, 0.22));
      plateShape.holes.push(buildCircleHole(-2.42, -0.7, 0.56));
      plateShape.holes.push(buildCircleHole(0, 0, 1.22));
      plateShape.holes.push(buildRoundedRectHole(2.42, 0, 1.28, 2.48, 0.28));

      const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
        depth: 0.58,
        curveSegments: 24,
        bevelEnabled: true,
        bevelThickness: 0.09,
        bevelSize: 0.07,
        bevelSegments: 6,
      });
      plateGeo.translate(0, 0, -0.36);
      const plateMesh = new THREE.Mesh(plateGeo, chassisMat);
      chassisGroup.add(plateMesh);

      const drumFloor = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 0.18), pocketMat);
      drumFloor.position.set(-2.42, 0.72, -0.58);
      chassisGroup.add(drumFloor);

      const galleryFloorMat = new THREE.MeshStandardMaterial({
        color: 0x050608,
        roughness: 0.85,
        metalness: 0.05,
      });
      const galleryFloor = new THREE.Mesh(new THREE.CircleGeometry(0.62, 32), galleryFloorMat);
      galleryFloor.position.set(-2.42, -0.7, -0.2);
      chassisGroup.add(galleryFloor);

      const galleryHit = new THREE.Mesh(
        new THREE.CircleGeometry(0.65, 20),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      galleryHit.position.set(-2.42, -0.7, 0.32);
      galleryHit.userData = { control: 'gallery' };
      chassisGroup.add(galleryHit);

      const shutterFloor = new THREE.Mesh(new THREE.CircleGeometry(1.28, 36), pocketMat);
      shutterFloor.position.set(0, 0, -0.22);
      chassisGroup.add(shutterFloor);

      const rightFloor = new THREE.Mesh(new THREE.BoxGeometry(1.65, 2.8, 0.2), pocketMat);
      rightFloor.position.set(2.42, 0, -0.8);
      chassisGroup.add(rightFloor);

      const { group: btnShutter } = build3DCapCylinder(1.06, 0.42, shutterBodyMat, shutterTopMat, 0.11);
      btnShutter.position.set(0, 0, 0.14);
      btnShutter.userData = { control: 'shutter' };
      chassisGroup.add(btnShutter);

      const drumHolder = new THREE.Group();
      drumHolder.position.set(-2.42, 0.72, -0.22);
      drumHolder.userData = { control: 'drum' };
      scene.add(drumHolder);

      const drumGeo = new THREE.CylinderGeometry(0.6, 0.6, 1.08, 40, 1);
      const drumMesh = new THREE.Mesh(drumGeo, drumMat);
      drumMesh.rotation.set(0, 0, Math.PI / 2);
      drumHolder.add(drumMesh);

      const wheelHolder = new THREE.Group();
      wheelHolder.position.set(2.42, 0, -0.56);
      wheelHolder.userData = { control: 'wheel' };
      scene.add(wheelHolder);

      const gearGeo = buildCrispGearGeometry(1.12, 1.04, TEETH, 0.052);
      const wheelMesh = new THREE.Mesh(gearGeo, wheelMat);
      wheelMesh.rotation.set(0, Math.PI / 2, 0);
      wheelHolder.add(wheelMesh);

      const pipGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.06, 16);
      pipGeo.rotateX(Math.PI / 2);
      const pipMesh = new THREE.Mesh(
        pipGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.85, roughness: 0.2 }),
      );
      pipMesh.position.set(2.42 - 1.28 / 2 - 0.22, 0, 0.29);
      chassisGroup.add(pipMesh);

      const renderLoop = () => {
        const curEngine = bottomEngines.get(deckId);
        if (!curEngine || !curEngine.mounted || !curEngine.glRefs) return;
        curEngine.rafId = null;
        if (!curEngine.props.isActive || AppState.currentState !== 'active') return;

        const sim = curEngine.sim;
        const p = curEngine.props;
        const safeStep = Math.max(0.0001, p.blueStep);
        const maxSteps = Math.max(0, Math.round((p.blueMax - p.blueMin) / safeStep));
        const minWheelAngle = -maxSteps * WHEEL_STEP_RAD;
        const maxWheelAngle = 0;

        if (!sim.draggingWheel) {
          let next = sim.wheelAngle + sim.wheelVelocity;
          if (next >= maxWheelAngle) {
            if (sim.wheelVelocity > 0.02 && !sim.atStopBoundary) {
              sim.atStopBoundary = true;
              haptics.boundaryBump();
              soundEngine.playBoundaryThud();
            }
            next = maxWheelAngle;
            sim.wheelVelocity = 0;
          } else if (next <= minWheelAngle) {
            if (sim.wheelVelocity < -0.02 && !sim.atStopBoundary) {
              sim.atStopBoundary = true;
              haptics.boundaryBump();
              soundEngine.playBoundaryThud();
            }
            next = minWheelAngle;
            sim.wheelVelocity = 0;
          } else {
            sim.atStopBoundary = false;
            sim.wheelVelocity *= 0.9;
            if (Math.abs(sim.wheelVelocity) < 0.12) {
              const targetAngle = Math.max(
                minWheelAngle,
                Math.min(maxWheelAngle, Math.round(next / WHEEL_STEP_RAD) * WHEEL_STEP_RAD),
              );
              const diff = targetAngle - next;
              sim.wheelVelocity += diff * 0.16;
              sim.wheelVelocity *= 0.78;
              if (sim.needsSettle && Math.abs(diff) < 0.004 && Math.abs(sim.wheelVelocity) < 0.004) {
                sim.needsSettle = false;
                next = targetAngle;
                sim.wheelVelocity = 0;
                haptics.lightImpact();
              }
            }
          }
          sim.wheelAngle = next;
        }

        syncBottomWheelSteps(curEngine, sim.wheelVelocity);
        wheelHolder.rotation.x = sim.wheelAngle;

        const drumDiff = sim.drumTargetAngle - sim.drumAngle;
        sim.drumAngle += drumDiff * 0.22;
        drumHolder.rotation.x = sim.drumAngle;

        sim.shutterPress *= 0.8;
        const captureDrop = p.isCapturing ? 0.1 : 0;
        const shutterDeltaZ =
          0.14 - captureDrop - sim.shutterPress * 0.14 - btnShutter.position.z;
        btnShutter.position.z += shutterDeltaZ * 0.34;
        btnShutter.scale.set(
          1 + sim.shutterPress * 0.035,
          1 + sim.shutterPress * 0.035,
          1 - sim.shutterPress * 0.14,
        );

        const lv = getChassisLightSnapshot();
        const tx = 2.2 - lv.x * 2.4;
        const ty = 2.4 + lv.y * 2.0;
        const lightDx = tx - keyLight.position.x;
        const lightDy = ty - keyLight.position.y;
        keyLight.position.x += lightDx * 0.14;
        keyLight.position.y += lightDy * 0.14;

        try {
          renderer.render(scene, camera);
          gl.endFrameEXP();
        } catch {
          // ignore transient GL teardown frame
        }

        curEngine.dirtyFrames = Math.max(0, curEngine.dirtyFrames - 1);
        const stillAnimating =
          sim.draggingWheel ||
          sim.draggingDrum ||
          Math.abs(sim.wheelVelocity) > 0.0008 ||
          sim.needsSettle ||
          Math.abs(drumDiff) > 0.002 ||
          sim.shutterPress > 0.004 ||
          Math.abs(shutterDeltaZ) > 0.002 ||
          p.isCapturing ||
          Math.abs(lightDx) > 0.004 ||
          Math.abs(lightDy) > 0.004 ||
          curEngine.dirtyFrames > 0;
        if (stillAnimating && curEngine.mounted) {
          curEngine.rafId = requestAnimationFrame(renderLoop);
        }
      };

      const scheduleLoop = () => {
        const curEngine = bottomEngines.get(deckId);
        if (curEngine && curEngine.mounted && curEngine.rafId == null) {
          curEngine.rafId = requestAnimationFrame(renderLoop);
        }
      };

      engine.glRefs = {
        scene,
        camera,
        renderer,
        keyLight,
        fitCameraToPlate,
        chassisMat,
        pocketMat,
        wheelMat,
        shutterBodyMat,
        shutterTopMat,
        drumMat,
        shutterTex,
        drumTex,
        btnShutter,
        drumHolder,
        wheelHolder,
        galleryHit,
        raycaster: new THREE.Raycaster(),
        scheduleLoop,
      };

      renderLoop();
    },
    [deckId, updateGalleryOverlayRect],
  );

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .runOnJS(true)
      .minDistance(6)
      .onBegin((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        soundEngine.warmUp();
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        engine.sim.lastPanY = e.y;
        engine.sim.drumDragAccum = 0;
        engine.sim.atDrumBoundary = false;
        const hit = hitTestBottomDeck(engine, e.x, e.y);
        if (hit === 'drum') {
          engine.sim.draggingDrum = true;
          engine.sim.draggingWheel = false;
        } else if (hit === 'wheel' || e.x > engine.layoutSize.width * 0.68) {
          engine.sim.draggingWheel = true;
          engine.sim.wheelVelocity = 0;
          engine.sim.draggingDrum = false;
        } else {
          engine.sim.draggingDrum = false;
          engine.sim.draggingWheel = false;
        }
      })
      .onUpdate((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        const dy = e.y - engine.sim.lastPanY;
        engine.sim.lastPanY = e.y;
        const p = engine.props;

        if (engine.sim.draggingDrum) {
          engine.sim.drumDragAccum += dy;
          const canPrev = p.zoomIndex > 0;
          const canNext = p.zoomIndex < p.zoomCount - 1;
          if (engine.sim.drumDragAccum <= -22) {
            engine.sim.drumDragAccum = 0;
            if (canNext) {
              engine.sim.atDrumBoundary = false;
              haptics.lensDrumSnap();
              soundEngine.playDrumNotch();
              p.onNextZoom();
            } else if (!engine.sim.atDrumBoundary) {
              engine.sim.atDrumBoundary = true;
              haptics.boundaryBump();
              soundEngine.playBoundaryThud();
            }
          } else if (engine.sim.drumDragAccum >= 22) {
            engine.sim.drumDragAccum = 0;
            if (canPrev) {
              engine.sim.atDrumBoundary = false;
              haptics.lensDrumSnap();
              soundEngine.playDrumNotch();
              p.onPrevZoom();
            } else if (!engine.sim.atDrumBoundary) {
              engine.sim.atDrumBoundary = true;
              haptics.boundaryBump();
              soundEngine.playBoundaryThud();
            }
          } else if ((dy < 0 && canNext) || (dy > 0 && canPrev)) {
            engine.sim.drumAngle += dy * 0.008;
          }
          return;
        }

        if (!engine.sim.draggingWheel) return;
        engine.glRefs?.scheduleLoop();
        const safeStep = Math.max(0.0001, p.blueStep);
        const maxSteps = Math.max(0, Math.round((p.blueMax - p.blueMin) / safeStep));
        const minWheelAngle = -maxSteps * WHEEL_STEP_RAD;
        const maxWheelAngle = 0;
        const rawDelta = dy * 0.014;
        const delta = Math.max(-MAX_DRAG_WHEEL_STEP_RAD, Math.min(MAX_DRAG_WHEEL_STEP_RAD, rawDelta));
        const nextAngle = engine.sim.wheelAngle + delta;
        if (nextAngle >= maxWheelAngle || nextAngle <= minWheelAngle) {
          engine.sim.wheelAngle = Math.max(minWheelAngle, Math.min(maxWheelAngle, nextAngle));
          engine.sim.wheelVelocity = 0;
          syncBottomWheelSteps(engine, delta);
          if (!engine.sim.atStopBoundary) {
            engine.sim.atStopBoundary = true;
            haptics.boundaryBump();
            soundEngine.playBoundaryThud();
          }
        } else {
          engine.sim.atStopBoundary = false;
          engine.sim.wheelAngle = nextAngle;
          engine.sim.wheelVelocity = Math.max(
            -MAX_WHEEL_VEL_RAD,
            Math.min(MAX_WHEEL_VEL_RAD, delta * 0.65),
          );
          syncBottomWheelSteps(engine, delta);
        }
      })
      .onEnd((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        if (engine.sim.draggingWheel) {
          engine.sim.draggingWheel = false;
          const flick = Math.max(
            -MAX_WHEEL_VEL_RAD,
            Math.min(MAX_WHEEL_VEL_RAD, e.velocityY * 0.00016),
          );
          if (Math.abs(flick) > Math.abs(engine.sim.wheelVelocity)) {
            engine.sim.wheelVelocity = flick;
          }
        }
        engine.sim.draggingDrum = false;
      })
      .onFinalize(() => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        engine.sim.draggingWheel = false;
        engine.sim.draggingDrum = false;
      });

    const longPress = Gesture.LongPress()
      .runOnJS(true)
      .minDuration(420)
      .onStart((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        soundEngine.warmUp();
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        const hit = hitTestBottomDeck(engine, e.x, e.y);
        if (hit === 'gallery') {
          haptics.cameraFlip();
          soundEngine.playSwitch();
          engine.props.onLongPressGallery();
        }
      });

    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDuration(260)
      .onEnd((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        soundEngine.warmUp();
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        const hit = hitTestBottomDeck(engine, e.x, e.y);
        if (hit === 'shutter') {
          engine.sim.shutterPress = 1;
          haptics.shutterDown();
          engine.props.onPressShutter();
        } else if (hit === 'drum') {
          haptics.lensDrumSnap();
          soundEngine.playDrumNotch();
          engine.props.onNextZoom();
        } else if (hit === 'gallery') {
          haptics.buttonPressRelease();
          engine.props.onPressGallery();
        } else if (hit === 'wheel') {
          engine.props.onTapBlueMode();
        }
      });

    return Gesture.Race(pan, longPress, tap);
  }, [deckId]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.container}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) {
            setLayoutSize({ width, height });
            const refs = bottomEngines.get(deckId)?.glRefs;
            if (refs) {
              refs.fitCameraToPlate(refs.camera, PLATE_W, PLATE_H);
              updateGalleryOverlayRect(refs.camera, width, height);
            }
          }
        }}
      >
        <GLView
          style={styles.glView}
          msaaSamples={0}
          onContextCreate={onContextCreate}
        />

        {/* Live photo thumbnail projected cleanly inside the 3D beveled circular gallery socket */}
        {galleryRect && latestThumb ? (
          <View
            pointerEvents="none"
            style={[
              styles.galleryOverlay,
              {
                left: galleryRect.left,
                top: galleryRect.top,
                width: galleryRect.size,
                height: galleryRect.size,
                borderRadius: galleryRect.size / 2,
              },
            ]}
          >
            <Image source={{ uri: latestThumb }} style={styles.galleryImg} contentFit="cover" />
          </View>
        ) : null}

        {/* Optional countdown indicator centered over shutter button */}
        {countdown != null ? (
          <View pointerEvents="none" style={styles.countdownOverlay}>
            <Text style={styles.countdownText}>{countdown}</Text>
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    height: 146,
  },
  glView: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
  galleryOverlay: {
    position: 'absolute',
    overflow: 'hidden',
    backgroundColor: '#050608',
  },
  galleryImg: {
    width: '100%',
    height: '100%',
  },
  countdownOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countdownText: {
    color: '#FFFFFF',
    fontSize: 28,
    fontWeight: '900',
    backgroundColor: 'rgba(10, 22, 48, 0.72)',
    paddingHorizontal: 14,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: 'hidden',
  },
});
