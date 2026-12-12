import { MaterialType, type TransparentPlayerConfig } from './types';

export const IPC_TOGGLE_PANEL = 'transparent-player:toggle-panel';
export const IPC_FULLSCREEN_STATE = 'transparent-player:fullscreen-state';

export const DEFAULT_CONFIG: TransparentPlayerConfig = {
  enabled: false,
  opacity: 0.4,
  shaderOpacity: 0.65,
  homepageBlurOpacity: 0.45,
  transparentFullscreen: true,
  type: MaterialType.ACRYLIC,
};

export const clampOpacity = (value: unknown, fallback: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
};

export const resolveTransparentConfig = (
  raw: Partial<TransparentPlayerConfig> | undefined,
): TransparentPlayerConfig => ({
  enabled: Boolean(raw?.enabled ?? DEFAULT_CONFIG.enabled),
  opacity: clampOpacity(raw?.opacity, DEFAULT_CONFIG.opacity),
  shaderOpacity: clampOpacity(raw?.shaderOpacity, DEFAULT_CONFIG.shaderOpacity),
  homepageBlurOpacity: clampOpacity(
    raw?.homepageBlurOpacity,
    DEFAULT_CONFIG.homepageBlurOpacity,
  ),
  transparentFullscreen:
    typeof raw?.transparentFullscreen === 'boolean'
      ? raw.transparentFullscreen
      : DEFAULT_CONFIG.transparentFullscreen,
  type:
    raw?.type && Object.values(MaterialType).includes(raw.type)
      ? raw.type
      : DEFAULT_CONFIG.type,
});
