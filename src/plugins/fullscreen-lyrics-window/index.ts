import fs from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'path';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  ipcRenderer,
  MessageChannelMain,
  session,
  type IpcRendererEvent,
  type MenuItemConstructorOptions,
} from 'electron';

import { createPlugin } from '@/utils';

export type FullscreenLyricsWindowConfig = {
  enabled: boolean;
  openOnStart: boolean;
  alwaysOnTop: boolean;
  rememberBounds: boolean;
  windowX?: number;
  windowY?: number;
  windowWidth: number;
  windowHeight: number;
  windowMaximized: boolean;
};

const WINDOW_PAGE = 'pages/fullscreen.html';
const DEFAULT_WIDTH = 1600;
const DEFAULT_HEIGHT = 900;

let fullscreenWindow: BrowserWindow | null = null;
let mainWindowRef: BrowserWindow | null = null;
let cachedExtensionId: string | null = null;
let isOpening = false;
let hasFullscreenLoaded = false;
let pendingVideoPortRequest = false;
let fullscreenPreloadPath: string | null = null;
let cleanupPreload: (() => void) | null = null;
let persistConfig:
  | ((conf: Partial<Omit<FullscreenLyricsWindowConfig, 'enabled'>>) => void)
  | null = null;

function getExtensionPath(): string {
  const basePath = app.isPackaged
    ? process.resourcesPath
    : path.join(__dirname, '../../');
  return path.join(basePath, 'extensions', 'bl-dev');
}

function getBlsShadersScriptPath(): string {
  const basePath = app.isPackaged
    ? process.resourcesPath
    : path.join(__dirname, '../../');
  return path.join(
    basePath,
    'extensions',
    'bls',
    'assets',
    'fullscreenShaders.js',
  );
}

function ensureFullscreenPreloadPath(): string {
  if (fullscreenPreloadPath) return fullscreenPreloadPath;
  const file = path.join(app.getPath('temp'), 'blfw-video-preload.js');
  fs.writeFileSync(
    file,
    `const { ipcRenderer } = require('electron');
ipcRenderer.on('blfw:video-port', (event) => {
  window.postMessage({ type: 'blfw-video-port' }, '*', event.ports);
});
`,
    'utf8',
  );
  fullscreenPreloadPath = file;
  return file;
}

async function injectBlsIfEnabled(win: BrowserWindow): Promise<void> {
  try {
    const { plugins } = await import('@/config');
    if (!(await plugins.isEnabled('better-lyrics-shaders'))) return;
    const script = await readFile(getBlsShadersScriptPath(), 'utf8');
    if (isAlive(win)) {
      await win.webContents.executeJavaScript(script);
    }
  } catch (error) {
    console.error(
      '[Fullscreen Lyrics Window] Failed to inject Better Lyrics Shaders:',
      error,
    );
  }
}

function deliverVideoPort() {
  if (
    !isAlive(mainWindowRef) ||
    !isAlive(fullscreenWindow) ||
    !hasFullscreenLoaded
  ) {
    pendingVideoPortRequest = isAlive(fullscreenWindow) && !hasFullscreenLoaded;
    return;
  }
  pendingVideoPortRequest = false;
  const { port1, port2 } = new MessageChannelMain();
  mainWindowRef.webContents.postMessage('blfw:video-port', null, [port1]);
  fullscreenWindow.webContents.postMessage('blfw:video-port', null, [port2]);
}

/**
 * The window content is a page of the Better Lyrics extension, so the lyrics view, its stylesheets
 * and its fonts all come from the same origin instead of being copied into this app.
 */
function resolveExtensionId(): string | null {
  if (cachedExtensionId) return cachedExtensionId;
  const extensionPath = getExtensionPath();
  const loaded = session.defaultSession
    .getAllExtensions()
    .find((ext) => path.resolve(ext.path) === path.resolve(extensionPath));
  if (loaded) {
    cachedExtensionId = loaded.id;
    return cachedExtensionId;
  }
  return null;
}

