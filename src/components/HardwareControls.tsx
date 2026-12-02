import { Canvas, Fill, Shader } from '@shopify/react-native-skia';
import React, { useCallback, useEffect, useMemo } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { useChassisLight } from '@/components/DynamicLightingChassis';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';
import {
  getBeveledButtonEffect,
  getKnurledWheelEffect,
  getSlideTrackEffect,
  hexToRgbNorm,
} from '@/utils/hardwareShaders';

/**
 * Tactile 3D beveled circular dome button inside a smooth carved socket (Skia GPU shader).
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
  const lightVecSV = useChassisLight();
  const pressSV = useSharedValue(0);
  const effect = useMemo(() => getBeveledButtonEffect(), []);
  const canvasSize = size + 14;

  const btnRgb = useMemo(
    () => hexToRgbNorm(active ? skin.shutterCore : skin.accent),
    [active, skin.accent, skin.shutterCore],
  );
  const ringRgb = useMemo(() => hexToRgbNorm(skin.shutterRing), [skin.shutterRing]);
  const bodyRgb = useMemo(() => hexToRgbNorm(skin.bodyBg), [skin.bodyBg]);
  const pocketRgb = useMemo(() => hexToRgbNorm(skin.pocketDark), [skin.pocketDark]);

  const uniforms = useDerivedValue(() => {
    const l = lightVecSV.get();
    return {
      uSize: [canvasSize, canvasSize],
      uPress: pressSV.get(),
      uBevelRatio: 0.24,
      uButtonColor: btnRgb,
      uRingColor: ringRgb,
      uBodyColor: bodyRgb,
      uPocketColor: pocketRgb,
      uLight: [l.x, l.y],
    };
  });

  const contentStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: pressSV.get() * 2.0 },
      { scale: 1 - pressSV.get() * 0.04 },
    ],
  }));

  return (
    <Pressable
      onPressIn={() => {
        pressSV.set(withSpring(1, { damping: 20, stiffness: 520 }));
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
      style={{ width: canvasSize, height: canvasSize, alignItems: 'center', justifyContent: 'center' }}
    >
      <Canvas style={{ width: canvasSize, height: canvasSize }}>
        <Fill>
          <Shader source={effect} uniforms={uniforms} />
        </Fill>
      </Canvas>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center, contentStyle]}>
        {children}
      </Animated.View>
    </Pressable>
  );
}

/**
 * Top-center horizontal 3D knurled gear wheel with inertia, magnetic detent spring snap, and carved smooth socket.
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
  const lightVecSV = useChassisLight();
  const effect = useMemo(() => getKnurledWheelEffect(), []);
  const canvasW = width + 14;
  const canvasH = height + 14;
  const teeth = 26;
  const stepRad = (Math.PI * 2) / teeth;

  const angleSV = useSharedValue(index * stepRad);
  const velSV = useSharedValue(0);
  const draggingSV = useSharedValue(false);
  const lastStepSV = useSharedValue(index);

  const wheelRgb = useMemo(() => hexToRgbNorm(skin.wheelHorizontal), [skin.wheelHorizontal]);
  const wheelDarkRgb = useMemo(() => hexToRgbNorm(skin.wheelHorizontalDark), [skin.wheelHorizontalDark]);
  const bodyRgb = useMemo(() => hexToRgbNorm(skin.bodyBg), [skin.bodyBg]);
  const pocketRgb = useMemo(() => hexToRgbNorm(skin.pocketDark), [skin.pocketDark]);

  const emitStep = useCallback(
    (rawStep: number) => {
      const wrapped = ((rawStep % count) + count) % count;
      haptics.tick();
      soundEngine.playDialTick();
      onIndexChange(wrapped);
    },
    [count, onIndexChange],
  );

  useFrameCallback(() => {
    'worklet';
    let a = angleSV.get();
    let v = velSV.get();
    if (!draggingSV.get()) {
      if (Math.abs(v) > 0.0002 || Math.abs((Math.round(a / stepRad) * stepRad) - a) > 0.0005) {
        a += v;
        v *= 0.91;
        if (Math.abs(v) < 0.11) {
          const target = Math.round(a / stepRad) * stepRad;
          v += (target - a) * 0.14;
          v *= 0.76;
        }
        angleSV.set(a);
        velSV.set(v);
      }
    }
    const step = Math.round(a / stepRad);
    if (step !== lastStepSV.get()) {
      lastStepSV.set(step);
      runOnJS(emitStep)(step);
    }
  });

  const pan = Gesture.Pan()
    .onBegin(() => {
      draggingSV.set(true);
      velSV.set(0);
    })
    .onChange((e) => {
      const delta = e.changeX * 0.014;
      angleSV.set(angleSV.get() + delta);
      velSV.set(delta);
    })
    .onEnd((e) => {
      draggingSV.set(false);
      velSV.set(Math.max(-0.35, Math.min(0.35, e.velocityX * 0.00022)));
    });

  const uniforms = useDerivedValue(() => {
    const l = lightVecSV.get();
    return {
      uSize: [canvasW, canvasH],
      uAngle: angleSV.get(),
      uTeeth: teeth,
      uIsVertical: 0,
      uWheelColor: wheelRgb,
      uWheelDark: wheelDarkRgb,
      uBodyColor: bodyRgb,
      uPocketColor: pocketRgb,
      uLight: [l.x, l.y],
    };
  });

  return (
    <GestureDetector gesture={pan}>
      <View style={{ width: canvasW, height: canvasH }}>
        <Canvas style={{ width: canvasW, height: canvasH }}>
          <Fill>
            <Shader source={effect} uniforms={uniforms} />
          </Fill>
        </Canvas>
      </View>
    </GestureDetector>
  );
}

/**
 * Top-right vertical carved pill track with 3D beveled sliding puck (Skia GPU shader).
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
  const lightVecSV = useChassisLight();
  const effect = useMemo(() => getSlideTrackEffect(), []);
  const canvasW = width + 8;
  const canvasH = height + 8;
  const knobYSV = useSharedValue(isTop ? -1 : 1);

  useEffect(() => {
    knobYSV.set(withSpring(isTop ? -1 : 1, { damping: 16, stiffness: 320 }));
  }, [isTop, knobYSV]);

  const knobRgb = useMemo(() => hexToRgbNorm(skin.accent), [skin.accent]);
  const bodyRgb = useMemo(() => hexToRgbNorm(skin.bodyBg), [skin.bodyBg]);
  const pocketRgb = useMemo(() => hexToRgbNorm(skin.pocketDark), [skin.pocketDark]);

  const uniforms = useDerivedValue(() => {
    const l = lightVecSV.get();
    return {
      uSize: [canvasW, canvasH],
      uKnobY: knobYSV.get(),
      uKnobColor: knobRgb,
      uBodyColor: bodyRgb,
      uPocketColor: pocketRgb,
      uLight: [l.x, l.y],
    };
  });

  return (
    <Pressable
      onPress={() => {
        haptics.switchSnap();
        soundEngine.playSwitch();
        onToggle(!isTop);
      }}
      style={{ width: canvasW, height: canvasH }}
    >
      <Canvas style={{ width: canvasW, height: canvasH }}>
        <Fill>
          <Shader source={effect} uniforms={uniforms} />
        </Fill>
      </Canvas>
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
  width = 56,
  height = 50,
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
    transform: [{ translateY: rollSV.get() }],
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
 * Bottom-center large beveled cobalt-blue 3D shutter button with white `+` cross (Skia GPU shader).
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
  const lightVecSV = useChassisLight();
  const depth = useSharedValue(0);
  const effect = useMemo(() => getBeveledButtonEffect(), []);
  const canvasSize = size + 18;

  const btnRgb = useMemo(() => hexToRgbNorm(skin.shutterCore), [skin.shutterCore]);
  const ringRgb = useMemo(() => hexToRgbNorm(skin.shutterRing), [skin.shutterRing]);
  const bodyRgb = useMemo(() => hexToRgbNorm(skin.bodyBg), [skin.bodyBg]);
  const pocketRgb = useMemo(() => hexToRgbNorm(skin.pocketDark), [skin.pocketDark]);

  const uniforms = useDerivedValue(() => {
    const l = lightVecSV.get();
    return {
      uSize: [canvasSize, canvasSize],
      uPress: depth.get(),
      uBevelRatio: 0.16,
      uButtonColor: btnRgb,
      uRingColor: ringRgb,
      uBodyColor: bodyRgb,
      uPocketColor: pocketRgb,
      uLight: [l.x, l.y],
    };
  });

  const iconStyle = useAnimatedStyle(() => ({
    transform: [
      { translateY: depth.get() * 2.5 },
      { scale: 1 - depth.get() * 0.04 },
    ],
  }));

  return (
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
      style={{ width: canvasSize, height: canvasSize, alignItems: 'center', justifyContent: 'center' }}
    >
      <Canvas style={{ width: canvasSize, height: canvasSize }}>
        <Fill>
          <Shader source={effect} uniforms={uniforms} />
        </Fill>
      </Canvas>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.center, iconStyle]}>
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
  );
}

/**
 * Bottom-right vertical 3D knurled blue wheel with inertia + magnetic detent spring snap (Skia GPU shader).
 */
