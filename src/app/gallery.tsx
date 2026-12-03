import { Image } from 'expo-image';
import { router } from 'expo-router';
import * as Sharing from 'expo-sharing';
import { ArrowLeft, Info, Share2, Trash2, X } from 'lucide-react-native';
import React, { useState } from 'react';
import {
  Alert,
  Dimensions,
  FlatList,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DynamicLightingChassis } from '@/components/DynamicLightingChassis';
import { TactileButton } from '@/components/TactileButton';
import { useCameraStore } from '@/context/CameraStoreContext';
import { haptics } from '@/services/haptics';
import type { CapturedPhotoRecord } from '@/types/camera';

const SCREEN_W = Dimensions.get('window').width;
const CELL_SIZE = Math.floor((SCREEN_W - 36) / 3);

export default function GalleryScreen() {
  const { gallery, skin, deletePhoto } = useCameraStore();
  const [selected, setSelected] = useState<CapturedPhotoRecord | null>(null);
  const [showMeta, setShowMeta] = useState(true);

  const handleDelete = (item: CapturedPhotoRecord) => {
    Alert.alert('Delete Photograph?', 'This removes the local copy from your !Camera roll.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          haptics.mediumImpact();
          await deletePhoto(item.id);
          setSelected(null);
        },
      },
    ]);
  };

  const handleShare = async (item: CapturedPhotoRecord) => {
    try {
      const canShareFile = await Sharing.isAvailableAsync();
      if (canShareFile) {
        await Sharing.shareAsync(item.gradedUri, {
          mimeType: 'image/jpeg',
          UTI: 'public.jpeg',
          dialogTitle: `Share photo (${item.lutName})`,
        });
        return;
      }
      await Share.share({
        url: item.gradedUri,
        message: `Shot on !Camera Unbound (${item.lutName})`,
      });
    } catch {
      // cancelled
    }
  };

  const formatShutter = (s?: number) => {
    if (!s) return 'Auto';
    return s < 1 ? `1/${Math.round(1 / s)}s` : `${s.toFixed(1)}s`;
  };

  return (
    <DynamicLightingChassis skin={skin}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.header}>
          <TactileButton
            compact
            skin={skin}
            onPress={() => router.back()}
            icon={<ArrowLeft size={16} color={skin.textPrimary} />}
            label="CAMERA"
          />
          <Text style={[styles.title, { color: skin.textPrimary }]}>
            FILM ROLL ({gallery.length})
          </Text>
          <View style={{ width: 78 }} />
        </View>

        {gallery.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyTitle, { color: skin.textPrimary }]}>No frames yet</Text>
            <Text style={[styles.emptySub, { color: skin.textMuted }]}>
              Snap a shot with SuperRaw DNG or any 3D LUT and your prints will appear here.
            </Text>
          </View>
        ) : (
          <FlatList
            data={gallery}
            numColumns={3}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.grid}
            columnWrapperStyle={styles.row}
            renderItem={({ item }) => (
              <Pressable
                onPress={() => {
                  haptics.tick();
                  setSelected(item);
                }}
                style={[styles.cell, { backgroundColor: skin.bodySurface }]}
              >
                <Image
                  source={{ uri: item.gradedUri }}
                  style={styles.cellImg}
                  contentFit="cover"
                />
                {item.rawDngUri ? (
                  <View style={[styles.dngBadge, { backgroundColor: skin.accent }]}>
                    <Text style={styles.dngText}>DNG</Text>
                  </View>
                ) : null}
              </Pressable>
            )}
          />
        )}

        <Modal
          visible={selected != null}
          transparent
          animationType="fade"
          onRequestClose={() => setSelected(null)}
        >
          {selected ? (
            <View style={styles.lightbox}>
              <SafeAreaView style={styles.lightboxInner}>
                <View style={styles.lbTop}>
                  <TactileButton
                    compact
                    skin={skin}
                    onPress={() => setSelected(null)}
                    icon={<X size={16} color={skin.textPrimary} />}
                  />
                  <View style={styles.lbTopRight}>
                    <TactileButton
                      compact
                      active={showMeta}
                      skin={skin}
                      onPress={() => setShowMeta((v) => !v)}
                      icon={<Info size={16} color={showMeta ? '#FFF' : skin.textPrimary} />}
                    />
                    <TactileButton
                      compact
                      skin={skin}
                      onPress={() => handleShare(selected)}
                      icon={<Share2 size={16} color={skin.textPrimary} />}
                    />
                    <TactileButton
                      compact
                      skin={skin}
                      onPress={() => handleDelete(selected)}
                      icon={<Trash2 size={16} color="#EF4444" />}
                    />
                  </View>
                </View>

                <View style={styles.lbImageWrap}>
                  <Image
                    source={{ uri: selected.gradedUri }}
                    style={styles.lbImage}
                    contentFit="contain"
                  />
                </View>

                {showMeta ? (
                  <View style={[styles.metaCard, { backgroundColor: skin.bodySurface }]}>
                    <View style={styles.metaHeader}>
                      <Text style={[styles.metaTitle, { color: skin.textPrimary }]}>
                        {selected.lutName} ({Math.round(selected.lutIntensity * 100)}%)
                      </Text>
                      {selected.rawDngUri ? (
                        <View style={[styles.dngPill, { backgroundColor: skin.accent }]}>
                          <Text style={styles.dngPillText}>SUPERRAW .DNG SAVED</Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={[styles.metaRow, { color: skin.textMuted }]}>
                      {selected.width}×{selected.height} • {selected.lensLabel} •{' '}
                      {selected.cameraPosition.toUpperCase()}
                      {selected.aperture ? ` • f/${selected.aperture.toFixed(1)}` : ''} •{' '}
                      {selected.iso ? `ISO ${selected.iso}` : 'AUTO ISO'} •{' '}
                      {formatShutter(selected.shutterSpeed)}
                    </Text>
                    <Text style={[styles.metaDate, { color: skin.textMuted }]}>
                      {new Date(selected.createdAt).toLocaleString()}
                    </Text>
                  </View>
                ) : null}
              </SafeAreaView>
            </View>
          ) : null}
        </Modal>
      </SafeAreaView>
    </DynamicLightingChassis>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingHorizontal: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  title: {
    fontSize: 13,
    fontWeight: '900',
    letterSpacing: 1.5,
  },
  grid: {
    paddingTop: 6,
    paddingBottom: 24,
    gap: 6,
  },
  row: {
    gap: 6,
  },
  cell: {
    width: CELL_SIZE,
    height: CELL_SIZE * 1.25,
    borderRadius: 10,
    overflow: 'hidden',
  },
  cellImg: {
    width: '100%',
    height: '100%',
  },
  dngBadge: {
    position: 'absolute',
    bottom: 6,
    right: 6,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 5,
  },
  dngText: {
    color: '#FFF',
    fontSize: 8,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  emptyBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  emptySub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  lightbox: {
    flex: 1,
    backgroundColor: 'rgba(5,6,8,0.96)',
  },
  lightboxInner: {
    flex: 1,
    paddingHorizontal: 14,
    paddingBottom: 14,
    gap: 10,
  },
  lbTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 6,
  },
  lbTopRight: {
    flexDirection: 'row',
    gap: 8,
  },
  lbImageWrap: {
    flex: 1,
    justifyContent: 'center',
  },
  lbImage: {
    width: '100%',
    height: '100%',
  },
  metaCard: {
    borderRadius: 16,
    padding: 14,
    gap: 5,
  },
  metaHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  metaTitle: {
    fontSize: 15,
    fontWeight: '800',
  },
  dngPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  dngPillText: {
    color: '#FFF',
    fontSize: 9,
    fontWeight: '900',
  },
  metaRow: {
    fontSize: 12,
    fontWeight: '600',
  },
  metaDate: {
    fontSize: 11,
  },
});