const isAlive = (win: BrowserWindow | null): win is BrowserWindow =>
  win !== null && !win.isDestroyed();

/**
 * The page cannot read the app's config, and the scroll mode decides which GlassyFlow script it
 * injects, so the mode travels in the URL.
 */
async function readWindowQuery(): Promise<string> {
  try {
    const { plugins } = await import('@/config');
    const betterLyrics = plugins.getOptions<
      { scrollingMode?: string } | undefined
    >('better-lyrics');
    const scroll = betterLyrics?.scrollingMode ?? 'glassyflow-super';
    return `?scroll=${encodeURIComponent(scroll)}`;
  } catch (error) {
    console.error(
      '[Fullscreen Lyrics Window] Could not read scroll mode:',
      error,
    );
    return '';
  }
}

async function openFullscreenWindow(config: FullscreenLyricsWindowConfig) {
  if (isAlive(fullscreenWindow)) {
    if (fullscreenWindow.isMinimized()) fullscreenWindow.restore();
    fullscreenWindow.focus();
    return;
  }

  if (isOpening) return;
  isOpening = true;
  const extensionId = resolveExtensionId();
  if (!extensionId) {
    isOpening = false;
    await dialog.showMessageBox({
      type: 'warning',
      title: 'Fullscreen window unavailable',
      message:
        'Better Lyrics is not loaded. Enable it with the new engine, then try again.',
    });
    return;
  }

  const [{ trackAuxiliaryWindow }, query] = await Promise.all([
    import('@/providers/main-window-visibility'),
    readWindowQuery(),
  ]);
  const url = `chrome-extension://${extensionId}/${WINDOW_PAGE}${query}`;
  const hasBounds =
    config.rememberBounds &&
    typeof config.windowWidth === 'number' &&
    typeof config.windowHeight === 'number';

  hasFullscreenLoaded = false;
  pendingVideoPortRequest = false;

  const win = new BrowserWindow({
    x: hasBounds ? config.windowX : undefined,
    y: hasBounds ? config.windowY : undefined,
    width: hasBounds ? config.windowWidth : DEFAULT_WIDTH,
    height: hasBounds ? config.windowHeight : DEFAULT_HEIGHT,
    minWidth: 900,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: '#050506',
    autoHideMenuBar: true,
    title: 'Fullscreen Now Playing',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      preload: ensureFullscreenPreloadPath(),
    },
  });

  fullscreenWindow = win;
  trackAuxiliaryWindow(win);
  win.setMenuBarVisibility(false);
  win.setAlwaysOnTop(config.alwaysOnTop);
  if (hasBounds && config.windowMaximized) win.maximize();

  win.webContents.on('did-finish-load', () => {
    if (!isAlive(win)) return;
    hasFullscreenLoaded = true;
    injectBlsIfEnabled(win).catch(reportFailure);
    if (pendingVideoPortRequest) {
      deliverVideoPort();
    }
  });

  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
      return;
    }
    if (input.key === 'Escape' && win.isFullScreen()) {
      win.setFullScreen(false);
      event.preventDefault();
    }
  });

  win.once('ready-to-show', () => {
    win.show();
    if (config.alwaysOnTop) win.focus();
  });

  win.on('close', () => {
    const bounds = win.getNormalBounds();
    persistConfig?.({
      windowX: bounds.x,
      windowY: bounds.y,
      windowWidth: bounds.width,
      windowHeight: bounds.height,
      windowMaximized: win.isMaximized(),
    });
  });

  win.on('closed', () => {
    fullscreenWindow = null;
    hasFullscreenLoaded = false;
    pendingVideoPortRequest = false;
  });

  try {
    await win.loadURL(url);
    isOpening = false;
  } catch (error) {
    isOpening = false;
    console.error(
      '[Fullscreen Lyrics Window] Failed to load window page:',
      error,
    );
    win.destroy();
    fullscreenWindow = null;
    await dialog.showMessageBox({
      type: 'error',
      title: 'Fullscreen window failed to load',
      message: 'The Better Lyrics fullscreen page could not be loaded.',
    });
  }
}

