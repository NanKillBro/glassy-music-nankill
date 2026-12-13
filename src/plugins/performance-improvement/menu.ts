import { t } from '@/i18n';

import { resolveConfig, type PerformanceImprovementConfig } from './config';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

const TOGGLES: ReadonlyArray<{
  key: keyof Omit<PerformanceImprovementConfig, 'enabled'>;
  labelKey: string;
}> = [
  {
    key: 'removeTouchOverlayWillChange',
    labelKey:
      'plugins.performance-improvement.menu.remove-touch-overlay-will-change',
  },
  {
    key: 'contentVisibilityListItems',
    labelKey:
      'plugins.performance-improvement.menu.content-visibility-list-items',
  },
  {
    key: 'skipListItemPaddingReflow',
    labelKey:
      'plugins.performance-improvement.menu.skip-list-item-padding-reflow',
  },
  {
    key: 'skipVisibilityLogging',
    labelKey: 'plugins.performance-improvement.menu.skip-visibility-logging',
  },
  {
    key: 'deferOffscreenRedux',
    labelKey: 'plugins.performance-improvement.menu.defer-offscreen-redux',
  },
  {
    key: 'rewriteExpensiveHasSelectors',
    labelKey:
      'plugins.performance-improvement.menu.rewrite-expensive-has-selectors',
  },
  {
    key: 'rm3',
    labelKey: 'plugins.performance-improvement.menu.rm3',
  },
];

export const onMenu = async ({
  getConfig,
  setConfig,
}: MenuContext<PerformanceImprovementConfig>): Promise<MenuTemplate> => {
  const config = resolveConfig(await getConfig());

  return TOGGLES.map(({ key, labelKey }) => ({
    label: t(labelKey),
    type: 'checkbox',
    checked: config[key],
    click(item) {
      setConfig({ [key]: item.checked });
    },
  }));
};
