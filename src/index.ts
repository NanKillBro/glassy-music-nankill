import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

import ErrorHtmlAsset from '@assets/error.html?asset';
import {
  enhanceWebRequest,
  type BetterSession,
} from '@jellybrick/electron-better-web-request';
import { deepmerge } from 'deepmerge-ts';
import {
  BrowserWindow,
  app,
  screen,
  globalShortcut,
  session,
  shell,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  type BrowserWindowConstructorOptions,
} from 'electron';
import electronDebug from 'electron-debug';
import is from 'electron-is';
import unhandled from 'electron-unhandled';
import electronUpdater from 'electron-updater';
import { deepEqual } from 'fast-equals';
import { parse } from 'node-html-parser';
import { availableLanguages, loadLanguageResource } from 'virtual:i18n';
import { allPlugins, mainPluginIds } from 'virtual:plugins';

import { refreshChangelog } from '@/changelog';
import * as config from '@/config';
import { setupFullscreenLyricsWindow } from '@/fullscreen-lyrics-window';
import {
  APPLICATION_NAME,
  getLoadedLanguageResources,
  loadI18n,
  setLanguage,
  t,
} from '@/i18n';
import {
  forceLoadMainPlugin,
  forceUnloadMainPlugin,
  getAllLoadedMainPlugins,
  loadAllMainPlugins,
} from '@/loader/main';
import { openAboutWindow, refreshMenu } from '@/menu';
import musicPlayerCss from '@/music-player.css?inline';
import { defaultAuthProxyConfig } from '@/plugins/auth-proxy-adapter/config';
import {
  betterLyricsExtensionFolder,
  isNewBetterLyricsEngine,
} from '@/plugins/better-lyrics/engine';
import { isGlassyMergeTheme } from '@/plugins/better-lyrics/theme';
import { fileExists, injectCSS, injectCSSAsFile } from '@/plugins/utils/main';
import { restart, setupAppControls } from '@/providers/app-controls';
import { attachCustomCss } from '@/providers/custom-css';
import {
  loadExtensionOnce,
  resolveBundledExtensionDir,
} from '@/providers/extension-loader';
import {
  extractExternalActionFromArgv,
  normalizeMusicUrl,
  parseExternalInput,
  type ExternalAction,
} from '@/providers/external-url';
import {
  applyLinuxWebgpuStartup,
  setupLinuxWebgpuRuntime,
  type LinuxWebgpuStartupState,
} from '@/providers/linux-webgpu';
import {
  hideMainWindow,
  showMainWindow,
  trackPictureInPictureWindow,
} from '@/providers/main-window-visibility';
import {
  handleProtocol,
  setupProtocolHandler,
} from '@/providers/protocol-handler';
import { setupSongInfo } from '@/providers/song-info';
import {
  closeSplashWindow,
  createSplashWindow,
  isSplashOpen,
  isSplashWindow,
  setSplashStatus,
} from '@/providers/splash';
import { setUpTray } from '@/tray';
import { LoggerPrefix } from '@/utils';
import { benchMark, isStartupBenchEnabled } from '@/utils/startup-bench';
import { isTesting } from '@/utils/testing';

benchMark('main:entry');

import type { PluginConfig } from '@/types/plugins';

// Catch errors and log them
unhandled({
  logger: console.error,
  showDialog: false,
});

// Prevent window being garbage collected
let mainWindow: Electron.BrowserWindow | null;
electronUpdater.autoUpdater.autoDownload = false;

// How long to wait for the main window's first paint before showing it anyway.
const SPLASH_REVEAL_TIMEOUT = 20_000;

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.exit();
}

let pendingOpenUrl: string | null = null;
let suppressStartingPageForNextLoad = false;
let hasCreatedInitialWindow = false;

const isExternalLinkHandlingEnabled = () =>
  config.get('options.handleExternalLinks') ?? true;

const getDefaultStartUrl = () =>
  config.get('options.resumeOnStart')
    ? config.get('url')
    : config.defaultConfig.url;

const resolveInitialUrl = (): string => {
  if (isExternalLinkHandlingEnabled()) {
    if (pendingOpenUrl) {
      const urlToOpen = pendingOpenUrl;
      pendingOpenUrl = null;
      suppressStartingPageForNextLoad = true;
      return urlToOpen;
    }

    const argvAction = extractExternalActionFromArgv(process.argv);
    if (argvAction?.type === 'url') {
      suppressStartingPageForNextLoad = true;
      return argvAction.url;
    }
  }

  return getDefaultStartUrl();
};

const focusMainWindow = (win: BrowserWindow) => {
  if (win.isMinimized()) {
    win.restore();
  }
  if (!win.isVisible()) {
    showMainWindow(win);
  }
  win.focus();
};

const handleExternalAction = async (
  action: ExternalAction | null,
  focusWhenNoAction = true,
) => {
  if (action?.type === 'command') {
    const command = [action.command, ...action.args].join(' ');
    if (is.dev()) {
      console.debug(
        LoggerPrefix,
        t('main.console.second-instance.receive-command', { command }),
      );
    }

    handleProtocol(action.command, ...action.args);
    return;
  }

  if (action?.type === 'url' && isExternalLinkHandlingEnabled()) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      suppressStartingPageForNextLoad = true;
      mainWindow.webContents.loadURL(action.url).catch(console.error);
      focusMainWindow(mainWindow);
    } else if (hasCreatedInitialWindow && app.isReady()) {
      suppressStartingPageForNextLoad = true;
      mainWindow = await createMainWindow(action.url);
      await refreshMenu(mainWindow);
      setupFullscreenLyricsWindow(mainWindow);
      setupProtocolHandler(mainWindow);
  setupLinuxWebgpuRuntime(mainWindow, linuxWebgpuStartup, () =>
    refreshMenu(mainWindow!),
  );
    } else {
      pendingOpenUrl = action.url;
    }
    return;
  }

  if (focusWhenNoAction && mainWindow && !mainWindow.isDestroyed()) {
    focusMainWindow(mainWindow);
  }
};

