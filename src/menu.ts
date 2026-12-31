import prompt from 'custom-electron-prompt';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  shell,
  type MenuItem,
} from 'electron';
import is from 'electron-is';
import { satisfies } from 'semver';
import { availableLanguages, languageLabels } from 'virtual:i18n';
import { allPlugins } from 'virtual:plugins';

import {
  getChangelog,
  refreshChangelog,
  serializeForScript,
  type ChangelogPayload,
} from '@/changelog';
import {
  getFullscreenLyricsWindowConfig,
  setFullscreenLyricsWindowConfig,
  toggleFullscreenLyricsWindow,
} from '@/fullscreen-lyrics-window';
import { FULLSCREEN_APPLY_MODE_EVENT } from '@/fullscreen-lyrics-window/channels';
import { APPLICATION_NAME, setLanguage, t } from '@/i18n';

import aboutHtmlRaw from './about.html?raw';
import * as config from './config';
import { getAllMenuTemplate, loadAllMenuPlugins } from './loader/menu';
import { isNewBetterLyricsEngine } from './plugins/better-lyrics/engine';
import { isGlassyMergeTheme } from './plugins/better-lyrics/theme';
import { restart } from './providers/app-controls';
import { openCustomCssWindow } from './providers/custom-css';
import { startingPages } from './providers/extracted-data';
import {
  clearManagedLinuxWebgpuEnv,
  getLinuxWebgpuConfig,
  handleLinuxWebgpuMenuToggle,
} from './providers/linux-webgpu';
import promptOptions from './providers/prompt-options';

import packageJson from '../package.json';

export type MenuTemplate = Electron.MenuItemConstructorOptions[];

// Evaluated lazily on first use (avoids top-level await before app.whenReady())
let inAppMenuActive: boolean | null = null;
const isInAppMenuActive = (): boolean => {
  if (inAppMenuActive === null) {
    inAppMenuActive = config.plugins.isEnabledSync('in-app-menu');
  }
  return inAppMenuActive;
};

let resolveInitialMenuReady: (() => void) | null = null;
const initialMenuReadyPromise = new Promise<void>((resolve) => {
  resolveInitialMenuReady = resolve;
});

export const waitForApplicationMenu = (): Promise<void> =>
  initialMenuReadyPromise;

const pluginEnabledMenu = async (
  plugin: string,
  label = '',
  description?: string ,
  isNew = false,
  hasSubmenu = false,
  refreshMenu?: () => void,
): Promise<Electron.MenuItemConstructorOptions> => {
  const betterLyricsConfig = config.plugins.getOptions<{
    activeTheme?: string;
    engine?: string;
  }>('better-lyrics');
  const isGlassyTheme = isGlassyMergeTheme(betterLyricsConfig?.activeTheme);
  const isNewEngine = isNewBetterLyricsEngine(betterLyricsConfig?.engine);

  const lockedPlugins = ['better-lyrics'];
  if (isGlassyTheme) {
    lockedPlugins.push('album-color-theme-modded');
    if (!isNewEngine) {
      lockedPlugins.push('better-lyrics-shaders');
    }
  }

  // 1. Kiểm tra xem plugin này có nằm trong danh sách bị khóa không
  const isLocked = lockedPlugins.includes(plugin);

  // 2. Logic "Hardcore": Nếu bị khóa, ép config luôn bật ngay lập tức
  // (Đề phòng trường hợp file config.json cũ đang lưu là false)
  if (isLocked && !config.plugins.isEnabledSync(plugin)) {
    config.plugins.enable(plugin);
  }

  return {
    label: label || plugin,
    sublabel: isNew ? t('main.menu.plugins.new') : undefined,
    toolTip: description,
    type: 'checkbox',
    visible:
      (!isGlassyTheme && plugin === 'album-color-theme-modded') ||
      (isNewEngine && plugin === 'better-lyrics-shaders')
        ? false
        : true,

    // 3. Hiển thị dấu tích: Nếu Locked thì luôn True, ngược lại thì lấy theo config
    checked: isLocked ? true : await config.plugins.isEnabled(plugin),

    // 4. Khóa thao tác: Nếu Locked thì Disable (xám mờ đi) để không click được
    enabled: !isLocked,

    click(item: Electron.MenuItem) {
      // Safety check: Nếu bị khóa thì không làm gì cả (dù UI đã chặn rồi)
      if (isLocked) return;

      if (item.checked) {
        config.plugins.enable(plugin);
      } else {
        config.plugins.disable(plugin);
      }

      if (hasSubmenu) {
        refreshMenu?.();
      }
    },
  };
};

