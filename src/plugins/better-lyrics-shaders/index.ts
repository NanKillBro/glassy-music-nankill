import {
  BrowserWindow,
  type MenuItemConstructorOptions,
} from 'electron';

import * as config from '@/config';
import { t } from '@/i18n';
import {
  loadExtensionOnce,
  resolveBundledExtensionDir,
} from '@/providers/extension-loader';
import { createPlugin } from '@/utils';

import { isNewBetterLyricsEngine } from '../better-lyrics/engine';
import {
  isGlassyMergeTheme,
  POPUP_LOCK_HASH,
} from '../better-lyrics/theme';

// 1. Định nghĩa kiểu dữ liệu cho Config (Chỉ giữ lại enabled)
export type BetterLyricsShadersConfig = {
  enabled: boolean;
};

let extensionId: string | null = null;
let popupWindow: BrowserWindow | null = null;

function getExtensionPath(): string {
  return resolveBundledExtensionDir('bls');
}

async function getOrLoadExtensionId(): Promise<string | null> {
  if (extensionId) return extensionId;

  const extensionPath = getExtensionPath();
  const ext = await loadExtensionOnce(extensionPath, 'Better Lyrics Shaders');
  if (ext) {
    extensionId = ext.id;
    return extensionId;
  }
  return null;
}

export default createPlugin({
  name: () => t('plugins.better-lyrics-shaders.name'),
  description: () => t('plugins.better-lyrics-shaders.description'),
  restartNeeded: false,

  // 2. Config mặc định
  config: {
    enabled: true,
  } as BetterLyricsShadersConfig,

  menu: async (): Promise<MenuItemConstructorOptions[]> => {
    // Kept inside `menu` (which the plugin loader strips from the renderer and
    // preload bundles) so the `@/config` import cannot leak into them.
    const popupLockHash = (): string => {
      const blConfig = config.plugins.getOptions<{ activeTheme?: string }>(
        'better-lyrics',
      );
      return isGlassyMergeTheme(blConfig?.activeTheme) ? POPUP_LOCK_HASH : '';
    };

    return [
      {
        label: t('plugins.better-lyrics-shaders.menu.open-settings'),
        click: async () => {
          const extId = await getOrLoadExtensionId();
          if (!extId) {
            console.error(
              '[Better Lyrics Shaders] Extension ID not available yet',
            );
            return;
          }

          if (popupWindow && !popupWindow.isDestroyed()) {
            if (popupWindow.isMinimized()) popupWindow.restore();
            popupWindow.focus();
            return;
          }

          popupWindow = new BrowserWindow({
            width: 430,
            height: 600,
            useContentSize: true,
            autoHideMenuBar: true,
            webPreferences: {
              contextIsolation: true,
              nodeIntegration: false,
            },
          });

          popupWindow.loadURL(
            `chrome-extension://${extId}/popup.html${popupLockHash()}`,
          );

          popupWindow.on('closed', () => {
            popupWindow = null;
          });
        },
      },
    ];
  },

  backend: {
    // 3. Sửa backend để luôn đọc folder 'bls' (skip when New Engine GPU handles backgrounds)
    async start({ getConfig }) {
      const blConfig = config.plugins.getOptions<{ engine?: string }>(
        'better-lyrics',
      );
      if (
        config.plugins.isEnabledSync('better-lyrics') &&
        isNewBetterLyricsEngine(blConfig?.engine)
      ) {
        console.log(
          '[Better Lyrics Shaders] Skipped: Better Lyrics New Engine (GPU) provides built-in backgrounds',
        );
        return;
      }

      const pluginCfg = await getConfig();
      if (pluginCfg.enabled) {
        await getOrLoadExtensionId();
      }
    },
  },
});
