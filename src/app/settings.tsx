import * as DocumentPicker from 'expo-document-picker';
import { router } from 'expo-router';
import {
  ArrowLeft,
  Award,
  Check,
  Palette,
  Plus,
  QrCode,
  ShieldCheck,
  Trash2,
} from 'lucide-react-native';
import React, { useMemo, useState } from 'react';
import {
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DynamicLightingChassis } from '@/components/DynamicLightingChassis';
import { QrCodeView } from '@/components/QrCodeView';
import { TactileButton } from '@/components/TactileButton';
import { ACHIEVEMENTS } from '@/constants/achievements';
import {
  CAMERA_SKINS,
  decodeSetupCode,
  encodeSetupCode,
} from '@/constants/skins';
import { useCameraStore } from '@/context/CameraStoreContext';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type {
  CaptureFormat,
  DialAudioProfile,
  HapticProfile,
  HapticStrength,
} from '@/types/camera';

const AUDIO_PROFILES: { id: DialAudioProfile; title: string; desc: string }[] = [
  { id: 'soft_tap', title: 'Soft UI Tap', desc: '39ms crisp cushion tap — zero overlap on fast flicks.' },
  { id: 'soft_pop', title: 'Soft Satisfying Pop', desc: '146ms rounded tactile bubble pop.' },
  { id: 'decline_warm', title: 'Warm Decline Tone', desc: '308ms mellow descending Studio chime.' },
  { id: 'brass_detent', title: 'Steel Caliper Ratchet', desc: '28ms classic mechanical dial tick.' },
];

const HAPTIC_PROFILES: { id: HapticProfile; title: string; desc: string }[] = [
  { id: 'pillowy_soft', title: 'Pillowy Soft', desc: 'Low rounded Taptic/LRA pulse — silky & gentle.' },
  { id: 'crisp_taptic', title: 'Apple Crisp', desc: 'Tight high-definition optical click.' },
  { id: 'mechanical_watch', title: 'Swiss Watch Crown', desc: 'Dual micro-escapement bezel gear notch.' },
  { id: 'heavy_thump', title: 'Deep Thud', desc: 'Warm low-frequency flagship X-axis knock.' },
  { id: 'spring_detent', title: 'Magnetic Snap', desc: 'Micro-ramp pull locking into each stop.' },
  { id: 'off', title: 'Off (Sound Only)', desc: 'Disable dial vibration; keep other controls active.' },
];

const HAPTIC_STRENGTHS: { id: HapticStrength; label: string }[] = [
  { id: 'subtle', label: 'Subtle' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'punchy', label: 'Punchy' },
  { id: 'max', label: 'Max' },
];

