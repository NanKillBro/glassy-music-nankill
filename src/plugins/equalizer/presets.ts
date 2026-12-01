import {
  FLAT_BANDS,
  GRAPHIC_BAND_COUNT,
  GRAPHIC_BAND_FREQUENCIES,
  GRAPHIC_BAND_Q,
  MAX_BAND_GAIN,
  MIN_BAND_GAIN,
  type EqualizerPluginConfig,
  type EqualizerPresetSelection,
} from './constants';

export const defaultPresets = ['bass-booster'] as const;
export type Preset = (typeof defaultPresets)[number];

export type FilterConfig = {
  type: BiquadFilterType;
  frequency: number;
  Q: number;
  gain: number;
};

export const presetConfigs: Record<Preset, FilterConfig> = {
  'bass-booster': {
    type: 'lowshelf',
    frequency: 100,
    Q: 1,
    gain: 6.0,
  },
};

export const graphicPresetIds = [
  'flat',
  'bass-booster',
  'bass-reducer',
  'vocal',
  'treble-booster',
  'rock',
  'pop',
  'electronic',
  'acoustic',
] as const;

export type GraphicPresetId = (typeof graphicPresetIds)[number];

export const graphicPresetBands: Record<GraphicPresetId, readonly number[]> = {
  'flat': [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'bass-booster': [6, 5.5, 4, 2, 0, 0, 0, 0, 0, 0],
  'bass-reducer': [-6, -5, -3.5, -1.5, 0, 0, 0, 0, 0, 0],
  'vocal': [-2, -1.5, -1, 1, 3, 4, 3.5, 2, 0, -1],
  'treble-booster': [0, 0, 0, 0, 0, 1, 2.5, 4, 5.5, 6],
  'rock': [4, 3, 1.5, -0.5, -1.5, 0, 2, 3.5, 4.5, 4],
  'pop': [-1, 1.5, 3, 3.5, 1.5, -0.5, -1, 1, 2, 2.5],
  'electronic': [5, 4, 1.5, 0, -1.5, 1, 2.5, 3.5, 4.5, 4],
  'acoustic': [3, 2, 1, 0.5, 1.5, 1.5, 2.5, 3, 2.5, 1.5],
};

const clampBandGain = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  const clamped = Math.min(Math.max(value, MIN_BAND_GAIN), MAX_BAND_GAIN);
  return Math.round(clamped * 10) / 10;
};

export const normalizeBands = (bands: unknown): number[] => {
  if (!Array.isArray(bands) || bands.length === 0) return [...FLAT_BANDS];
  const source =
    bands.length > GRAPHIC_BAND_COUNT
      ? bands.slice(-GRAPHIC_BAND_COUNT)
      : bands;
  return Array.from({ length: GRAPHIC_BAND_COUNT }, (_, i) =>
    clampBandGain(source[i]),
  );
};

export const isFlatBands = (bands: readonly number[]): boolean =>
  bands.every((gain) => Math.abs(gain) < 0.01);

export const matchGraphicPreset = (
  bands: readonly number[],
): EqualizerPresetSelection => {
  for (const presetId of graphicPresetIds) {
    const target = graphicPresetBands[presetId];
    const matches = target.every(
      (value, index) => Math.abs((bands[index] ?? 0) - value) < 0.05,
    );
    if (matches) return presetId;
  }
  return 'custom';
};

export const resolveEffectiveBands = (
  config: Partial<EqualizerPluginConfig>,
): number[] => {
  const normalized = normalizeBands(config.bands);
  const presetUnsetOrFlat =
    !config.activePreset || config.activePreset === 'flat';
  // Upgrade legacy profiles that only persisted `presets['bass-booster']: true`.
  if (
    isFlatBands(normalized) &&
    presetUnsetOrFlat &&
    config.presets?.['bass-booster']
  ) {
    return [...graphicPresetBands['bass-booster']];
  }
  return normalized;
};

export const bandsToFilterConfigs = (
  bands: readonly number[],
): FilterConfig[] => {
  const normalized = normalizeBands(bands);
  if (isFlatBands(normalized)) return [];
  return GRAPHIC_BAND_FREQUENCIES.map((frequency, index) => ({
    type: 'peaking',
    frequency,
    Q: GRAPHIC_BAND_Q,
    gain: normalized[index],
  }));
};
