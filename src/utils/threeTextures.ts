import {
  AlphaType,
  ColorType,
  PaintStyle,
  Skia,
  type SkCanvas,
  type SkPaint,
  StrokeCap,
  StrokeJoin,
} from '@shopify/react-native-skia';
import * as THREE from 'three';

function drawSurfaceToDataTexture(
  width: number,
  height: number,
  draw: (canvas: SkCanvas) => void,
  srgb = true,
): THREE.DataTexture {
  const surface = Skia.Surface.MakeOffscreen(width, height);
  if (!surface) {
    const empty = new Uint8Array(width * height * 4);
    const tex = new THREE.DataTexture(empty, width, height, THREE.RGBAFormat);
    tex.needsUpdate = true;
    return tex;
  }

  let snapshot: ReturnType<typeof surface.makeImageSnapshot> | null = null;
  let data: Uint8Array;
  try {
    const canvas = surface.getCanvas();
    canvas.save();
    // Flip Y so Skia top-to-bottom pixels match OpenGL ES DataTexture (flipY = false) bottom-to-top UV space
    canvas.translate(0, height);
    canvas.scale(1, -1);
    draw(canvas);
    canvas.restore();

    surface.flush();
    snapshot = surface.makeImageSnapshot();
    const raw = snapshot.readPixels(0, 0, {
      width,
      height,
      colorType: ColorType.RGBA_8888,
      alphaType: AlphaType.Unpremul,
    });

    data =
      raw instanceof Uint8Array
        ? new Uint8Array(raw)
        : raw
          ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
          : new Uint8Array(width * height * 4);
  } finally {
    snapshot?.dispose();
    surface.dispose();
  }

  const tex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.flipY = false;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Draw crisp geometric rounded glyphs ('A', 'M', '0', '1', '2', '5', '8', '.') using pure Skia PathBuilder
 * so icons render identically across iOS and Android without relying on system font files.
 */
function drawGeometricGlyph(
  canvas: SkCanvas,
  paint: SkPaint,
  char: string,
  cx: number,
  cy: number,
  w: number,
  h: number,
) {
  const builder = Skia.PathBuilder.Make();
  const hw = w / 2;
  const hh = h / 2;

  switch (char) {
    case 'A': {
      builder.moveTo(cx - hw, cy + hh);
      builder.lineTo(cx, cy - hh);
      builder.lineTo(cx + hw, cy + hh);
      builder.moveTo(cx - hw * 0.56, cy + hh * 0.25);
      builder.lineTo(cx + hw * 0.56, cy + hh * 0.25);
      break;
    }
    case 'M': {
      builder.moveTo(cx - hw, cy + hh);
      builder.lineTo(cx - hw, cy - hh);
      builder.lineTo(cx, cy + hh * 0.12);
      builder.lineTo(cx + hw, cy - hh);
      builder.lineTo(cx + hw, cy + hh);
      break;
    }
    case '0': {
      canvas.drawRRect(
        Skia.RRectXY(Skia.XYWHRect(cx - hw, cy - hh, w, h), hw, hw),
        paint,
      );
      return;
    }
    case '1': {
      builder.moveTo(cx - hw * 0.48, cy - hh * 0.6);
      builder.lineTo(cx + hw * 0.06, cy - hh);
      builder.lineTo(cx + hw * 0.06, cy + hh);
      builder.moveTo(cx - hw * 0.55, cy + hh);
      builder.lineTo(cx + hw * 0.65, cy + hh);
      break;
    }
    case '2': {
      builder.moveTo(cx - hw * 0.85, cy - hh * 0.52);
      builder.cubicTo(
        cx - hw * 0.85,
        cy - hh * 1.05,
        cx + hw * 0.9,
        cy - hh * 1.05,
        cx + hw * 0.85,
        cy - hh * 0.35,
      );
      builder.cubicTo(
        cx + hw * 0.82,
        cy + hh * 0.1,
        cx - hw * 0.85,
        cy + hh * 0.65,
        cx - hw * 0.85,
        cy + hh,
      );
      builder.lineTo(cx + hw * 0.9, cy + hh);
      break;
    }
    case '5': {
      builder.moveTo(cx + hw * 0.82, cy - hh);
      builder.lineTo(cx - hw * 0.78, cy - hh);
      builder.lineTo(cx - hw * 0.82, cy - hh * 0.1);
      builder.cubicTo(
        cx + hw * 0.1,
        cy - hh * 0.32,
        cx + hw * 0.95,
        cy - hh * 0.05,
        cx + hw * 0.88,
        cy + hh * 0.55,
      );
      builder.cubicTo(
        cx + hw * 0.82,
        cy + hh * 1.08,
        cx - hw * 0.65,
        cy + hh * 1.08,
        cx - hw * 0.88,
        cy + hh * 0.65,
      );
      break;
    }
    case '8': {
      const rTop = hh * 0.46;
      const rBot = hh * 0.52;
      canvas.drawRRect(
        Skia.RRectXY(Skia.XYWHRect(cx - hw * 0.82, cy - hh, w * 0.82, rTop * 2), rTop, rTop),
        paint,
      );
      canvas.drawRRect(
        Skia.RRectXY(Skia.XYWHRect(cx - hw * 0.92, cy - hh * 0.04, w * 0.92, rBot * 2), rBot, rBot),
        paint,
      );
      return;
    }
    case '.': {
      const fill = paint.copy();
      fill.setStyle(PaintStyle.Fill);
      canvas.drawCircle(cx, cy + hh * 0.84, Math.max(3, paint.getStrokeWidth() * 0.65), fill);
      return;
    }
  }

  canvas.drawPath(builder.build(), paint);
}

export type CircleCapKind = 'sliders' | 'A' | 'M' | 'plus';

export function createCircleCapTexture(
  kind: CircleCapKind,
  bgHex: string,
  fgHex = '#FFFFFF',
  ringHex?: string,
): THREE.DataTexture {
  const size = 256;
  return drawSurfaceToDataTexture(size, size, (canvas) => {
    const bgPaint = Skia.Paint();
    bgPaint.setColor(Skia.Color(bgHex));
    canvas.drawRect(Skia.XYWHRect(0, 0, size, size), bgPaint);

    if (ringHex) {
      const ringPaint = Skia.Paint();
      ringPaint.setColor(Skia.Color(ringHex));
      ringPaint.setStyle(PaintStyle.Stroke);
      ringPaint.setStrokeWidth(7);
      ringPaint.setAntiAlias(true);
      canvas.drawCircle(128, 128, 106, ringPaint);
    }

    const stroke = Skia.Paint();
    stroke.setColor(Skia.Color(fgHex));
    stroke.setStyle(PaintStyle.Stroke);
    stroke.setStrokeWidth(kind === 'plus' ? (ringHex ? 16 : 22) : 16);
    stroke.setStrokeCap(StrokeCap.Round);
    stroke.setStrokeJoin(StrokeJoin.Round);
    stroke.setAntiAlias(true);

    const fill = Skia.Paint();
    fill.setColor(Skia.Color(fgHex));
    fill.setStyle(PaintStyle.Fill);
    fill.setAntiAlias(true);

    if (kind === 'sliders') {
      const builder = Skia.PathBuilder.Make();
      builder.moveTo(64, 96);
      builder.lineTo(192, 96);
      builder.moveTo(64, 160);
      builder.lineTo(192, 160);
      canvas.drawPath(builder.build(), stroke);
      canvas.drawCircle(104, 96, 17, fill);
      canvas.drawCircle(152, 160, 17, fill);
    } else if (kind === 'plus') {
      const builder = Skia.PathBuilder.Make();
      builder.moveTo(128, 74);
      builder.lineTo(128, 182);
      builder.moveTo(74, 128);
      builder.lineTo(182, 128);
      canvas.drawPath(builder.build(), stroke);
    } else {
      stroke.setStrokeWidth(20);
      drawGeometricGlyph(canvas, stroke, kind, 128, 128, 86, 102);
    }
  });
}

/**
 * Procedural red lens drum texture with crisp vertical knurling ribs and upright numerals
 * ('0.5', '1', '2', '5', '8') aligned to a horizontally mounted CylinderGeometry rotated Z = PI/2.
 */
export function createDrumLabelTexture(bgHex: string): THREE.DataTexture {
  const width = 1024;
  const height = 256;
  const labels = ['0.5', '1', '2', '5', '8'];

  return drawSurfaceToDataTexture(width, height, (canvas) => {
    const bgPaint = Skia.Paint();
    bgPaint.setColor(Skia.Color(bgHex));
    canvas.drawRect(Skia.XYWHRect(0, 0, width, height), bgPaint);

    const groovePaint = Skia.Paint();
    groovePaint.setColor(Skia.Color('rgba(0,0,0,0.22)'));
    for (let i = 0; i < 40; i++) {
      canvas.drawRect(Skia.XYWHRect(i * (width / 40), 0, 5, height), groovePaint);
    }

    const numPaint = Skia.Paint();
    numPaint.setColor(Skia.Color('#FFFFFF'));
    numPaint.setStyle(PaintStyle.Stroke);
    numPaint.setStrokeWidth(11);
    numPaint.setStrokeCap(StrokeCap.Round);
    numPaint.setStrokeJoin(StrokeJoin.Round);
    numPaint.setAntiAlias(true);

    labels.forEach((lbl, idx) => {
      const slotCenterX = ((idx + 0.5) / labels.length) * width;
      const slotCenterY = height / 2;

      canvas.save();
      canvas.translate(slotCenterX, slotCenterY);
      canvas.rotate(90, 0, 0);

      if (lbl === '0.5') {
        drawGeometricGlyph(canvas, numPaint, '0', -36, 0, 30, 52);
        drawGeometricGlyph(canvas, numPaint, '.', -12, 0, 10, 52);
        drawGeometricGlyph(canvas, numPaint, '5', 18, 0, 30, 52);
      } else {
        drawGeometricGlyph(canvas, numPaint, lbl, 0, 0, 36, 56);
      }

      canvas.restore();
    });
  });
}

/**
 * Pure procedural matte-resin grain DataTexture (zero canvas dependency).
 */
export function createMicroGrainDataTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  let seed = 1337;
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const v = 116 + (seed % 22);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 6);
  tex.needsUpdate = true;
  return tex;
}
