export interface PerformanceImprovementConfig {
  enabled: boolean;
  rm3: boolean;
  removeTouchOverlayWillChange: boolean;
  contentVisibilityListItems: boolean;
  skipListItemPaddingReflow: boolean;
  skipVisibilityLogging: boolean;
  deferOffscreenRedux: boolean;
  rewriteExpensiveHasSelectors: boolean;
}

export const DEFAULT_CONFIG: PerformanceImprovementConfig = {
  enabled: true,
  rm3: true,
  removeTouchOverlayWillChange: true,
  contentVisibilityListItems: true,
  skipListItemPaddingReflow: true,
  skipVisibilityLogging: true,
  deferOffscreenRedux: true,
  rewriteExpensiveHasSelectors: true,
};

export const resolveConfig = (
  raw?: Partial<PerformanceImprovementConfig>,
): PerformanceImprovementConfig => ({
  enabled: raw?.enabled ?? DEFAULT_CONFIG.enabled,
  rm3: raw?.rm3 ?? DEFAULT_CONFIG.rm3,
  removeTouchOverlayWillChange:
    raw?.removeTouchOverlayWillChange ??
    DEFAULT_CONFIG.removeTouchOverlayWillChange,
  contentVisibilityListItems:
    raw?.contentVisibilityListItems ??
    DEFAULT_CONFIG.contentVisibilityListItems,
  skipListItemPaddingReflow:
    raw?.skipListItemPaddingReflow ?? DEFAULT_CONFIG.skipListItemPaddingReflow,
  skipVisibilityLogging:
    raw?.skipVisibilityLogging ?? DEFAULT_CONFIG.skipVisibilityLogging,
  deferOffscreenRedux:
    raw?.deferOffscreenRedux ?? DEFAULT_CONFIG.deferOffscreenRedux,
  rewriteExpensiveHasSelectors:
    raw?.rewriteExpensiveHasSelectors ??
    DEFAULT_CONFIG.rewriteExpensiveHasSelectors,
});