if (gotTheLock) {
  app.on('open-url', (event, incomingUrl) => {
    event.preventDefault();
    handleExternalAction(parseExternalInput(incomingUrl), true).catch(
      console.error,
    );
  });

  app.on('second-instance', (_, commandLine) => {
    handleExternalAction(extractExternalActionFromArgv(commandLine), true).catch(
      console.error,
    );
  });
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'http',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  {
    scheme: 'https',
    privileges: {
      standard: true,
      bypassCSP: true,
      allowServiceWorkers: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
  { scheme: 'mailto', privileges: { standard: true } },
]);

// Ozone platform hint: Required for Wayland support
app.commandLine.appendSwitch('ozone-platform-hint', 'auto');

// Renderer accessibility lets IME helpers such as fcitx5-lotus walk the
// accessibility tree (search bar detection) and stall typing.
app.commandLine.appendSwitch('disable-renderer-accessibility');

// SharedArrayBuffer: Required for downloader (@ffmpeg/core-mt)
// OverlayScrollbar: Required for overlay scrollbars
// UseOzonePlatform: Required for Wayland support
// WaylandWindowDecorations: Required for Wayland decorations
// Kept as an array because appendSwitch('enable-features', ...) overwrites
// rather than merges — a second call anywhere would silently drop all of these.
const enabledFeatures = [
  'OverlayScrollbar:mode/overlay',
  'SharedArrayBuffer',
  'UseOzonePlatform',
  'WaylandWindowDecorations',
];

const disabledFeatures: string[] = [];

const disableHardwareAcceleration = config.get(
  'options.disableHardwareAcceleration',
);

let linuxWebgpuStartup: LinuxWebgpuStartupState = {
  active: false,
  reexecing: false,
  bypassed: false,
  needsConfirmation: false,
};

// Linux specific fixes
if (is.linux()) {
  if (gotTheLock) {
    linuxWebgpuStartup = applyLinuxWebgpuStartup(disableHardwareAcceleration);
  }

  // Stops chromium from launching its own MPRIS service
  if (config.plugins.isEnabledSync('shortcuts')) {
    disabledFeatures.push('MediaSessionService');
  }

  // Keep hardware acceleration enabled so Kawarp/WebGL shaders stay on the GPU.
  if (config.plugins.isEnabledSync('transparent-player')) {
    app.commandLine.appendSwitch('enable-transparent-visuals');
  }

  // Overrides WM_CLASS for X11 to correspond to icon filename
  app.setName(
    'glassymusic.nankill',
  );
  // for wayland
  app.commandLine.appendSwitch(
    'class',
    'glassymusic.nankill',
  );
}

if (disableHardwareAcceleration) {
  if (is.dev()) console.log('Disabling hardware acceleration');
  app.disableHardwareAcceleration();
}

// Apply features
app.commandLine.appendSwitch('enable-features', enabledFeatures.join(','));
if (disabledFeatures.length > 0) {
  app.commandLine.appendSwitch('disable-features', disabledFeatures.join(','));
}

if (config.get('options.proxy')) {
  const authProxyEnabled = config.plugins.isEnabledSync('auth-proxy-adapter');

  let proxyToUse = '';
  if (authProxyEnabled) {
    // Use proxy from Auth-Proxy-Adapter plugin
    const authProxyConfig = deepmerge(
      defaultAuthProxyConfig,
      config.get('plugins.auth-proxy-adapter') ?? {},
    ) as typeof defaultAuthProxyConfig;

    const { hostname, port } = authProxyConfig;
    proxyToUse = `socks5://${hostname}:${port}`;
  } else if (config.get('options.proxy')) {
    // Use global proxy settings
    proxyToUse = config.get('options.proxy');
  }
  console.log(LoggerPrefix, `Using proxy: ${proxyToUse}`);
  app.commandLine.appendSwitch('proxy-server', proxyToUse);
}

// Adds debug features like hotkeys for triggering dev tools and reload
electronDebug({
  showDevTools: false, // Disable automatic devTools on new window
});

let icon = path.join(__dirname, '..', '..', 'assets', 'icon.png');
if (process.platform === 'win32') {
  icon = path.join(__dirname, '..', '..', 'assets', 'generated', 'icons', 'win', 'icon.ico');
} else if (process.platform === 'darwin') {
  icon = path.join(__dirname, '..', '..', 'assets', 'generated', 'icons', 'mac', 'icon.icns');
}

function onClosed() {
  // Dereference the window
  // For multiple Windows store them in an array
  mainWindow = null;
  // A window that dies before 'ready-to-show' never reaches the handoff below,
  // and a leftover splash would be the app's only window — so 'window-all-closed'
  // would never fire and the process would never quit.
  closeSplashWindow();
}

ipcMain.handle('peard:get-main-plugin-names', () => mainPluginIds());
ipcMain.handle('peard:get-i18n-resource', (_, lang: string) =>
  loadLanguageResource(lang),
);

const warnedOrphanPluginIds = new Set<string>();

const initHook = async (win: BrowserWindow) => {
  const allPluginStubs = await allPlugins();

  ipcMain.handle(
    'peard:get-config',
    (_, id: string) =>
      deepmerge(
        allPluginStubs[id].config ?? { enabled: false },
        config.get(`plugins.${id}`) ?? {},
      ) as PluginConfig,
  );
  ipcMain.handle('peard:set-config', (_, name: string, obj: object) =>
    config.setPartial(`plugins.${name}`, obj, allPluginStubs[name].config),
  );

  config.watch((newValue, oldValue) => {
    const newPluginConfigList = (newValue?.plugins ?? {}) as Record<
      string,
      unknown
    >;
    const oldPluginConfigList = (oldValue?.plugins ?? {}) as Record<
      string,
      unknown
    >;

    Object.entries(newPluginConfigList).forEach(([id, newPluginConfig]) => {
      const pluginStub = allPluginStubs[id];
      if (!pluginStub) {
        if (!warnedOrphanPluginIds.has(id)) {
          warnedOrphanPluginIds.add(id);
          console.warn(`[Plugins] Ignoring orphaned plugin config: ${id}`);
        }
        return;
      }

      const isEqual = deepEqual(oldPluginConfigList[id], newPluginConfig);

      if (!isEqual) {
        const oldConfig = oldPluginConfigList[id] as PluginConfig;
        const config = deepmerge(
          pluginStub.config ?? { enabled: false },
          newPluginConfig ?? {},
        ) as PluginConfig;

        if (config.enabled !== oldConfig?.enabled) {
          if (config.enabled) {
            win.webContents.send('plugin:enable', id);
            ipcMain.emit('plugin:enable', id);
            forceLoadMainPlugin(id, win);
          } else {
            win.webContents.send('plugin:unload', id);
            ipcMain.emit('plugin:unload', id);
            forceUnloadMainPlugin(id, win);
          }

          if (pluginStub.restartNeeded) {
            showNeedToRestartDialog(id);
          }
        }

        const mainPlugin = getAllLoadedMainPlugins()[id];
        if (mainPlugin) {
          if (config.enabled && typeof mainPlugin.backend !== 'function') {
            mainPlugin.backend?.onConfigChange?.call(
              mainPlugin.backend,
              config,
            );
          }
        }

        win.webContents.send('config-changed', id, config);
      }
    });
  });
};

const showNeedToRestartDialog = async (id: string) => {
  const plugin = (await allPlugins())[id];

  const dialogOptions: Electron.MessageBoxOptions = {
    type: 'info',
    buttons: [
      t('main.dialog.need-to-restart.buttons.restart-now'),
      t('main.dialog.need-to-restart.buttons.later'),
    ],
    title: t('main.dialog.need-to-restart.title'),
    message: t('main.dialog.need-to-restart.message', {
      pluginName: plugin?.name?.() ?? id,
    }),
    detail: t('main.dialog.need-to-restart.detail', {
      pluginName: plugin?.name?.() ?? id,
    }),
    defaultId: 0,
    cancelId: 1,
  };

  let dialogPromise: Promise<Electron.MessageBoxReturnValue>;
  if (mainWindow) {
    dialogPromise = dialog.showMessageBox(mainWindow, dialogOptions);
  } else {
    dialogPromise = dialog.showMessageBox(dialogOptions);
  }

  dialogPromise.then((dialogOutput) => {
    switch (dialogOutput.response) {
      case 0: {
        restart();
        break;
      }

      // Ignore
      default: {
        break;
      }
    }
  });
};

function initTheme(win: BrowserWindow) {
  injectCSS(win.webContents, musicPlayerCss);
  // Load user CSS
  const themes: string[] = config.get('options.themes');
  if (Array.isArray(themes)) {
    for (const cssFile of themes) {
      fileExists(
        cssFile,
        () => {
          injectCSSAsFile(win.webContents, cssFile);
        },
        () => {
          console.warn(
            LoggerPrefix,
            t('main.console.theme.css-file-not-found', { cssFile }),
          );
        },
      );
    }
  }

  win.webContents.once('did-finish-load', () => {
    if (is.dev()) {
      console.debug(LoggerPrefix, t('main.console.did-finish-load.dev-tools'));
      win.webContents.openDevTools();
    }
  });
}

// YTM loads a legacy Web Animations polyfill from a static subdomain
// (sic.youtube.com, not music.youtube.com) that monkey-patches rAF,
// getComputedStyle and Element.animate. Chromium implements WAAPI natively, so
// the polyfill is pure overhead; cancel the request before navigation starts.
// The preload script freezes the natives as a fallback for cached copies.
function blockWebAnimationsPolyfill() {
  if (!(config.get('options.disableWebAnimationsPolyfill') ?? true)) return;

  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['*://*.youtube.com/*web-animations*'] },
    (details, callback) => {
      // Allow Service Worker precache (no webContentsId) so sw.js finishes caching
      // /app_shell_home for offline mode; renderer replaces the cached copy with an empty stub.
      if (details.webContentsId === undefined) {
        callback({});
        return;
      }

      callback({ cancel: true });
    },
  );
}

