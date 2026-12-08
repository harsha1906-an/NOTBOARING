import { type ExpoWebGLRenderingContext, GLView } from 'expo-gl';
import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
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
import { createCircleCapTexture, createMicroGrainDataTexture } from '@/utils/threeTextures';

interface ThreeTopDeckProps {
  skin: CameraSkin;
  isActive: boolean;
  lutIndex: number;
  lutCount: number;
  isManual: boolean;
  isRawSlideTop: boolean;
  onPressSliders: () => void;
  onToggleAutoManual: () => void;
  onLutIndexChange: (nextIdx: number) => void;
  onToggleRawSlide: (nextTop: boolean) => void;
}

const TEETH = 28;
const STEP_RAD = (Math.PI * 2) / TEETH;
const MAX_VEL_RAD = STEP_RAD * 0.72;
const DRAG_RAD_PER_PX = 0.021;
const DETENT_TRIGGER_RAD = STEP_RAD * 0.46;
const PLATE_W = 6.95;
const PLATE_H = 2.95;

function emitLutStopFeedback(speedHint: number): void {
  if (!triggerNativeDetent('lut', speedHint)) {
    haptics.lutDialTick(speedHint);
    soundEngine.playLutTick(speedHint);
  }
}

function advanceTopDetents(engine: TopDeckEngine, deltaRad: number, speedHint: number): boolean {
  const sim = engine.sim;
  const p = engine.props;
  const maxIdx = Math.max(0, p.lutCount - 1);
  if (maxIdx <= 0) {
    sim.dragOffsetRad = 0;
    sim.angle = 0;
    sim.velocity = 0;
    return false;
  }

  sim.dragOffsetRad += deltaRad;
  let stepped = 0;
  let hitBoundary = false;

  while (sim.dragOffsetRad >= DETENT_TRIGGER_RAD) {
    if (sim.lastDetentIdx < maxIdx) {
      sim.lastDetentIdx += 1;
      sim.dragOffsetRad -= STEP_RAD;
      stepped += 1;
    } else {
      sim.dragOffsetRad = Math.min(sim.dragOffsetRad, STEP_RAD * 0.14);
      sim.velocity = 0;
      hitBoundary = true;
      break;
    }
  }

  while (sim.dragOffsetRad <= -DETENT_TRIGGER_RAD) {
    if (sim.lastDetentIdx > 0) {
      sim.lastDetentIdx -= 1;
      sim.dragOffsetRad += STEP_RAD;
      stepped += 1;
    } else {
      sim.dragOffsetRad = Math.max(sim.dragOffsetRad, -STEP_RAD * 0.14);
      sim.velocity = 0;
      hitBoundary = true;
      break;
    }
  }

  if (stepped > 0) {
    sim.atStopBoundary = false;
    sim.lastCommittedAt = Date.now();
    const clickSpeed = Math.max(Math.abs(speedHint), stepped * 0.14);
    for (let i = 0; i < Math.min(4, stepped); i++) {
      if (i === 0) {
        emitLutStopFeedback(clickSpeed);
      } else {
        setTimeout(() => emitLutStopFeedback(clickSpeed), i * 10);
      }
    }
    if (sim.lastDetentIdx !== p.lutIndex) {
      p.onLutIndexChange(sim.lastDetentIdx);
    }
  }

  if (hitBoundary) {
    // End-of-gear simply stops at first/last LUT without a separate boundary thud sound
    sim.atStopBoundary = true;
  } else if (sim.lastDetentIdx > 0 && sim.lastDetentIdx < maxIdx) {
    sim.atStopBoundary = false;
  }

  const flex = Math.max(-STEP_RAD * 0.28, Math.min(STEP_RAD * 0.28, sim.dragOffsetRad * 0.58));
  sim.targetAngle = sim.lastDetentIdx * STEP_RAD + flex;
  return stepped > 0;
}

