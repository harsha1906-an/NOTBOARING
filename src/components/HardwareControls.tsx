import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';

/**
 * Tactile 3D circular dome button inside a carved chassis pocket (Top-left Sliders & A/M buttons).
 */
export function HardwareCircleButton({
  skin,
  size = 54,
  active = false,
  onPress,
  children,
}: {
  skin: CameraSkin;
  size?: number;
  active?: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  const pressSV = useSharedValue(0);

  const domeStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: pressSV.value * 2.5 },
      { scale: 1 - pressSV.value * 0.05 },
    ],
  }));

  const pocketSize = size + 12;

  return (
    <View
      style={[
        styles.circlePocket,
        {
          width: pocketSize,
          height: pocketSize,
          borderRadius: pocketSize / 2,
          backgroundColor: skin.pocketDark,
          borderTopColor: skin.bodyBevelDark,
          borderBottomColor: skin.pocketHighlight,
        },
      ]}
    >
      <Pressable
        onPressIn={() => {
          pressSV.set(withSpring(1, { damping: 20, stiffness: 500 }));
          haptics.buttonDown();
        }}
        onPressOut={() => {
          pressSV.set(withSpring(0, { damping: 16, stiffness: 360 }));
          haptics.buttonUp();
        }}
        onPress={() => {
          soundEngine.playSwitch();
          onPress();
        }}
      >
        <Animated.View
          style={[
            styles.circleDome,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: active ? skin.shutterCore : skin.accent,
              borderTopColor: 'rgba(255,255,255,0.38)',
              borderBottomColor: 'rgba(0,0,0,0.45)',
            },
            domeStyle,
          ]}
        >
          {children}
        </Animated.View>
      </Pressable>
    </View>
  );
}

/**
 * Top-center horizontal cylindrical knurled wheel (Yellow in Classic Coral) for rolling through LUTs.
 */
export function HorizontalKnurledWheel({
  skin,
  width = 148,
  height = 96,
  index,
  count,
  onIndexChange,
}: {
  skin: CameraSkin;
  width?: number;
  height?: number;
  index: number;
  count: number;
  onIndexChange: (nextIndex: number) => void;
}) {
  const [phasePx, setPhasePx] = useState(0);
  const startIdxSV = useSharedValue(index);
  const lastIdxSV = useSharedValue(index);

  const stepEmit = useCallback(
    (nextIdx: number, phase: number, changed: boolean) => {
      setPhasePx(phase);
      if (changed) {
        haptics.tick();
        soundEngine.playDialTick();
        onIndexChange(nextIdx);
      }
    },
    [onIndexChange],
  );

  const pan = Gesture.Pan()
    .onBegin(() => {
      startIdxSV.set(index);
      lastIdxSV.set(index);
    })
    .onUpdate((e) => {
      const pxPerStep = 34;
      const deltaSteps = Math.round(-e.translationX / pxPerStep);
      const raw = startIdxSV.get() + deltaSteps;
      const wrapped = ((raw % count) + count) % count;
      const changed = wrapped !== lastIdxSV.get();
      if (changed) {
        lastIdxSV.set(wrapped);
      }
      runOnJS(stepEmit)(wrapped, e.translationX % 14, changed);
    });

  const toothCount = 11;
  const toothSpacing = width / toothCount;

  return (
    <View
      style={[
        styles.rectPocket,
        {
          width: width + 12,
          height: height + 12,
          borderRadius: 18,
          backgroundColor: skin.pocketDark,
          borderTopColor: skin.bodyBevelDark,
          borderBottomColor: skin.pocketHighlight,
        },
      ]}
    >
      <GestureDetector gesture={pan}>
        <View style={[styles.wheelBody, { width, height, borderRadius: 12 }]}>
          <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            <Defs>
              <LinearGradient id="hCylinder" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0" stopColor={skin.wheelHorizontalDark} />
                <Stop offset="0.18" stopColor={skin.wheelHorizontal} />
                <Stop offset="0.55" stopColor={skin.wheelHorizontal} />
                <Stop offset="0.88" stopColor={skin.wheelHorizontalDark} />
                <Stop offset="1" stopColor="#7C3A00" />
              </LinearGradient>
            </Defs>
            <Rect x={0} y={0} width={width} height={height} rx={12} fill="url(#hCylinder)" />
            {Array.from({ length: toothCount + 2 }).map((_, i) => {
              const x = ((i * toothSpacing + phasePx) % (width + toothSpacing)) - toothSpacing * 0.5;
              return (
                <React.Fragment key={i}>
                  <Rect
                    x={x}
                    y={6}
                    width={3.5}
                    height={height - 12}
                    rx={1.5}
                    fill="rgba(120, 45, 0, 0.34)"
                  />
                  <Rect
                    x={x + 3.5}
                    y={8}
                    width={2}
                    height={height - 16}
                    rx={1}
                    fill="rgba(255, 255, 255, 0.32)"
                  />
                </React.Fragment>
              );
            })}
            {/* Bottom curved gear lip shadow */}
            <Rect
              x={0}
              y={height - 12}
              width={width}
              height={12}
              fill="rgba(0,0,0,0.18)"
            />
          </Svg>
        </View>
      </GestureDetector>
    </View>
  );
}