async function createMainWindow(initialUrl?: string) {
  blockWebAnimationsPolyfill();

  const windowSize = config.get('window-size');
  const windowMaximized = config.get('window-maximized');
  const windowPosition: Electron.Point = config.get('window-position');
  const useInlineMenu = await config.plugins.isEnabled('in-app-menu');
  const isTransparentPlayerEnabled =
    await config.plugins.isEnabled('transparent-player');
  const betterLyricsOptions = config.plugins.getOptions<{
    activeTheme?: string;
  }>('better-lyrics');
  const hasSmallWindowLayout =
    config.plugins.isEnabledSync('small-windows') &&
    config.plugins.isEnabledSync('better-lyrics') &&
    isGlassyMergeTheme(betterLyricsOptions?.activeTheme);

  const defaultTitleBarOverlayOptions: Electron.TitleBarOverlay = {
    color: '#00000000',
    symbolColor: '#ffffff',
    height: 32,
  };

  const decorations: Partial<BrowserWindowConstructorOptions> = {
    frame: !is.macOS() && !useInlineMenu,
    titleBarOverlay: defaultTitleBarOverlayOptions,
    titleBarStyle: useInlineMenu
      ? 'hidden'
      : is.macOS()
        ? 'hiddenInset'
        : 'default',
    autoHideMenuBar: config.get('options.hideMenu'),
  };

  // Note: on linux, for some weird reason, having these extra properties with 'frame: false' does not work
  if (is.linux() && useInlineMenu) {
    delete decorations.titleBarOverlay;
    delete decorations.titleBarStyle;
  }

  const electronWindowSettings: Electron.BrowserWindowConstructorOptions = {
    icon,
    width: windowSize.width,
    height: windowSize.height,
    ...(config.get('options.disableMinSize')
      ? {}
      : hasSmallWindowLayout
        ? is.linux()
          ? { minWidth: 160, minHeight: 64 }
          : { minWidth: 300, minHeight: 152 }
        : { minWidth: 1280, minHeight: 720 }),
    backgroundColor: isTransparentPlayerEnabled ? '#00000000' : '#000',
    ...(is.linux() && isTransparentPlayerEnabled ? { transparent: true } : {}),
    show: false,
    webPreferences: {
      backgroundThrottling: config.get('options.backgroundThrottling') ?? false,
      contextIsolation: true,
      spellcheck: false,
      v8CacheOptions: 'bypassHeatCheck',
      preload: path.join(__dirname, '..', 'preload', 'preload.cjs'),
      ...(isTesting()
        ? undefined
        : {
          // Sandbox is only enabled in tests for now
          // See https://www.electronjs.org/docs/latest/tutorial/sandbox#preload-scripts
          sandbox: false,
        }),
    },
    ...decorations,
  };

  const win = new BrowserWindow(electronWindowSettings);

  win.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url !== 'about:blank' || frameName !== 'blyrics-pip') {
      return { action: 'allow' };
    }

    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        frame: false,
        webPreferences: {
          sandbox: electronWindowSettings.webPreferences?.sandbox ?? true,
          nodeIntegration: false,
          contextIsolation: true,
        },
      },
    };
  });

  trackPictureInPictureWindow(win);

  await initHook(win);
  initTheme(win);
  attachCustomCss(win);

  setSplashStatus('Loading plugins…');
  await loadAllMainPlugins(win);
  benchMark('main:plugins-loaded');

  if (windowPosition) {
    const { x: windowX, y: windowY } = windowPosition;
    const winSize = win.getSize();
    const display = screen.getDisplayNearestPoint(windowPosition);
    const primaryDisplay = screen.getPrimaryDisplay();

    const scaleFactor = is.windows()
      ? primaryDisplay.scaleFactor / display.scaleFactor
      : 1;
    const scaledWidth = Math.floor(windowSize.width * scaleFactor);
    const scaledHeight = Math.floor(windowSize.height * scaleFactor);

    const scaledX = windowX;
    const scaledY = windowY;

    if (
      scaledX + (scaledWidth / 2) < display.bounds.x - 8 || // Left
      scaledX + (scaledWidth / 2) > display.bounds.x + display.bounds.width || // Right
      scaledY < display.bounds.y - 8 || // Top
      scaledY + (scaledHeight / 2) > display.bounds.y + display.bounds.height // Bottom
    ) {
      // Window is offscreen
      if (is.dev()) {
        console.warn(
          LoggerPrefix,
          t('main.console.window.tried-to-render-offscreen', {
            windowSize: String(winSize),
            displaySize: JSON.stringify(display.bounds),
            position: JSON.stringify(windowPosition),
          }),
        );
      }
    } else {
      win.setSize(scaledWidth, scaledHeight);
      win.setPosition(scaledX, scaledY);
    }
  }

  if (windowMaximized) {
    win.maximize();
  }

  if (config.get('options.alwaysOnTop')) {
    win.setAlwaysOnTop(true);
  }

  const urlToLoad = initialUrl ?? getDefaultStartUrl();
  win.on('closed', onClosed);

  win.on('move', () => {
    if (win.isMaximized() || win.isFullScreen()) {
      return;
    }

    const [x, y] = win.getPosition();
    lateSave('window-position', { x, y });
  });

  let winWasMaximized: boolean;

  win.on('resize', () => {
    if (win.isFullScreen()) {
      return;
    }

    const [width, height] = win.getSize();
    const isMaximized = win.isMaximized();

    if (winWasMaximized !== isMaximized) {
      winWasMaximized = isMaximized;
      config.set('window-maximized', isMaximized);
    }

    if (isMaximized) {
      return;
    }

    lateSave('window-size', {
      width,
      height,
    });
  });

  const savedTimeouts: Record<string, NodeJS.Timeout | undefined> = {};

  function lateSave(
    key: string,
    value: unknown,
    fn: (key: string, value: unknown) => void = config.set,
  ) {
    if (savedTimeouts[key]) {
      clearTimeout(savedTimeouts[key]);
    }

    savedTimeouts[key] = setTimeout(() => {
      fn(key, value);
      savedTimeouts[key] = undefined;
    }, 600);
  }

  app.on('render-process-gone', (_event, _webContents, details) => {
    showUnresponsiveDialog(win, details);
  });

  // Nothing has been on screen since launch until this point: the window is
  // created hidden and only becomes visible on its first paint, which for a
  // remote URL is a whole navigation away. That gap is what the splash covers,
  // so the two are handed over together here.
  let splashFallbackTimeout: NodeJS.Timeout | undefined;

  const revealMainWindow = () => {
    clearTimeout(splashFallbackTimeout);
    benchMark('main:ready-to-show');
    if (config.get('options.appVisible')) {
      win.show();
    }

    // After show(), so the taskbar entry never blinks out between the two.
    closeSplashWindow();
  };

  win.once('ready-to-show', revealMainWindow);

  // A navigation that stalls paints nothing, so 'ready-to-show' never arrives.
  // Without the splash that has always meant "no window, indefinitely"; with it,
  // it would mean a splash screen with no way into the app. Give up waiting
  // instead — a later 'ready-to-show' is then a harmless no-op.
  splashFallbackTimeout = setTimeout(() => {
    if (!isSplashOpen()) return;
    console.warn(
      LoggerPrefix,
      `The window has not painted within ${SPLASH_REVEAL_TIMEOUT / 1000}s, showing it anyway`,
    );
    revealMainWindow();
  }, SPLASH_REVEAL_TIMEOUT);

  removeContentSecurityPolicy();

  let domReadyMarked = false;
  win.webContents.on('dom-ready', () => {
    if (!domReadyMarked) {
      domReadyMarked = true;
      benchMark('main:dom-ready');
    }
    setSplashStatus('Loading interface…');

    if (useInlineMenu && is.windows()) {
      win.setTitleBarOverlay({
        ...defaultTitleBarOverlayOptions,
        height: Math.floor(
          defaultTitleBarOverlayOptions.height! *
          win.webContents.getZoomFactor(),
        ),
      });
    }
  });
  win.webContents.on('will-redirect', (event) => {
    const url = URL.parse(event.url);

    // Workarounds for regions where YTM is restricted
    if (
      url &&
      url.hostname.endsWith('\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com') &&
      url.pathname === '/premium'
    ) {
      event.preventDefault();

      win.webContents.loadURL(
        'https://accounts.google.com/ServiceLogin?ltmpl=music&service=\u0079\u006f\u0075\u0074\u0075\u0062\u0065&continue=https%3A%2F%2Fwww.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%2Fsignin%3Faction_handle_signin%3Dtrue%26next%3Dhttps%253A%252F%252Fmusic.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com%252F',
      );
    }
  });

  setSplashStatus('Connecting…');
  benchMark('main:load-url');
  win.webContents.loadURL(urlToLoad);

  return win;
}

