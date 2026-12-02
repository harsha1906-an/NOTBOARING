import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';

interface ShutterButtonProps {
  skin: CameraSkin;
  isCapturing: boolean;
  countdown: number | null;
  onPress: () => void;
}

export function ShutterButton({
  skin,
  isCapturing,
  countdown,
  onPress,
}: ShutterButtonProps) {
  const depth = useSharedValue(0);

  const plungerStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: depth.value * 4 },
      { scale: 1 - depth.value * 0.07 },
    ],
  }));

  return (
    <Pressable
      disabled={isCapturing}
      onPressIn={() => {
        depth.value = withSpring(1, { damping: 18, stiffness: 500 });
        haptics.shutterPress();
      }}
      onPressOut={() => {
        depth.value = withSpring(0, { damping: 14, stiffness: 320 });
      }}
      onPress={() => {
        soundEngine.playShutter();
        onPress();
      }}
      accessibilityLabel="Capture Photo"
    >
      <View
        style={[
          styles.outerCollar,
          {
            backgroundColor: skin.shutterRing,
            borderTopColor: skin.bodyBevelLight,
            borderBottomColor: skin.bodyBevelDark,
          },
        ]}
      >
        <View style={styles.recessedWell}>
          <Animated.View
            style={[
              styles.plunger,
              {
                backgroundColor: skin.shutterCore,
                borderTopColor: 'rgba(255,255,255,0.45)',
                borderBottomColor: 'rgba(0,0,0,0.45)',
              },
              plungerStyle,
            ]}
          >
            {/* Subtle concave center highlight */}
            <View style={styles.innerCap}>
              {isCapturing ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : countdown != null && countdown > 0 ? (
                <Text style={styles.countdownText}>{countdown}</Text>
              ) : (
                <View style={[styles.centerDot, { backgroundColor: skin.ledColor }]} />
              )}
            </View>
          </Animated.View>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  outerCollar: {
    width: 84,
    height: 84,
    borderRadius: 42,
    padding: 6,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 2,
    borderBottomWidth: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.6,
    shadowRadius: 10,
    elevation: 12,
  },
  recessedWell: {
    width: '100%',
    height: '100%',
    borderRadius: 38,
    backgroundColor: '#090A0D',
    padding: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plunger: {
    width: '100%',
    height: '100%',
    borderRadius: 34,
    borderTopWidth: 2,
    borderBottomWidth: 3.5,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.45,
    shadowRadius: 4,
  },
  innerCap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(0,0,0,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    opacity: 0.9,
  },
  countdownText: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
  },
});