/**
 * Top-right vertical pill recessed track with sliding 3D puck knob.
 */
export function VerticalSlideSwitch({
  skin,
  isTop,
  onToggle,
  width = 56,
  height = 122,
}: {
  skin: CameraSkin;
  isTop: boolean;
  onToggle: (nextTop: boolean) => void;
  width?: number;
  height?: number;
}) {
  const knobSize = width - 4;
  const travel = height - knobSize - 8;
  const knobY = useSharedValue(isTop ? 4 : travel + 4);

  const knobStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: knobY.value }],
  }));

  const handlePress = () => {
    const next = !isTop;
    knobY.set(withSpring(next ? 4 : travel + 4, { damping: 16, stiffness: 320 }));
    haptics.switchSnap();
    soundEngine.playSwitch();
    onToggle(next);
  };

  return (
    <Pressable onPress={handlePress}>
      <View
        style={[
          styles.slideTrack,
          {
            width: width + 8,
            height: height + 8,
            borderRadius: (width + 8) / 2,
            backgroundColor: skin.pocketDark,
            borderTopColor: skin.bodyBevelDark,
            borderBottomColor: skin.pocketHighlight,
          },
        ]}
      >
        <Animated.View
          style={[
            styles.slideKnob,
            {
              width: knobSize,
              height: knobSize,
              borderRadius: knobSize / 2,
              backgroundColor: skin.accent,
              borderTopColor: 'rgba(255,255,255,0.38)',
              borderBottomColor: 'rgba(0,0,0,0.48)',
            },
            knobStyle,
          ]}
        />
      </View>
    </Pressable>
  );
}

/**
 * Bottom-left cylindrical tumbler drum counter (`0.5`, `1`, `2`, `8`) for lens zoom switching.
 */