export default function SettingsScreen() {
  const {
    settings,
    updateSettings,
    skin,
    allLuts,
    activeLut,
    achievements,
    importCubeLut,
    removeCustomLut,
  } = useCameraStore();

  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [importCode, setImportCode] = useState('');

  const shareCode = useMemo(
    () =>
      encodeSetupCode({
        v: 1,
        skinId: skin.id,
        lutId: activeLut.id,
        lutIntensity: settings.lutIntensity,
        filmGrain: settings.filmGrain,
      }),
    [activeLut.id, settings.filmGrain, settings.lutIntensity, skin.id],
  );

  const handleImportLut = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const asset = res.assets[0];
      if (!asset.name.toLowerCase().endsWith('.cube')) {
        Alert.alert('Invalid File', 'Choose a .cube 3D LUT file.');
        return;
      }
      const preset = await importCubeLut(asset.uri, asset.name);
      haptics.focusLock();
      Alert.alert('Imported', `"${preset.name}" (${preset.size}³) added and activated.`);
    } catch (err) {
      Alert.alert('Error', err instanceof Error ? err.message : 'Failed to parse LUT.');
    }
  };

  const handleApplySetupCode = () => {
    const parsed = decodeSetupCode(importCode);
    if (!parsed) {
      Alert.alert('Invalid Setup Code', 'Expected a code starting with nbcam://v1/...');
      return;
    }
    updateSettings({
      skinId: parsed.skinId,
      activeLutId: parsed.lutId,
      lutIntensity: parsed.lutIntensity,
      filmGrain: parsed.filmGrain,
    });
    setImportCode('');
    setQrModalVisible(false);
    haptics.focusLock();
    Alert.alert('Setup Applied', 'Skin, LUT, intensity, and grain updated.');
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
          <Text style={[styles.headerTitle, { color: skin.textPrimary }]}>!STUDIO</Text>
          <TactileButton
            compact
            skin={skin}
            onPress={() => setQrModalVisible(true)}
            icon={<QrCode size={16} color={skin.textPrimary} />}
            label="SHARE"
          />
        </View>

        <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
          {/* ZERO PAYWALL BADGE */}
          <View
            style={[
              styles.unboundBanner,
              {
                backgroundColor: skin.bodySurface,
                borderColor: skin.accent,
              },
            ]}
          >
            <ShieldCheck size={20} color={skin.accent} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.bannerTitle, { color: skin.textPrimary }]}>
                !Camera Unbound — 100% Free
              </Text>
              <Text style={[styles.bannerSub, { color: skin.textMuted }]}>
                SuperRaw DNG, Custom .cube 3D LUTs, 3D Skins, Manual Controls & Zero Telemetry unlocked.
              </Text>
            </View>
          </View>

          {/* MATERIAL UI 3 THEMES */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>
            MATERIAL UI 3 THEMES (CORAL & OLIVE)
          </Text>
          <View style={styles.skinsGrid}>
            {CAMERA_SKINS.filter((item) => item.isMaterial).map((item) => {
              const selected = item.id === skin.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => {
                    haptics.mediumImpact();
                    updateSettings({ skinId: item.id });
                  }}
                  style={[
                    styles.skinCard,
                    {
                      backgroundColor: item.bodySurface,
                      borderColor: selected ? item.m3PillLime ?? item.accent : item.bodyBevelLight,
                      borderWidth: selected ? 2.5 : 1,
                      borderRadius: 22,
                    },
                  ]}
                >
                  <View style={styles.skinSwatchRow}>
                    <View style={[styles.swatch, { backgroundColor: item.bodyBg }]} />
                    <View style={[styles.swatch, { backgroundColor: item.m3Cream ?? item.wheelHorizontal }]} />
                    <View style={[styles.swatch, { backgroundColor: item.accent }]} />
                    <View style={[styles.swatch, { backgroundColor: item.wheelVertical }]} />
                    {selected ? <Check size={14} color={item.m3PillLime ?? item.accent} /> : null}
                  </View>
                  <Text style={[styles.skinName, { color: item.textPrimary }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={[styles.skinTag, { color: item.textMuted }]} numberOfLines={2}>
                    {item.tagline}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* CLASSIC CAMERA SKINS / COLORWAYS */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>CLASSIC 3D HARDWARE SKINS</Text>
          <View style={styles.skinsGrid}>
            {CAMERA_SKINS.filter((item) => !item.isMaterial).map((item) => {
              const selected = item.id === skin.id;
              return (
                <Pressable
                  key={item.id}
                  onPress={() => {
                    haptics.mediumImpact();
                    updateSettings({ skinId: item.id });
                  }}
                  style={[
                    styles.skinCard,
                    {
                      backgroundColor: item.bodySurface,
                      borderColor: selected ? item.accent : item.bodyBevelLight,
                      borderWidth: selected ? 2.5 : 1,
                    },
                  ]}
                >
                  <View style={styles.skinSwatchRow}>
                    <View style={[styles.swatch, { backgroundColor: item.bodyBg }]} />
                    <View style={[styles.swatch, { backgroundColor: item.accent }]} />
                    <View style={[styles.swatch, { backgroundColor: item.shutterCore }]} />
                    {selected ? <Check size={14} color={item.accent} /> : null}
                  </View>
                  <Text style={[styles.skinName, { color: item.textPrimary }]} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={[styles.skinTag, { color: item.textMuted }]} numberOfLines={2}>
                    {item.tagline}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* CAPTURE FORMAT */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>CAPTURE ENGINE</Text>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {(
              [
                {
                  id: 'raw_plus_graded',
                  title: 'SuperRaw DNG + Graded JPEG',
                  desc: 'Saves untouched .dng digital negative AND 3D LUT graded JPEG.',
                },
                {
                  id: 'superraw_dng',
                  title: 'SuperRaw DNG Only',
                  desc: 'Pure Bayer sensor negative with lightweight preview.',
                },
                {
                  id: 'graded_jpeg',
                  title: '3D LUT Graded JPEG',
                  desc: 'Fast GPU film-graded capture ready to share instantly.',
                },
              ] as { id: CaptureFormat; title: string; desc: string }[]
            ).map((opt) => {
              const active = settings.captureFormat === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    haptics.tick();
                    updateSettings({ captureFormat: opt.id });
                  }}
                  style={[
                    styles.formatRow,
                    active && { backgroundColor: skin.bodyElevated, borderColor: skin.accent },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>{opt.title}</Text>
                    <Text style={[styles.rowDesc, { color: skin.textMuted }]}>{opt.desc}</Text>
                  </View>
                  {active ? <Check size={18} color={skin.accent} /> : null}
                </Pressable>
              );
            })}
          </View>

          {/* 3D LUT LIBRARY & .CUBE IMPORTER */}
          <View style={styles.sectionHeaderRow}>
            <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>3D LUTS (.CUBE)</Text>
            <TactileButton
              compact
              active
              skin={skin}
              onPress={handleImportLut}
              icon={<Plus size={14} color="#FFF" />}
              label="IMPORT .CUBE"
            />
          </View>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {allLuts.map((lut) => {
              const active = lut.id === activeLut.id;
              return (
                <Pressable
                  key={lut.id}
                  onPress={() => {
                    haptics.tick();
                    updateSettings({ activeLutId: lut.id });
                  }}
                  style={[
                    styles.lutRow,
                    active && { backgroundColor: skin.bodyElevated },
                  ]}
                >
                  <Palette size={16} color={active ? skin.accent : skin.textMuted} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>
                      {lut.name}{' '}
                      <Text style={{ color: skin.accent, fontSize: 11 }}>({lut.badge})</Text>
                    </Text>
                    <Text style={[styles.rowDesc, { color: skin.textMuted }]}>
                      {lut.author} — {lut.description}
                    </Text>
                  </View>
                  {lut.isCustom ? (
                    <Pressable
                      onPress={() => removeCustomLut(lut.id)}
                      style={{ padding: 6 }}
                    >
                      <Trash2 size={16} color="#EF4444" />
                    </Pressable>
                  ) : null}
                  {active ? <Check size={17} color={skin.accent} /> : null}
                </Pressable>
              );
            })}
          </View>

          {/* EXPOSURE DIAL AUDIO STUDIO */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>
            EXPOSURE DIAL AUDIO (TAP TO PREVIEW)
          </Text>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {AUDIO_PROFILES.map((opt) => {
              const active = (settings.dialAudioProfile ?? 'soft_tap') === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    updateSettings({ dialAudioProfile: opt.id });
                    soundEngine.previewDialProfile(opt.id);
                    haptics.previewProfile(
                      settings.hapticProfile ?? 'pillowy_soft',
                      settings.hapticStrength ?? 'balanced',
                    );
                  }}
                  style={[
                    styles.formatRow,
                    active && { backgroundColor: skin.bodyElevated, borderColor: skin.accent },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>{opt.title}</Text>
                    <Text style={[styles.rowDesc, { color: skin.textMuted }]}>{opt.desc}</Text>
                  </View>
                  {active ? <Check size={18} color={skin.accent} /> : null}
                </Pressable>
              );
            })}
          </View>

          {/* TAPTIC / LINEAR MOTOR STUDIO */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>
            TAPTIC / HAPTIC ENGINE STYLE (TAP TO FEEL)
          </Text>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {HAPTIC_PROFILES.map((opt) => {
              const active = (settings.hapticProfile ?? 'pillowy_soft') === opt.id;
              return (
                <Pressable
                  key={opt.id}
                  onPress={() => {
                    updateSettings({ hapticProfile: opt.id });
                    haptics.previewProfile(opt.id, settings.hapticStrength ?? 'balanced');
                  }}
                  style={[
                    styles.formatRow,
                    active && { backgroundColor: skin.bodyElevated, borderColor: skin.accent },
                  ]}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>{opt.title}</Text>
                    <Text style={[styles.rowDesc, { color: skin.textMuted }]}>{opt.desc}</Text>
                  </View>
                  {active ? <Check size={18} color={skin.accent} /> : null}
                </Pressable>
              );
            })}
            <View style={styles.strengthBlock}>
              <Text style={[styles.rowDesc, { color: skin.textMuted, marginBottom: 6 }]}>
                MOTOR STRENGTH
              </Text>
              <View style={styles.strengthRow}>
                {HAPTIC_STRENGTHS.map((st) => {
                  const active = (settings.hapticStrength ?? 'balanced') === st.id;
                  return (
                    <Pressable
                      key={st.id}
                      onPress={() => {
                        updateSettings({ hapticStrength: st.id });
                        haptics.previewProfile(settings.hapticProfile ?? 'pillowy_soft', st.id);
                      }}
                      style={[
                        styles.strengthPill,
                        {
                          backgroundColor: active ? skin.accent : skin.bodyBg,
                          borderColor: active ? skin.accent : skin.bodyBevelLight,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.strengthLabel,
                          { color: active ? '#FFF' : skin.textPrimary },
                        ]}
                      >
                        {st.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </View>

          {/* HARDWARE & UX TOGGLES */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>TACTILE & PRO TOOLS</Text>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {(
              [
                {
                  key: 'doubleExposureEnabled',
                  title: 'Double Exposure Mode (2X)',
                  desc: 'Shoot Frame 1/2 with live ghost guide & analog linear-light compositor.',
                },
                {
                  key: 'doubleExposureSaveOriginals',
                  title: 'Preserve 2X Original Frames',
                  desc: 'Save untouched original Frame 1 & Frame 2 photos to your library.',
                },
                {
                  key: 'polaroidReview',
                  title: 'Polaroid Print Review',
                  desc: 'Pause after capture to review your developing shot.',
                },
                {
                  key: 'showHistogram',
                  title: 'Live Luminance Histogram',
                  desc: 'Real-time exposure waveform in top telemetry bar.',
                },
                {
                  key: 'focusPeaking',
                  title: 'Focus Peaking Overlay',
                  desc: 'Highlight crisp focal edges in real time.',
                },
                {
                  key: 'zebraStripes',
                  title: 'Zebra Clipping Warning',
                  desc: 'Diagonal stripes over blown highlights (>94%).',
                },
                {
                  key: 'hapticsEnabled',
                  title: 'Precision Haptics',
                  desc: 'Tactile feedback on every dial notch & shutter press.',
                },
                {
                  key: 'soundEnabled',
                  title: 'Mechanical Audio FX',
                  desc: 'Synthesized shutter curtain & dial detent clicks.',
                },
                {
                  key: 'batterySaverEnabled',
                  title: 'Battery Saver & Hibernation',
                  desc: 'Immediately freeze camera, GPU, audio & sensors when closed or idle (60s).',
                },
              ] as const
            ).map((toggle) => (
              <View key={toggle.key} style={styles.toggleRow}>
                <View style={{ flex: 1, paddingRight: 10 }}>
                  <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>{toggle.title}</Text>
                  <Text style={[styles.rowDesc, { color: skin.textMuted }]}>{toggle.desc}</Text>
                </View>
                <Switch
                  value={Boolean(settings[toggle.key])}
                  onValueChange={(val) => {
                    haptics.tick();
                    updateSettings({ [toggle.key]: val });
                  }}
                  trackColor={{ false: skin.bodyBg, true: skin.accent }}
                  thumbColor="#FFFFFF"
                />
              </View>
            ))}
          </View>

          {/* ACHIEVEMENTS */}
          <Text style={[styles.sectionLabel, { color: skin.textMuted }]}>
            ACHIEVEMENTS ({achievements.unlockedIds.length}/{ACHIEVEMENTS.length}) • {achievements.totalShots} SHOTS
          </Text>
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            {ACHIEVEMENTS.map((ach) => {
              const unlocked = achievements.unlockedIds.includes(ach.id);
              return (
                <View
                  key={ach.id}
                  style={[styles.achRow, !unlocked && { opacity: 0.45 }]}
                >
                  <Award size={18} color={unlocked ? skin.accent : skin.textMuted} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.rowTitle, { color: skin.textPrimary }]}>{ach.title}</Text>
                    <Text style={[styles.rowDesc, { color: skin.textMuted }]}>
                      {ach.description}
                    </Text>
                  </View>
                  <Text
                    style={{
                      fontSize: 10,
                      fontWeight: '800',
                      color: unlocked ? skin.accent : skin.textMuted,
                    }}
                  >
                    {unlocked ? 'UNLOCKED' : 'LOCKED'}
                  </Text>
                </View>
              );
            })}
          </View>
        </ScrollView>

        {/* QR SETUP SHARE MODAL */}
        <Modal
          visible={qrModalVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setQrModalVisible(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={[styles.qrModal, { backgroundColor: skin.bodySurface }]}>
              <Text style={[styles.qrTitle, { color: skin.textPrimary }]}>
                Share Camera Setup
              </Text>
              <Text style={[styles.qrSub, { color: skin.textMuted }]}>
                {skin.name} • {activeLut.name} ({Math.round(settings.lutIntensity * 100)}%)
              </Text>

              <QrCodeView value={shareCode} size={188} />

              <Text selectable style={[styles.codePreview, { color: skin.accent }]}>
                {shareCode}
              </Text>

              <TextInput
                value={importCode}
                onChangeText={setImportCode}
                placeholder="Paste nbcam://v1/... code to load"
                placeholderTextColor={skin.textMuted}
                style={[
                  styles.codeInput,
                  {
                    backgroundColor: skin.bodyBg,
                    color: skin.textPrimary,
                    borderColor: skin.bodyBevelLight,
                  },
                ]}
              />

              <View style={styles.qrActions}>
                <TactileButton
                  label="Close"
                  skin={skin}
                  onPress={() => setQrModalVisible(false)}
                  style={{ flex: 1 }}
                />
                <TactileButton
                  label="Apply Code"
                  active
                  skin={skin}
                  onPress={handleApplySetupCode}
                  style={{ flex: 1 }}
                />
              </View>
            </View>
          </View>
        </Modal>
      </SafeAreaView>
    </DynamicLightingChassis>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    paddingHorizontal: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  headerTitle: {
    fontSize: 14,
    fontWeight: '900',
    letterSpacing: 2,
  },
  scrollContent: {
    gap: 12,
    paddingBottom: 32,
  },
  unboundBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1.5,
  },
  bannerTitle: {
    fontSize: 14,
    fontWeight: '800',
  },
  bannerSub: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 17,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: 4,
  },
  sectionLabel: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.4,
    marginTop: 4,
  },
  skinsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  skinCard: {
    width: '48.4%',
    borderRadius: 16,
    padding: 12,
    gap: 5,
  },
  skinSwatchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginBottom: 4,
  },
  swatch: {
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  skinName: {
    fontSize: 13,
    fontWeight: '800',
  },
  skinTag: {
    fontSize: 11,
    lineHeight: 15,
  },
  card: {
    borderRadius: 18,
    padding: 8,
    gap: 4,
  },
  formatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'transparent',
    gap: 10,
  },
  lutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    gap: 10,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  strengthBlock: {
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 8,
  },
  strengthRow: {
    flexDirection: 'row',
    gap: 8,
  },
  strengthPill: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  strengthLabel: {
    fontSize: 12,
    fontWeight: '800',
  },
  achRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  rowTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  rowDesc: {
    fontSize: 11,
    marginTop: 2,
    lineHeight: 15,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.82)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  qrModal: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 22,
    padding: 20,
    alignItems: 'center',
    gap: 12,
  },
  qrTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  qrSub: {
    fontSize: 12,
    textAlign: 'center',
  },
  codePreview: {
    fontSize: 11,
    fontWeight: '700',
  },
  codeInput: {
    width: '100%',
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 12,
  },
  qrActions: {
    flexDirection: 'row',
    gap: 10,
    width: '100%',
    marginTop: 4,
  },
});
