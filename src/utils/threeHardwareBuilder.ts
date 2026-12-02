import type { ExpoWebGLRenderingContext } from 'expo-gl';
import { Platform } from 'react-native';
import * as THREE from 'three';

/**
 * Configure a lightweight, mobile-safe Three.js WebGLRenderer inside `expo-gl`
 * (avoids multi-pass float PMREM FBOs and oversized shadow maps that exhaust iOS EAGLContext RAM).
 */
export function createExpoThreeRenderer(
  gl: ExpoWebGLRenderingContext,
  backgroundHex: string,
): {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  keyLight: THREE.DirectionalLight;
  fitCameraToPlate: (
    camera: THREE.PerspectiveCamera,
    plateWidth: number,
    plateHeight: number,
  ) => void;
} {
  if (Platform.OS === 'ios') {
    const anyGl = gl as unknown as { createRenderbuffer?: () => WebGLRenderbuffer };
    if (!anyGl.createRenderbuffer) {
      anyGl.createRenderbuffer = () => ({}) as WebGLRenderbuffer;
    }
  }
  const origPixelStorei = gl.pixelStorei.bind(gl);
  gl.pixelStorei = ((pname: number, param: number | boolean) => {
    if (pname === 0x9240 || pname === 0x9241 || pname === 0x9243) return;
    origPixelStorei(pname, param);
  }) as typeof gl.pixelStorei;

  const width = Math.max(gl.drawingBufferWidth, 1);
  const height = Math.max(gl.drawingBufferHeight, 1);

  const mockCanvas = {
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    style: {},
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as HTMLCanvasElement;

  const renderer = new THREE.WebGLRenderer({
    canvas: mockCanvas,
    context: gl as unknown as WebGLRenderingContext,
    antialias: true,
    powerPreference: 'default',
  });
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(backgroundHex);

  // Studio 4-light rig (replaces float PMREM FBO allocation for rock-solid iOS/Android stability)
  const hemi = new THREE.HemisphereLight(0xfff5ee, 0x222530, 1.25);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfffaf2, 2.55);
  keyLight.position.set(2.2, 3.6, 4.8);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(512, 512);
  keyLight.shadow.camera.near = 1;
  keyLight.shadow.camera.far = 16;
  keyLight.shadow.camera.left = -4.2;
  keyLight.shadow.camera.right = 4.2;
  keyLight.shadow.camera.top = 2.6;
  keyLight.shadow.camera.bottom = -2.6;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.025;
  scene.add(keyLight);

  const topSoftbox = new THREE.DirectionalLight(0xffffff, 0.85);
  topSoftbox.position.set(0, 5.5, 4.0);
  scene.add(topSoftbox);

  const rimLight = new THREE.DirectionalLight(0x8be0ff, 0.9);
  rimLight.position.set(-3.6, -2.0, 2.8);
  scene.add(rimLight);

  const warmFill = new THREE.PointLight(0xffb48a, 1.1, 14);
  warmFill.position.set(-2.4, 1.6, 3.6);
  scene.add(warmFill);

  const fitCameraToPlate = (
    camera: THREE.PerspectiveCamera,
    plateWidth: number,
    plateHeight: number,
  ) => {
    const aspect = width / height;
    camera.aspect = aspect;
    const halfFovRad = THREE.MathUtils.degToRad(camera.fov / 2);
    const distH = plateHeight / 2 / Math.tan(halfFovRad);
    const distW = plateWidth / 2 / (Math.tan(halfFovRad) * aspect);
    const dist = Math.max(distH, distW) * 1.02;
    camera.position.set(0, 0.24, dist);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
  };

  return { renderer, scene, keyLight, fitCameraToPlate };
}

