import { Image as ExpoImage } from 'expo-image';
import {
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react-native';
import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { TactileButton } from '@/components/TactileButton';
import {
  cancelDoubleExposureProcessing,
  computeAutoAlignment,
  renderDoubleExposurePreview,
} from '@/services/doubleExposureEngine';
import { haptics } from '@/services/haptics';
import { soundEngine } from '@/services/soundEngine';
import type {
  CameraSkin,
  DoubleExposureBlend,
  DoubleExposureConfig,
  FilmResponseProfile,
  TonalMaskMode,
} from '@/types/camera';

interface DoubleExposureDarkroomModalProps {
  visible: boolean;
  skin: CameraSkin;
  firstUri: string | null;
  secondUri: string | null;
  config: DoubleExposureConfig;
  saving: boolean;
  onChangeConfig: (patch: Partial<DoubleExposureConfig>) => void;
  onRetakeFirst: () => void;
  onRetakeSecond: () => void;
  onResetBoth: () => void;
  onSaveFullRes: () => void;
}

const BLEND_MODES: { id: DoubleExposureBlend; label: string }[] = [
  { id: 'analog_film', label: 'Analog Film' },
  { id: 'additive', label: 'Additive' },
  { id: 'screen', label: 'Screen' },
  { id: 'lighten', label: 'Lighten' },
  { id: 'multiply', label: 'Multiply' },
  { id: 'soft_light', label: 'Soft Light' },
  { id: 'overlay', label: 'Overlay' },
];

const FILM_PROFILES: { id: FilmResponseProfile; label: string }[] = [
  { id: 'neutral_analog', label: 'Neutral' },
  { id: 'portra_warm', label: 'Portra Warm' },
  { id: 'cinestill_cool', label: 'Cinestill' },
  { id: 'ilford_bw', label: 'Ilford B&W' },
];

const MASK_MODES: { id: TonalMaskMode; label: string }[] = [
  { id: 'none', label: 'Off' },
  { id: 'luminance', label: 'Luminance' },
  { id: 'highlight_weighted', label: 'Highlights' },
  { id: 'shadow_weighted', label: 'Shadows' },
];

function StepControlRow({
  label,
  valueText,
  onMinus,
  onPlus,
  skin,
}: {
  label: string;
  valueText: string;
  onMinus: () => void;
  onPlus: () => void;
  skin: CameraSkin;
}) {
  return (
    <View style={styles.stepRow}>
      <Text style={[styles.stepLabel, { color: skin.textPrimary }]}>{label}</Text>
      <View style={styles.stepRight}>
        <Pressable
          onPress={() => {
            haptics.vernierDialTick(0.1);
            soundEngine.playVernierTick(0.1);
            onMinus();
          }}
          style={[styles.stepBtn, { backgroundColor: skin.bodyElevated }]}
        >
          <Text style={[styles.stepBtnText, { color: skin.textPrimary }]}>−</Text>
        </Pressable>
        <Text style={[styles.stepVal, { color: skin.wheelHorizontal }]}>{valueText}</Text>
        <Pressable
          onPress={() => {
            haptics.vernierDialTick(0.1);
            soundEngine.playVernierTick(0.1);
            onPlus();
          }}
          style={[styles.stepBtn, { backgroundColor: skin.bodyElevated }]}
        >
          <Text style={[styles.stepBtnText, { color: skin.textPrimary }]}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const clampVal = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function DoubleExposureDarkroomModal({
  visible,
  skin,
  firstUri,
  secondUri,
  config,
  saving,
  onChangeConfig,
  onRetakeFirst,
  onRetakeSecond,
  onResetBoth,
  onSaveFullRes,
}: DoubleExposureDarkroomModalProps) {
  const [previewState, setPreviewState] = useState<{ pairKey: string; uri: string } | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [renderingPreview, setRenderingPreview] = useState(false);
  const [aligning, setAligning] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const renderSeqRef = useRef(0);
  const pairKey = `${firstUri ?? ''}|${secondUri ?? ''}`;

  useEffect(() => {
    if (!visible || !firstUri || !secondUri) {
      return;
    }
    const seq = ++renderSeqRef.current;
    const timer = setTimeout(() => {
      setPreviewError(null);
      setRenderingPreview(true);
      renderDoubleExposurePreview(firstUri, secondUri, config, 840)
        .then((res) => {
          if (renderSeqRef.current === seq) {
            setPreviewState({ pairKey, uri: res.uri });
          }
        })
        .catch((err) => {
          if (renderSeqRef.current === seq) {
            setPreviewError(err instanceof Error ? err.message : 'Preview render failed');
          }
        })
        .finally(() => {
          if (renderSeqRef.current === seq) {
            setRenderingPreview(false);
          }
        });
    }, 65);

    return () => {
      clearTimeout(timer);
      cancelDoubleExposureProcessing();
    };
  }, [config, firstUri, pairKey, secondUri, visible]);

  const activePreviewUri = previewState?.pairKey === pairKey ? previewState.uri : secondUri;

  const handleAutoAlign = async () => {
    if (!firstUri || !secondUri || aligning) return;
    setAligning(true);
    haptics.lightImpact();
    soundEngine.playSwitch();
    try {
      const off = await computeAutoAlignment(firstUri, secondUri);
      onChangeConfig({
        offsetX: Number(off.offsetX.toFixed(3)),
        offsetY: Number(off.offsetY.toFixed(3)),
      });
      haptics.focusLock();
    } finally {
      setAligning(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen">
      <SafeAreaView style={[styles.container, { backgroundColor: skin.bodyBg }]}>
        {/* TOP HEADER */}
        <View style={styles.header}>
          <Pressable
            onPress={() => {
              haptics.buttonPressRelease();
              soundEngine.playSwitch();
              onResetBoth();
            }}
            style={[styles.iconPill, { backgroundColor: skin.bodySurface }]}
          >
            <Trash2 size={14} color="#FF6B6B" />
            <Text style={[styles.iconPillText, { color: '#FF6B6B' }]}>RESET</Text>
          </Pressable>
          <Text style={[styles.title, { color: skin.textPrimary }]}>DARKROOM 2X</Text>
          <TactileButton
            compact
            active
            skin={skin}
            label={saving ? 'SAVING…' : 'SAVE FULL'}
            onPress={() => {
              if (!saving) onSaveFullRes();
            }}
            icon={<Check size={14} color="#FFF" />}
          />
        </View>

        {/* COMPOSITE PREVIEW CANVAS */}
        <View style={[styles.previewStage, { backgroundColor: '#0A0B0E' }]}>
          {activePreviewUri ? (
            <ExpoImage
              source={{ uri: activePreviewUri }}
              contentFit="contain"
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          {renderingPreview || saving ? (
            <View style={styles.loadingBadge}>
              <ActivityIndicator size="small" color={skin.wheelHorizontal} />
              <Text style={styles.loadingText}>
                {saving ? 'EXPORTING LINEAR 16-BIT…' : 'DEVELOPING…'}
              </Text>
            </View>
          ) : previewError ? (
            <View style={styles.loadingBadge}>
              <Text style={[styles.loadingText, { color: '#FF6B6B' }]}>{previewError}</Text>
            </View>
          ) : null}
        </View>

        {/* SOURCE RETAKE & AUTO ALIGN STRIP */}
        <View style={styles.retakeStrip}>
          <Pressable
            onPress={() => {
              haptics.buttonPressRelease();
              soundEngine.playSwitch();
              onRetakeFirst();
            }}
            style={[styles.retakeBtn, { backgroundColor: skin.bodySurface }]}
          >
            <RotateCcw size={12} color={skin.textPrimary} />
            <Text style={[styles.retakeText, { color: skin.textPrimary }]}>RETAKE 1</Text>
          </Pressable>
          <Pressable
            onPress={() => {
              haptics.buttonPressRelease();
              soundEngine.playSwitch();
              onRetakeSecond();
            }}
            style={[styles.retakeBtn, { backgroundColor: skin.bodySurface }]}
          >
            <RotateCcw size={12} color={skin.textPrimary} />
            <Text style={[styles.retakeText, { color: skin.textPrimary }]}>RETAKE 2</Text>
          </Pressable>
          <Pressable
            onPress={handleAutoAlign}
            disabled={aligning}
            style={[styles.retakeBtn, { backgroundColor: skin.bodySurface, borderColor: skin.accent }]}
          >
            <Wand2 size={12} color={skin.wheelHorizontal} />
            <Text style={[styles.retakeText, { color: skin.wheelHorizontal }]}>
              {aligning ? 'ALIGNING…' : 'AUTO ALIGN'}
            </Text>
          </Pressable>
        </View>

        {/* CONTROLS SCROLL */}
        <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
          {/* BLEND MODES */}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {BLEND_MODES.map((m) => {
              const active = config.blendMode === m.id;
              return (
                <Pressable
                  key={m.id}
                  onPress={() => {
                    haptics.lightImpact();
                    soundEngine.playSwitch();
                    onChangeConfig({ blendMode: m.id });
                  }}
                  style={[
                    styles.modeChip,
                    { backgroundColor: skin.bodySurface, borderColor: active ? skin.wheelHorizontal : 'transparent' },
                  ]}
                >
                  <Text style={[styles.modeChipText, { color: active ? skin.wheelHorizontal : skin.textPrimary }]}>
                    {m.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* CORE EV BALANCE */}
          <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
            <StepControlRow
              label="Exposure 1 (EV)"
              valueText={`${config.exposure1EV >= 0 ? '+' : ''}${config.exposure1EV.toFixed(2)}`}
              onMinus={() => onChangeConfig({ exposure1EV: clampVal(Number((config.exposure1EV - 0.25).toFixed(2)), -3, 3) })}
              onPlus={() => onChangeConfig({ exposure1EV: clampVal(Number((config.exposure1EV + 0.25).toFixed(2)), -3, 3) })}
              skin={skin}
            />
            <StepControlRow
              label="Exposure 2 (EV)"
              valueText={`${config.exposure2EV >= 0 ? '+' : ''}${config.exposure2EV.toFixed(2)}`}
              onMinus={() => onChangeConfig({ exposure2EV: clampVal(Number((config.exposure2EV - 0.25).toFixed(2)), -3, 3) })}
              onPlus={() => onChangeConfig({ exposure2EV: clampVal(Number((config.exposure2EV + 0.25).toFixed(2)), -3, 3) })}
              skin={skin}
            />
          </View>

          {/* EXPANDABLE ADVANCED DARKROOM LAB */}
          <Pressable
            onPress={() => {
              haptics.lightImpact();
              soundEngine.playSwitch();
              setAdvancedOpen((p) => !p);
            }}
            style={[styles.advHeader, { backgroundColor: skin.bodySurface }]}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Sparkles size={14} color={skin.wheelHorizontal} />
              <Text style={[styles.advTitle, { color: skin.textPrimary }]}>
                ADVANCED ANALOG LAB (FILM / MASK / ALIGN)
              </Text>
            </View>
            {advancedOpen ? (
              <ChevronUp size={16} color={skin.textMuted} />
            ) : (
              <ChevronDown size={16} color={skin.textMuted} />
            )}
          </Pressable>

          {advancedOpen ? (
            <View style={styles.advBody}>
              {/* FILM PROFILE */}
              <Text style={[styles.subLabel, { color: skin.textMuted }]}>FILM EMULSION CURVE</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {FILM_PROFILES.map((fp) => {
                  const active = config.filmProfile === fp.id;
                  return (
                    <Pressable
                      key={fp.id}
                      onPress={() => {
                        haptics.lightImpact();
                        onChangeConfig({ filmProfile: fp.id });
                      }}
                      style={[
                        styles.modeChip,
                        { backgroundColor: skin.bodySurface, borderColor: active ? skin.accent : 'transparent' },
                      ]}
                    >
                      <Text style={[styles.modeChipText, { color: active ? skin.accent : skin.textPrimary }]}>
                        {fp.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
                <StepControlRow
                  label="Highlight Shoulder"
                  valueText={`${Math.round(config.highlightCompression * 100)}%`}
                  onMinus={() => onChangeConfig({ highlightCompression: clampVal(Number((config.highlightCompression - 0.1).toFixed(2)), 0, 1) })}
                  onPlus={() => onChangeConfig({ highlightCompression: clampVal(Number((config.highlightCompression + 0.1).toFixed(2)), 0, 1) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Shadow Density (Toe)"
                  valueText={`${Math.round(config.shadowDensity * 100)}%`}
                  onMinus={() => onChangeConfig({ shadowDensity: clampVal(Number((config.shadowDensity - 0.1).toFixed(2)), 0, 1) })}
                  onPlus={() => onChangeConfig({ shadowDensity: clampVal(Number((config.shadowDensity + 0.1).toFixed(2)), 0, 1) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Midtone Contrast"
                  valueText={`${config.midtoneContrast >= 0 ? '+' : ''}${Math.round(config.midtoneContrast * 100)}%`}
                  onMinus={() => onChangeConfig({ midtoneContrast: clampVal(Number((config.midtoneContrast - 0.1).toFixed(2)), -0.5, 0.8) })}
                  onPlus={() => onChangeConfig({ midtoneContrast: clampVal(Number((config.midtoneContrast + 0.1).toFixed(2)), -0.5, 0.8) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Black Point"
                  valueText={`${(config.blackPoint * 100).toFixed(1)}%`}
                  onMinus={() => onChangeConfig({ blackPoint: clampVal(Number((config.blackPoint - 0.01).toFixed(3)), 0, 0.15) })}
                  onPlus={() => onChangeConfig({ blackPoint: clampVal(Number((config.blackPoint + 0.01).toFixed(3)), 0, 0.15) })}
                  skin={skin}
                />
                <StepControlRow
                  label="White Point"
                  valueText={`${Math.round(config.whitePoint * 100)}%`}
                  onMinus={() => onChangeConfig({ whitePoint: clampVal(Number((config.whitePoint - 0.05).toFixed(2)), 0.75, 1.35) })}
                  onPlus={() => onChangeConfig({ whitePoint: clampVal(Number((config.whitePoint + 0.05).toFixed(2)), 0.75, 1.35) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Overall EV Trim"
                  valueText={`${config.masterExposureEV >= 0 ? '+' : ''}${config.masterExposureEV.toFixed(2)}`}
                  onMinus={() => onChangeConfig({ masterExposureEV: clampVal(Number((config.masterExposureEV - 0.2).toFixed(2)), -1.5, 1.5) })}
                  onPlus={() => onChangeConfig({ masterExposureEV: clampVal(Number((config.masterExposureEV + 0.2).toFixed(2)), -1.5, 1.5) })}
                  skin={skin}
                />
              </View>

              {/* TONAL MASKING */}
              <Text style={[styles.subLabel, { color: skin.textMuted }]}>TONAL MASKING</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
                {MASK_MODES.map((mm) => {
                  const active = config.tonalMaskMode === mm.id;
                  return (
                    <Pressable
                      key={mm.id}
                      onPress={() => {
                        haptics.lightImpact();
                        onChangeConfig({ tonalMaskMode: mm.id });
                      }}
                      style={[
                        styles.modeChip,
                        { backgroundColor: skin.bodySurface, borderColor: active ? skin.accent : 'transparent' },
                      ]}
                    >
                      <Text style={[styles.modeChipText, { color: active ? skin.accent : skin.textPrimary }]}>
                        {mm.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
                <StepControlRow
                  label="Mask Strength"
                  valueText={`${Math.round(config.tonalMaskStrength * 100)}%`}
                  onMinus={() => onChangeConfig({ tonalMaskStrength: clampVal(Number((config.tonalMaskStrength - 0.1).toFixed(2)), 0, 1) })}
                  onPlus={() => onChangeConfig({ tonalMaskStrength: clampVal(Number((config.tonalMaskStrength + 0.1).toFixed(2)), 0, 1) })}
                  skin={skin}
                />
              </View>

              {/* REGISTRATION / ALIGNMENT */}
              <View style={styles.alignHeader}>
                <Text style={[styles.subLabel, { color: skin.textMuted }]}>REGISTRATION & CROP</Text>
                <Pressable
                  onPress={() => {
                    haptics.lightImpact();
                    onChangeConfig({ offsetX: 0, offsetY: 0, scale: 1, rotationDeg: 0 });
                  }}
                >
                  <Text style={{ color: skin.accent, fontSize: 10, fontWeight: '800' }}>RESET ALIGN</Text>
                </Pressable>
              </View>
              <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
                <StepControlRow
                  label="Shift Horizontal"
                  valueText={`${Math.round(config.offsetX * 100)}%`}
                  onMinus={() => onChangeConfig({ offsetX: clampVal(Number((config.offsetX - 0.03).toFixed(3)), -0.5, 0.5) })}
                  onPlus={() => onChangeConfig({ offsetX: clampVal(Number((config.offsetX + 0.03).toFixed(3)), -0.5, 0.5) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Shift Vertical"
                  valueText={`${Math.round(config.offsetY * 100)}%`}
                  onMinus={() => onChangeConfig({ offsetY: clampVal(Number((config.offsetY - 0.03).toFixed(3)), -0.5, 0.5) })}
                  onPlus={() => onChangeConfig({ offsetY: clampVal(Number((config.offsetY + 0.03).toFixed(3)), -0.5, 0.5) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Scale Frame 1"
                  valueText={`${config.scale.toFixed(2)}×`}
                  onMinus={() => onChangeConfig({ scale: clampVal(Number((config.scale - 0.08).toFixed(2)), 0.5, 2.5) })}
                  onPlus={() => onChangeConfig({ scale: clampVal(Number((config.scale + 0.08).toFixed(2)), 0.5, 2.5) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Rotate Frame 1"
                  valueText={`${Math.round(config.rotationDeg)}°`}
                  onMinus={() => onChangeConfig({ rotationDeg: clampVal(config.rotationDeg - 3, -180, 180) })}
                  onPlus={() => onChangeConfig({ rotationDeg: clampVal(config.rotationDeg + 3, -180, 180) })}
                  skin={skin}
                />
              </View>

              {/* FILM CHARACTER */}
              <Text style={[styles.subLabel, { color: skin.textMuted }]}>ANALOG CHARACTER</Text>
              <View style={[styles.card, { backgroundColor: skin.bodySurface }]}>
                <StepControlRow
                  label="Film Grain"
                  valueText={`${Math.round(config.grainAmount * 100)}%`}
                  onMinus={() => onChangeConfig({ grainAmount: clampVal(Number((config.grainAmount - 0.08).toFixed(2)), 0, 1) })}
                  onPlus={() => onChangeConfig({ grainAmount: clampVal(Number((config.grainAmount + 0.08).toFixed(2)), 0, 1) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Grain Size"
                  valueText={`${config.grainSize.toFixed(2)}×`}
                  onMinus={() => onChangeConfig({ grainSize: clampVal(Number((config.grainSize - 0.2).toFixed(2)), 0.5, 2.5) })}
                  onPlus={() => onChangeConfig({ grainSize: clampVal(Number((config.grainSize + 0.2).toFixed(2)), 0.5, 2.5) })}
                  skin={skin}
                />
                <StepControlRow
                  label="Halation Glow"
                  valueText={`${Math.round(config.halationAmount * 100)}%`}
                  onMinus={() => onChangeConfig({ halationAmount: clampVal(Number((config.halationAmount - 0.08).toFixed(2)), 0, 1) })}
                  onPlus={() => onChangeConfig({ halationAmount: clampVal(Number((config.halationAmount + 0.08).toFixed(2)), 0, 1) })}
                  skin={skin}
                />
              </View>
            </View>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8 },
  title: { fontSize: 13, fontWeight: '900', letterSpacing: 1.5 },
  iconPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12 },
  iconPillText: { fontSize: 11, fontWeight: '800' },
  previewStage: { height: 300, borderRadius: 18, overflow: 'hidden', position: 'relative' },
  loadingBadge: {
    position: 'absolute',
    bottom: 10,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(10,12,16,0.85)',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
  },
  loadingText: { color: '#FFF', fontSize: 10, fontWeight: '800', letterSpacing: 0.7 },
  retakeStrip: { flexDirection: 'row', gap: 8, marginTop: 10 },
  retakeBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.1)',
  },
  retakeText: { fontSize: 10, fontWeight: '900', letterSpacing: 0.6 },
  scroll: { gap: 10, paddingVertical: 10, paddingBottom: 28 },
  chipRow: { gap: 8, paddingVertical: 2 },
  modeChip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12, borderWidth: 1.5 },
  modeChipText: { fontSize: 12, fontWeight: '800' },
  card: { borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, gap: 4 },
  stepRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 5 },
  stepLabel: { fontSize: 12, fontWeight: '700' },
  stepRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  stepBtn: { width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepBtnText: { fontSize: 16, fontWeight: '900' },
  stepVal: { minWidth: 52, textAlign: 'center', fontSize: 12, fontWeight: '900' },
  advHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 14,
  },
  advTitle: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6 },
  advBody: { gap: 8 },
  subLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 1.2, marginTop: 4 },
  alignHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
});
