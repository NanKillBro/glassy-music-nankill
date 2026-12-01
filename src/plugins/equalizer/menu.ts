import { t } from '@/i18n';

import { IPC_TOGGLE_PANEL, type EqualizerPluginConfig } from './constants';
import {
  graphicPresetBands,
  graphicPresetIds,
  matchGraphicPreset,
  resolveEffectiveBands,
} from './presets';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

export const onMenu = async ({
  window,
  getConfig,
  setConfig,
}: MenuContext<EqualizerPluginConfig>): Promise<MenuTemplate> => {
  const config = await getConfig();
  const activePreset = matchGraphicPreset(resolveEffectiveBands(config));

  return [
    {
      label: t('plugins.equalizer.menu.open'),
      type: 'normal',
      click: () => {
        window.webContents.send(IPC_TOGGLE_PANEL);
      },
    },
    { type: 'separator' },
    {
      label: t('plugins.equalizer.menu.presets.label'),
      type: 'submenu',
      submenu: graphicPresetIds.map((presetId) => ({
        label: t(`plugins.equalizer.menu.presets.list.${presetId}`),
        type: 'radio',
        checked: activePreset === presetId,
        click() {
          setConfig({
            bands: [...graphicPresetBands[presetId]],
            activePreset: presetId,
            presets: {
              'bass-booster': presetId === 'bass-booster',
            },
          });
        },
      })),
    },
    { type: 'separator' },
    {
      label: t('plugins.equalizer.menu.auto-preamp'),
      type: 'checkbox',
      checked: config.autoPreamp ?? true,
      click(item) {
        setConfig({ autoPreamp: item.checked });
      },
    },
    {
      label: t('plugins.equalizer.menu.show-player-bar-control'),
      type: 'checkbox',
      checked: config.showPlayerBarControl ?? true,
      click(item) {
        setConfig({ showPlayerBarControl: item.checked });
      },
    },
  ];
};