// Everything below belongs to the main window, and used to be an
// app.once() that relied on the main window being the first window ever created.
// The splash window is created before it, so the filter is now explicit: skip the
// splash, then run for the first real window only — which keeps extra plugin
// windows out of it exactly as `once` did.
let mainWindowInitialized = false;
app.on('browser-window-created', (_event, win) => {
  if (isSplashWindow(win) || mainWindowInitialized) {
    return;
  }
  mainWindowInitialized = true;

  if (config.get('options.overrideUserAgent')) {
    // User agents are from https://developers.whatismybrowser.com/useragents/explore/
    const originalUserAgent = win.webContents.userAgent;
    const userAgents = {
      mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
      windows:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
      linux:
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.6723.152 Safari/537.36',
    };

    const updatedUserAgent = is.macOS()
      ? userAgents.mac
      : is.windows()
        ? userAgents.windows
        : userAgents.linux;

    win.webContents.userAgent = updatedUserAgent;
    app.userAgentFallback = updatedUserAgent;

    win.webContents.session.webRequest.onBeforeSendHeaders((details, cb) => {
      // This will only happen if login failed, and "retry" was pressed
      if (
        win.webContents.getURL().startsWith('https://accounts.google.com') &&
        details.url.startsWith('https://accounts.google.com')
      ) {
        details.requestHeaders['User-Agent'] = originalUserAgent;
      }

      cb({ requestHeaders: details.requestHeaders });
    });
  }

  setupSongInfo(win);
  setupAppControls();

  const defaultMusicUrl = config.defaultConfig.url;
  const defaultMusicOrigin = URL.parse(defaultMusicUrl)?.origin;
  let triedOfflineShellFallback = false;

  win.webContents.on('did-finish-load', () => {
    triedOfflineShellFallback = false;
  });

  win.webContents.on(
    'did-fail-load',
    (
      _event,
      errorCode,
      errorDescription,
      validatedURL,
      isMainFrame,
      frameProcessId,
      frameRoutingId,
    ) => {
      const log = JSON.stringify(
        {
          error: 'did-fail-load',
          errorCode,
          errorDescription,
          validatedURL,
          isMainFrame,
          frameProcessId,
          frameRoutingId,
        },
        null,
        '\t',
      );
      if (is.dev()) {
        console.log(log);
      }

      if (
        !isMainFrame ||
        errorCode === -3 ||
        // Workaround for #2435
        URL.parse(validatedURL)?.hostname?.includes('doubleclick.net')
      ) {
        return;
      }

      // sw.js only serves /app_shell_home offline for `/` and `/feed/downloads`.
      // Fall back once to `/` when a saved sub-route (e.g. resumeOnStart `/watch?...`) fails.
      const parsedUrl = URL.parse(validatedURL);
      if (
        !triedOfflineShellFallback &&
        defaultMusicOrigin &&
        parsedUrl?.origin === defaultMusicOrigin &&
        parsedUrl.pathname !== '/' &&
        parsedUrl.pathname !== '/feed/downloads'
      ) {
        triedOfflineShellFallback = true;
        win.webContents.loadURL(defaultMusicUrl).catch(console.error);
        return;
      }

      // -3 is a false positive
      win.webContents.send('log', log);
      win.webContents.loadFile(ErrorHtmlAsset);
    },
  );

  win.webContents.on('will-prevent-unload', (event) => {
    event.preventDefault();
  });

  const customWindowTitle = config.get('options.customWindowTitle');

  if (customWindowTitle) {
    win.on('page-title-updated', (event) => {
      event.preventDefault();
      win.setTitle(customWindowTitle);
    });
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }

  // Unregister all shortcuts.
  globalShortcut.unregisterAll();
});