export function buildRoundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const hw = w / 2;
  const hh = h / 2;
  s.moveTo(-hw + r, -hh);
  s.lineTo(hw - r, -hh);
  s.absarc(hw - r, -hh + r, r, -Math.PI / 2, 0, false);
  s.lineTo(hw, hh - r);
  s.absarc(hw - r, hh - r, r, 0, Math.PI / 2, false);
  s.lineTo(-hw + r, hh);
  s.absarc(-hw + r, hh - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(-hw, -hh + r);
  s.absarc(-hw + r, -hh + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

export function buildRoundedRectHole(
  cx: number,
  cy: number,
  w: number,
  h: number,
  r: number,
): THREE.Path {
  const p = new THREE.Path();
  const hw = w / 2;
  const hh = h / 2;
  p.moveTo(cx - hw + r, cy - hh);
  p.lineTo(cx + hw - r, cy - hh);
  p.absarc(cx + hw - r, cy - hh + r, r, -Math.PI / 2, 0, false);
  p.lineTo(cx + hw, cy + hh - r);
  p.absarc(cx + hw - r, cy + hh - r, r, 0, Math.PI / 2, false);
  p.lineTo(cx - hw + r, cy + hh);
  p.absarc(cx - hw + r, cy + hh - r, r, Math.PI / 2, Math.PI, false);
  p.lineTo(cx - hw, cy - hh + r);
  p.absarc(cx - hw + r, cy - hh + r, r, Math.PI, Math.PI * 1.5, false);
  return p;
}

export function buildCircleHole(cx: number, cy: number, r: number): THREE.Path {
  const p = new THREE.Path();
  p.absarc(cx, cy, r, 0, Math.PI * 2, false);
  return p;
}

export function build3DCapCylinder(
  radius: number,
  height: number,
  bodyMat: THREE.Material,
  topMat?: THREE.Material,
  bevelRadius = 0.075,
): { group: THREE.Group; capMesh: THREE.Mesh | null } {
  const group = new THREE.Group();
  const bevelR = Math.min(bevelRadius, radius * 0.35);
  const bevelSteps = 12;
  const halfH = height / 2;

  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0, -halfH),
    new THREE.Vector2(radius * 1.035, -halfH),
    new THREE.Vector2(radius, halfH - bevelR),
  ];
  for (let i = 1; i <= bevelSteps; i++) {
    const a = (i / bevelSteps) * (Math.PI / 2);
    const rx = radius - bevelR + bevelR * Math.cos(a);
    const ry = halfH - bevelR + bevelR * Math.sin(a);
    pts.push(new THREE.Vector2(rx, ry));
  }
  pts.push(new THREE.Vector2(0, halfH));

  const bodyGeo = new THREE.LatheGeometry(pts, 64);
  bodyGeo.computeVertexNormals();
  const bodyMesh = new THREE.Mesh(bodyGeo, bodyMat);
  bodyMesh.rotation.x = Math.PI / 2;
  bodyMesh.castShadow = true;
  bodyMesh.receiveShadow = true;
  group.add(bodyMesh);

  let capMesh: THREE.Mesh | null = null;
  if (topMat && topMat !== bodyMat) {
    const capGeo = new THREE.CircleGeometry(radius - bevelR * 1.04, 48);
    capMesh = new THREE.Mesh(capGeo, topMat);
    capMesh.position.z = halfH + 0.002;
    capMesh.receiveShadow = true;
    group.add(capMesh);
  }

  return { group, capMesh };
}

export function buildCrispGearGeometry(
  radius: number,
  thickness: number,
  teeth = 28,
  toothDepth = 0.052,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const pts = teeth * 4;
  for (let i = 0; i < pts; i++) {
    const t = i / pts;
    const a = t * Math.PI * 2;
    const phase = i % 4;
    const r = phase === 1 || phase === 2 ? radius + toothDepth : radius - toothDepth * 0.35;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: 0.045,
    bevelSize: 0.035,
    bevelSegments: 2,
    curveSegments: 1,
  });
  geo.translate(0, 0, -thickness / 2);
  return geo;
}
