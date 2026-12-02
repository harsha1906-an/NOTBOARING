import { Canvas, RoundedRect } from '@shopify/react-native-skia';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import type { GridMode } from '@/types/camera';

export function CompositionGrid({ mode }: { mode: GridMode }) {
  if (mode === 'off') return null;

  if (mode === 'crosshair') {
    return (
      <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <View style={[styles.crossH, styles.line]} />
        <View style={[styles.crossV, styles.line]} />
        <View style={styles.centerRing} />
      </View>
    );
  }

  if (mode === 'square') {
    return (
      <View pointerEvents="none" style={styles.squareContainer}>
        <View style={styles.squareFrame} />
      </View>
    );
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={[styles.hLine, { top: '33.33%' }]} />
      <View style={[styles.hLine, { top: '66.66%' }]} />
      <View style={[styles.vLine, { left: '33.33%' }]} />
      <View style={[styles.vLine, { left: '66.66%' }]} />
    </View>
  );
}

interface LiveHistogramProps {
  bins: number[];
  accentColor: string;
}

export function LiveHistogram({ bins, accentColor }: LiveHistogramProps) {
  const width = 92;
  const height = 34;
  const count = Math.max(1, bins.length);
  const gap = 1.5;
  const barW = (width - gap * (count - 1)) / count;

  return (
    <View style={styles.histBox} pointerEvents="none">
      <Canvas style={{ width, height }}>
        {bins.map((val, i) => {
          const clamped = Math.max(0.06, Math.min(1, val));
          const barH = clamped * (height - 4);
          const isHighlightClip = i >= count - 2 && clamped > 0.72;
          return (
            <RoundedRect
              key={i}
              x={i * (barW + gap)}
              y={height - barH - 2}
              width={barW}
              height={barH}
              r={1}
              color={isHighlightClip ? '#FF453A' : i > count * 0.75 ? accentColor : 'rgba(255,255,255,0.82)'}
            />
          );
        })}
      </Canvas>
    </View>
  );
}

interface FocusReticleProps {
  point: { x: number; y: number; key: number } | null;
  accentColor: string;
}

export function FocusReticle({ point, accentColor }: FocusReticleProps) {
  const animStyle = useAnimatedStyle(() => {
    if (!point) return { opacity: 0 };
    return {
      opacity: withSequence(
        withTiming(1, { duration: 90 }),
        withTiming(0.85, { duration: 400 }),
        withTiming(0, { duration: 600 }),
      ),
      transform: [
        {
          scale: withSequence(
            withTiming(1.35, { duration: 0 }),
            withSpring(1, { damping: 14, stiffness: 260 }),
          ),
        },
      ],
    };
  }, [point?.key]);

  if (!point) return null;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.reticle,
        {
          left: point.x - 28,
          top: point.y - 28,
          borderColor: accentColor,
        },
        animStyle,
      ]}
    >
      <View style={[styles.reticleDot, { backgroundColor: accentColor }]} />
    </Animated.View>
  );
}

export function ShutterCurtainOverlay({ triggerKey }: { triggerKey: number }) {
  const blackout = useSharedValue(0);
  const bloom = useSharedValue(0);

  useEffect(() => {
    if (triggerKey <= 0) return;
    blackout.set(
      withSequence(
        withTiming(0.92, { duration: 28 }),
        withTiming(0, { duration: 68 }),
      ),
    );
    bloom.set(
      withDelay(
        34,
        withSequence(
          withTiming(0.32, { duration: 22 }),
          withTiming(0, { duration: 110 }),
        ),
      ),
    );
  }, [blackout, bloom, triggerKey]);

  const blackStyle = useAnimatedStyle(() => ({
    opacity: blackout.get(),
  }));
  const bloomStyle = useAnimatedStyle(() => ({
    opacity: bloom.get(),
  }));

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Animated.View style={[styles.curtainBlack, blackStyle]} />
      <Animated.View style={[styles.curtainBloom, bloomStyle]} />
    </View>
  );
}

/**
 * Illuminated precision caliper scale bar shown along the manual dock / HUD while adjusting controls.
 */
export function VernierScaleHud({
  normValue,
  accentColor,
}: {
  normValue: number;
  accentColor: string;
}) {
  const clamped = Math.max(0, Math.min(1, normValue));
  const needleX = useSharedValue(clamped);

  useEffect(() => {
    needleX.set(withSpring(clamped, { damping: 18, stiffness: 360 }));
  }, [clamped, needleX]);

  const needleStyle = useAnimatedStyle(() => ({
    left: `${needleX.get() * 100}%`,
  }));

  return (
    <View pointerEvents="none" style={styles.vernierWrap}>
      <View style={styles.vernierTrack}>
        {Array.from({ length: 21 }).map((_, idx) => {
          const isMajor = idx % 5 === 0;
          return (
            <View
              key={idx}
              style={[
                styles.vernierTick,
                {
                  height: isMajor ? 10 : 5,
                  opacity: isMajor ? 0.72 : 0.34,
                },
              ]}
            />
          );
        })}
        <Animated.View
          style={[
            styles.vernierNeedle,
            { backgroundColor: accentColor },
            needleStyle,
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  line: {
    backgroundColor: 'rgba(255,255,255,0.38)',
  },
  hLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  vLine: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(255,255,255,0.34)',
  },
  crossH: {
    position: 'absolute',
    top: '50%',
    left: '44%',
    right: '44%',
    height: 1.5,
  },
  crossV: {
    position: 'absolute',
    left: '50%',
    top: '44%',
    bottom: '44%',
    width: 1.5,
  },
  centerRing: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    width: 24,
    height: 24,
    marginLeft: -12,
    marginTop: -12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.45)',
  },
  squareContainer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  squareFrame: {
    width: '88%',
    aspectRatio: 1,
    borderWidth: 1.5,
    borderColor: 'rgba(255,255,255,0.45)',
    borderRadius: 6,
  },
  histBox: {
    backgroundColor: 'rgba(8, 9, 12, 0.68)',
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  reticle: {
    position: 'absolute',
    width: 56,
    height: 56,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  reticleDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  curtainBlack: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#050608',
  },
  curtainBloom: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#FFF7ED',
  },
  vernierWrap: {
    paddingHorizontal: 6,
    paddingTop: 2,
  },
  vernierTrack: {
    height: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    position: 'relative',
  },
  vernierTick: {
    width: 1.5,
    borderRadius: 1,
    backgroundColor: '#FFFFFF',
  },
  vernierNeedle: {
    position: 'absolute',
    width: 3,
    height: 14,
    borderRadius: 1.5,
    marginLeft: -1.5,
  },
});