export function RedDrumCounter({
  skin,
  label,
  onNext,
  onPrev,
  width = 60,
  height = 54,
}: {
  skin: CameraSkin;
  label: string;
  onNext: () => void;
  onPrev: () => void;
  width?: number;
  height?: number;
}) {
  const rollSV = useSharedValue(0);

  const drumStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: rollSV.value }],
  }));

  const triggerNext = useCallback(() => {
    rollSV.set(-6);
    rollSV.set(withSpring(0, { damping: 14, stiffness: 350 }));
    haptics.tick();
    soundEngine.playDialTick();
    onNext();
  }, [onNext, rollSV]);

  const triggerPrev = useCallback(() => {
    rollSV.set(6);
    rollSV.set(withSpring(0, { damping: 14, stiffness: 350 }));
    haptics.tick();
    soundEngine.playDialTick();
    onPrev();
  }, [onPrev, rollSV]);

  const pan = Gesture.Pan().onEnd((e) => {
    if (e.translationY < -14) runOnJS(triggerNext)();
    else if (e.translationY > 14) runOnJS(triggerPrev)();
  });

  return (
    <View
      style={[
        styles.rectPocket,
        {
          width: width + 10,
          height: height + 10,
          borderRadius: 16,
          backgroundColor: skin.pocketDark,
          borderTopColor: skin.bodyBevelDark,
          borderBottomColor: skin.pocketHighlight,
        },
      ]}
    >
      <GestureDetector gesture={pan}>
        <Pressable onPress={triggerNext}>
          <Animated.View style={[styles.drumWrap, { width, height, borderRadius: 11 }, drumStyle]}>
            <Svg width={width} height={height} style={StyleSheet.absoluteFill}>
              <Defs>
                <LinearGradient id="drumGrad" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={skin.accentPressed} />
                  <Stop offset="0.24" stopColor={skin.accent} />
                  <Stop offset="0.72" stopColor={skin.accent} />
                  <Stop offset="1" stopColor="#5C0D14" />
                </LinearGradient>
              </Defs>
              <Rect x={0} y={0} width={width} height={height} rx={11} fill="url(#drumGrad)" />
            </Svg>
            <Text style={styles.drumText}>{label}</Text>
          </Animated.View>
        </Pressable>
      </GestureDetector>
    </View>
  );
}

/**
 * Bottom-center large cobalt-blue 3D shutter button with white `+` cross inside a carved well.
 */
export function BluePlusShutter({
  skin,
  size = 104,
  isCapturing,
  countdown,
  onPress,
}: {
  skin: CameraSkin;
  size?: number;
  isCapturing: boolean;
  countdown: number | null;
  onPress: () => void;
}) {
  const depth = useSharedValue(0);

  const plungerStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: depth.value * 3.5 },
      { scale: 1 - depth.value * 0.05 },
    ],
  }));

  const pocketSize = size + 16;

  return (
    <View
      style={[
        styles.circlePocket,
        {
          width: pocketSize,
          height: pocketSize,
          borderRadius: pocketSize / 2,
          backgroundColor: skin.pocketDark,
          borderTopColor: skin.bodyBevelDark,
          borderBottomColor: skin.pocketHighlight,
        },
      ]}
    >
      <Pressable
        disabled={isCapturing}
        onPressIn={() => {
          depth.set(withSpring(1, { damping: 20, stiffness: 520 }));
          haptics.shutterDown();
        }}
        onPressOut={() => {
          depth.set(withSpring(0, { damping: 14, stiffness: 320 }));
        }}
        onPress={() => {
          haptics.shutterRelease();
          soundEngine.playShutter();
          onPress();
        }}
        accessibilityLabel="Capture Photo"
      >
        <Animated.View
          style={[
            styles.shutterDome,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: skin.shutterCore,
              borderColor: skin.shutterRing,
            },
            plungerStyle,
          ]}
        >
          {isCapturing ? (
            <ActivityIndicator color="#FFFFFF" size="large" />
          ) : countdown != null && countdown > 0 ? (
            <Text style={styles.countdownNum}>{countdown}</Text>
          ) : (
            <View style={styles.plusWrap}>
              <View style={styles.plusH} />
              <View style={styles.plusV} />
            </View>
          )}
        </Animated.View>
      </Pressable>
    </View>
  );
}

/**
 * Bottom-right vertical cylindrical blue knurled wheel for Exposure / Intensity / Focus adjustment.
 */
