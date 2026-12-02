import { Accelerometer } from 'expo-sensors';
import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import type { CameraSkin } from '@/types/camera';

interface DynamicLightingChassisProps {
  skin: CameraSkin;
  children: React.ReactNode;
}

/**
 * Renders the 3D physical camera chassis with gyroscope/accelerometer-driven
 * dynamic specular highlights and bevel reflections as you tilt your phone.
 */
export function DynamicLightingChassis({ skin, children }: DynamicLightingChassisProps) {
  const tiltX = useSharedValue(0);
  const tiltY = useSharedValue(0);

  useEffect(() => {
    let sub: ReturnType<typeof Accelerometer.addListener> | null = null;
    Accelerometer.isAvailableAsync()
      .then((available) => {
        if (!available) return;
        Accelerometer.setUpdateInterval(60);
        sub = Accelerometer.addListener(({ x, y }) => {
          tiltX.value = withSpring(Math.max(-1, Math.min(1, x)), { damping: 20, stiffness: 120 });
          tiltY.value = withSpring(Math.max(-1, Math.min(1, y)), { damping: 20, stiffness: 120 });
        });
      })
      .catch(() => {});

    return () => {
      sub?.remove();
    };
  }, [tiltX, tiltY]);

  const sheenStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: tiltX.value * 45 },
      { translateY: tiltY.value * 25 },
      { rotate: `${tiltX.value * 8}deg` },
    ],
  }));

  return (
    <View style={[styles.container, { backgroundColor: skin.bodyBg }]}>
      {/* Dynamic specular light reflection driven by device tilt */}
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
      {children}
    </View>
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
