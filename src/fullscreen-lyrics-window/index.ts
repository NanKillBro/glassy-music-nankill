import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  MessageChannelMain,
  session,
} from 'electron';

import * as config from '@/config';
import { t } from '@/i18n';
import {
  betterLyricsExtensionFolder,
  isNewBetterLyricsEngine,
} from '@/plugins/better-lyrics/engine';
import { trackAuxiliaryWindow } from '@/providers/main-window-visibility';

import {
  FULLSCREEN_VIDEO_PORT,
  FULLSCREEN_VIDEO_PORT_REQUEST,
  FULLSCREEN_WINDOW_CLOSE,
  FULLSCREEN_WINDOW_CLOSED,
  FULLSCREEN_WINDOW_FULLSCREEN_STATE,
  FULLSCREEN_WINDOW_FULLSCREEN_TOGGLE,
  FULLSCREEN_WINDOW_NOTICE_STATE,
  FULLSCREEN_WINDOW_NOTICE_STATE_REQUEST,
  FULLSCREEN_WINDOW_OPEN,
  FULLSCREEN_WINDOW_OPTIONS,
  FULLSCREEN_WINDOW_SET_ZOOM,
  FULLSCREEN_WINDOW_TOGGLE,
  FULLSCREEN_WINDOW_VISIBILITY,
} from './channels';

import type {
  FullscreenLyricsWindowConfig,
  FullscreenNoticeState,
} from './types';

const WINDOW_PAGE = 'pages/fullscreen.html';
const DEFAULT_WIDTH = 1600;
const DEFAULT_HEIGHT = 900;
const CONFIG_KEY = 'options.fullscreenWindow';
const LEGACY_PLUGIN_ID = 'fullscreen-lyrics-window';

const DEFAULT_CONFIG: FullscreenLyricsWindowConfig = {
  alwaysOnTop: false,
  rememberBounds: true,
  windowWidth: DEFAULT_WIDTH,
  windowHeight: DEFAULT_HEIGHT,
  windowMaximized: false,
  showTimeline: false,
  showDuplicateLyricsNotice: true,
};

let fullscreenWindow: BrowserWindow | null = null;
let mainWindowRef: BrowserWindow | null = null;
let isOpening = false;
let hasFullscreenLoaded = false;
let pendingVideoPortRequest = false;
let lastNotifiedVisibility: boolean | null = null;
let isSetup = false;

type LegacyConfig = Partial<FullscreenLyricsWindowConfig> & {
  enabled?: boolean;
};

export function getFullscreenLyricsWindowConfig(): FullscreenLyricsWindowConfig {
  const stored = config.get(CONFIG_KEY) as
    | Partial<FullscreenLyricsWindowConfig>
    | undefined;
  const legacy = config.plugins.getOptions<LegacyConfig | undefined>(
    LEGACY_PLUGIN_ID,
  );

  return {
    alwaysOnTop:
      stored?.alwaysOnTop ?? legacy?.alwaysOnTop ?? DEFAULT_CONFIG.alwaysOnTop,
    rememberBounds:
      stored?.rememberBounds ??
      legacy?.rememberBounds ??
      DEFAULT_CONFIG.rememberBounds,
    windowX: stored?.windowX ?? legacy?.windowX,
    windowY: stored?.windowY ?? legacy?.windowY,
    windowWidth:
      stored?.windowWidth ?? legacy?.windowWidth ?? DEFAULT_CONFIG.windowWidth,
    windowHeight:
      stored?.windowHeight ??
      legacy?.windowHeight ??
      DEFAULT_CONFIG.windowHeight,
    windowMaximized:
      stored?.windowMaximized ??
      legacy?.windowMaximized ??
      DEFAULT_CONFIG.windowMaximized,
    showTimeline:
      stored?.showTimeline ??
      legacy?.showTimeline ??
      DEFAULT_CONFIG.showTimeline,
    showDuplicateLyricsNotice:
      stored?.showDuplicateLyricsNotice ??
      legacy?.showDuplicateLyricsNotice ??
      DEFAULT_CONFIG.showDuplicateLyricsNotice,
  };
}

export function setFullscreenLyricsWindowConfig(
  patch: Partial<FullscreenLyricsWindowConfig>,
): void {
  const next = { ...getFullscreenLyricsWindowConfig(), ...patch };
  config.setPartial(CONFIG_KEY, next, DEFAULT_CONFIG);

  if (patch.alwaysOnTop !== undefined && isAlive(fullscreenWindow)) {
    fullscreenWindow.setAlwaysOnTop(patch.alwaysOnTop);
  }
  if (
    patch.showTimeline !== undefined &&
    isAlive(fullscreenWindow) &&
    !fullscreenWindow.webContents.isDestroyed()
  ) {
    notifyWindowOptions(fullscreenWindow);
  }
  if (patch.showDuplicateLyricsNotice !== undefined) {
    notifyMainWindowNoticeState();
  }
}