app.on('activate', async () => {
  // On OS X it's common to re-create a window in the app when the
  // dock icon is clicked and there are no other windows open.
  if (mainWindow === null) {
    mainWindow = await createMainWindow();
    setupFullscreenLyricsWindow(mainWindow);
    setupProtocolHandler(mainWindow);
  setupLinuxWebgpuRuntime(mainWindow, linuxWebgpuStartup, () =>
    refreshMenu(mainWindow!),
  );
  } else if (!mainWindow.isVisible()) {
    showMainWindow(mainWindow);
  }
});

const getDefaultLocale = (locale: string) =>
  availableLanguages.includes(locale) ? locale : null;

benchMark('main:before-when-ready');
app.whenReady().then(async () => {
  benchMark('main:when-ready');
  // Electron 45 constructs NativeThemeWin before PostEarlyInitialization
  // re-parses app.commandLine enable-features, caching use_overlay_scrollbar=false.
  // Round-tripping themeSource triggers UpdateFromOsSettings() to re-read it.
  if (is.windows()) {
    const prevThemeSource = nativeTheme.themeSource;
    nativeTheme.themeSource = prevThemeSource === 'dark' ? 'light' : 'dark';
    nativeTheme.themeSource = prevThemeSource;
  }
  blockWebAnimationsPolyfill();

  // First, before anything else in here: the earliest moment a window can exist
  // at all. Everything below — i18n, plugin startup, the navigation itself —
  // happens with nothing on screen otherwise, which is why launching reads as
  // slow even when it isn't.
  //
  // Skipped when starting hidden to the tray, since there is nothing to wait for
  // then, and under Playwright, where tests take app.firstWindow().
  if (
    !isTesting() &&
    !config.get('options.disableSplash') &&
    config.get('options.appVisible')
  ) {
    createSplashWindow(icon);
  }

  app.on('before-quit', () => closeSplashWindow());

  // Nothing in this app has ever stated whether the GPU was actually being used,
  // which is how a run on Chromium's software renderer passed for a working GPU
  // path for a long time. Two lines close that gap.
  //
  // A GPU-process death otherwise only reaches raw Chromium stderr, which a
  // packaged launch discards; this puts it in the app's own log with the exit
  // code intact (133 = 128+5 = SIGTRAP = a deliberate CHECK/LOG(FATAL) abort).
  app.on('child-process-gone', (_event, details) => {
    if (details.type !== 'GPU') return;
    console.error(
      `${LoggerPrefix} GPU process gone: reason=${details.reason} exitCode=${details.exitCode}`,
    );
  });

  // Answers "is hardware WebGPU actually on" as a fact rather than an inference —
  // but only when it is read at the right moment, which is not here. Chromium
  // answers "disabled" for *every* feature while the GPU process has not reported
  // back yet (SafeGetFeatureStatus treats uninitialised gpu_feature_info as
  // disabled), so reading it straight after whenReady() prints a full page of
  // `disabled_software` / `disabled_off` on a perfectly healthy GPU.
  //
  // Measured on Electron 42: at whenReady() both `webgl` and `webgpu` read
  // `disabled_off`; ~100 ms later, on the first gpu-info-update, both read
  // `enabled`. The first version of this logged that first snapshot, and the
  // output was fiction — it was read as "the whole app is on software rendering".
  // So wait for the event, and if it never comes say that instead of guessing.
  let gpuStatusLogged = false;
  const logGpuFeatureStatus = (when: string) => {
    if (gpuStatusLogged) return;
    gpuStatusLogged = true;
    try {
      console.log(
        `${LoggerPrefix} GPU feature status (${when}):`,
        JSON.stringify(app.getGPUFeatureStatus()),
      );
    } catch (error) {
      console.warn(`${LoggerPrefix} Could not read GPU feature status:`, error);
    }
  };
  app.on('gpu-info-update', () => logGpuFeatureStatus('gpu-info-update'));
  setTimeout(
    () => logGpuFeatureStatus('no gpu-info-update within 10s — GPU process may be absent'),
    10_000,
  );

  setSplashStatus('Loading language…');

  const initialUrlToLoad = resolveInitialUrl();

  // Warm DNS/TCP/TLS sockets for YouTube Music while i18n, extensions, and
  // the BrowserWindow initialize (no navigation or script race).
  try {
    session.defaultSession.preconnect({
      url: initialUrlToLoad,
      numSockets: 2,
    });
  } catch {}

  if (!config.get('options.language')) {
    const locale = getDefaultLocale(app.getLocale());
    if (locale) {
      config.set('options.language', locale);
    }
  }
  const activeLanguage = config.get('options.language') ?? 'en';

  // Overlap renderer script disk read and Chrome extension loading with i18n
  // so extensions are ready before loadURL() and get-renderer-script hits RAM.
  let cachedRendererScript: [string, string] | null = null;
  const rendererPath = path.join(__dirname, '..', 'renderer');
  const preloadRendererScript = async (): Promise<void> => {
    if (is.dev() && process.env.ELECTRON_RENDERER_URL) return;
    try {
      const html = await fs.promises.readFile(
        path.join(rendererPath, 'index.html'),
        'utf-8',
      );
      const scriptSrc = parse(html).querySelector('script');
      const srcAttr = scriptSrc?.getAttribute('src');
      if (!srcAttr) return;
      const scriptPath = path.join(rendererPath, srcAttr);
      const scriptString = await fs.promises.readFile(scriptPath, 'utf-8');
      cachedRendererScript = [
        url.pathToFileURL(scriptPath).toString(),
        scriptString + ';0',
      ];
    } catch {}
  };
  void preloadRendererScript();

  const blEnabled = config.plugins.isEnabledSync('better-lyrics');
  if (blEnabled) {
    const blCfg = config.plugins.getOptions<{
      activeTheme?: string;
      engine?: string;
    }>('better-lyrics');
    void loadExtensionOnce(
      resolveBundledExtensionDir(betterLyricsExtensionFolder(blCfg?.engine)),
      'Better Lyrics',
    );
    if (
      !isNewBetterLyricsEngine(blCfg?.engine) &&
      (config.plugins.isEnabledSync('better-lyrics-shaders') ||
        isGlassyMergeTheme(blCfg?.activeTheme))
    ) {
      void loadExtensionOnce(
        resolveBundledExtensionDir('bls'),
        'Better Lyrics Shaders',
      );
    }
  } else if (config.plugins.isEnabledSync('better-lyrics-shaders')) {
    void loadExtensionOnce(
      resolveBundledExtensionDir('bls'),
      'Better Lyrics Shaders',
    );
  }

  await loadI18n().then(async () => {
    await setLanguage(activeLanguage);
    benchMark('main:i18n-ready');
    console.log(LoggerPrefix, t('main.console.i18n.loaded'));
  });

  if (config.get('options.autoResetAppCache')) {
    // Clear cache after 20s
    const clearCacheTimeout = setTimeout(() => {
      if (is.dev()) {
        console.log(
          LoggerPrefix,
          t('main.console.when-ready.clearing-cache-after-20s'),
        );
      }

      session.defaultSession.clearCache();
      clearTimeout(clearCacheTimeout);
    }, 20_000);
  }

  const runDeferredHousekeeping = () => {
    // Register appID on windows
    if (is.windows()) {
      const appID = 'glassy-music-nankill';
      app.setAppUserModelId(appID);
      const appLocation = process.execPath;
      const appData = app.getPath('appData');
      // Check shortcut validity if not in dev mode / running portable app
      if (
        !is.dev() &&
        !appLocation.startsWith(path.join(appData, '..', 'Local', 'Temp'))
      ) {
        const shortcutPath = path.join(
          appData,
          'Microsoft',
          'Windows',
          'Start Menu',
          'Programs',
          `${APPLICATION_NAME}.lnk`,
        );
        try {
          // Check if shortcut is registered and valid
          const shortcutDetails = shell.readShortcutLink(shortcutPath); // Throw error if it doesn't exist yet
          if (
            shortcutDetails.target !== appLocation ||
            shortcutDetails.appUserModelId !== appID
          ) {
            // oxlint-disable-next-line typescript/only-throw-error
            throw 'needUpdate';
          }
        } catch (error) {
          // If not valid -> Register shortcut
          shell.writeShortcutLink(
            shortcutPath,
            error === 'needUpdate' ? 'update' : 'create',
            {
              target: appLocation,
              cwd: path.dirname(appLocation),
              description: `${APPLICATION_NAME} - Custom mod by NanKill`,
              appUserModelId: appID,
            },
          );
        }
      }
    }

    // Autostart at login
    app.setLoginItemSettings({
      openAtLogin: config.get('options.startAtLogin'),
    });
  };

  ipcMain.on('get-renderer-script', (event) => {
    const initialI18n = getLoadedLanguageResources(
      config.get('options.language') ?? 'en',
    );
    let skipStartingPage = false;
    if (
      suppressStartingPageForNextLoad &&
      normalizeMusicUrl(event.sender.getURL()) !== null
    ) {
      suppressStartingPageForNextLoad = false;
      skipStartingPage = true;
    }
    // Inject index.html file as string using insertAdjacentHTML
    // In dev mode, get string from process.env.VITE_DEV_SERVER_URL, else use cached/sync read
    if (is.dev() && process.env.ELECTRON_RENDERER_URL) {
      // HACK: to make vite work with electron renderer (supports hot reload)
      event.returnValue = [
        null,
        `
        console.log('${LoggerPrefix}', 'Loading vite from dev server');
        (async () => {
          await new Promise((resolve) => {
            if (document.readyState === 'loading') {
              console.log('${LoggerPrefix}', 'Waiting for DOM to load');
              document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
            } else {
              resolve();
            }
          });
          const viteScript = document.createElement('script');
          viteScript.type = 'module';
          viteScript.src = '${process.env.ELECTRON_RENDERER_URL}/@vite/client';
          const rendererScript = document.createElement('script');
          rendererScript.type = 'module';
          rendererScript.src = '${process.env.ELECTRON_RENDERER_URL}/renderer.ts';
          document.body.appendChild(viteScript);
          document.body.appendChild(rendererScript);
        })();
        0
      `,
        initialI18n,
        skipStartingPage,
      ];
    } else {
      const readStart = performance.now();
      if (!cachedRendererScript) {
        const indexHTML = parse(
          fs.readFileSync(path.join(rendererPath, 'index.html'), 'utf-8'),
        );
        const scriptSrc = indexHTML.querySelector('script')!;
        const scriptPath = path.join(
          rendererPath,
          scriptSrc.getAttribute('src')!,
        );
        const scriptString = fs.readFileSync(scriptPath, 'utf-8');
        cachedRendererScript = [
          url.pathToFileURL(scriptPath).toString(),
          scriptString + ';0',
        ];
      }
      const [scriptUrl, payload] = cachedRendererScript;
      benchMark('main:get-renderer-script', {
        handlerMs: Number((performance.now() - readStart).toFixed(2)),
        bytes: Buffer.byteLength(payload, 'utf8'),
      });
      event.returnValue = [scriptUrl, payload, initialI18n, skipStartingPage];
    }
  });

  let benchReadyToShow = false;
  let benchMenuReady = false;
  let benchApiLoaded = false;
  let benchDone = false;
  const maybeFinishBench = async (win: BrowserWindow) => {
    if (!isStartupBenchEnabled() || benchDone) return;
    if (!benchReadyToShow || !benchMenuReady || !benchApiLoaded) return;
    benchDone = true;
    if (process.env.GLASSY_STARTUP_BENCH_SETTLE_MS) {
      const settleMs = Number(process.env.GLASSY_STARTUP_BENCH_SETTLE_MS) || 0;
      if (settleMs > 0) {
        await new Promise((r) => setTimeout(r, settleMs));
      }
    }
    try {
      const extensions = session.defaultSession
        .getAllExtensions()
        .map((e) => e.name)
        .sort();
      const domCheck = await win.webContents.executeJavaScript(`(() => ({
        url: location.href,
        hasMoviePlayer: !!document.querySelector('#movie_player'),
        hasVideo: !!document.querySelector('video'),
        hasAudioBus: !!window.__blyricsAudio?.source,
        hasGlassyFlowAttr: document.documentElement.getAttribute('data-glassyflow-enabled') === 'true',
        hasThemeLockAttr: document.documentElement.getAttribute('data-bls-glassy-lock') === '1',
        hasInAppMenu: !!document.querySelector('.titlebar, [data-macos]'),
        hasNavButtons: document.querySelectorAll('mdui-button-icon').length,
        hasQualityBtn: !!document.querySelector('.ytmusic-quality-changer-button, .quality-changer-button'),
        loadedScripts: {
          bl: !!document.querySelector('#blyrics-wrapper, link[href*="better-lyrics"], style[id*="blyrics"]'),
        },
      }))()`);
      benchMark('bench:complete', { extensions, domCheck });
    } catch (err) {
      benchMark('bench:complete', { error: String(err) });
    }
    app.quit();
  };

  if (isStartupBenchEnabled()) {
    ipcMain.once('peard:player-api-loaded', () => {
      benchMark('main:player-api-loaded');
      benchApiLoaded = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        void maybeFinishBench(mainWindow);
      }
    });
  }

  mainWindow = await createMainWindow(initialUrlToLoad);
  hasCreatedInitialWindow = true;
  let housekeepingRan = false;
  const triggerHousekeepingOnce = () => {
    if (housekeepingRan) return;
    housekeepingRan = true;
    runDeferredHousekeeping();
  };
  mainWindow.once('ready-to-show', triggerHousekeepingOnce);
  setTimeout(triggerHousekeepingOnce, 3000);

  if (isStartupBenchEnabled()) {
    mainWindow.once('ready-to-show', () => {
      benchReadyToShow = true;
      if (mainWindow && !mainWindow.isDestroyed()) {
        void maybeFinishBench(mainWindow);
      }
    });
    if (mainWindow.isVisible()) {
      benchReadyToShow = true;
    }
  }
  await refreshMenu(mainWindow);
  benchMark('main:menu-ready');
  if (isStartupBenchEnabled()) {
    benchMenuReady = true;
    void maybeFinishBench(mainWindow);
  }
  setUpTray(app, mainWindow);
  setupFullscreenLyricsWindow(mainWindow);

  setupProtocolHandler(mainWindow);
  setupLinuxWebgpuRuntime(mainWindow, linuxWebgpuStartup, () =>
    refreshMenu(mainWindow!),
  );

  // Flush any URL that arrived via open-url/second-instance while mainWindow was initializing.
  if (pendingOpenUrl && isExternalLinkHandlingEnabled()) {
    const urlToOpen = pendingOpenUrl;
    pendingOpenUrl = null;
    suppressStartingPageForNextLoad = true;
    mainWindow.webContents.loadURL(urlToOpen).catch(console.error);
  }

  // Autostart at login is handled in runDeferredHousekeeping() after ready-to-show.

  if (!is.dev() && config.get('options.autoUpdates')) {
    const updateTimeout = setTimeout(() => {
      electronUpdater.autoUpdater.checkForUpdatesAndNotify();
      clearTimeout(updateTimeout);
    }, 2000);
    electronUpdater.autoUpdater.on('update-available', () => {
      // Warm the changelog cache while the dialog is on screen so the
      // "What's New" button opens the About window with the latest entries.
      refreshChangelog().catch((error: unknown) => {
        console.warn('[changelog] Could not warm the changelog cache', error);
      });

      const downloadLink =
        'https://github.com/NanKillBro/glassy-music-nankill/releases/latest';
      const dialogOptions: Electron.MessageBoxOptions = {
        type: 'info',
        buttons: [
          t('main.dialog.update-available.buttons.ok'),
          t('main.dialog.update-available.buttons.download'),
          t('main.dialog.update-available.buttons.disable'),
          t('main.dialog.update-available.buttons.whats-new'),
        ],
        title: t('main.dialog.update-available.title'),
        message: t('main.dialog.update-available.message'),
        detail: t('main.dialog.update-available.detail', { downloadLink }),
        defaultId: 1,
        cancelId: 0,
      };

      let dialogPromise: Promise<Electron.MessageBoxReturnValue>;
      if (mainWindow) {
        dialogPromise = dialog.showMessageBox(mainWindow, dialogOptions);
      } else {
        dialogPromise = dialog.showMessageBox(dialogOptions);
      }

      dialogPromise.then((dialogOutput) => {
        switch (dialogOutput.response) {
          // Download
          case 1: {
            shell.openExternal(downloadLink);
            break;
          }

          // Disable updates
          case 2: {
            config.set('options.autoUpdates', false);
            break;
          }

          // What's New
          case 3: {
            openAboutWindow(mainWindow ?? undefined);
            break;
          }

          case 0: {
            break;
          }
        }
      });
    });
  }

  if (config.get('options.hideMenu') && !config.get('options.hideMenuWarned')) {
    dialog.showMessageBox(mainWindow, {
      type: 'info',
      title: t('main.dialog.hide-menu-enabled.title'),
      message: t('main.dialog.hide-menu-enabled.message'),
    });
    config.set('options.hideMenuWarned', true);
  }

  // Optimized for Mac OS X
  if (is.macOS() && !config.get('options.appVisible')) {
    app.dock?.hide();
  }

  let forceQuit = false;
  app.on('before-quit', () => {
    forceQuit = true;
  });

  if (is.macOS() || config.get('options.tray')) {
    mainWindow.on('close', (event) => {
      // Hide the window instead of quitting (quit is available in tray options)
      if (!forceQuit) {
        event.preventDefault();
        hideMainWindow(mainWindow!);
      }
    });
  }
});

