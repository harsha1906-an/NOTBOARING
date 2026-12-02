import React from 'react';
import { Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';

interface TactileButtonProps {
  label?: string;
  active?: boolean;
  skin: CameraSkin;
  onPress: () => void;
  style?: ViewStyle;
  compact?: boolean;
  icon?: React.ReactNode;
  accentOnActive?: boolean;
}

export function TactileButton({
  label,
  active = false,
  skin,
  onPress,
  style,
  compact = false,
  icon,
  accentOnActive = true,
}: TactileButtonProps) {
  const pressed = useSharedValue(0);

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: pressed.value * 2.5 }, { scale: 1 - pressed.value * 0.03 }],
  }));

  const bg = active && accentOnActive ? skin.accent : skin.bodyElevated;
  const textColor =
    active && accentOnActive
      ? '#FFFFFF'
      : skin.textPrimary;

  return (
    <Pressable
      onPressIn={() => {
        pressed.value = withSpring(1, { damping: 20, stiffness: 450 });
      }}
      onPressOut={() => {
        pressed.value = withSpring(0, { damping: 16, stiffness: 360 });
      }}
      onPress={() => {
        haptics.lightImpact();
        soundEngine.playSwitch();
        onPress();
      }}
    >
      <Animated.View
        style={[
          styles.base,
          compact ? styles.compact : styles.regular,
          {
            backgroundColor: bg,
            borderTopColor: skin.bodyBevelLight,
            borderLeftColor: skin.bodyBevelLight,
            borderRightColor: skin.bodyBevelDark,
            borderBottomColor: skin.bodyBevelDark,
            shadowColor: '#000',
          },
          animStyle,
          style,
        ]}
      >
        {icon}
        {label ? (
          <Text
            style={[
              styles.label,
              compact && styles.labelCompact,
              { color: textColor },
            ]}
            numberOfLines={1}
          >
            {label}
          </Text>
        ) : null}
      </Animated.View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    borderRadius: 12,
    borderTopWidth: 1.5,
    borderLeftWidth: 1,
    borderRightWidth: 1.5,
    borderBottomWidth: 3.5,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 5,
    elevation: 6,
  },
  regular: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    minHeight: 38,
  },
  compact: {
    paddingHorizontal: 9,
    paddingVertical: 6,
    minHeight: 32,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  labelCompact: {
    fontSize: 11,
  },
});