interface TopDeckEngine {
  props: ThreeTopDeckProps;
  layoutSize: { width: number; height: number };
  mounted: boolean;
  rafId: number | null;
  dirtyFrames: number;
  sim: {
    angle: number;
    targetAngle: number;
    dragOffsetRad: number;
    velocity: number;
    dragging: boolean;
    draggingSlide: boolean;
    atStopBoundary: boolean;
    lastDetentIdx: number;
    lastCommittedAt: number;
    lastPanX: number;
    slidersPress: number;
    autoPress: number;
    slideY: number;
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
    redBodyMat: THREE.MeshStandardMaterial;
    slidersTopMat: THREE.MeshStandardMaterial;
    autoTopMat: THREE.MeshStandardMaterial;
    slidersTex: THREE.DataTexture;
    autoATex: THREE.DataTexture;
    autoMTex: THREE.DataTexture;
    btnSliders: THREE.Group;
    btnAuto: THREE.Group;
    slidePuck: THREE.Group;
    slideHit: THREE.Mesh;
    wheelHolder: THREE.Group;
    raycaster: THREE.Raycaster;
    scheduleLoop: () => void;
  } | null;
}

const topEngines = new Map<string, TopDeckEngine>();

function hitTestTopDeck(
  engine: TopDeckEngine | undefined,
  localX: number,
  localY: number,
): 'sliders' | 'auto' | 'slide' | 'wheel' | null {
  if (!engine?.glRefs) return null;
  const { width, height } = engine.layoutSize;
  if (width <= 0 || height <= 0) return null;

  const ndc = new THREE.Vector2((localX / width) * 2 - 1, -(localY / height) * 2 + 1);
  const refs = engine.glRefs;
  refs.raycaster.setFromCamera(ndc, refs.camera);

  const hits = refs.raycaster.intersectObjects(
    [refs.btnSliders, refs.btnAuto, refs.slidePuck, refs.slideHit, refs.wheelHolder],
    true,
  );
  for (const hit of hits) {
    let obj: THREE.Object3D | null = hit.object;
    while (obj) {
      const ctrl = obj.userData?.control as 'sliders' | 'auto' | 'slide' | 'wheel' | undefined;
      if (ctrl) return ctrl;
      obj = obj.parent;
    }
  }
  return null;
}