export function isFullscreenLyricsWindowOpen(): boolean {
  return isAlive(fullscreenWindow);
}

function getExtensionPath(): string {
  const basePath = app.isPackaged
    ? process.resourcesPath
    : path.join(__dirname, '../../');
  const blCfg = config.plugins.getOptions<{ engine?: string }>(
    'better-lyrics',
  );
  return path.join(
    basePath,
    'extensions',
    betterLyricsExtensionFolder(blCfg?.engine),
  );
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

function getFullscreenPreloadPath(): string {
  return path.join(__dirname, '..', 'preload', 'fullscreen-preload.cjs');
}

function notifyMainWindowClosed(): void {
  if (!isAlive(mainWindowRef) || mainWindowRef.webContents.isDestroyed()) {
    return;
  }
  mainWindowRef.webContents.send(FULLSCREEN_WINDOW_CLOSED);
}

function notifyFullscreenVisibility(
  win: BrowserWindow,
  visible: boolean,
): void {
  if (lastNotifiedVisibility === visible) return;
  lastNotifiedVisibility = visible;
  if (isAlive(win) && !win.webContents.isDestroyed()) {
    win.webContents.send(FULLSCREEN_WINDOW_VISIBILITY, visible);
  }
  if (isAlive(mainWindowRef) && !mainWindowRef.webContents.isDestroyed()) {
    mainWindowRef.webContents.send(FULLSCREEN_WINDOW_VISIBILITY, visible);
  }
}

function notifyWindowFullscreen(win: BrowserWindow, fullscreen: boolean): void {
  if (isAlive(win) && !win.webContents.isDestroyed()) {
    win.webContents.send(FULLSCREEN_WINDOW_FULLSCREEN_STATE, fullscreen);
  }
}

function notifyWindowOptions(win: BrowserWindow): void {
  if (!isAlive(win) || win.webContents.isDestroyed()) return;
  win.webContents.send(
    FULLSCREEN_WINDOW_OPTIONS,
    getFullscreenLyricsWindowConfig().showTimeline === true,
  );
}

function notifyMainWindowNoticeState(): void {
  if (!isAlive(mainWindowRef) || mainWindowRef.webContents.isDestroyed()) {
    return;
  }
  mainWindowRef.webContents.send(FULLSCREEN_WINDOW_NOTICE_STATE, {
    open: isAlive(fullscreenWindow),
    enabled: getFullscreenLyricsWindowConfig().showDuplicateLyricsNotice,
  } satisfies FullscreenNoticeState);
}

async function injectBlsIfEnabled(win: BrowserWindow): Promise<void> {
  try {
    const blCfg = config.plugins.getOptions<{ engine?: string }>(
      'better-lyrics',
    );
    if (isNewBetterLyricsEngine(blCfg?.engine)) return;
    if (!(await config.plugins.isEnabled('better-lyrics-shaders'))) return;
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

function deliverVideoPort(): void {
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
  mainWindowRef.webContents.postMessage(FULLSCREEN_VIDEO_PORT, null, [port1]);
  fullscreenWindow.webContents.postMessage(FULLSCREEN_VIDEO_PORT, null, [
    port2,
  ]);
}

/**
 * The window content is a page of the Better Lyrics extension, so the lyrics view, its stylesheets
 * and its fonts all come from the same origin instead of being copied into this app.
 */
function resolveExtensionId(): string | null {
  const extensionPath = path.resolve(getExtensionPath());
  const loaded = session.defaultSession
    .getAllExtensions()
    .find((ext) => path.resolve(ext.path) === extensionPath);
  return loaded ? loaded.id : null;
}

const isAlive = (win: BrowserWindow | null): win is BrowserWindow =>
  win !== null && !win.isDestroyed();

/**
 * The page cannot read the app's config, and the scroll mode decides which GlassyFlow script it
 * injects, so the mode travels in the URL.
 */
function readWindowQuery(configValues: FullscreenLyricsWindowConfig): string {
  const timeline = configValues.showTimeline ? '1' : '0';
  try {
    const betterLyrics = config.plugins.getOptions<
      { scrollingMode?: string; enableV4Scroll?: boolean; engine?: string } | undefined
    >('better-lyrics');
    const configured = betterLyrics?.scrollingMode;
    const scroll =
      isNewBetterLyricsEngine(betterLyrics?.engine) ||
      betterLyrics?.enableV4Scroll === false ||
      configured === 'smooth'
        ? 'smooth'
        : 'glassyflow-super';
    return `?scroll=${encodeURIComponent(scroll)}&timeline=${timeline}`;
  } catch (error) {
    console.error(
      '[Fullscreen Lyrics Window] Could not read scroll mode:',
      error,
    );
    return `?timeline=${timeline}`;
  }
}

async function openFullscreenWindow(
  configValues: FullscreenLyricsWindowConfig = getFullscreenLyricsWindowConfig(),
): Promise<void> {
  if (isAlive(fullscreenWindow)) {
    if (fullscreenWindow.isMinimized()) fullscreenWindow.restore();
    fullscreenWindow.focus();
    if (fullscreenWindow.isVisible() && !fullscreenWindow.isMinimized()) {
      notifyFullscreenVisibility(fullscreenWindow, true);
    }
    return;
  }

  if (isOpening) return;
  isOpening = true;
  const extensionId = resolveExtensionId();
  if (!extensionId) {
    isOpening = false;
    await dialog.showMessageBox({
      type: 'warning',
      title: t('main.dialog.fullscreen-window.unavailable-title'),
      message: t('main.dialog.fullscreen-window.unavailable-message'),
    });
    return;
  }

  const query = readWindowQuery(configValues);

  const url = `chrome-extension://${extensionId}/${WINDOW_PAGE}${query}`;
  const hasBounds =
    configValues.rememberBounds &&
    typeof configValues.windowWidth === 'number' &&
    typeof configValues.windowHeight === 'number';

  hasFullscreenLoaded = false;
  pendingVideoPortRequest = false;
  lastNotifiedVisibility = null;

  const win = new BrowserWindow({
    x: hasBounds ? configValues.windowX : undefined,
    y: hasBounds ? configValues.windowY : undefined,
    width: hasBounds ? configValues.windowWidth : DEFAULT_WIDTH,
    height: hasBounds ? configValues.windowHeight : DEFAULT_HEIGHT,
    minWidth: 900,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: '#050506',
    autoHideMenuBar: true,
    title: t('main.dialog.fullscreen-window.window-title'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: true,
      preload: getFullscreenPreloadPath(),
    },
  });

  fullscreenWindow = win;
  trackAuxiliaryWindow(win);
  win.setMenuBarVisibility(false);
  win.setAlwaysOnTop(configValues.alwaysOnTop);

  win.webContents.on('did-start-loading', () => {
    hasFullscreenLoaded = false;
    lastNotifiedVisibility = null;
  });

  win.webContents.on('did-finish-load', () => {
    if (!isAlive(win)) return;
    hasFullscreenLoaded = true;
    injectBlsIfEnabled(win).catch(reportFailure);
    if (pendingVideoPortRequest) {
      deliverVideoPort();
    }
    notifyWindowFullscreen(win, win.isFullScreen());
    notifyWindowOptions(win);
    if (win.isMinimized()) {
      notifyFullscreenVisibility(win, false);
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
    if (!isAlive(win)) return;
    if (hasBounds && configValues.windowMaximized) {
      win.maximize();
    }
    win.show();
    notifyMainWindowNoticeState();
    if (configValues.alwaysOnTop) win.focus();
  });

  // On Windows, unminimizing a frameless fullscreen window after Win+D (Show
  // Desktop) often skips BrowserWindow 'restore'/'show', leaving page.ts and
  // Kawarp stuck in visibility=false until we resync on focus/bounds events.
  const syncFullscreenVisibility = (): void => {
    if (!isAlive(win)) return;
    notifyFullscreenVisibility(win, win.isVisible() && !win.isMinimized());
  };
  const syncIfHidden = (): void => {
    if (lastNotifiedVisibility === false) {
      syncFullscreenVisibility();
    }
  };

  win.on('minimize', () => notifyFullscreenVisibility(win, false));
  win.on('hide', () => notifyFullscreenVisibility(win, false));
  win.on('restore', () => notifyFullscreenVisibility(win, true));
  win.on('show', syncFullscreenVisibility);
  win.on('focus', syncFullscreenVisibility);
  win.on('resize', syncIfHidden);
  win.on('move', syncIfHidden);
  win.on('enter-full-screen', () => {
    notifyWindowFullscreen(win, true);
    syncFullscreenVisibility();
  });
  win.on('leave-full-screen', () => {
    notifyWindowFullscreen(win, false);
    syncFullscreenVisibility();
  });

  win.on('close', () => {
    if (!win.webContents.isDestroyed()) win.webContents.setZoomFactor(1);
    const currentConfig = getFullscreenLyricsWindowConfig();
    if (!currentConfig.rememberBounds || win.isFullScreen()) return;
    const bounds = win.getNormalBounds();
    setFullscreenLyricsWindowConfig({
      windowX: bounds.x,
      windowY: bounds.y,
      windowWidth: bounds.width,
      windowHeight: bounds.height,
      windowMaximized: win.isMaximized(),
    });
  });

  win.on('closed', () => {
    if (fullscreenWindow === win) {
      fullscreenWindow = null;
    }
    hasFullscreenLoaded = false;
    pendingVideoPortRequest = false;
    lastNotifiedVisibility = null;
    notifyMainWindowClosed();
    notifyMainWindowNoticeState();
  });

  try {
    await win.loadURL(url);
  } catch (error) {
    console.error(
      '[Fullscreen Lyrics Window] Failed to load window page:',
      error,
    );
    win.destroy();
    fullscreenWindow = null;
    await dialog.showMessageBox({
      type: 'error',
      title: t('main.dialog.fullscreen-window.load-failed-title'),
      message: t('main.dialog.fullscreen-window.load-failed-message'),
    });
  } finally {
    isOpening = false;
  }
}

function closeFullscreenWindow(): void {
  if (!isAlive(fullscreenWindow)) return;
  fullscreenWindow.close();
}

export function toggleFullscreenLyricsWindow(): void {
  if (isAlive(fullscreenWindow)) {
    closeFullscreenWindow();
    return;
  }
  openFullscreenWindow().catch(reportFailure);
}

export function openFullscreenLyricsWindow(): void {
  openFullscreenWindow().catch(reportFailure);
}

function reportFailure(error: unknown): void {
  console.error('[Fullscreen Lyrics Window]', error);
}

function registerIpc(): void {
  ipcMain.on(FULLSCREEN_WINDOW_TOGGLE, () => toggleFullscreenLyricsWindow());
  ipcMain.on(FULLSCREEN_WINDOW_OPEN, () => openFullscreenLyricsWindow());
  ipcMain.on(FULLSCREEN_WINDOW_CLOSE, () => closeFullscreenWindow());
  ipcMain.on(FULLSCREEN_VIDEO_PORT_REQUEST, deliverVideoPort);
  ipcMain.on(
    FULLSCREEN_WINDOW_NOTICE_STATE_REQUEST,
    notifyMainWindowNoticeState,
  );
  ipcMain.on(FULLSCREEN_WINDOW_FULLSCREEN_TOGGLE, (event) => {
    if (
      !isAlive(fullscreenWindow) ||
      event.sender !== fullscreenWindow.webContents
    ) {
      return;
    }
    fullscreenWindow.setFullScreen(!fullscreenWindow.isFullScreen());
  });
  ipcMain.on(FULLSCREEN_WINDOW_SET_ZOOM, (event, factor: unknown) => {
    if (
      !isAlive(fullscreenWindow) ||
      event.sender !== fullscreenWindow.webContents ||
      typeof factor !== 'number' ||
      !Number.isFinite(factor)
    ) {
      return;
    }
    fullscreenWindow.webContents.setZoomFactor(
      Math.min(2, Math.max(0.5, factor)),
    );
  });
}

function unregisterIpc(): void {
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_TOGGLE);
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_OPEN);
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_CLOSE);
  ipcMain.removeAllListeners(FULLSCREEN_VIDEO_PORT_REQUEST);
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_NOTICE_STATE_REQUEST);
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_FULLSCREEN_TOGGLE);
  ipcMain.removeAllListeners(FULLSCREEN_WINDOW_SET_ZOOM);
}

export function setupFullscreenLyricsWindow(win: BrowserWindow): void {
  mainWindowRef = win;
  win.webContents.on('did-finish-load', () => {
    notifyMainWindowNoticeState();
    const visible =
      isAlive(fullscreenWindow) &&
      fullscreenWindow.isVisible() &&
      !fullscreenWindow.isMinimized();
    if (!win.isDestroyed() && !win.webContents.isDestroyed()) {
      win.webContents.send(FULLSCREEN_WINDOW_VISIBILITY, visible);
    }
  });
  win.once('closed', () => {
    if (isAlive(fullscreenWindow)) fullscreenWindow.destroy();
    fullscreenWindow = null;
    hasFullscreenLoaded = false;
    pendingVideoPortRequest = false;
    lastNotifiedVisibility = null;
    if (mainWindowRef === win) {
      mainWindowRef = null;
    }
  });

  if (isSetup) return;
  isSetup = true;
  registerIpc();
  app.once('will-quit', () => {
    unregisterIpc();
    closeFullscreenWindow();
  });
}
