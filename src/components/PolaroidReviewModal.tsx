import { Image } from 'expo-image';
import { Check, Trash2 } from 'lucide-react-native';
import React, { useEffect } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import type { CameraSkin, CapturedPhotoRecord } from '@/types/camera';

interface PolaroidReviewModalProps {
  record: CapturedPhotoRecord | null;
  skin: CameraSkin;
  onKeep: () => void;
  onDiscard: (id: string) => void;
}

export function PolaroidReviewModal({
  record,
  skin,
  onKeep,
  onDiscard,
}: PolaroidReviewModalProps) {
  const developProgress = useSharedValue(0);

  useEffect(() => {
    if (record) {
      developProgress.value = 0;
      developProgress.value = withTiming(1, { duration: 1350 });
    }
  }, [developProgress, record]);

  const photoFadeStyle = useAnimatedStyle(() => ({
    opacity: 0.15 + developProgress.value * 0.85,
  }));

  if (!record) return null;

  const formatShutter = (s?: number) => {
    if (!s) return 'AUTO';
    return s < 1 ? `1/${Math.round(1 / s)}s` : `${s.toFixed(1)}s`;
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onKeep}>
      <View style={styles.backdrop}>
        <View style={styles.polaroidCard}>
          <View style={styles.printWindow}>
            <Animated.View style={[StyleSheet.absoluteFill, photoFadeStyle]}>
              <Image
                source={{ uri: record.gradedUri }}
                style={styles.printImage}
                contentFit="cover"
              />
            </Animated.View>
            {record.rawDngUri ? (
              <View style={[styles.rawStamp, { backgroundColor: skin.accent }]}>
                <Text style={styles.rawStampText}>SUPERRAW .DNG</Text>
              </View>
            ) : null}
          </View>

          <View style={styles.captionBlock}>
            <Text style={styles.captionTitle}>{record.lutName}</Text>
            <Text style={styles.captionMeta}>
              {record.lensLabel}
              {record.aperture ? ` • f/${record.aperture.toFixed(1)}` : ''} •{' '}
              {record.iso ? `ISO ${record.iso}` : 'AUTO ISO'} •{' '}
              {formatShutter(record.shutterSpeed)}
            </Text>
          </View>

          <View style={styles.actionsRow}>
            <Pressable
              style={[styles.actionBtn, styles.discardBtn]}
              onPress={() => onDiscard(record.id)}
            >
              <Trash2 size={18} color="#EF4444" />
              <Text style={styles.discardText}>Discard</Text>
            </Pressable>
            <Pressable
              style={[styles.actionBtn, { backgroundColor: skin.accent }]}
              onPress={onKeep}
            >
              <Check size={18} color="#FFFFFF" />
              <Text style={styles.keepText}>Keep Print</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(6, 7, 10, 0.88)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  polaroidCard: {
    width: '100%',
    maxWidth: 340,
    backgroundColor: '#F5F2EB',
    borderRadius: 10,
    padding: 16,
    paddingBottom: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.65,
    shadowRadius: 24,
    elevation: 20,
  },
  printWindow: {
    width: '100%',
    aspectRatio: 3 / 4,
    backgroundColor: '#171717',
    borderRadius: 4,
    overflow: 'hidden',
  },
  printImage: {
    width: '100%',
    height: '100%',
  },
  rawStamp: {
    position: 'absolute',
    top: 10,
    left: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  rawStampText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  captionBlock: {
    marginTop: 14,
    marginBottom: 14,
    gap: 2,
  },
  captionTitle: {
    color: '#19191B',
    fontSize: 17,
    fontWeight: '800',
  },
  captionMeta: {
    color: '#6C6A64',
    fontSize: 12,
    fontWeight: '600',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 11,
    borderRadius: 10,
  },
  discardBtn: {
    backgroundColor: '#E8E3D9',
  },
  discardText: {
    color: '#DC2626',
    fontSize: 13,
    fontWeight: '700',
  },
  keepText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
});
