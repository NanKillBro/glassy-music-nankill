import type { FilterConfig, GraphicPresetId, Preset } from './presets';

export const GRAPHIC_BAND_FREQUENCIES = [
  31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000,
] as const;

export const GRAPHIC_BAND_LABELS = [
  '31',
  '62',
  '125',
  '250',
  '500',
  '1k',
  '2k',
  '4k',
  '8k',
  '16k',
] as const;

export const GRAPHIC_BAND_COUNT = GRAPHIC_BAND_FREQUENCIES.length;
export const GRAPHIC_BAND_Q = Math.SQRT2;
export const MIN_BAND_GAIN = -12;
export const MAX_BAND_GAIN = 12;
export const BAND_GAIN_STEP = 0.5;
export const FLAT_BANDS: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

export const IPC_TOGGLE_PANEL = 'equalizer:toggle-panel';

export type EqualizerPresetSelection = GraphicPresetId | 'custom';

export type EqualizerPluginConfig = {
  enabled: boolean;
  filters: FilterConfig[];
  presets: Partial<Record<Preset, boolean>>;
  bands: number[];
  activePreset: EqualizerPresetSelection;
  autoPreamp: boolean;
  showPlayerBarControl: boolean;
};

export const DEFAULT_CONFIG: EqualizerPluginConfig = {
  enabled: false,
  filters: [],
  presets: { 'bass-booster': false },
  // Empty default array prevents stock deepmerge-ts in src/index.ts from prepending zeros.
  bands: [],
  activePreset: 'flat',
  autoPreamp: true,
  showPlayerBarControl: true,
};
