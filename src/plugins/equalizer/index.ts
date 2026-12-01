import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { DEFAULT_CONFIG, type EqualizerPluginConfig } from './constants';
import { onMenu } from './menu';
import {
  onConfigChange,
  onPlayerApiReady,
  onRendererStart,
  onRendererStop,
} from './renderer';
import style from './style.css?inline';

export type { EqualizerPluginConfig };

export default createPlugin({
  name: () => t('plugins.equalizer.name'),
  description: () => t('plugins.equalizer.description'),
  restartNeeded: false,
  addedVersion: '3.7.X',
  config: DEFAULT_CONFIG,
  stylesheets: [style],
  menu: onMenu,
  renderer: {
    start: onRendererStart,
    onPlayerApiReady,
    onConfigChange,
    stop: onRendererStop,
  },
});