function closeFullscreenWindow() {
  if (!isAlive(fullscreenWindow)) return;
  fullscreenWindow.close();
}

function reportFailure(error: unknown) {
  console.error('[Fullscreen Lyrics Window]', error);
}

function toggleFullscreenWindow(config: FullscreenLyricsWindowConfig) {
  if (isAlive(fullscreenWindow)) {
    closeFullscreenWindow();
    return;
  }
  openFullscreenWindow(config).catch(reportFailure);
}

/** `getConfig` is allowed to answer synchronously, so every reader goes through this. */
function withConfig<T>(
  getConfig: () => T | Promise<T>,
  run: (config: FullscreenLyricsWindowConfig) => void,
) {
  Promise.resolve(getConfig())
    .then((config) => run(config as FullscreenLyricsWindowConfig))
    .catch(reportFailure);
}

export default createPlugin({
  name: () => 'Fullscreen Lyrics Window',
  description: () =>
    'Shows lyrics, artwork and song info in a separate fullscreen-capable window, off the main window thread.',
  restartNeeded: false,

  config: {
    enabled: true,
    openOnStart: false,
    alwaysOnTop: false,
    rememberBounds: true,
    windowWidth: DEFAULT_WIDTH,
    windowHeight: DEFAULT_HEIGHT,
    windowMaximized: false,
  } as FullscreenLyricsWindowConfig,

  menu: async ({
    getConfig,
    setConfig,
    refresh,
  }): Promise<MenuItemConstructorOptions[]> => {
    const config = await getConfig();
    return [
      {
        label: isAlive(fullscreenWindow)
          ? 'Close Fullscreen Window'
          : 'Open Fullscreen Window',
        click: async () => {
          const current = await getConfig();
          toggleFullscreenWindow(current);
          await refresh();
        },
      },
      {
        label: 'Open on Startup',
        type: 'checkbox',
        checked: config.openOnStart,
        click: async (item) => {
          await setConfig({ openOnStart: item.checked });
          await refresh();
        },
      },
      {
        label: 'Always on Top',
        type: 'checkbox',
        checked: config.alwaysOnTop,
        click: async (item) => {
          await setConfig({ alwaysOnTop: item.checked });
          if (isAlive(fullscreenWindow)) {
            fullscreenWindow.setAlwaysOnTop(item.checked);
          }
          await refresh();
        },
      },
      {
        label: 'Remember Window Size and Position',
        type: 'checkbox',
        checked: config.rememberBounds,
        click: async (item) => {
          await setConfig({ rememberBounds: item.checked });
          await refresh();
        },
      },
    ];
  },

  backend: {
    onConfigChange(newConfig: FullscreenLyricsWindowConfig) {
      if (isAlive(fullscreenWindow)) {
        fullscreenWindow.setAlwaysOnTop(newConfig.alwaysOnTop);
      }
    },
    async start({ getConfig, setConfig, window, ipc }) {
      mainWindowRef = window;
      persistConfig = (conf) => {
        Promise.resolve(setConfig(conf)).catch(reportFailure);
      };

      ipc.on('fullscreen-lyrics-window:toggle', () => {
        withConfig(getConfig, toggleFullscreenWindow);
      });
      ipc.on('fullscreen-lyrics-window:open', () => {
        withConfig(getConfig, (current) => {
          openFullscreenWindow(current).catch(reportFailure);
        });
      });
      ipc.on('fullscreen-lyrics-window:close', () => closeFullscreenWindow());
      ipc.on('fullscreen-lyrics-window:request-video-port', deliverVideoPort);

      window.once('closed', () => {
        if (isAlive(fullscreenWindow)) fullscreenWindow.destroy();
        fullscreenWindow = null;
      });

      const config = await getConfig();
      if (config.openOnStart) {
        // Better Lyrics registers its extension during its own start; give it the same turn.
        setTimeout(() => {
          openFullscreenWindow(config).catch(reportFailure);
        }, 1500);
      }

      try {
        const { setTrayExtraItems } = await import('@/tray');
        setTrayExtraItems([
          { type: 'separator' },
          {
            label: 'Fullscreen Window',
            click: () => {
              withConfig(getConfig, toggleFullscreenWindow);
            },
          },
        ]);
      } catch (error) {
        console.error('[Fullscreen Lyrics Window] Tray entry failed:', error);
      }
    },
    stop() {
      ipcMain.removeAllListeners('fullscreen-lyrics-window:toggle');
      ipcMain.removeAllListeners('fullscreen-lyrics-window:open');
      ipcMain.removeAllListeners('fullscreen-lyrics-window:close');
      ipcMain.removeAllListeners('fullscreen-lyrics-window:request-video-port');
      mainWindowRef = null;
      hasFullscreenLoaded = false;
      pendingVideoPortRequest = false;
      closeFullscreenWindow();
    },
  },

  preload: {
    start() {
      const onPortRequest = (event: MessageEvent<{ type?: string }>) => {
        if (
          event.source !== window ||
          event.data?.type !== 'blfw-request-video-port'
        )
          return;
        ipcRenderer.send('fullscreen-lyrics-window:request-video-port');
      };
      const onVideoPort = (event: IpcRendererEvent) => {
        window.postMessage({ type: 'blfw-video-port' }, '*', event.ports);
      };
      window.addEventListener('message', onPortRequest);
      ipcRenderer.on('blfw:video-port', onVideoPort);
      cleanupPreload = () => {
        window.removeEventListener('message', onPortRequest);
        ipcRenderer.removeListener('blfw:video-port', onVideoPort);
      };
    },
    stop() {
      cleanupPreload?.();
      cleanupPreload = null;
    },
  },

  renderer: {
    observer: null as MutationObserver | null,
    onPlayerApiReady(_api, { ipc }) {
      const BUTTON_CLASS = 'fullscreen-window-button';
      const setupButton = () => {
        const topRow = document.querySelector(
          '.top-row-buttons.ytmusic-player',
        );
        if (!topRow) return;
        if (topRow.querySelector(`.${BUTTON_CLASS}`)) return;

        const button = document.createElement('yt-icon-button');
        button.className = `${BUTTON_CLASS} style-scope ytmusic-player`;
        button.setAttribute('title', 'Fullscreen window');
        button.setAttribute('role', 'button');
        button.setAttribute('tabindex', '0');
        button.setAttribute('aria-label', 'Open the fullscreen lyrics window');
        button.innerHTML = `
          <button id="button" class="style-scope yt-icon-button" aria-label="Open the fullscreen lyrics window" style="color: inherit; background: transparent; border: none; padding: 0; cursor: pointer;">
            <span class="yt-icon-shape style-scope yt-icon yt-spec-icon-shape" style="width: 24px; height: 24px; display: block; fill: currentColor; color: inherit;">
              <svg xmlns="http://www.w3.org/2000/svg" height="24" viewBox="0 0 24 24" width="24" focusable="false" aria-hidden="true" style="pointer-events: none; display: block; width: 100%; height: 100%; fill: currentColor;">
                <path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"></path>
              </svg>
            </span>
          </button>
        `;
        button.addEventListener('click', (event) => {
          event.stopPropagation();
          ipc.send('fullscreen-lyrics-window:toggle');
        });

        const fullscreenButton = topRow.querySelector('.fullscreen-button');
        if (fullscreenButton) topRow.insertBefore(button, fullscreenButton);
        else topRow.appendChild(button);
      };

      setupButton();
      this.observer = new MutationObserver(() => setupButton());
      const target =
        document.querySelector('.top-row-buttons.ytmusic-player') ??
        document.body;
      this.observer.observe(target, { childList: true, subtree: true });
    },
    stop() {
      this.observer?.disconnect();
      this.observer = null;
      document.querySelector('.fullscreen-window-button')?.remove();
    },
  },
});
