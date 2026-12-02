import React, { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { runOnJS, useSharedValue } from 'react-native-reanimated';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type { CameraSkin } from '@/types/camera';

interface TactileDialProps {
  label: string;
  valueText: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  skin: CameraSkin;
  onChange: (nextValue: number) => void;
  tickCount?: number;
}

export function TactileDial({
  label,
  valueText,
  value,
  min,
  max,
  step,
  skin,
  onChange,
  tickCount = 29,
}: TactileDialProps) {
  const startValueSV = useSharedValue(value);
  const lastStepSV = useSharedValue(-1);
  const span = Math.max(0.0001, max - min);
  const normalized = Math.max(0, Math.min(1, (value - min) / span));

  const emitChange = useCallback(
    (next: number, stepIdx: number, stepChanged: boolean) => {
      if (stepChanged) {
        haptics.tick();
        soundEngine.playDialTick();
      }
      onChange(next);
    },
    [onChange],
  );

  const pan = Gesture.Pan()
    .onBegin(() => {
      startValueSV.set(value);
      lastStepSV.set(Math.round(normalized * (tickCount - 1)));
    })
    .onUpdate((e) => {
      const deltaNorm = -e.translationX / 220;
      let next = startValueSV.get() + deltaNorm * span;
      next = Math.max(min, Math.min(max, next));
      if (step && step > 0) {
        next = Math.round(next / step) * step;
      }
      const quantizedIndex = Math.round(((next - min) / span) * (tickCount - 1));
      const changed = quantizedIndex !== lastStepSV.get();
      if (changed) {
        lastStepSV.set(quantizedIndex);
      }
      runOnJS(emitChange)(next, quantizedIndex, changed);
    });

  const activeTick = Math.round(normalized * (tickCount - 1));

  return (
    <View style={styles.wrapper}>
      <View style={styles.headerRow}>
        <Text style={[styles.label, { color: skin.textMuted }]}>{label}</Text>
        <Text style={[styles.value, { color: skin.accent }]}>{valueText}</Text>
      </View>

      <GestureDetector gesture={pan}>
        <View
          style={[
            styles.wheelTrack,
            {
              backgroundColor: skin.bodyBg,
              borderTopColor: skin.bodyBevelDark,
              borderBottomColor: skin.bodyBevelLight,
            },
          ]}
        >
          <View style={styles.ticksRow}>
            {Array.from({ length: tickCount }).map((_, idx) => {
              const distFromCenter = Math.abs(idx - activeTick);
              const isCenter = distFromCenter === 0;
              const isMajor = idx % 4 === 0;
              const height = isCenter ? 22 : isMajor ? 16 : 10;
              const opacity = Math.max(0.22, 1 - distFromCenter * 0.08);
              return (
                <View
                  key={idx}
                  style={[
                    styles.tick,
                    {
                      height,
                      width: isCenter ? 3 : 1.5,
                      backgroundColor: isCenter ? skin.accent : skin.textPrimary,
                      opacity,
                    },
                  ]}
                />
              );
            })}
          </View>
          <View
            pointerEvents="none"
            style={[styles.needle, { backgroundColor: skin.accent }]}
          />
        </View>
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    gap: 6,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.2,
    textTransform: 'uppercase',
  },
  value: {
    fontSize: 13,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  wheelTrack: {
    height: 44,
    borderRadius: 12,
    borderTopWidth: 2,
    borderBottomWidth: 1,
    justifyContent: 'center',
    paddingHorizontal: 12,
    overflow: 'hidden',
  },
  ticksRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  tick: {
    borderRadius: 1,
  },
  needle: {
    position: 'absolute',
    top: 2,
    left: '50%',
    width: 4,
    height: 4,
    borderRadius: 2,
    marginLeft: -2,
    opacity: 0.9,
  },
});