function showUnresponsiveDialog(
  win: BrowserWindow,
  details: Electron.RenderProcessGoneDetails,
) {
  if (details) {
    console.error(
      LoggerPrefix,
      t('main.console.unresponsive.details', {
        error: JSON.stringify(details, null, '\t'),
      }),
    );
  }

  dialog
    .showMessageBox(win, {
      type: 'error',
      title: t('main.dialog.unresponsive.title'),
      message: t('main.dialog.unresponsive.message'),
      detail: t('main.dialog.unresponsive.detail'),
      buttons: [
        t('main.dialog.unresponsive.buttons.wait'),
        t('main.dialog.unresponsive.buttons.relaunch'),
        t('main.dialog.unresponsive.buttons.quit'),
      ],
      cancelId: 0,
    })
    .then((result) => {
      switch (result.response) {
        case 1: {
          restart();
          break;
        }

        case 2: {
          app.quit();
          break;
        }
      }
    });
}

function removeContentSecurityPolicy(
  betterSession: BetterSession = session.defaultSession as BetterSession,
) {
  // Allows defining multiple "onHeadersReceived" listeners
  // by enhancing the session.
  // Some plugins (e.g. adblocker) also define a "onHeadersReceived" listener
  enhanceWebRequest(betterSession);

  // Custom listener to tweak the content security policy
  betterSession.webRequest.onHeadersReceived((details, callback) => {
    details.responseHeaders ??= {};

    // prettier-ignore
    if (URL.parse(details.url)?.protocol === 'https:') {
      // Remove the content security policy
      delete details.responseHeaders['content-security-policy-report-only'];
      delete details.responseHeaders['Content-Security-Policy-Report-Only'];
      delete details.responseHeaders['content-security-policy'];
      delete details.responseHeaders['Content-Security-Policy'];

      if (
        !details.responseHeaders['access-control-allow-origin'] &&
        !details.responseHeaders['Access-Control-Allow-Origin']
      ) {
        details.responseHeaders['access-control-allow-origin'] = ['https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com'];
      }
    }

    callback({ cancel: false, responseHeaders: details.responseHeaders });
  });

  // When multiple listeners are defined, apply them all
  betterSession.webRequest.setResolver(
    'onHeadersReceived',
    async (listeners) => {
      return listeners.reduce(
        async (accumulator, listener) => {
          const acc = await accumulator;
          if (acc.cancel) {
            return acc;
          }

          const result = await listener.apply();
          return { ...acc, ...result };
        },
        Promise.resolve({ cancel: false }),
      );
    },
  );
}