export const refreshMenu = async (win: BrowserWindow) => {
  await setApplicationMenu(win);
  if (isInAppMenuActive()) {
    win.webContents.send('refresh-in-app-menu');
  }
};

// ... existing imports

// Biến lưu giữ cửa sổ About để kiểm tra xem nó đã mở chưa
let aboutWindow: BrowserWindow | null = null;

// Hàm mở cửa sổ About Custom
export const openAboutWindow = (parentWin?: BrowserWindow) => {
  if (aboutWindow && !aboutWindow.isDestroyed()) {
    aboutWindow.focus();
    return;
  }

  aboutWindow = new BrowserWindow({
    parent: parentWin,
    // modal removed — prevents parent window flash on close
    width: 600,
    height: 700,
    resizable: false,
    title: t('main.about.title'),
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    frame: false,
    transparent: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  aboutWindow.once('ready-to-show', () => {
    aboutWindow?.show();
  });

  // Nội dung HTML/CSS nạp từ file riêng
  const initialChangelog = getChangelog();
  const escapeHtml = (value: string) =>
    value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const htmlContent = aboutHtmlRaw
    .replace('${packageJson.version}', () => packageJson.version)
    .replace(
      '/*__CHANGELOG_DATA__*/null',
      () => serializeForScript(initialChangelog),
    )
    .replace('__ABOUT_CLOSE__', () => escapeHtml(t('main.about.close')))
    .replace('__ABOUT_DEVELOPED_BY__', () =>
      escapeHtml(t('main.about.developed-by')),
    )
    .replace('__ABOUT_WHATS_NEW__', () =>
      escapeHtml(t('main.about.whats-new')),
    )
    .replace('__ABOUT_BASED_ON__', () => escapeHtml(t('main.about.based-on')))
    .replace('__ABOUT_BY__', () => escapeHtml(t('main.about.by')))
    .replace('__ABOUT_SOURCE_CODE__', () =>
      escapeHtml(t('main.about.source-code')),
    )
    .replace('/*__ABOUT_VERSION_TEMPLATE__*/null', () =>
      serializeForScript(t('main.about.version', { version: '__VERSION__' })),
    );

  // Load chuỗi HTML dưới dạng Data URI
  aboutWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);

  const applyChangelog = (payload: ChangelogPayload) => {
    if (!aboutWindow || aboutWindow.isDestroyed()) return;

    aboutWindow.webContents
      .executeJavaScript(
        `window.__glassySetChangelog(${serializeForScript(payload)})`,
      )
      .catch((error: unknown) => {
        console.warn('[changelog] Could not update the About window', error);
      });
  };

  // The renderer defines __glassySetChangelog at the end of the page, so if
  // the request wins the race against the data: URL finishing load, queue it.
  let pendingChangelog: ChangelogPayload | null = null;
  aboutWindow.webContents.once('did-finish-load', () => {
    if (!pendingChangelog) return;
    applyChangelog(pendingChangelog);
    pendingChangelog = null;
  });

  // Mở ngay bằng dữ liệu đã lưu, rồi cập nhật ngầm từ GitHub.
  // Force: mở About là hành động chủ động, luôn muốn dữ liệu mới nhất
  // (ETag vẫn trả 304 khi không đổi nên chi phí rất nhỏ).
  refreshChangelog(true)
    .then((latest) => {
      if (!latest || !aboutWindow || aboutWindow.isDestroyed()) return;
      if (JSON.stringify(latest) === JSON.stringify(initialChangelog)) return;

      if (aboutWindow.webContents.isLoading()) {
        pendingChangelog = latest;
      } else {
        applyChangelog(latest);
      }
    })
    .catch((error: unknown) => {
      console.warn('[changelog] Could not refresh the About window', error);
    });

  // Handle close animation at the Electron level (compositor, not renderer)
  aboutWindow.webContents.on('page-title-updated', (event, title) => {
    event.preventDefault();
    if (title !== '__GLASSY_CLOSE__') return;
    if (!aboutWindow || aboutWindow.isDestroyed()) return;

    // Delay opacity fade by 120ms so CSS scale/blur is visible first
    setTimeout(() => {
      if (!aboutWindow || aboutWindow.isDestroyed()) return;
      let opacity = 1;
      const steps = 18;
      const interval = 280 / steps; // faster fade since we delayed
      const fadeTimer = setInterval(() => {
        opacity -= 1 / steps;
        if (opacity <= 0) {
          clearInterval(fadeTimer);
          if (aboutWindow && !aboutWindow.isDestroyed()) {
            aboutWindow.destroy();
            aboutWindow = null;
          }
        } else if (aboutWindow && !aboutWindow.isDestroyed()) {
          aboutWindow.setOpacity(Math.max(0, opacity));
        } else {
          clearInterval(fadeTimer);
        }
      }, interval);
    }, 120);
  });

  aboutWindow.on('closed', () => {
    aboutWindow = null;
  });
};



export const mainMenuTemplate = async (
  win: BrowserWindow,
): Promise<MenuTemplate> => {
  const innerRefreshMenu = () => refreshMenu(win);
  const { navigationHistory } = win.webContents;
  await loadAllMenuPlugins(win);

  const allPluginsStubs = await allPlugins();

  const menuResult = await Promise.all(
    Object.entries(getAllMenuTemplate()).map(async ([id, template]) => {
      const plugin = allPluginsStubs[id];
      const pluginLabel = plugin?.name?.() ?? id;
      const pluginDescription = plugin?.description?.() ?? undefined;
      const isNew = plugin?.addedVersion
        ? satisfies(packageJson.version, plugin.addedVersion)
        : false;

      if (!(await config.plugins.isEnabled(id))) {
        return [
          id,
          await pluginEnabledMenu(
            id,
            pluginLabel,
            pluginDescription,
            isNew,
            true,
            innerRefreshMenu,
          ),
        ] as const;
      }

      return [
        id,
        {
          label: pluginLabel,
          sublabel: isNew ? t('main.menu.plugins.new') : undefined,
          toolTip: pluginDescription,
          checked: true,
          submenu: [
            await pluginEnabledMenu(
              id,
              t('main.menu.plugins.enabled'),
              undefined,
              false,
              true,
              innerRefreshMenu,
            ),
            { type: 'separator' },
            ...template,
          ],
        } satisfies Electron.MenuItemConstructorOptions,
      ] as const;
    }),
  );

  const hideShadersForNewEngine = isNewBetterLyricsEngine(
    config.plugins.getOptions<{ engine?: string }>('better-lyrics')?.engine,
  );
  const availablePlugins = Object.keys(await allPlugins()).filter(
    (id) => !(hideShadersForNewEngine && id === 'better-lyrics-shaders'),
  );
  const pluginMenus = await Promise.all(
    availablePlugins
      .sort((a, b) => {
        const aPluginLabel = allPluginsStubs[a]?.name?.() ?? a;
        const bPluginLabel = allPluginsStubs[b]?.name?.() ?? b;

        return aPluginLabel.localeCompare(bPluginLabel);
      })
      .map(async (id) => {
        const predefinedTemplate = menuResult.find((it) => it[0] === id);
        if (predefinedTemplate) return predefinedTemplate[1];

        const plugin = allPluginsStubs[id];
        const pluginLabel = plugin?.name?.() ?? id;
        const pluginDescription = plugin?.description?.() ?? undefined;
        const isNew = plugin?.addedVersion
          ? satisfies(packageJson.version, plugin.addedVersion)
          : false;

        return pluginEnabledMenu(
          id,
          pluginLabel,
          pluginDescription,
          isNew,
          true,
          innerRefreshMenu,
        );
      }),
  );

  const fullscreenWindowConfig = getFullscreenLyricsWindowConfig();

  return [
    {
      label: t('main.menu.plugins.label'),
      submenu: pluginMenus,
    },
    {
      label: t('main.menu.options.label'),
      submenu: [
        {
          label: t('main.menu.options.submenu.resume-on-start'),
          type: 'checkbox',
          checked: config.get('options.resumeOnStart'),
          click(item: MenuItem) {
            config.setMenuOption('options.resumeOnStart', item.checked);
          },
        },
        {
          label: t('main.menu.options.submenu.starting-page.label'),
          submenu: (() => {
            const subMenuArray: Electron.MenuItemConstructorOptions[] =
              Object.keys(startingPages).map((name) => ({
                label: name,
                type: 'radio',
                checked: config.get('options.startingPage') === name,
                click() {
                  config.set('options.startingPage', name);
                },
              }));
            subMenuArray.unshift({
              label: t('main.menu.options.submenu.starting-page.unset'),
              type: 'radio',
              checked: config.get('options.startingPage') === '',
              click() {
                config.set('options.startingPage', '');
              },
            });
            return subMenuArray;
          })(),
        },
        {
          label: t('main.menu.options.submenu.artwork-resolution.label'),
          submenu: [
            {
              label: t('main.menu.options.submenu.artwork-resolution.hint'),
              enabled: false,
            },
            { type: 'separator' },
            ...(['low', 'medium', 'high'] as const).map((resolution) => ({
              label: t(
                `main.menu.options.submenu.artwork-resolution.${resolution}`,
              ),
              type: 'radio' as const,
              checked:
                (config.get('options.artworkResolution') ?? 'medium') ===
                resolution,
              click() {
                config.set('options.artworkResolution', resolution);
              },
            })),
          ],
        },
        {
          label: t('main.menu.options.submenu.visual-tweaks.label'),
          submenu: [
            {
              label: t(
                'main.menu.options.submenu.visual-tweaks.submenu.remove-upgrade-button',
              ),
              type: 'checkbox',
              checked: config.get('options.removeUpgradeButton'),
              click(item: MenuItem) {
                config.setMenuOption(
                  'options.removeUpgradeButton',
                  item.checked,
                );
              },
            },
            {
              label: t(
                'main.menu.options.submenu.visual-tweaks.submenu.hide-comments-button',
              ),
              type: 'checkbox',
              checked: Boolean(config.get('options.hideCommentsButton')),
              click(item: MenuItem) {
                config.setMenuOption(
                  'options.hideCommentsButton',
                  item.checked,
                );
                win.webContents.send(
                  'peard:toggle-comments-button',
                  item.checked,
                );
              },
            },
            {
              label: t(
                'main.menu.options.submenu.visual-tweaks.submenu.custom-window-title.label',
              ),
              async click() {
                const output = await prompt(
                  {
                    title: t(
                      'main.menu.options.submenu.visual-tweaks.submenu.custom-window-title.label',
                    ),
                    label: t(
                      'main.menu.options.submenu.visual-tweaks.submenu.custom-window-title.prompt.label',
                    ),
                    value: config.get('options.customWindowTitle') || '',
                    type: 'input',
                    inputAttrs: {
                      type: 'text',
                      placeholder: t(
                        'main.menu.options.submenu.visual-tweaks.submenu.custom-window-title.prompt.placeholder',
                        {
                          applicationName: APPLICATION_NAME,
                        },
                      ),
                    },
                    width: 500,
                    ...promptOptions(),
                  },
                  win,
                );
                if (typeof output === 'string') {
                  config.setMenuOption('options.customWindowTitle', output);
                }
              },
            },
            {
              label: t(
                'main.menu.options.submenu.visual-tweaks.submenu.like-buttons.label',
              ),
              submenu: [
                {
                  label: t(
                    'main.menu.options.submenu.visual-tweaks.submenu.like-buttons.default',
                  ),
                  type: 'radio',
                  checked: !config.get('options.likeButtons'),
                  click() {
                    config.set('options.likeButtons', '');
                  },
                },
                {
                  label: t(
                    'main.menu.options.submenu.visual-tweaks.submenu.like-buttons.force-show',
                  ),
                  type: 'radio',
                  checked: config.get('options.likeButtons') === 'force',
                  click() {
                    config.set('options.likeButtons', 'force');
                  },
                },
                {
                  label: t(
                    'main.menu.options.submenu.visual-tweaks.submenu.like-buttons.hide',
                  ),
                  type: 'radio',
                  checked: config.get('options.likeButtons') === 'hide',
                  click() {
                    config.set('options.likeButtons', 'hide');
                  },
                },
                {
                  label: t(
                    'main.menu.options.submenu.visual-tweaks.submenu.like-buttons.swap',
                  ),
                  type: 'checkbox',
                  checked: config.get('options.swapLikeButtonsOrder'),
                  click(item: MenuItem) {
                    config.setMenuOption(
                      'options.swapLikeButtonsOrder',
                      item.checked,
                    );
                  },
                },
              ],
            },
            ...(isGlassyMergeTheme(
              config.plugins.getOptions<{ activeTheme?: string }>(
                'better-lyrics',
              )?.activeTheme,
            )
              ? [
                  {
                    label: t(
                      'main.menu.options.submenu.visual-tweaks.submenu.custom-css',
                    ),
                    click() {
                      openCustomCssWindow(win);
                    },
                  },
                ]
              : []),
          ],
        },
        {
          label: t('main.menu.options.submenu.single-instance-lock'),
          type: 'checkbox',
          checked: true,
          click(item: MenuItem) {
            if (!item.checked && app.hasSingleInstanceLock()) {
              app.releaseSingleInstanceLock();
            } else if (item.checked && !app.hasSingleInstanceLock()) {
              app.requestSingleInstanceLock();
            }
          },
        },
        {
          label: t('main.menu.options.submenu.always-on-top'),
          type: 'checkbox',
          checked: config.get('options.alwaysOnTop'),
          click(item: MenuItem) {
            config.setMenuOption('options.alwaysOnTop', item.checked);
            win.setAlwaysOnTop(item.checked);
          },
        },
        ...((is.windows() || is.linux()
          ? [
            {
              label: t('main.menu.options.submenu.hide-menu.label'),
              type: 'checkbox',
              checked: config.get('options.hideMenu'),
              click(item) {
                config.setMenuOption('options.hideMenu', item.checked);
                if (item.checked && !config.get('options.hideMenuWarned')) {
                  dialog.showMessageBox(win, {
                    type: 'info',
                    title: t(
                      'main.menu.options.submenu.hide-menu.dialog.title',
                    ),
                    message: t(
                      'main.menu.options.submenu.hide-menu.dialog.message',
                    ),
                  });
                }
              },
            },
          ]
          : []) satisfies Electron.MenuItemConstructorOptions[]),
        ...((is.windows() || is.macOS()
          ? // Only works on Win/Mac
          // https://www.electronjs.org/docs/api/app#appsetloginitemsettingssettings-macos-windows
          [
            {
              label: t('main.menu.options.submenu.start-at-login'),
              type: 'checkbox',
              checked: config.get('options.startAtLogin'),
              click(item) {
                config.setMenuOption('options.startAtLogin', item.checked);
              },
            },
          ]
          : []) satisfies Electron.MenuItemConstructorOptions[]),
        {
          label: t('main.menu.options.submenu.tray.label'),
          submenu: [
            {
              label: t('main.menu.options.submenu.tray.submenu.disabled'),
              type: 'radio',
              checked: !config.get('options.tray'),
              click() {
                config.setMenuOption('options.tray', false);
                config.setMenuOption('options.appVisible', true);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.tray.submenu.enabled-and-show-app',
              ),
              type: 'radio',
              checked:
                config.get('options.tray') && config.get('options.appVisible'),
              click() {
                config.setMenuOption('options.tray', true);
                config.setMenuOption('options.appVisible', true);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.tray.submenu.enabled-and-hide-app',
              ),
              type: 'radio',
              checked:
                config.get('options.tray') && !config.get('options.appVisible'),
              click() {
                config.setMenuOption('options.tray', true);
                config.setMenuOption('options.appVisible', false);
              },
            },
            { type: 'separator' },
            {
              label: t(
                'main.menu.options.submenu.tray.submenu.play-pause-on-click',
              ),
              type: 'checkbox',
              checked: config.get('options.trayClickPlayPause'),
              click(item: MenuItem) {
                config.setMenuOption(
                  'options.trayClickPlayPause',
                  item.checked,
                );
              },
            },
          ],
        },
        {
          label: t('main.menu.options.submenu.language.label') + ' (Language)',
          submenu: [
            {
              label: t(
                'main.menu.options.submenu.language.submenu.to-help-translate',
              ),
              type: 'normal',
              click() {
                const url = 'https://bit.ly/48n5YF7';
                shell.openExternal(url);
              },
            } as Electron.MenuItemConstructorOptions,
          ].concat(
            availableLanguages
              .map(
                (lang): Electron.MenuItemConstructorOptions => ({
                  label: `${languageLabels[lang].name} (${languageLabels[lang].localName})`,
                  type: 'checkbox',
                  checked: (config.get('options.language') ?? 'en') === lang,
                  async click() {
                    config.setMenuOption('options.language', lang);
                    await setLanguage(lang);
                    try {
                      const { notifyBetterLyricsLanguageChanged } =
                        await import('@/plugins/better-lyrics');
                      notifyBetterLyricsLanguageChanged(win, lang);
                    } catch {
                      // Better Lyrics plugin may be disabled or unavailable.
                    }
                    await refreshMenu(win);
                    dialog.showMessageBox(win, {
                      title: t(
                        'main.menu.options.submenu.language.dialog.title',
                      ),
                      message: t(
                        'main.menu.options.submenu.language.dialog.message',
                      ),
                    });
                  },
                }),
              )
              .sort((a, b) => a.label!.localeCompare(b.label!)),
          ),
        },
        { type: 'separator' },
        {
          label: t('main.menu.options.submenu.advanced-options.label'),
          submenu: [
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.set-proxy.label',
              ),
              type: 'normal',
              async click(item: MenuItem) {
                await setProxy(item, win);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.override-user-agent',
              ),
              type: 'checkbox',
              checked: config.get('options.overrideUserAgent'),
              click(item: MenuItem) {
                config.setMenuOption('options.overrideUserAgent', item.checked);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.disable-hardware-acceleration',
              ),
              type: 'checkbox',
              checked: config.get('options.disableHardwareAcceleration'),
              click(item: MenuItem) {
                if (item.checked) {
                  clearManagedLinuxWebgpuEnv();
                }
                config.setMenuOption(
                  'options.disableHardwareAcceleration',
                  item.checked,
                );
              },
            },
            ...(is.linux()
              ? [
                  {
                    label: t(
                      'main.menu.options.submenu.advanced-options.submenu.enable-linux-webgpu',
                    ),
                    type: 'checkbox' as const,
                    checked: getLinuxWebgpuConfig().enabled,
                    click(item: MenuItem) {
                      handleLinuxWebgpuMenuToggle(
                        win,
                        item.checked,
                        innerRefreshMenu,
                      ).catch(console.error);
                    },
                  },
                ]
              : []),
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.disable-min-size',
              ),
              type: 'checkbox',
              checked: config.get('options.disableMinSize'),
              click(item: MenuItem) {
                if (item.checked) {
                  dialog.showMessageBox(win, {
                    type: 'warning',
                    title: t('main.dialog.disable-min-size.title'),
                    message: t('main.dialog.disable-min-size.message'),
                    buttons: [
                      t('main.dialog.disable-min-size.buttons.cancel'),
                      t('main.dialog.disable-min-size.buttons.turn-off'),
                    ],
                    defaultId: 0,
                    cancelId: 0,
                  }).then(({ response }) => {
                    if (response === 1) {
                      config.setMenuOption('options.disableMinSize', true);
                      dialog.showMessageBox(win, {
                        type: 'info',
                        title: t('main.dialog.restart-required.title'),
                        message: t('main.dialog.restart-required.message'),
                      });
                    } else {
                      item.checked = false;
                    }
                  });
                } else {
                  config.setMenuOption('options.disableMinSize', false);
                  dialog.showMessageBox(win, {
                    type: 'info',
                    title: t('main.dialog.restart-required.title'),
                    message: t('main.dialog.restart-required.message'),
                  });
                }
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.disable-background-throttling',
              ),
              type: 'checkbox',
              checked: !(config.get('options.backgroundThrottling') ?? false),
              async click(item: MenuItem) {
                if (item.checked) {
                  config.setMenuOption('options.backgroundThrottling', false);
                  dialog.showMessageBox(win, {
                    type: 'info',
                    title: t('main.dialog.restart-required.title'),
                    message: t('main.dialog.restart-required.message'),
                  });
                  return;
                }
                // Type-1 crossfade relies on unthrottled JS timers (see its
                // config comment).
                const crossfadeConfig =
                  config.plugins.getOptions<{
                    enabled?: boolean;
                    type?: 1 | 2;
                  }>('crossfade');
                if (crossfadeConfig?.enabled && crossfadeConfig.type === 1) {
                  const { response } = await dialog.showMessageBox(win, {
                    type: 'warning',
                    title: t(
                      'main.menu.options.submenu.advanced-options.submenu.background-throttling-warning.title',
                    ),
                    message: t(
                      'main.menu.options.submenu.advanced-options.submenu.background-throttling-warning.message',
                    ),
                    buttons: [
                      t(
                        'main.menu.options.submenu.advanced-options.submenu.background-throttling-warning.cancel',
                      ),
                      t(
                        'main.menu.options.submenu.advanced-options.submenu.background-throttling-warning.enable-anyway',
                      ),
                    ],
                    defaultId: 0,
                    cancelId: 0,
                  });
                  if (response !== 1) {
                    item.checked = true;
                    return;
                  }
                }
                config.setMenuOption('options.backgroundThrottling', true);
                dialog.showMessageBox(win, {
                  type: 'info',
                  title: t('main.dialog.restart-required.title'),
                  message: t('main.dialog.restart-required.message'),
                });
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.disable-splash',
              ),
              type: 'checkbox',
              checked: config.get('options.disableSplash'),
              click(item: MenuItem) {
                config.setMenuOption('options.disableSplash', item.checked);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.disable-waapi-polyfill',
              ),
              type: 'checkbox',
              checked:
                config.get('options.disableWebAnimationsPolyfill') ?? true,
              async click(item: MenuItem) {
                if (!item.checked) {
                  const scrollingMode =
                    config.plugins.getOptions<{ scrollingMode?: string }>(
                      'better-lyrics',
                    )?.scrollingMode ?? 'glassyflow-super';
                  const isSuper = scrollingMode !== 'smooth';

                  const warning = await dialog.showMessageBox(win, {
                    type: 'warning',
                    title: t('main.dialog.waapi-polyfill-warning.title'),
                    message: isSuper
                      ? t('main.dialog.waapi-polyfill-warning.message-super')
                      : t('main.dialog.waapi-polyfill-warning.message-smooth'),
                    detail: isSuper
                      ? t('main.dialog.waapi-polyfill-warning.detail-super')
                      : t('main.dialog.waapi-polyfill-warning.detail-smooth'),
                    buttons: isSuper
                      ? [
                          t(
                            'main.dialog.waapi-polyfill-warning.buttons.keep-blocked',
                          ),
                          t(
                            'main.dialog.waapi-polyfill-warning.buttons.allow-and-switch',
                          ),
                          t(
                            'main.dialog.waapi-polyfill-warning.buttons.allow-anyway',
                          ),
                        ]
                      : [
                          t(
                            'main.dialog.waapi-polyfill-warning.buttons.keep-blocked',
                          ),
                          t(
                            'main.dialog.waapi-polyfill-warning.buttons.allow-anyway',
                          ),
                        ],
                    defaultId: 0,
                    cancelId: 0,
                    noLink: true,
                  });

                  if (warning.response === 0) {
                    await refreshMenu(win);
                    return;
                  }

                  if (isSuper && warning.response === 1) {
                    config.plugins.setOptions('better-lyrics', {
                      scrollingMode: 'smooth',
                    });
                    await refreshMenu(win);
                  }
                }

                config.setMenuOption(
                  'options.disableWebAnimationsPolyfill',
                  item.checked,
                );
                dialog.showMessageBox(win, {
                  type: 'info',
                  title: t('main.dialog.restart-required.title'),
                  message: t('main.dialog.restart-required.message'),
                });
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.handle-external-links',
              ),
              type: 'checkbox',
              checked: config.get('options.handleExternalLinks') ?? true,
              click(item: MenuItem) {
                config.setMenuOption('options.handleExternalLinks', item.checked);
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.restart-on-config-changes',
              ),
              type: 'checkbox',
              checked: config.get('options.restartOnConfigChanges'),
              click(item: MenuItem) {
                config.setMenuOption(
                  'options.restartOnConfigChanges',
                  item.checked,
                );
              },
            },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.auto-reset-app-cache',
              ),
              type: 'checkbox',
              checked: config.get('options.autoResetAppCache'),
              click(item: MenuItem) {
                config.setMenuOption('options.autoResetAppCache', item.checked);
              },
            },
            { type: 'separator' },
            is.macOS()
              ? {
                label: t(
                  'main.menu.options.submenu.advanced-options.submenu.toggle-dev-tools',
                ),
                // Cannot use "toggleDevTools" role in macOS
                click() {
                  const { webContents } = win;
                  if (webContents.isDevToolsOpened()) {
                    webContents.closeDevTools();
                  } else {
                    webContents.openDevTools();
                  }
                },
              }
              : {
                label: t(
                  'main.menu.options.submenu.advanced-options.submenu.toggle-dev-tools',
                ),
                role: 'toggleDevTools',
              },
            {
              label: t(
                'main.menu.options.submenu.advanced-options.submenu.edit-config-json',
              ),
              click() {
                config.edit();
              },
            },
          ],
        },
      ],
    },
    {
      label: t('main.menu.view.label'),
      submenu: [
        {
          label: t('main.menu.view.submenu.reload'),
          role: 'reload',
        },
        {
          label: t('main.menu.view.submenu.force-reload'),
          role: 'forceReload',
        },
        { type: 'separator' },
        {
          label: t('main.menu.view.submenu.zoom-in'),
          role: 'zoomIn',
          accelerator: 'CmdOrCtrl+=',
          visible: false,
        },
        {
          label: t('main.menu.view.submenu.zoom-in'),
          role: 'zoomIn',
          accelerator: 'CmdOrCtrl+Plus',
        },
        {
          label: t('main.menu.view.submenu.zoom-out'),
          role: 'zoomOut',
          accelerator: 'CmdOrCtrl+-',
        },
        {
          label: t('main.menu.view.submenu.zoom-out'),
          role: 'zoomOut',
          accelerator: 'CmdOrCtrl+Shift+-',
          visible: false,
        },
        {
          label: t('main.menu.view.submenu.reset-zoom'),
          role: 'resetZoom',
        },
        { type: 'separator' },
        {
          label: t('main.menu.view.submenu.toggle-fullscreen'),
          role: 'togglefullscreen',
        },
        {
          label: t('main.menu.view.submenu.fullscreen-mode.label'),
          submenu: [
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.os-fullscreen',
              ),
              click() {
                win.webContents.executeJavaScript(
                  `window.dispatchEvent(new CustomEvent(${JSON.stringify(FULLSCREEN_APPLY_MODE_EVENT)}, { detail: 'music' }))`,
                  true,
                ).catch(console.error);
              },
            },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.windowed-fullscreen',
              ),
              click() {
                win.webContents.executeJavaScript(
                  `window.dispatchEvent(new CustomEvent(${JSON.stringify(FULLSCREEN_APPLY_MODE_EVENT)}, { detail: 'lyrics' }))`,
                  true,
                ).catch(console.error);
              },
            },
            { type: 'separator' },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.toggle-lyrics-window',
              ),
              click() {
                toggleFullscreenLyricsWindow();
              },
            },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.always-on-top',
              ),
              type: 'checkbox',
              checked: fullscreenWindowConfig.alwaysOnTop,
              click(item: MenuItem) {
                setFullscreenLyricsWindowConfig({
                  alwaysOnTop: item.checked,
                });
              },
            },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.remember-bounds',
              ),
              type: 'checkbox',
              checked: fullscreenWindowConfig.rememberBounds,
              click(item: MenuItem) {
                setFullscreenLyricsWindowConfig({
                  rememberBounds: item.checked,
                });
              },
            },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.show-timeline',
              ),
              type: 'checkbox',
              checked: fullscreenWindowConfig.showTimeline,
              click(item: MenuItem) {
                setFullscreenLyricsWindowConfig({
                  showTimeline: item.checked,
                });
              },
            },
            {
              label: t(
                'main.menu.view.submenu.fullscreen-mode.submenu.duplicate-lyrics-notice',
              ),
              type: 'checkbox',
              checked: fullscreenWindowConfig.showDuplicateLyricsNotice,
              click(item: MenuItem) {
                setFullscreenLyricsWindowConfig({
                  showDuplicateLyricsNotice: item.checked,
                });
              },
            },
          ],
        },
        { type: 'separator' },
        {
          label: t('main.menu.view.submenu.resync-lyrics'),
          click() {
            win.webContents.executeJavaScript(
              'window.dispatchEvent(new Event(\'resize\'));',
              true,
            );
          },
        },

      ],
    },
    {
      label: t('main.menu.navigation.label'),
      submenu: [
        {
          label: t('main.menu.navigation.submenu.go-back'),
          click() {
            if (navigationHistory.canGoBack()) {
              navigationHistory.goBack();
            }
          },
        },
        {
          label: t('main.menu.navigation.submenu.go-forward'),
          click() {
            if (navigationHistory.canGoForward()) {
              navigationHistory.goForward();
            }
          },
        },
        {
          label: t('main.menu.navigation.submenu.copy-current-url'),
          click() {
            const currentURL = win.webContents.getURL();
            clipboard.writeText(currentURL);
          },
        },
        {
          label: t('main.menu.navigation.submenu.restart'),
          click: restart,
        },
        {
          label: t('main.menu.navigation.submenu.quit'),
          role: 'quit',
        },
      ],
    },
    {
      label: t('main.menu.about'),
      submenu: [
        {
          label: t('main.menu.about'), // Hoặc hardcode chữ "About"
          click: () => openAboutWindow(win), // Gọi hàm mở cửa sổ custom
        },
      ],
    },
  ];
};
export const setApplicationMenu = async (win: Electron.BrowserWindow) => {
  const menuTemplate: MenuTemplate = [...(await mainMenuTemplate(win))];
  if (process.platform === 'darwin') {
    const { name } = app;
    menuTemplate.unshift({
      label: name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'selectAll' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'close' },
        { role: 'quit' },
      ],
    });
  }

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);
  resolveInitialMenuReady?.();
  resolveInitialMenuReady = null;
};

async function setProxy(item: Electron.MenuItem, win: BrowserWindow) {
  const output = await prompt(
    {
      title: t(
        'main.menu.options.submenu.advanced-options.submenu.set-proxy.prompt.title',
      ),
      label: t(
        'main.menu.options.submenu.advanced-options.submenu.set-proxy.prompt.label',
      ),
      value: config.get('options.proxy'),
      type: 'input',
      inputAttrs: {
        type: 'url',
        placeholder: t(
          'main.menu.options.submenu.advanced-options.submenu.set-proxy.prompt.placeholder',
        ),
      },
      width: 450,
      ...promptOptions(),
    },
    win,
  );

  if (typeof output === 'string') {
    config.setMenuOption('options.proxy', output);
    item.checked = output !== '';
  } else {
    // User pressed cancel
    item.checked = !item.checked; // Reset checkbox
  }
}