export function VerticalKnurledWheel({
  skin,
  width = 60,
  height = 112,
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
  const lightVecSV = useChassisLight();
  const effect = useMemo(() => getKnurledWheelEffect(), []);
  const canvasW = width + 14;
  const canvasH = height + 14;
  const teeth = 26;
  const stepRad = (Math.PI * 2) / teeth;

  const angleSV = useSharedValue(0);
  const velSV = useSharedValue(0);
  const draggingSV = useSharedValue(false);
  const lastStepSV = useSharedValue(0);
  const currentValSV = useSharedValue(value);

  useEffect(() => {
    currentValSV.set(value);
  }, [currentValSV, value]);

  const wheelRgb = useMemo(() => hexToRgbNorm(skin.wheelVertical), [skin.wheelVertical]);
  const wheelDarkRgb = useMemo(() => hexToRgbNorm(skin.wheelVerticalDark), [skin.wheelVerticalDark]);
  const bodyRgb = useMemo(() => hexToRgbNorm(skin.bodyBg), [skin.bodyBg]);
  const pocketRgb = useMemo(() => hexToRgbNorm(skin.pocketDark), [skin.pocketDark]);

  const emitDeltaStep = useCallback(
    (deltaSteps: number) => {
      const next = Math.max(
        min,
        Math.min(max, Math.round((currentValSV.get() - deltaSteps * step) / step) * step),
      );
      currentValSV.set(next);
      haptics.tick();
      soundEngine.playDialTick();
      onChange(next);
    },
    [currentValSV, max, min, onChange, step],
  );

  useFrameCallback(() => {
    'worklet';
    let a = angleSV.get();
    let v = velSV.get();
    if (!draggingSV.get()) {
      if (Math.abs(v) > 0.0002 || Math.abs((Math.round(a / stepRad) * stepRad) - a) > 0.0005) {
        a += v;
        v *= 0.91;
        if (Math.abs(v) < 0.11) {
          const target = Math.round(a / stepRad) * stepRad;
          v += (target - a) * 0.14;
          v *= 0.76;
        }
        angleSV.set(a);
        velSV.set(v);
      }
    }
    const q = Math.round(a / stepRad);
    const prev = lastStepSV.get();
    if (q !== prev) {
      lastStepSV.set(q);
      runOnJS(emitDeltaStep)(q - prev);
    }
  });

  const tap = Gesture.Tap().onEnd(() => {
    runOnJS(onTapMode)();
  });

  const pan = Gesture.Pan()
    .onBegin(() => {
      draggingSV.set(true);
      velSV.set(0);
    })
    .onChange((e) => {
      const delta = e.changeY * 0.016;
      angleSV.set(angleSV.get() + delta);
      velSV.set(delta);
    })
    .onEnd((e) => {
      draggingSV.set(false);
      velSV.set(Math.max(-0.35, Math.min(0.35, e.velocityY * 0.00022)));
    });

  const gesture = Gesture.Exclusive(pan, tap);

  const uniforms = useDerivedValue(() => {
    const l = lightVecSV.get();
    return {
      uSize: [canvasW, canvasH],
      uAngle: angleSV.get(),
      uTeeth: teeth,
      uIsVertical: 1,
      uWheelColor: wheelRgb,
      uWheelDark: wheelDarkRgb,
      uBodyColor: bodyRgb,
      uPocketColor: pocketRgb,
      uLight: [l.x, l.y],
    };
  });

  return (
    <GestureDetector gesture={gesture}>
      <View style={{ width: canvasW, height: canvasH }}>
        <Canvas style={{ width: canvasW, height: canvasH }}>
          <Fill>
            <Shader source={effect} uniforms={uniforms} />
          </Fill>
        </Canvas>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  rectPocket: {
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: 2,
    borderLeftWidth: 1.5,
    borderRightWidth: 1,
    borderBottomWidth: 1.5,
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
