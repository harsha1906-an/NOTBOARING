import { Image } from 'expo-image';
import { type ExpoWebGLRenderingContext, GLView } from 'expo-gl';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AppState, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import * as THREE from 'three';
import { getChassisLightSnapshot } from '@/components/DynamicLightingChassis';
import { haptics } from '@/services/haptics';
import { triggerNativeDetent } from '@/services/nbTactile';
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
const DRAG_WHEEL_RAD_PER_PX = 0.022;
const WHEEL_DETENT_TRIGGER_RAD = WHEEL_STEP_RAD * 0.46;
const PLATE_W = 6.95;
const PLATE_H = 3.12;

function emitVernierStopFeedback(speedHint: number): void {
  if (!triggerNativeDetent('vernier', speedHint)) {
    haptics.vernierDialTick(speedHint);
    soundEngine.playVernierTick(speedHint);
  }
}

function advanceBottomWheelStops(
  engine: BottomDeckEngine,
  stepDeltaRad: number,
  speedHint: number,
): boolean {
  const sim = engine.sim;
  const p = engine.props;
  const safeStep = Math.max(0.0001, p.blueStep);
  const maxSteps = Math.max(0, Math.round((p.blueMax - p.blueMin) / safeStep));
  const minWheelAngle = -maxSteps * WHEEL_STEP_RAD;

  if (maxSteps <= 0) {
    sim.wheelDragOffsetRad = 0;
    sim.wheelAngle = 0;
    sim.wheelTargetAngle = 0;
    sim.wheelVelocity = 0;
    return false;
  }

  sim.wheelDragOffsetRad += stepDeltaRad;
  let stepped = 0;
  let hitBoundary = false;

  while (sim.wheelDragOffsetRad >= WHEEL_DETENT_TRIGGER_RAD) {
    if (sim.lastWheelStep < maxSteps) {
      sim.lastWheelStep += 1;
      sim.wheelDragOffsetRad -= WHEEL_STEP_RAD;
      stepped += 1;
    } else {
      sim.wheelDragOffsetRad = Math.min(sim.wheelDragOffsetRad, WHEEL_STEP_RAD * 0.14);
      sim.wheelVelocity = 0;
      hitBoundary = true;
      break;
    }
  }

  while (sim.wheelDragOffsetRad <= -WHEEL_DETENT_TRIGGER_RAD) {
    if (sim.lastWheelStep > 0) {
      sim.lastWheelStep -= 1;
      sim.wheelDragOffsetRad += WHEEL_STEP_RAD;
      stepped += 1;
    } else {
      sim.wheelDragOffsetRad = Math.max(sim.wheelDragOffsetRad, -WHEEL_STEP_RAD * 0.14);
      sim.wheelVelocity = 0;
      hitBoundary = true;
      break;
    }
  }

  if (stepped > 0) {
    sim.atStopBoundary = false;
    sim.lastCommittedAt = Date.now();
    const clickSpeed = Math.max(Math.abs(speedHint), stepped * 0.12);
    emitVernierStopFeedback(clickSpeed);
    const snapped = Math.max(p.blueMin, Math.min(p.blueMax, p.blueMin + sim.lastWheelStep * p.blueStep));
    p.onBlueChange(Number(snapped.toFixed(3)));
  }

  if (hitBoundary) {
    if (!sim.atStopBoundary) {
      sim.atStopBoundary = true;
      if (!triggerNativeDetent('boundary', 1)) {
        haptics.boundaryBump();
        soundEngine.playBoundaryThud();
      }
    }
  } else if (sim.lastWheelStep > 0 && sim.lastWheelStep < maxSteps) {
    sim.atStopBoundary = false;
  }

  const flex = Math.max(
    -WHEEL_STEP_RAD * 0.28,
    Math.min(WHEEL_STEP_RAD * 0.28, sim.wheelDragOffsetRad * 0.58),
  );
  sim.wheelTargetAngle = Math.max(
    minWheelAngle,
    Math.min(0, -(sim.lastWheelStep * WHEEL_STEP_RAD + flex)),
  );
  return stepped > 0;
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
    wheelTargetAngle: number;
    wheelDragOffsetRad: number;
    wheelVelocity: number;
    draggingWheel: boolean;
    atStopBoundary: boolean;
    lastWheelStep: number;
    lastCommittedAt: number;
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

function BottomDeckImpl(props: ThreeBottomDeckProps) {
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
          wheelTargetAngle: -initStep * WHEEL_STEP_RAD,
          wheelDragOffsetRad: 0,
          wheelVelocity: 0,
          draggingWheel: false,
          atStopBoundary: false,
          lastWheelStep: initStep,
          lastCommittedAt: 0,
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

  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    if (!props.isActive) {
      if (engine.rafId != null) {
        cancelAnimationFrame(engine.rafId);
        engine.rafId = null;
      }
      engine.sim.draggingWheel = false;
      engine.sim.draggingDrum = false;
      engine.sim.wheelVelocity = 0;
      return;
    }
    engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
    engine.glRefs?.scheduleLoop();
  }, [deckId, props.isActive]);

  // Reset blue wheel mechanical position cleanly when mode or range changes
  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    const curVal = engine.props.blueValue;
    const stepIdx = getBlueStepIndex(curVal, props.blueMin, props.blueMax, props.blueStep);
    engine.sim.lastWheelStep = stepIdx;
    engine.sim.wheelDragOffsetRad = 0;
    engine.sim.wheelTargetAngle = -stepIdx * WHEEL_STEP_RAD;
    engine.sim.wheelAngle = -stepIdx * WHEEL_STEP_RAD;
    engine.sim.wheelVelocity = 0;
    engine.sim.atStopBoundary = false;
    engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
    if (props.isActive) {
      engine.glRefs?.scheduleLoop();
    }
  }, [deckId, props.blueKey, props.blueMax, props.blueMin, props.blueStep, props.isActive]);

  // Sync external stepper taps without fighting active drag/coasting or recent local commits
  useEffect(() => {
    const engine = bottomEngines.get(deckId);
    if (!engine) return;
    const stepIdx = getBlueStepIndex(props.blueValue, props.blueMin, props.blueMax, props.blueStep);
    if (
      !engine.sim.draggingWheel &&
      Math.abs(engine.sim.wheelVelocity) < 0.002 &&
      Date.now() - engine.sim.lastCommittedAt > 180 &&
      engine.sim.lastWheelStep !== stepIdx
    ) {
      engine.sim.lastWheelStep = stepIdx;
      engine.sim.wheelDragOffsetRad = 0;
      engine.sim.wheelTargetAngle = -stepIdx * WHEEL_STEP_RAD;
      engine.sim.wheelAngle = -stepIdx * WHEEL_STEP_RAD;
      engine.sim.atStopBoundary = false;
      engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
      if (props.isActive) {
        engine.glRefs?.scheduleLoop();
      }
    }
  }, [deckId, props.blueMax, props.blueMin, props.blueStep, props.blueValue, props.isActive]);

  const updateGalleryOverlayRect = useCallback(
    (camera: THREE.PerspectiveCamera, width: number, height: number) => {
      if (width <= 0 || height <= 0) return;
      const isM3 = Boolean(skin.isMaterial);
      const gy = isM3 ? 0 : -0.7;
      const rad = isM3 ? 0.58 : 0.48;
      const center = new THREE.Vector3(-2.42, gy, -0.18).project(camera);
      const edge = new THREE.Vector3(-2.42 + rad, gy, -0.18).project(camera);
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
    [skin.isMaterial],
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
  ]);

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
    refs.chassisMat.color.set(skin.isMaterial ? (skin.m3DeckCard ?? skin.bodySurface) : skin.bodyBg);
    refs.chassisMat.metalness = skin.isMaterial ? 0.02 : (skin.isMetallic ? 0.42 : 0.05);
    refs.chassisMat.roughness = skin.isMaterial ? 0.72 : (skin.isMetallic ? 0.34 : 0.6);
    refs.chassisMat.needsUpdate = true;

    refs.pocketMat.color.set(skin.pocketDark);
    refs.pocketMat.needsUpdate = true;

    refs.wheelMat.color.set(skin.wheelVertical);
    refs.wheelMat.needsUpdate = true;

    refs.shutterBodyMat.color.set(skin.shutterCore);
    refs.shutterBodyMat.needsUpdate = true;

    const prevShutter = refs.shutterTex;
    const prevDrum = refs.drumTex;
    refs.shutterTex = skin.isMaterial
      ? createCircleCapTexture('plus', skin.shutterCore, skin.m3CreamText ?? '#1B1D13', skin.shutterRing)
      : createCircleCapTexture('plus', skin.shutterCore);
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

      const isM3 = Boolean(cur.skin.isMaterial);
      const chassisMat = new THREE.MeshStandardMaterial({
        color: isM3 ? (cur.skin.m3DeckCard ?? cur.skin.bodySurface) : cur.skin.bodyBg,
        roughness: isM3 ? 0.72 : (cur.skin.isMetallic ? 0.32 : 0.56),
        metalness: isM3 ? 0.02 : (cur.skin.isMetallic ? 0.45 : 0.06),
        bumpMap: microGrainTex,
        bumpScale: isM3 ? 0.002 : 0.008,
      });

      const pocketMat = new THREE.MeshStandardMaterial({
        color: cur.skin.pocketDark,
        roughness: 0.78,
        metalness: 0.04,
        bumpMap: microGrainTex,
        bumpScale: isM3 ? 0.003 : 0.01,
      });

      const shutterBodyMat = new THREE.MeshStandardMaterial({
        color: cur.skin.shutterCore,
        roughness: isM3 ? 0.36 : 0.26,
        metalness: isM3 ? 0.06 : 0.14,
      });

      const shutterTex = isM3
        ? createCircleCapTexture(
            'plus',
            cur.skin.shutterCore,
            cur.skin.m3CreamText ?? '#1B1D13',
            cur.skin.shutterRing,
          )
        : createCircleCapTexture('plus', cur.skin.shutterCore);
      const shutterTopMat = new THREE.MeshStandardMaterial({
        map: shutterTex,
        roughness: isM3 ? 0.36 : 0.26,
        metalness: isM3 ? 0.06 : 0.14,
      });

      const drumTex = createDrumLabelTexture(cur.skin.accent);
      const drumMat = new THREE.MeshStandardMaterial({
        map: drumTex,
        roughness: 0.26,
        metalness: 0.14,
      });

      const wheelMat = new THREE.MeshStandardMaterial({
        color: cur.skin.wheelVertical,
        metalness: isM3 ? 0.14 : 0.18,
        roughness: isM3 ? 0.34 : 0.28,
      });

      const chassisGroup = new THREE.Group();
      scene.add(chassisGroup);

      const plateShape = buildRoundedRectShape(PLATE_W, PLATE_H, isM3 ? 0.72 : 0.48);
      if (isM3) {
        plateShape.holes.push(buildRoundedRectHole(-2.42, 0, 1.32, 1.32, 0.34));
      } else {
        plateShape.holes.push(buildRoundedRectHole(-2.42, 0.72, 1.24, 0.96, 0.22));
        plateShape.holes.push(buildCircleHole(-2.42, -0.7, 0.56));
      }
      plateShape.holes.push(buildCircleHole(0, 0, 1.22));
      plateShape.holes.push(buildRoundedRectHole(2.42, 0, 1.28, 2.48, isM3 ? 0.64 : 0.28));

      const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
        depth: 0.58,
        curveSegments: isM3 ? 14 : 10,
        bevelEnabled: true,
        bevelThickness: isM3 ? 0.05 : 0.09,
        bevelSize: isM3 ? 0.04 : 0.07,
        bevelSegments: 2,
      });
      plateGeo.translate(0, 0, -0.36);
      const plateMesh = new THREE.Mesh(plateGeo, chassisMat);
      chassisGroup.add(plateMesh);

      const drumFloor = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.2, 0.18), pocketMat);
      drumFloor.position.set(-2.42, 0.72, -0.58);
      drumFloor.visible = !isM3;
      chassisGroup.add(drumFloor);

      const galleryFloorMat = new THREE.MeshStandardMaterial({
        color: 0x0b0c07,
        roughness: 0.85,
        metalness: 0.05,
      });
      const galleryFloor = isM3
        ? new THREE.Mesh(new THREE.BoxGeometry(1.38, 1.38, 0.16), galleryFloorMat)
        : new THREE.Mesh(new THREE.CircleGeometry(0.62, 32), galleryFloorMat);
      galleryFloor.position.set(-2.42, isM3 ? 0 : -0.7, -0.2);
      chassisGroup.add(galleryFloor);

      const galleryHit = isM3
        ? new THREE.Mesh(new THREE.PlaneGeometry(1.36, 1.36), new THREE.MeshBasicMaterial({ visible: false }))
        : new THREE.Mesh(new THREE.CircleGeometry(0.65, 20), new THREE.MeshBasicMaterial({ visible: false }));
      galleryHit.position.set(-2.42, isM3 ? 0 : -0.7, 0.32);
      galleryHit.userData = { control: 'gallery' };
      chassisGroup.add(galleryHit);

      const shutterFloor = new THREE.Mesh(new THREE.CircleGeometry(1.28, 36), pocketMat);
      shutterFloor.position.set(0, 0, -0.22);
      chassisGroup.add(shutterFloor);

      const rightFloor = new THREE.Mesh(new THREE.BoxGeometry(1.65, 2.8, 0.2), pocketMat);
      rightFloor.position.set(2.42, 0, -0.8);
      chassisGroup.add(rightFloor);

      const { group: btnShutter } = build3DCapCylinder(
        isM3 ? 1.12 : 1.06,
        0.42,
        shutterBodyMat,
        shutterTopMat,
        0.11,
      );
      btnShutter.position.set(0, 0, 0.14);
      btnShutter.userData = { control: 'shutter' };
      chassisGroup.add(btnShutter);

      const drumHolder = new THREE.Group();
      drumHolder.position.set(-2.42, 0.72, -0.22);
      drumHolder.userData = { control: 'drum' };
      drumHolder.visible = !isM3;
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
        new THREE.MeshStandardMaterial({
          color: isM3 ? cur.skin.wheelVertical : 0xffffff,
          metalness: isM3 ? 0.1 : 0.85,
          roughness: isM3 ? 0.35 : 0.2,
        }),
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

        if (!sim.draggingWheel) {
          if (Math.abs(sim.wheelVelocity) > 0.002) {
            advanceBottomWheelStops(curEngine, sim.wheelVelocity, sim.wheelVelocity);
            sim.wheelVelocity *= 0.92;
          } else {
            sim.wheelVelocity = 0;
            sim.wheelDragOffsetRad *= 0.65;
            if (Math.abs(sim.wheelDragOffsetRad) < 0.003) sim.wheelDragOffsetRad = 0;
          }
          const restFlex = Math.max(
            -WHEEL_STEP_RAD * 0.25,
            Math.min(WHEEL_STEP_RAD * 0.25, sim.wheelDragOffsetRad * 0.5),
          );
          sim.wheelTargetAngle = Math.max(
            minWheelAngle,
            Math.min(0, -(sim.lastWheelStep * WHEEL_STEP_RAD + restFlex)),
          );
        }

        const wheelDelta = sim.wheelTargetAngle - sim.wheelAngle;
        sim.wheelAngle += wheelDelta * (sim.draggingWheel ? 0.38 : 0.24);
        if (
          !sim.draggingWheel &&
          Math.abs(wheelDelta) < 0.001 &&
          Math.abs(sim.wheelVelocity) < 0.002
        ) {
          sim.wheelAngle = -sim.lastWheelStep * WHEEL_STEP_RAD;
          sim.wheelTargetAngle = sim.wheelAngle;
        }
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
          Math.abs(sim.wheelVelocity) > 0.002 ||
          Math.abs(wheelDelta) > 0.002 ||
          Math.abs(sim.wheelDragOffsetRad) > 0.004 ||
          Math.abs(drumDiff) > 0.002 ||
          sim.shutterPress > 0.004 ||
          Math.abs(shutterDeltaZ) > 0.002 ||
          p.isCapturing ||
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
      .minDistance(2)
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
          engine.glRefs?.scheduleLoop();
          engine.sim.drumDragAccum += dy;
          const canPrev = p.zoomIndex > 0;
          const canNext = p.zoomIndex < p.zoomCount - 1;
          if (engine.sim.drumDragAccum <= -16) {
            engine.sim.drumDragAccum = 0;
            if (canNext) {
              engine.sim.atDrumBoundary = false;
              if (!triggerNativeDetent('drum', 0.6)) {
                haptics.lensDrumSnap();
                soundEngine.playDrumNotch();
              }
              p.onNextZoom();
            } else if (!engine.sim.atDrumBoundary) {
              engine.sim.atDrumBoundary = true;
              if (!triggerNativeDetent('boundary', 1)) {
                haptics.boundaryBump();
                soundEngine.playBoundaryThud();
              }
            }
          } else if (engine.sim.drumDragAccum >= 16) {
            engine.sim.drumDragAccum = 0;
            if (canPrev) {
              engine.sim.atDrumBoundary = false;
              if (!triggerNativeDetent('drum', 0.6)) {
                haptics.lensDrumSnap();
                soundEngine.playDrumNotch();
              }
              p.onPrevZoom();
            } else if (!engine.sim.atDrumBoundary) {
              engine.sim.atDrumBoundary = true;
              if (!triggerNativeDetent('boundary', 1)) {
                haptics.boundaryBump();
                soundEngine.playBoundaryThud();
              }
            }
          } else if ((dy < 0 && canNext) || (dy > 0 && canPrev)) {
            engine.sim.drumAngle += dy * 0.01;
          }
          return;
        }

        if (!engine.sim.draggingWheel) return;
        engine.glRefs?.scheduleLoop();
        if (Math.abs(dy) < 0.05) return;
        // Dragging UP (dy < 0) advances parameter value upward (+1 stop)
        const stepDeltaRad = -dy * DRAG_WHEEL_RAD_PER_PX;
        advanceBottomWheelStops(engine, stepDeltaRad, stepDeltaRad);
      })
      .onEnd((e) => {
        const engine = bottomEngines.get(deckId);
        if (!engine) return;
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        if (engine.sim.draggingWheel) {
          engine.sim.draggingWheel = false;
          if (!engine.sim.atStopBoundary && Math.abs(e.velocityY) >= 180) {
            // Match Web UI smooth flick inertia (negative velocityY scrolls parameter scale upward)
            const flick = -e.velocityY * 0.00022;
            engine.sim.wheelVelocity = Math.max(-MAX_WHEEL_VEL_RAD, Math.min(MAX_WHEEL_VEL_RAD, flick));
          } else {
            engine.sim.wheelVelocity = 0;
            engine.sim.wheelDragOffsetRad = 0;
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
          if (!triggerNativeDetent('drum', 0.6)) {
            haptics.lensDrumSnap();
            soundEngine.playDrumNotch();
          }
          engine.props.onNextZoom();
        } else if (hit === 'gallery') {
          if (!triggerNativeDetent('switch', 0.4)) {
            haptics.buttonPressRelease();
          }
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

        {/* Live photo thumbnail projected cleanly inside the 3D gallery socket */}
        {galleryRect ? (
          <View
            pointerEvents="none"
            style={[
              styles.galleryOverlay,
              {
                left: galleryRect.left,
                top: galleryRect.top,
                width: galleryRect.size,
                height: galleryRect.size,
                borderRadius: skin.isMaterial ? galleryRect.size * 0.27 : galleryRect.size / 2,
                borderWidth: skin.isMaterial ? 2.5 : 0,
                borderColor: skin.isMaterial ? (skin.m3Cream ?? '#EAE3C7') : 'transparent',
              },
            ]}
          >
            {latestThumb ? (
              <Image source={{ uri: latestThumb }} style={styles.galleryImg} contentFit="cover" />
            ) : null}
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

export const ThreeBottomDeck = React.memo(BottomDeckImpl);
