import fs from 'fs';
import path from 'path';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  webFrame,
  type MenuItemConstructorOptions,
} from 'electron';
import { availableLanguages } from 'virtual:i18n';

import * as config from '@/config';
import { setLanguage, t } from '@/i18n';
import { restart } from '@/providers/app-controls';
import {
  loadExtensionOnce,
  resolveBundledExtensionDir,
} from '@/providers/extension-loader';
import { openFontSettingsWindow } from '@/providers/font-settings';
import { createPlugin } from '@/utils';

import {
  betterLyricsExtensionFolder,
  DEFAULT_BETTER_LYRICS_ENGINE,
  isNewBetterLyricsEngine,
  normalizeBetterLyricsEngine,
} from './engine';
import {
  betterLyricsToAppLocale,
  buildPublishLanguageScript,
  GLASSY_APP_LANGUAGE_KEY,
  GLASSY_LANGUAGE_EVENT,
  GLASSY_TRANSLATION_LANGUAGE_ATTR,
  GLASSY_UI_LANGUAGE_ATTR,
  resolveSyncedLanguagePayload,
} from './language';
import { settingsWindowThemeCss } from './settings-theme';
import {
  GLASSY_THEME_LOCK_ATTRIBUTE,
  GLASSY_THEME_LOCK_KEY,
  isGlassyMergeTheme,
} from './theme';

// ID này lấy từ manifest key bạn cung cấp, hoặc bạn xem log cũ (mjfeakl...)
// Nếu build xong mở không lên thì check log xem ID thực tế là gì rồi thay vào đây
const EXTENSION_ID = 'effdbpeggelllpfkjppbokhmmiinhlmg';

// Where the settings UI lives inside the extension, if its manifest cannot be read.
const FALLBACK_SETTINGS_PAGES = {
  optionsPage: 'options/index.html',
  popupPage: 'action/index.html',
} as const;

let activeSettingsWindow: BrowserWindow | null = null;

export function notifyBetterLyricsLanguageChanged(
  mainWindow: BrowserWindow,
  appLanguage: string,
): void {
  const payload = resolveSyncedLanguagePayload(appLanguage);
  if (!mainWindow.isDestroyed()) {
    mainWindow.webContents
      .executeJavaScript(buildPublishLanguageScript(appLanguage))
      .catch(() => {});
  }
  if (activeSettingsWindow && !activeSettingsWindow.isDestroyed()) {
    activeSettingsWindow.webContents.send('bl-app-language-changed', payload);
  }
}

function extensionDir(engine?: unknown): string {
  return resolveBundledExtensionDir(betterLyricsExtensionFolder(engine));
}

function ensureBetterLyricsExtensionLoaded(
  engine?: unknown,
): Promise<Electron.Extension | null> {
  return loadExtensionOnce(extensionDir(engine), 'Better Lyrics');
}

// Reads the settings page paths out of the extension's own manifest so an upstream
// rename cannot silently break the menu item again. Falls back to the known-good
// pair when the manifest is missing, unreadable, or does not declare the fields.
function resolveSettingsPages(engine?: unknown): {
  optionsPage: string;
  popupPage: string;
} {
  try {
    const manifestPath = path.join(extensionDir(engine), 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      options_ui?: { page?: unknown };
      action?: { default_popup?: unknown };
    };

    const page = manifest.options_ui?.page;
    const popup = manifest.action?.default_popup;

    return {
      optionsPage:
        typeof page === 'string' && page
          ? page
          : FALLBACK_SETTINGS_PAGES.optionsPage,
      popupPage:
        typeof popup === 'string' && popup
          ? popup
          : FALLBACK_SETTINGS_PAGES.popupPage,
    };
  } catch (err) {
    console.error(
      '[BetterLyrics] Could not read manifest for settings page:',
      err,
    );
    return FALLBACK_SETTINGS_PAGES;
  }
}