export function VerticalKnurledWheel({
  skin,
  width = 62,
  height = 114,
  value,
  min,
  max,
  step,
  onChange,
  onTapMode,
}: {
  skin: CameraSkin;
  width?: number;
  height?: number;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (nextVal: number) => void;
  onTapMode: () => void;
}) {
  const [phasePx, setPhasePx] = useState(0);
  const startValSV = useSharedValue(value);
  const lastStepSV = useSharedValue(Math.round(value / step));
  const span = Math.max(0.0001, max - min);

  const emit = useCallback(
    (next: number, phase: number, changed: boolean) => {
      setPhasePx(phase);
      if (changed) {
        haptics.tick();
        soundEngine.playDialTick();
        onChange(next);
      }
    },
    [onChange],
  );

  const pan = Gesture.Pan()
    .onBegin(() => {
      startValSV.set(value);
      lastStepSV.set(Math.round(value / step));
    })
    .onUpdate((e) => {
      const deltaNorm = -e.translationY / 150;
      let next = startValSV.get() + deltaNorm * span;
      next = Math.max(min, Math.min(max, next));
      next = Math.round(next / step) * step;
      const quantized = Math.round(next / step);
      const changed = quantized !== lastStepSV.get();
      if (changed) {
        lastStepSV.set(quantized);
      }
      runOnJS(emit)(next, e.translationY % 12, changed);
    });

  const toothCount = 12;
  const toothSpacing = height / toothCount;

  return (
    <View
      style={[
        styles.rectPocket,
        {
          width: width + 12,
          height: height + 12,
          borderRadius: 18,
          backgroundColor: skin.pocketDark,
          borderTopColor: skin.bodyBevelDark,
          borderBottomColor: skin.pocketHighlight,
        },
      ]}
    >
      <GestureDetector gesture={pan}>
        <Pressable onPress={onTapMode}>
          <View style={[styles.wheelBody, { width, height, borderRadius: 12 }]}>
            <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
              <Defs>
                <LinearGradient id="vCylinder" x1="0" y1="0" x2="0" y2="1">
                  <Stop offset="0" stopColor={skin.wheelVerticalDark} />
                  <Stop offset="0.22" stopColor={skin.wheelVertical} />
                  <Stop offset="0.55" stopColor={skin.wheelVertical} />
                  <Stop offset="0.86" stopColor={skin.wheelVerticalDark} />
                  <Stop offset="1" stopColor="#052157" />
                </LinearGradient>
              </Defs>
              <Rect x={0} y={0} width={width} height={height} rx={12} fill="url(#vCylinder)" />
              {Array.from({ length: toothCount + 2 }).map((_, i) => {
                const y = ((i * toothSpacing + phasePx) % (height + toothSpacing)) - toothSpacing * 0.5;
                return (
                  <React.Fragment key={i}>
                    <Rect
                      x={5}
                      y={y}
                      width={width - 10}
                      height={3}
                      rx={1.5}
                      fill="rgba(4, 24, 68, 0.42)"
                    />
                    <Rect
                      x={7}
                      y={y + 3}
                      width={width - 14}
                      height={1.8}
                      rx={1}
                      fill="rgba(255, 255, 255, 0.28)"
                    />
                  </React.Fragment>
                );
              })}
            </Svg>
          </View>
        </Pressable>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  circlePocket: {
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
  },
  circleDome: {
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 2,
    borderBottomWidth: 3.5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.42,
    shadowRadius: 5,
    elevation: 7,
  },
  rectPocket: {
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
  },
  wheelBody: {
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.45,
    shadowRadius: 5,
    elevation: 7,
  },
  slideTrack: {
    padding: 4,
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
  },
  slideKnob: {
    borderTopWidth: 2,
    borderBottomWidth: 3.5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 5 },
    shadowOpacity: 0.45,
    shadowRadius: 5,
    elevation: 7,
  },
  drumWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.45,
    shadowRadius: 4,
    elevation: 6,
  },
  drumText: {
    color: '#FFFFFF',
    fontSize: 23,
    fontWeight: '900',
    fontVariant: ['tabular-nums'],
  },
  shutterDome: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2.5,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.5,
    shadowRadius: 8,
    elevation: 10,
  },
  plusWrap: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plusH: {
    position: 'absolute',
    width: 32,
    height: 3.5,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  plusV: {
    position: 'absolute',
    width: 3.5,
    height: 32,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  countdownNum: {
    color: '#FFFFFF',
    fontSize: 30,
    fontWeight: '900',
  },
});
