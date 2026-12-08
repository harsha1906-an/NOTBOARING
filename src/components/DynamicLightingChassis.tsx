import { Accelerometer } from 'expo-sensors';
import React, { createContext, useContext, useEffect, useState } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import type { CameraSkin } from '@/types/camera';

interface LightVector {
  x: number;
  y: number;
}

const ChassisLightContext = createContext<SharedValue<LightVector> | null>(null);
const liveLightSnapshot: LightVector = { x: -0.45, y: 0.72 };
const lightListeners = new Set<() => void>();

export function getChassisLightSnapshot(): LightVector {
  return liveLightSnapshot;
}

export function subscribeChassisLight(cb: () => void): () => void {
  lightListeners.add(cb);
  return () => {
    lightListeners.delete(cb);
  };
}

export function useChassisLight(): SharedValue<LightVector> {
  const ctx = useContext(ChassisLightContext);
  const fallback = useSharedValue<LightVector>({ x: -0.45, y: 0.72 });
  return ctx ?? fallback;
}

interface DynamicLightingChassisProps {
  skin: CameraSkin;
  isActive?: boolean;
  children: React.ReactNode;
}

/**
 * Renders the 3D physical camera chassis and provides an accelerometer-driven
 * studio light vector shared with all Skia 3D buttons, switches, and knurled dials.
 * Immediately stops CoreMotion polling in background/hibernation to eliminate battery drain.
 */
export function DynamicLightingChassis({
  skin,
  isActive = true,
  children,
}: DynamicLightingChassisProps) {
  const tiltX = useSharedValue(0);
  const tiltY = useSharedValue(0);
  const lightVecSV = useSharedValue<LightVector>({ x: -0.45, y: 0.72 });
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  const sensorsEnabled = appActive && isActive;

  useEffect(() => {
    if (!sensorsEnabled) {
      tiltX.set(0);
      tiltY.set(0);
      return;
    }

    let cancelled = false;
    let sub: ReturnType<typeof Accelerometer.addListener> | null = null;
    Accelerometer.isAvailableAsync()
      .then((available) => {
        if (!available || cancelled) return;
        Accelerometer.setUpdateInterval(450);
        sub = Accelerometer.addListener(({ x, y }) => {
          const cx = Math.max(-1, Math.min(1, x));
          const cy = Math.max(-1, Math.min(1, y));
          const nx = -0.45 + cx * 0.55;
          const ny = 0.72 - cy * 0.45;
          if (
            Math.abs(nx - liveLightSnapshot.x) < 0.14 &&
            Math.abs(ny - liveLightSnapshot.y) < 0.14
          ) {
            return;
          }
          tiltX.set(withSpring(cx, { damping: 24, stiffness: 120 }));
          tiltY.set(withSpring(cy, { damping: 24, stiffness: 120 }));
          liveLightSnapshot.x = nx;
          liveLightSnapshot.y = ny;
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      sub?.remove();
      sub = null;
    };
  }, [lightVecSV, sensorsEnabled, tiltX, tiltY]);

  const sheenStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tiltX.get() * 45 },
      { translateY: tiltY.get() * 25 },
      { rotate: `${tiltX.get() * 8}deg` },
    ],
  }));

  return (
    <ChassisLightContext.Provider value={lightVecSV}>
      <View style={[styles.container, { backgroundColor: skin.bodyBg }]}>
        {!skin.isMaterial ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.specularSheen,
              {
                backgroundColor: skin.isMetallic
                  ? 'rgba(255,255,255,0.16)'
                  : 'rgba(255,255,255,0.045)',
              },
              sheenStyle,
            ]}
          />
        ) : null}
        {children}
      </View>
    </ChassisLightContext.Provider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  specularSheen: {
    position: 'absolute',
    top: -120,
    left: -80,
    right: -80,
    height: 260,
    borderRadius: 180,
  },
});
