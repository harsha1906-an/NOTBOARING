import type { AchievementDef } from '@/types/camera';

export const ACHIEVEMENTS: AchievementDef[] = [
  {
    id: 'first_frame',
    title: 'First Click',
    description: 'Capture your very first frame with !Camera.',
    icon: 'camera',
  },
  {
    id: 'raw_purist',
    title: 'RAW Purist',
    description: 'Shoot a SuperRaw DNG digital negative with zero AI bloat.',
    icon: 'aperture',
  },
  {
    id: 'lut_alchemist',
    title: 'LUT Alchemist',
    description: 'Import your own custom .cube 3D LUT file.',
    icon: 'palette',
  },
  {
    id: 'tokyo_drifter',
    title: 'Tokyo Drifter',
    description: 'Capture 5 monochrome shots in Mono Tokyo or Mono Expired.',
    icon: 'moon',
  },
  {
    id: 'skin_collector',
    title: 'Chassis Swapper',
    description: 'Try out 3 different 3D camera skins.',
    icon: 'sparkles',
  },
  {
    id: 'century_roll',
    title: 'Century Roll',
    description: 'Capture 50 total photographs on your roll.',
    icon: 'film',
  },
];
