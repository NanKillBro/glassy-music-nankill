import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { backend } from './backend';
import { DEFAULT_CONFIG } from './constants';
import { onMenu } from './menu';
import {
  onConfigChange,
  onPlayerApiReady,
  onRendererStart,
  onRendererStop,
} from './renderer';
import style from './style.css?inline';

export default createPlugin({
  name: () => t('plugins.transparent-player.name'),
  description: () => t('plugins.transparent-player.description'),
  addedVersion: '3.11.x',
  restartNeeded: true,
  config: DEFAULT_CONFIG,
  stylesheets: [style],
  menu: onMenu,
  backend,
  renderer: {
    start: onRendererStart,
    onPlayerApiReady,
    onConfigChange,
    stop: onRendererStop,
  },
});
