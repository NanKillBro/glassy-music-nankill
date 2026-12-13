import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import {
  DEFAULT_CONFIG,
  resolveConfig,
  type PerformanceImprovementConfig,
} from './config';
import { onMenu } from './menu';
import { injectHasSelectorFix } from './scripts/has-selectors';
import { injectListItemPaddingFix } from './scripts/list-item-padding';
import { injectOffscreenReduxFix } from './scripts/offscreen-redux';
import { injectRm3 } from './scripts/rm3';
import { injectVisibilityLoggingFix } from './scripts/visibility-logging';
import style from './style.css?inline';

const applyCssFlags = (config: PerformanceImprovementConfig) => {
  const root = document.documentElement;
  if (!root) return;
  root.toggleAttribute(
    'data-pi-no-overlay-will-change',
    config.removeTouchOverlayWillChange,
  );
  root.toggleAttribute(
    'data-pi-list-content-visibility',
    config.contentVisibilityListItems,
  );
};

let rm3Injected = false;

const applyJsPatches = (config: PerformanceImprovementConfig) => {
  if (config.rm3 && !rm3Injected) {
    rm3Injected = true;
    injectRm3();
  }
  if (config.skipListItemPaddingReflow) injectListItemPaddingFix();
  if (config.skipVisibilityLogging) injectVisibilityLoggingFix();
  if (config.deferOffscreenRedux) injectOffscreenReduxFix();
  if (config.rewriteExpensiveHasSelectors) injectHasSelectorFix();
};

export default createPlugin({
  name: () => t('plugins.performance-improvement.name'),
  description: () => t('plugins.performance-improvement.description'),
  restartNeeded: true,
  addedVersion: '3.9.X',
  config: DEFAULT_CONFIG,
  stylesheets: [style],
  menu: onMenu,
  renderer: {
    async start({ getConfig }) {
      const config = resolveConfig(await getConfig());
      applyCssFlags(config);
      applyJsPatches(config);
    },
    onConfigChange(newConfig) {
      const config = resolveConfig(newConfig);
      applyCssFlags(config);
      applyJsPatches(config);
    },
    stop() {
      const root = document.documentElement;
      root?.removeAttribute('data-pi-no-overlay-will-change');
      root?.removeAttribute('data-pi-list-content-visibility');
    },
  },
});