export default createPlugin({
  name: () => t('plugins.better-lyrics.name'),
  restartNeeded: false,
  config: {
    enabled: true,
    engine: DEFAULT_BETTER_LYRICS_ENGINE,
    enableV4Scroll: true,
    // Super is the default: it folds overlapping spring waves into one
    // compositor animation per line, so new lines can join mid-scroll without
    // the old busy gate.
    scrollingMode: 'glassyflow-super' as 'glassyflow-super' | 'smooth',
    activeTheme: 'glassy-merge-theme',
  },
  // THÊM PHẦN NÀY: Tạo menu để mở cài đặt
  menu: async ({ getConfig, setConfig, window, refresh }) => {
    const pluginConfig = await getConfig();
    const currentEngine = normalizeBetterLyricsEngine(pluginConfig.engine);
    const isNewEngine = isNewBetterLyricsEngine(currentEngine);

    const menuItems: MenuItemConstructorOptions[] = [
      {
        label: t('plugins.better-lyrics.menu.open-settings'),
        click: async () => {
          const loadedExt = await ensureBetterLyricsExtensionLoaded(currentEngine);
          const extensionId = loadedExt?.id ?? EXTENSION_ID;

          // Create a temp preload script for the settings window
          const preloadCode = `
            const { contextBridge, ipcRenderer } = require('electron');
            contextBridge.exposeInMainWorld('electronBL', {
              getActiveTheme: () => ipcRenderer.invoke('bl-get-active-theme'),
              setActiveTheme: (name) => ipcRenderer.invoke('bl-set-active-theme', name),
              getAppLanguage: () => ipcRenderer.invoke('bl-get-app-language'),
              setAppLanguage: (blLocale) => ipcRenderer.invoke('bl-set-app-language', blLocale),
              onAppLanguageChanged: (callback) => {
                const listener = (_event, payload) => callback(payload);
                ipcRenderer.on('bl-app-language-changed', listener);
                return () => ipcRenderer.removeListener('bl-app-language-changed', listener);
              },
            });
          `;
          const preloadPath = path.join(
            app.getPath('temp'),
            'bl-settings-preload.js',
          );
          fs.writeFileSync(preloadPath, preloadCode);

          const settingsWin = new BrowserWindow({
            width: 600,
            height: 700,
            autoHideMenuBar: true,
            frame: false,
            transparent: true,
            show: false,
            hasShadow: false,
            backgroundColor: '#00000000',
            webPreferences: {
              nodeIntegration: false,
              contextIsolation: true,
              preload: preloadPath,
            },
          });

          // Force canvas transparency for chrome-extension pages
          settingsWin.setBackgroundColor('#00000000');
          activeSettingsWindow = settingsWin;
          settingsWin.on('closed', () => {
            if (activeSettingsWindow === settingsWin) {
              activeSettingsWindow = null;
            }
          });

          const { optionsPage, popupPage } = resolveSettingsPages(currentEngine);

          settingsWin
            .loadURL(`chrome-extension://${extensionId}/${optionsPage}`)
            .catch((err) => {
              console.error('Cannot open settings page:', err);
              settingsWin.loadURL(
                `chrome-extension://${extensionId}/${popupPage}`,
              );
            });

          // Inject frameless window UI after the page loads
          settingsWin.webContents.on('dom-ready', () => {
            settingsWin.webContents
              .executeJavaScript(`
              (function() {
                // --- Inject Styles ---
                const style = document.createElement('style');
                style.textContent = ${JSON.stringify(settingsWindowThemeCss())};
                document.head.appendChild(style);

                // --- Move original body children into wrapper ---
                const wrapper = document.createElement('div');
                wrapper.id = 'glassy-wrapper';

                const titlebar = document.createElement('div');
                titlebar.id = 'glassy-titlebar';
                titlebar.innerHTML = \`
                  <span id="glassy-titlebar-label">${JSON.stringify(t('plugins.better-lyrics.settings-window.title'))
                    .slice(1, -1)
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;')
                    .replace(/>/g, '&gt;')}</span>
                  <div id="glassy-close-btn">
                    <svg viewBox="0 0 24 24">
                      <path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
                    </svg>
                  </div>
                \`;

                const contentArea = document.createElement('div');
                contentArea.id = 'glassy-content';

                // Move all existing body children into the content area
                while (document.body.firstChild) {
                  contentArea.appendChild(document.body.firstChild);
                }

                wrapper.appendChild(titlebar);
                wrapper.appendChild(contentArea);

                // Move modals and absolute elements out of the scrollable content area
                // so they don't scroll with the content and position properly
                const fixedElements = contentArea.querySelectorAll('.ui-modal');
                fixedElements.forEach(el => wrapper.appendChild(el));

                document.body.appendChild(wrapper);

                // --- Close button handler ---
                document.getElementById('glassy-close-btn').addEventListener('click', () => {
                  if (wrapper.classList.contains('closing')) return;
                  wrapper.classList.add('closing');
                  setTimeout(() => {
                    document.title = '__GLASSY_CLOSE__';
                  }, 50);
                });
              })();
            `)
              .then(() => {
                settingsWin.show();
              })
              .catch(console.error);
          });

          // Handle close animation at Electron level
          settingsWin.webContents.on('page-title-updated', (event, title) => {
            event.preventDefault();
            if (title !== '__GLASSY_CLOSE__') return;
            if (settingsWin.isDestroyed()) return;

            setTimeout(() => {
              if (settingsWin.isDestroyed()) return;
              let opacity = 1;
              const steps = 18;
              const interval = 280 / steps;
              const fadeTimer = setInterval(() => {
                opacity -= 1 / steps;
                if (opacity <= 0) {
                  clearInterval(fadeTimer);
                  if (!settingsWin.isDestroyed()) {
                    settingsWin.destroy();
                  }
                } else if (!settingsWin.isDestroyed()) {
                  settingsWin.setOpacity(Math.max(0, opacity));
                } else {
                  clearInterval(fadeTimer);
                }
              }, interval);
            }, 120);
          });
        },
      },
      {
        label: t('plugins.better-lyrics.menu.change-fonts'),
        click: () => {
          openFontSettingsWindow(window);
        },
      },
    ];

    menuItems.push({
      label: t('plugins.better-lyrics.menu.engine.label'),
      submenu: [
        {
          label: t('plugins.better-lyrics.menu.engine.old.label'),
          sublabel: t('plugins.better-lyrics.menu.engine.old.sublabel'),
          toolTip: t('plugins.better-lyrics.menu.engine.old.tooltip'),
          type: 'radio',
          checked: currentEngine === 'old',
          click: async () => {
            if (currentEngine === 'old') return;
            await setConfig({ engine: 'old' });
            await refresh?.();
            const result = await dialog.showMessageBox(window, {
              type: 'info',
              title: t('plugins.better-lyrics.dialog.engine-changed.title'),
              message: t(
                'plugins.better-lyrics.dialog.engine-changed.message-old',
              ),
              buttons: [
                t('main.dialog.restart-required.buttons.restart-now'),
                t('main.dialog.restart-required.buttons.later'),
              ],
              defaultId: 0,
              cancelId: 1,
            });

            if (result.response === 0) {
              restart();
            }
          },
        },
        {
          label: t('plugins.better-lyrics.menu.engine.new.label'),
          sublabel: t('plugins.better-lyrics.menu.engine.new.sublabel'),
          toolTip: t('plugins.better-lyrics.menu.engine.new.tooltip'),
          type: 'radio',
          checked: currentEngine === 'new',
          click: async () => {
            if (currentEngine === 'new') return;
            await setConfig({ engine: 'new' });
            await refresh?.();
            const result = await dialog.showMessageBox(window, {
              type: 'info',
              title: t('plugins.better-lyrics.dialog.engine-changed.title'),
              message: t(
                'plugins.better-lyrics.dialog.engine-changed.message-new',
              ),
              buttons: [
                t('main.dialog.restart-required.buttons.restart-now'),
                t('main.dialog.restart-required.buttons.later'),
              ],
              defaultId: 0,
              cancelId: 1,
            });

            if (result.response === 0) {
              restart();
            }
          },
        },
      ],
    });

    const savedScrolling = pluginConfig.scrollingMode as string | undefined;
    const currentScrolling =
      savedScrolling === 'smooth' ? 'smooth' : 'glassyflow-super';

    // 'smooth' means "let the engine do its own scrolling" (its built-in WAAPI
    // scroll) and injects no scroll script at all. The GPU engine handles
    // scrolling natively so the Scrolling submenu only applies to Old Engine.
    if (!isNewEngine) {
      menuItems.push({
        label: t('plugins.better-lyrics.menu.scrolling.label'),
        submenu: [
          {
            label: t('plugins.better-lyrics.menu.scrolling.smooth.label'),
            sublabel: t('plugins.better-lyrics.menu.scrolling.smooth.sublabel'),
            toolTip: t('plugins.better-lyrics.menu.scrolling.smooth.tooltip'),
            type: 'radio',
            checked: currentScrolling === 'smooth',
            click: async () => {
              if (currentScrolling === 'smooth') return;
              await setConfig({ scrollingMode: 'smooth' });
              await refresh?.();
              const result = await dialog.showMessageBox(window, {
                type: 'info',
                title: t('plugins.better-lyrics.dialog.scrolling-changed.title'),
                message: t(
                  'plugins.better-lyrics.dialog.scrolling-changed.message-smooth',
                ),
                buttons: [
                  t('main.dialog.restart-required.buttons.restart-now'),
                  t('main.dialog.restart-required.buttons.later'),
                ],
                defaultId: 0,
                cancelId: 1,
              });

              if (result.response === 0) {
                restart();
              }
            },
          },
          {
            label: t('plugins.better-lyrics.menu.scrolling.super.label'),
            sublabel: t('plugins.better-lyrics.menu.scrolling.super.sublabel'),
            toolTip: t('plugins.better-lyrics.menu.scrolling.super.tooltip'),
            type: 'radio',
            checked: currentScrolling === 'glassyflow-super',
            click: async () => {
              if (currentScrolling === 'glassyflow-super') return;
              await setConfig({ scrollingMode: 'glassyflow-super' });
              await refresh?.();
              const result = await dialog.showMessageBox(window, {
                type: 'info',
                title: t('plugins.better-lyrics.dialog.scrolling-changed.title'),
                message: t(
                  'plugins.better-lyrics.dialog.scrolling-changed.message-super',
                ),
                buttons: [
                  t('main.dialog.restart-required.buttons.restart-now'),
                  t('main.dialog.restart-required.buttons.later'),
                ],
                defaultId: 0,
                cancelId: 1,
              });

              if (result.response === 0) {
                restart();
              }
            },
          },
        ],
      });
    }

    return menuItems;
  },
  backend: {
    async start({ getConfig, setConfig, window }) {
      const pluginConfig = await getConfig();
      const isGlassyTheme = isGlassyMergeTheme(pluginConfig.activeTheme);
      const isNewEngine = isNewBetterLyricsEngine(pluginConfig.engine);

      console.log(
        '[BetterLyrics] Active theme:',
        pluginConfig.activeTheme || 'glassy-merge-theme (default)',
        '| Engine:',
        isNewEngine ? 'new (GPU)' : 'old (Legacy)',
      );

      // --- Manage album-color-theme-modded and better-lyrics-shaders based on active theme & engine ---
      if (isGlassyTheme) {
        config.plugins.setOptions(
          'album-color-theme-modded',
          { enabled: true },
          [],
        );
        if (!isNewEngine) {
          config.plugins.setOptions(
            'better-lyrics-shaders',
            { enabled: true },
            [],
          );
          console.log(
            '[BetterLyrics] Glassy theme active (Old Engine) → album-color-theme-modded and better-lyrics-shaders enabled',
          );
        } else {
          console.log(
            '[BetterLyrics] Glassy theme active (New Engine) → album-color-theme-modded enabled; Better Lyrics built-in GPU background handles shaders',
          );
        }
      } else {
        config.plugins.setOptions(
          'album-color-theme-modded',
          { enabled: false },
          [],
        );
        console.log(
          '[BetterLyrics] Non-Glassy theme active → album-color-theme-modded disabled',
        );
      }

      await ensureBetterLyricsExtensionLoaded(pluginConfig.engine);

      // (The merge theme and scroll scripts have been moved to the preload script for instant execution without IPC delay)

      // --- IPC handler for theme changes from BL settings UI ---
      ipcMain.removeHandler('bl-set-active-theme');
      ipcMain.handle(
        'bl-set-active-theme',
        async (_event, themeName: string) => {
          const currentTheme =
            (await getConfig()).activeTheme || 'glassy-merge-theme';
          if (currentTheme === themeName) return { changed: false };

          await setConfig({ activeTheme: themeName });
          console.log(
            `[BetterLyrics] Theme changed: ${currentTheme} → ${themeName}`,
          );

          // Show restart dialog
          const result = await dialog.showMessageBox(window, {
            type: 'info',
            title: t('plugins.better-lyrics.dialog.theme-changed.title'),
            message: t('plugins.better-lyrics.dialog.theme-changed.message'),
            buttons: [
              t('main.dialog.restart-required.buttons.restart-now'),
              t('main.dialog.restart-required.buttons.later'),
            ],
            defaultId: 0,
            cancelId: 1,
          });

          if (result.response === 0) {
            restart();
          }

          return { changed: true, theme: themeName };
        },
      );

      // --- IPC handler to get current theme ---
      ipcMain.removeHandler('bl-get-active-theme');
      ipcMain.handle('bl-get-active-theme', async () => {
        const cfg = await getConfig();
        return cfg.activeTheme || 'glassy-merge-theme';
      });

      // --- IPC handlers for Glassy Music <-> Better Lyrics language sync ---
      ipcMain.removeHandler('bl-get-app-language');
      ipcMain.handle('bl-get-app-language', () => {
        return resolveSyncedLanguagePayload(
          config.get('options.language') ?? 'en',
        );
      });

      ipcMain.removeHandler('bl-set-app-language');
      ipcMain.handle(
        'bl-set-app-language',
        async (_event, blLocale: string) => {
          const appLang = betterLyricsToAppLocale(blLocale, availableLanguages);
          if (!appLang) {
            return { changed: false };
          }
          const currentLang = config.get('options.language') ?? 'en';
          if (currentLang === appLang) {
            return { changed: false, appLanguage: appLang };
          }

          config.setMenuOption('options.language', appLang);
          await setLanguage(appLang);
          try {
            const { refreshMenu } = await import('@/menu');
            await refreshMenu(window);
          } catch (err) {
            console.warn('[BetterLyrics] Failed to refresh menu:', err);
          }
          notifyBetterLyricsLanguageChanged(window, appLang);

          await dialog.showMessageBox(window, {
            title: t('main.menu.options.submenu.language.dialog.title'),
            message: t('main.menu.options.submenu.language.dialog.message'),
          });

          return { changed: true, appLanguage: appLang };
        },
      );
    },
  },
  preload: {
    async start({ getConfig }) {
      const pluginConfig = await getConfig();
      const isGlassyTheme = isGlassyMergeTheme(pluginConfig.activeTheme);
      const isNewEngine = isNewBetterLyricsEngine(pluginConfig.engine);
      const extFolder = betterLyricsExtensionFolder(pluginConfig.engine);

      // The shaders content script reads these to pin itself to default settings.
      // Published on two channels because they fail in different ways: the DOM is
      // shared by every world on the page but is not yet built this early, while
      // localStorage is available immediately. Either one is enough.
      // Both branches run so a flag left behind by a previous session on the
      // glassy theme is cleared when the user switches away from it.
      const shouldLockShaders = isGlassyTheme && !isNewEngine;
      const publishThemeLock = () => {
        try {
          if (shouldLockShaders) {
            localStorage.setItem(GLASSY_THEME_LOCK_KEY, '1');
          } else {
            localStorage.removeItem(GLASSY_THEME_LOCK_KEY);
          }
        } catch (err) {
          console.error(
            '[BetterLyrics Preload] Could not publish the theme lock flag:',
            err,
          );
        }

        const root = document.documentElement;
        if (!root) return;
        if (shouldLockShaders) {
          root.setAttribute(GLASSY_THEME_LOCK_ATTRIBUTE, '1');
        } else {
          root.removeAttribute(GLASSY_THEME_LOCK_ATTRIBUTE);
        }
      };

      const runOnDomReady = (fn: () => void) => {
        if (document.readyState !== 'loading') {
          fn();
        } else {
          window.addEventListener('DOMContentLoaded', fn, { once: true });
        }
      };

      publishThemeLock();
      // YouTube Music replaces the document element during its own boot, which
      // would drop the attribute set above.
      window.addEventListener('DOMContentLoaded', publishThemeLock);

      const syncedLanguage = resolveSyncedLanguagePayload(
        config.get('options.language') ?? 'en',
      );
      const publishAppLanguage = () => {
        try {
          localStorage.setItem(
            GLASSY_APP_LANGUAGE_KEY,
            JSON.stringify(syncedLanguage),
          );
        } catch (err) {
          console.error(
            '[BetterLyrics Preload] Could not publish app language:',
            err,
          );
        }

        const root = document.documentElement;
        if (!root) return;
        root.setAttribute(GLASSY_UI_LANGUAGE_ATTR, syncedLanguage.uiLanguage);
        if (syncedLanguage.translationLanguage) {
          root.setAttribute(
            GLASSY_TRANSLATION_LANGUAGE_ATTR,
            syncedLanguage.translationLanguage,
          );
        } else {
          root.removeAttribute(GLASSY_TRANSLATION_LANGUAGE_ATTR);
        }
        window.dispatchEvent(
          new CustomEvent(GLASSY_LANGUAGE_EVENT, { detail: syncedLanguage }),
        );
      };

      publishAppLanguage();
      window.addEventListener('DOMContentLoaded', publishAppLanguage);

      let basePath = path.join(__dirname, '../../');
      if (!fs.existsSync(path.join(basePath, 'extensions', extFolder))) {
        basePath = process.resourcesPath;
      }

      const blExtRoot = path.join(basePath, 'extensions', extFolder);
      const scriptFileNames: string[] = [];

      // 1. Eagerly read theme files only if Glassy Merge Theme is active
      if (isGlassyTheme) {
        scriptFileNames.push('mergetheme.js', 'fix.js');
      }

      // 2. Which scroll script to inject, for ANY theme on Old Engine. 'smooth'
      // or New Engine (GPU) means the engine handles its own scrolling.
      const scrollScripts: Record<string, string | null> = {
        'glassyflow-super': 'glassyflow-super.js',
        'smooth': null,
      };
      const rawScrollMode =
        (pluginConfig.scrollingMode as string | undefined) ??
        'glassyflow-super';
      const scrollMode =
        rawScrollMode === 'glassyflow' || rawScrollMode === 'glassyflow-turbo'
          ? 'glassyflow-super'
          : rawScrollMode;
      // An unknown value (config written by a newer build, then downgraded)
      // falls back to Super rather than silently disabling scrolling.
      const scrollScript = isNewEngine
        ? null
        : scrollMode in scrollScripts
          ? scrollScripts[scrollMode]
          : 'glassyflow-super.js';

      const GLASSYFLOW_ENABLED_ATTR = 'data-glassyflow-enabled';
      const usesGlassyFlowScroll =
        !isNewEngine &&
        pluginConfig.enableV4Scroll !== false &&
        Boolean(scrollScript);
      const applyGlassyFlowScrollVars = (): void => {
        const root = document.documentElement;
        if (!root) return;
        if (usesGlassyFlowScroll) {
          root.setAttribute(GLASSYFLOW_ENABLED_ATTR, 'true');
          root.style.setProperty('--blyrics-animate-scroll', '0', 'important');
          root.style.setProperty(
            '--blyrics-lyric-scroll-duration',
            '0ms',
            'important',
          );
        } else {
          root.removeAttribute(GLASSYFLOW_ENABLED_ATTR);
        }
      };

      // Mark GlassyFlow scroll ownership on <html> immediately and after
      // DOMContentLoaded (YTM can replace documentElement during boot). Unlike
      // --blyrics-animate-scroll (which GlassyFlow removes on resize/no-sync),
      // this attribute stays set so the lyrics engine keeps smoothScroll=false.
      applyGlassyFlowScrollVars();
      window.addEventListener('DOMContentLoaded', applyGlassyFlowScrollVars, {
        once: true,
      });

      if (pluginConfig.enableV4Scroll !== false && scrollScript) {
        scriptFileNames.push(scrollScript);
      }

      // Read scripts asynchronously in parallel so preload never blocks on sync disk I/O,
      // while preserving exact sequential execution order once the DOM is ready.
      if (scriptFileNames.length > 0) {
        const scriptsPromise = Promise.all(
          scriptFileNames.map(async (fileName) => {
            try {
              return await fs.promises.readFile(
                path.join(blExtRoot, fileName),
                'utf8',
              );
            } catch (err) {
              console.error(
                `[BetterLyrics Preload] Failed to read ${fileName}:`,
                err,
              );
              return null;
            }
          }),
        );

        runOnDomReady(() => {
          void (async () => {
            const scriptsToInject = (await scriptsPromise).filter(
              (code): code is string => typeof code === 'string' && code.length > 0,
            );
            for (const scriptCode of scriptsToInject) {
              try {
                await webFrame.executeJavaScript(scriptCode);
              } catch (err) {
                console.error(
                  '[BetterLyrics Preload] Failed to execute injected script via webFrame:',
                  err,
                );
              }
            }
            console.log(
              '[BetterLyrics Preload] Successfully injected scripts securely via webFrame.',
            );
            if (usesGlassyFlowScroll) {
              window.dispatchEvent(new CustomEvent('blyrics-glassyflow-ready'));
            }
          })();
        });
      }
    },
  },
});
