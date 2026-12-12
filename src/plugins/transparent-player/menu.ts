import is from 'electron-is';

import { t } from '@/i18n';

import { IPC_TOGGLE_PANEL, resolveTransparentConfig } from './constants';
import {
  MACOS_MATERIALS,
  MaterialType,
  WINDOWS_MATERIALS,
  type TransparentPlayerConfig,
} from './types';

import type { MenuTemplate } from '@/menu';
import type { MenuContext } from '@/types/contexts';

export const onMenu = async ({
  window,
  getConfig,
  setConfig,
}: MenuContext<TransparentPlayerConfig>): Promise<MenuTemplate> => {
  const config = resolveTransparentConfig(await getConfig());
  const typeList: readonly MaterialType[] = is.windows()
    ? [MaterialType.NONE, ...WINDOWS_MATERIALS]
    : is.macOS()
      ? [MaterialType.NONE, ...MACOS_MATERIALS]
      : [];

  const effectiveType = typeList.includes(config.type)
    ? config.type
    : MaterialType.NONE;

  const items: MenuTemplate = [
    {
      label: t('plugins.transparent-player.menu.open-settings'),
      type: 'normal',
      click() {
        window.webContents.send(IPC_TOGGLE_PANEL);
      },
    },
    { type: 'separator' },
    {
      label: t('plugins.transparent-player.menu.transparent-fullscreen'),
      type: 'checkbox',
      checked: config.transparentFullscreen,
      click(item) {
        setConfig({ transparentFullscreen: item.checked });
      },
    },
  ];

  if (typeList.length > 0) {
    items.push({
      label: t('plugins.transparent-player.menu.type.label'),
      submenu: typeList.map((type) => ({
        label: t(`plugins.transparent-player.menu.type.submenu.${type}`),
        type: 'radio',
        checked: effectiveType === type,
        click() {
          setConfig({ type });
        },
      })),
    });
  }

  return items;
};