function TopDeckImpl(props: ThreeTopDeckProps) {
  const { skin, isManual } = props;
  const deckId = useId();
  const [layoutSize, setLayoutSize] = useState({ width: 360, height: 138 });

  useEffect(() => {
    let engine = topEngines.get(deckId);
    const clampedIdx = Math.max(
      0,
      Math.min(Math.max(0, props.lutCount - 1), Math.round(props.lutIndex)),
    );
    if (!engine) {
      engine = {
        props,
        layoutSize,
        mounted: true,
        rafId: null,
        dirtyFrames: 3,
        sim: {
          angle: clampedIdx * STEP_RAD,
          targetAngle: clampedIdx * STEP_RAD,
          dragOffsetRad: 0,
          velocity: 0,
          dragging: false,
          draggingSlide: false,
          atStopBoundary: false,
          lastDetentIdx: clampedIdx,
          lastCommittedAt: 0,
          lastPanX: 0,
          slidersPress: 0,
          autoPress: 0,
          slideY: props.isRawSlideTop ? 0.56 : -0.56,
        },
        glRefs: null,
      };
      topEngines.set(deckId, engine);
    } else {
      engine.props = props;
      engine.layoutSize = layoutSize;
    }
  });

  useEffect(() => {
    const engine = topEngines.get(deckId);
    if (!engine || engine.props.lutCount <= 0) return;
    const clampedIdx = Math.max(0, Math.min(engine.props.lutCount - 1, Math.round(props.lutIndex)));
    // Only snap from outside (LUT drawer tap / settings) when user is not actively operating the dial
    if (
      !engine.sim.dragging &&
      Math.abs(engine.sim.velocity) < 0.002 &&
      Date.now() - engine.sim.lastCommittedAt > 180 &&
      engine.sim.lastDetentIdx !== clampedIdx
    ) {
      engine.sim.lastDetentIdx = clampedIdx;
      engine.sim.dragOffsetRad = 0;
      engine.sim.targetAngle = clampedIdx * STEP_RAD;
      engine.sim.angle = clampedIdx * STEP_RAD;
      engine.sim.velocity = 0;
      engine.sim.atStopBoundary = false;
      engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
      if (props.isActive) {
        engine.glRefs?.scheduleLoop();
      }
    }
  }, [deckId, props.isActive, props.lutCount, props.lutIndex]);

  useEffect(() => {
    const engine = topEngines.get(deckId);
    if (!engine) return;
    engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
    if (props.isActive) {
      engine.glRefs?.scheduleLoop();
    }
  }, [deckId, props.isActive, props.isRawSlideTop, props.isManual, props.skin]);

  useEffect(() => {
    const engine = topEngines.get(deckId);
    if (!engine) return;
    if (!props.isActive) {
      if (engine.rafId != null) {
        cancelAnimationFrame(engine.rafId);
        engine.rafId = null;
      }
      engine.sim.dragging = false;
      engine.sim.draggingSlide = false;
      engine.sim.velocity = 0;
      return;
    }
    engine.dirtyFrames = Math.max(engine.dirtyFrames, 2);
    engine.glRefs?.scheduleLoop();
  }, [deckId, props.isActive]);

  useEffect(() => {
    return () => {
      const engine = topEngines.get(deckId);
      if (engine) {
        engine.mounted = false;
        if (engine.rafId != null) {
          cancelAnimationFrame(engine.rafId);
          engine.rafId = null;
        }
        // Native GLView destroys EAGLContext on removeFromSuperview; avoid post-destroy GL delete calls
        engine.glRefs = null;
        topEngines.delete(deckId);
      }
    };
  }, [deckId]);

  // Sync textures/materials ONLY when skin changes (avoid GPU texture recreation on A/M toggle)
  useEffect(() => {
    const refs = topEngines.get(deckId)?.glRefs;
    if (!refs) return;

    const btnBg = skin.isMaterial ? (skin.m3TonalBtn ?? skin.bodyElevated) : skin.accent;
    const btnFg = skin.isMaterial ? (skin.m3Cream ?? skin.textPrimary) : '#FFFFFF';
    refs.scene.background = new THREE.Color(skin.bodyBg);
    refs.chassisMat.color.set(skin.isMaterial ? (skin.m3DeckCard ?? skin.bodySurface) : skin.bodyBg);
    refs.chassisMat.metalness = skin.isMaterial ? 0.02 : (skin.isMetallic ? 0.42 : 0.05);
    refs.chassisMat.roughness = skin.isMaterial ? 0.72 : (skin.isMetallic ? 0.34 : 0.6);
    refs.chassisMat.needsUpdate = true;

    refs.pocketMat.color.set(skin.pocketDark);
    refs.pocketMat.needsUpdate = true;

    refs.wheelMat.color.set(skin.wheelHorizontal);
    refs.wheelMat.needsUpdate = true;

    refs.redBodyMat.color.set(skin.accent);
    refs.redBodyMat.needsUpdate = true;

    const prevSliders = refs.slidersTex;
    const prevA = refs.autoATex;
    const prevM = refs.autoMTex;
    refs.slidersTex = createCircleCapTexture('sliders', btnBg, btnFg);
    refs.autoATex = createCircleCapTexture('A', btnBg, btnFg);
    refs.autoMTex = createCircleCapTexture('M', btnBg, btnFg);
    refs.slidersTopMat.map = refs.slidersTex;
    refs.slidersTopMat.needsUpdate = true;
    const curManual = topEngines.get(deckId)?.props.isManual ?? false;
    refs.autoTopMat.map = curManual ? refs.autoMTex : refs.autoATex;
    refs.autoTopMat.needsUpdate = true;
    prevSliders.dispose();
    prevA.dispose();
    prevM.dispose();
  }, [deckId, skin]);

  // Fast swap of existing A/M DataTexture with zero GPU allocation
  useEffect(() => {
    const refs = topEngines.get(deckId)?.glRefs;
    if (!refs) return;
    refs.autoTopMat.map = isManual ? refs.autoMTex : refs.autoATex;
    refs.autoTopMat.needsUpdate = true;
  }, [deckId, isManual]);

  useEffect(() => {
    const refs = topEngines.get(deckId)?.glRefs;
    if (!refs) return;
    refs.fitCameraToPlate(refs.camera, PLATE_W, PLATE_H);
  }, [deckId, layoutSize.height, layoutSize.width]);

  const onContextCreate = useCallback(
    (gl: ExpoWebGLRenderingContext) => {
      const engine = topEngines.get(deckId);
      if (!engine) return;
      const cur = engine.props;
      const { renderer, scene, keyLight, fitCameraToPlate } = createExpoThreeRenderer(
        gl,
        cur.skin.bodyBg,
      );

      const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
      fitCameraToPlate(camera, PLATE_W, PLATE_H);

      const microGrainTex = createMicroGrainDataTexture();

      const isM3 = Boolean(cur.skin.isMaterial);
      const btnBgHex = isM3 ? (cur.skin.m3TonalBtn ?? cur.skin.bodyElevated) : cur.skin.accent;
      const btnFgHex = isM3 ? (cur.skin.m3Cream ?? cur.skin.textPrimary) : '#FFFFFF';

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

      const redBodyMat = new THREE.MeshStandardMaterial({
        color: cur.skin.accent,
        roughness: isM3 ? 0.38 : 0.28,
        metalness: isM3 ? 0.04 : 0.1,
      });

      const capBodyMat = isM3
        ? new THREE.MeshStandardMaterial({
            color: btnBgHex,
            roughness: 0.46,
            metalness: 0.02,
          })
        : redBodyMat;

      const slidersTex = createCircleCapTexture('sliders', btnBgHex, btnFgHex);
      const autoATex = createCircleCapTexture('A', btnBgHex, btnFgHex);
      const autoMTex = createCircleCapTexture('M', btnBgHex, btnFgHex);

      const slidersTopMat = new THREE.MeshStandardMaterial({
        map: slidersTex,
        roughness: isM3 ? 0.46 : 0.28,
        metalness: isM3 ? 0.02 : 0.1,
      });

      const autoTopMat = new THREE.MeshStandardMaterial({
        map: cur.isManual ? autoMTex : autoATex,
        roughness: isM3 ? 0.46 : 0.28,
        metalness: isM3 ? 0.02 : 0.1,
      });

      const wheelMat = new THREE.MeshStandardMaterial({
        color: cur.skin.wheelHorizontal,
        metalness: isM3 ? 0.12 : 0.18,
        roughness: isM3 ? 0.34 : 0.28,
      });

      const chassisGroup = new THREE.Group();
      scene.add(chassisGroup);

      const holeW = isM3 ? 2.52 : 2.94;
      const holeH = isM3 ? 1.62 : 1.66;
      const holeR = isM3 ? 0.78 : 0.28;
      const plateShape = buildRoundedRectShape(PLATE_W, PLATE_H, isM3 ? 0.72 : 0.48);
      plateShape.holes.push(buildRoundedRectHole(0, 0, holeW, holeH, holeR));
      plateShape.holes.push(buildCircleHole(-2.42, 0.64, 0.54));
      plateShape.holes.push(buildCircleHole(-2.42, -0.64, 0.54));
      plateShape.holes.push(buildRoundedRectHole(2.42, 0, 1.08, 2.24, 0.54));

      const plateGeo = new THREE.ExtrudeGeometry(plateShape, {
        depth: 0.56,
        curveSegments: isM3 ? 14 : 10,
        bevelEnabled: true,
        bevelThickness: isM3 ? 0.05 : 0.09,
        bevelSize: isM3 ? 0.04 : 0.07,
        bevelSegments: 2,
      });
      plateGeo.translate(0, 0, -0.35);
      const plateMesh = new THREE.Mesh(plateGeo, chassisMat);
      chassisGroup.add(plateMesh);

      const centerFloor = new THREE.Mesh(new THREE.BoxGeometry(3.35, 2.05, 0.2), pocketMat);
      centerFloor.position.set(0, 0, -0.78);
      chassisGroup.add(centerFloor);

      const leftFloor = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.55, 0.16), pocketMat);
      leftFloor.position.set(-2.42, 0, -0.18);
      chassisGroup.add(leftFloor);

      const rightFloor = new THREE.Mesh(new THREE.BoxGeometry(1.4, 2.55, 0.16), pocketMat);
      rightFloor.position.set(2.42, 0, -0.18);
      chassisGroup.add(rightFloor);

      const { group: btnSliders } = build3DCapCylinder(0.45, 0.34, capBodyMat, slidersTopMat, 0.075);
      btnSliders.position.set(-2.42, 0.64, 0.14);
      btnSliders.userData = { control: 'sliders' };
      chassisGroup.add(btnSliders);

      const { group: btnAuto } = build3DCapCylinder(0.45, 0.34, capBodyMat, autoTopMat, 0.075);
      btnAuto.position.set(-2.42, -0.64, 0.14);
      btnAuto.userData = { control: 'auto' };
      chassisGroup.add(btnAuto);

      const { group: slidePuck } = build3DCapCylinder(0.45, 0.36, redBodyMat, undefined, 0.08);
      slidePuck.position.set(2.42, engine.sim.slideY, 0.14);
      slidePuck.userData = { control: 'slide' };
      chassisGroup.add(slidePuck);

      const slideHit = new THREE.Mesh(
        new THREE.PlaneGeometry(1.25, 2.35),
        new THREE.MeshBasicMaterial({ visible: false }),
      );
      slideHit.position.set(2.42, 0, 0.3);
      slideHit.userData = { control: 'slide' };
      chassisGroup.add(slideHit);

      const pipGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.06, 16);
      pipGeo.rotateX(Math.PI / 2);
      const pipMesh = new THREE.Mesh(
        pipGeo,
        new THREE.MeshStandardMaterial({
          color: isM3 ? cur.skin.wheelHorizontal : 0xffffff,
          metalness: isM3 ? 0.1 : 0.85,
          roughness: isM3 ? 0.35 : 0.2,
        }),
      );
      pipMesh.position.set(0, holeH / 2 + 0.27, 0.29);
      chassisGroup.add(pipMesh);

      const wheelHolder = new THREE.Group();
      wheelHolder.position.set(0, 0, isM3 ? -0.52 : -0.56);
      wheelHolder.userData = { control: 'wheel' };
      scene.add(wheelHolder);

      const gearGeo = buildCrispGearGeometry(isM3 ? 1.22 : 1.18, isM3 ? 1.50 : 1.44, TEETH, 0.054);
      const wheelMesh = new THREE.Mesh(gearGeo, wheelMat);
      wheelMesh.rotation.set(Math.PI / 2, 0, 0);
      wheelHolder.add(wheelMesh);

      const renderLoop = () => {
        const curEngine = topEngines.get(deckId);
        if (!curEngine || !curEngine.mounted || !curEngine.glRefs) return;
        curEngine.rafId = null;
        if (!curEngine.props.isActive || AppState.currentState !== 'active') return;

        const sim = curEngine.sim;
        const p = curEngine.props;
        const maxIdx = Math.max(0, p.lutCount - 1);
        const maxAngle = maxIdx * STEP_RAD;

        if (!sim.dragging) {
          if (Math.abs(sim.velocity) > 0.002) {
            advanceTopDetents(curEngine, sim.velocity, sim.velocity);
            sim.velocity *= 0.86;
          } else {
            sim.velocity = 0;
            sim.dragOffsetRad *= 0.65;
            if (Math.abs(sim.dragOffsetRad) < 0.003) sim.dragOffsetRad = 0;
          }
          const restFlex = Math.max(
            -STEP_RAD * 0.25,
            Math.min(STEP_RAD * 0.25, sim.dragOffsetRad * 0.5),
          );
          sim.targetAngle = Math.max(0, Math.min(maxAngle, sim.lastDetentIdx * STEP_RAD + restFlex));
        }

        const angleDelta = sim.targetAngle - sim.angle;
        sim.angle += angleDelta * (sim.dragging ? 0.62 : 0.42);
        if (!sim.dragging && Math.abs(angleDelta) < 0.001 && Math.abs(sim.velocity) < 0.002) {
          sim.angle = sim.lastDetentIdx * STEP_RAD;
          sim.targetAngle = sim.angle;
        }

        wheelHolder.rotation.y = sim.angle;

        sim.slidersPress *= 0.82;
        btnSliders.position.z += (0.14 - sim.slidersPress * 0.12 - btnSliders.position.z) * 0.32;
        btnSliders.scale.set(1 + sim.slidersPress * 0.04, 1 + sim.slidersPress * 0.04, 1 - sim.slidersPress * 0.12);

        sim.autoPress *= 0.82;
        const autoRestZ = p.isManual ? 0.08 : 0.14;
        btnAuto.position.z += (autoRestZ - sim.autoPress * 0.12 - btnAuto.position.z) * 0.32;
        btnAuto.scale.set(1 + sim.autoPress * 0.04, 1 + sim.autoPress * 0.04, 1 - sim.autoPress * 0.12);

        const targetSlideY = p.isRawSlideTop ? 0.56 : -0.56;
        const slideDelta = targetSlideY - sim.slideY;
        sim.slideY += slideDelta * 0.26;
        slidePuck.position.y = sim.slideY;
        const stretch = Math.min(0.12, Math.abs(slideDelta) * 0.14);
        slidePuck.scale.set(1 - stretch * 0.45, 1 + stretch, 1);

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
          sim.dragging ||
          Math.abs(sim.velocity) > 0.002 ||
          Math.abs(angleDelta) > 0.002 ||
          Math.abs(sim.dragOffsetRad) > 0.004 ||
          sim.slidersPress > 0.004 ||
          sim.autoPress > 0.004 ||
          Math.abs(slideDelta) > 0.002 ||
          curEngine.dirtyFrames > 0;
        if (stillAnimating && curEngine.mounted) {
          curEngine.rafId = requestAnimationFrame(renderLoop);
        }
      };

      const scheduleLoop = () => {
        const curEngine = topEngines.get(deckId);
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
        redBodyMat,
        slidersTopMat,
        autoTopMat,
        slidersTex,
        autoATex,
        autoMTex,
        btnSliders,
        btnAuto,
        slidePuck,
        slideHit,
        wheelHolder,
        raycaster: new THREE.Raycaster(),
        scheduleLoop,
      };

      renderLoop();
    },
    [deckId],
  );

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .runOnJS(true)
      .minDistance(2)
      .onBegin((e) => {
        const engine = topEngines.get(deckId);
        if (!engine) return;
        soundEngine.warmUp();
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        engine.sim.lastPanX = e.x;
        const hit = hitTestTopDeck(engine, e.x, e.y);
        if (hit === 'slide') {
          engine.sim.draggingSlide = true;
          engine.sim.dragging = false;
        } else if (hit === 'wheel' || hit == null) {
          engine.sim.draggingSlide = false;
          engine.sim.dragging = true;
          engine.sim.velocity = 0;
        } else {
          engine.sim.draggingSlide = false;
          engine.sim.dragging = false;
        }
      })
      .onUpdate((e) => {
        const engine = topEngines.get(deckId);
        if (!engine) return;
        if (engine.sim.draggingSlide) {
          if (Math.abs(e.translationY) > 12) {
            const wantTop = e.translationY < 0;
            if (wantTop !== engine.props.isRawSlideTop) {
              if (!triggerNativeDetent('switch', wantTop ? 0.8 : 0.4)) {
                haptics.slideSwitch(wantTop);
                soundEngine.playSwitch();
              }
              engine.props.onToggleRawSlide(wantTop);
            }
          }
          return;
        }
        if (!engine.sim.dragging) return;
        engine.glRefs?.scheduleLoop();
        const dx = e.x - engine.sim.lastPanX;
        engine.sim.lastPanX = e.x;
        if (Math.abs(dx) < 0.05) return;
        const rawDelta = dx * DRAG_RAD_PER_PX;
        advanceTopDetents(engine, rawDelta, rawDelta);
      })
      .onEnd((e) => {
        const engine = topEngines.get(deckId);
        if (!engine) return;
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        if (engine.sim.dragging) {
          engine.sim.dragging = false;
          // Only coast after an explicit fast flick; deliberate hold-and-rotate stops lock cleanly onto current tooth
          if (!engine.sim.atStopBoundary && Math.abs(e.velocityX) >= 260) {
            engine.sim.velocity = Math.max(-MAX_VEL_RAD, Math.min(MAX_VEL_RAD, e.velocityX * 0.00018));
          } else {
            engine.sim.velocity = 0;
            engine.sim.dragOffsetRad = 0;
          }
        }
        engine.sim.draggingSlide = false;
      })
      .onFinalize(() => {
        const engine = topEngines.get(deckId);
        if (engine) {
          engine.sim.dragging = false;
          engine.sim.draggingSlide = false;
        }
      });

    const tap = Gesture.Tap()
      .runOnJS(true)
      .maxDuration(260)
      .onEnd((e) => {
        const engine = topEngines.get(deckId);
        if (!engine) return;
        soundEngine.warmUp();
        engine.dirtyFrames = Math.max(engine.dirtyFrames, 3);
        engine.glRefs?.scheduleLoop();
        const hit = hitTestTopDeck(engine, e.x, e.y);
        if (hit === 'sliders') {
          engine.sim.slidersPress = 1;
          if (!triggerNativeDetent('switch', 0.4)) {
            haptics.buttonPressRelease();
            soundEngine.playSwitch();
          }
          engine.props.onPressSliders();
        } else if (hit === 'auto') {
          engine.sim.autoPress = 1;
          if (!triggerNativeDetent(engine.props.isManual ? 'switch' : 'success', 0.7)) {
            haptics.modeToggle(!engine.props.isManual);
            soundEngine.playSwitch();
          }
          engine.props.onToggleAutoManual();
        } else if (hit === 'slide') {
          const nextTop = !engine.props.isRawSlideTop;
          if (!triggerNativeDetent('switch', nextTop ? 0.8 : 0.4)) {
            haptics.slideSwitch(nextTop);
            soundEngine.playSwitch();
          }
          engine.props.onToggleRawSlide(nextTop);
        }
      });

    return Gesture.Exclusive(pan, tap);
  }, [deckId]);

  return (
    <GestureDetector gesture={gesture}>
      <View
        style={styles.container}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) {
            setLayoutSize({ width, height });
          }
        }}
      >
        <GLView
          style={styles.glView}
          msaaSamples={0}
          onContextCreate={onContextCreate}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    height: 136,
  },
  glView: {
    flex: 1,
    width: '100%',
    height: '100%',
  },
});

export const ThreeTopDeck = React.memo(TopDeckImpl);
