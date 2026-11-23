import { ipcMain, type BrowserWindow } from 'electron';

import {
  VIDEO_SURFACE_AUXILIARY_STATE,
  VIDEO_SURFACE_COMMIT_KICK,
  VIDEO_SURFACE_DETACHED_ATTR,
  VIDEO_SURFACE_HOST_HIDDEN,
  VIDEO_SURFACE_PROBE_RESTORE,
  VIDEO_SURFACE_QUERY_STATE,
  type VideoSurfaceState,
} from './video-surface-channels';

const PICTURE_IN_PICTURE_FRAME_NAME = 'blyrics-pip';
const PRE_HIDE_COMMIT_TIMEOUT_MS = 150;
const KICK_COMMIT_TIMEOUT_MS = 250;

const auxiliaryWindows = new Set<BrowserWindow>();
let mainWindowRef: BrowserWindow | null = null;
let hostHidden = false;
let visibilityGeneration = 0;
let ipcRegistered = false;
let kickInFlight: Promise<boolean> | null = null;

const isAlive = (win: BrowserWindow | null): win is BrowserWindow =>
  win !== null && !win.isDestroyed();

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

const hasAuxiliaryWindow = (): boolean => {
  for (const win of auxiliaryWindows) {
    if (!win.isDestroyed()) return true;
  }
  return false;
};

const sendToMain = (channel: string, ...args: unknown[]): void => {
  if (!isAlive(mainWindowRef) || mainWindowRef.webContents.isDestroyed()) {
    return;
  }
  mainWindowRef.webContents.send(channel, ...args);
};

const notifyAuxiliaryState = (): void => {
  sendToMain(VIDEO_SURFACE_AUXILIARY_STATE, hasAuxiliaryWindow());
};

const notifyHostHidden = (next: boolean): void => {
  hostHidden = next;
  sendToMain(VIDEO_SURFACE_HOST_HIDDEN, next);
};

const commitOneFrame = (
  win: BrowserWindow,
  timeoutMs: number,
): Promise<boolean> => {
  if (
    win.isDestroyed() ||
    win.webContents.isDestroyed() ||
    !win.isVisible() ||
    win.isMinimized()
  ) {
    return Promise.resolve(false);
  }
  if (kickInFlight) return kickInFlight;

  const task = Promise.race([
    win.webContents
      .capturePage({ x: 0, y: 0, width: 1, height: 1 })
      .then(() => true)
      .catch(() => false),
    delay(timeoutMs).then(() => false),
  ]).finally(() => {
    if (kickInFlight === task) kickInFlight = null;
  });

  kickInFlight = task;
  return task;
};

const detachVideoSurfaceBeforeHide = async (
  win: BrowserWindow,
): Promise<void> => {
  if (
    win.isDestroyed() ||
    win.webContents.isDestroyed() ||
    !win.isVisible() ||
    win.isMinimized()
  ) {
    return;
  }

  let hasActiveVideo: boolean;
  try {
    hasActiveVideo = Boolean(
      await Promise.race([
        win.webContents.executeJavaScript(
          `(() => {
            document.documentElement.setAttribute(${JSON.stringify(VIDEO_SURFACE_DETACHED_ATTR)}, 'true');
            const video = document.querySelector('#movie_player video:not(#bls-video), #song-video video:not(#bls-video)');
            return Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
          })()`,
        ),
        delay(PRE_HIDE_COMMIT_TIMEOUT_MS).then(() => false),
      ]),
    );
  } catch {
    return;
  }

  // Force a single 1x1 compositor commit before unmapping so Chromium's
  // VideoFrameSubmitter clears is_surface_visible_ and captureStream() keeps
  // pulling frames via UpdateCurrentFrameIfStale() while hidden.
  if (hasActiveVideo) {
    await commitOneFrame(win, PRE_HIDE_COMMIT_TIMEOUT_MS);
  }
};

const ensureIpc = (): void => {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle(
    VIDEO_SURFACE_QUERY_STATE,
    (): VideoSurfaceState => ({
      hasAuxiliaryWindow: hasAuxiliaryWindow(),
      hostHidden,
    }),
  );

  ipcMain.handle(VIDEO_SURFACE_COMMIT_KICK, async (event): Promise<boolean> => {
    if (!isAlive(mainWindowRef) || event.sender !== mainWindowRef.webContents) {
      return false;
    }
    return commitOneFrame(mainWindowRef, KICK_COMMIT_TIMEOUT_MS);
  });
};

export const trackAuxiliaryWindow = (win: BrowserWindow): void => {
  auxiliaryWindows.add(win);
  notifyAuxiliaryState();

  const probeMainRestore = (): void => {
    sendToMain(VIDEO_SURFACE_PROBE_RESTORE);
  };
  win.on('leave-full-screen', probeMainRestore);
  win.on('unmaximize', probeMainRestore);
  win.on('minimize', probeMainRestore);
  win.on('hide', probeMainRestore);

  win.once('closed', () => {
    auxiliaryWindows.delete(win);
    notifyAuxiliaryState();
    probeMainRestore();
  });
};

export const trackPictureInPictureWindow = (win: BrowserWindow): void => {
  mainWindowRef = win;
  hostHidden = !win.isVisible() || win.isMinimized();
  ensureIpc();

  win.on('show', () => {
    visibilityGeneration += 1;
    notifyHostHidden(false);
  });
  win.on('restore', () => {
    visibilityGeneration += 1;
    notifyHostHidden(false);
  });
  win.on('focus', () => {
    if (win.isVisible() && !win.isMinimized()) {
      notifyHostHidden(false);
    }
  });
  win.on('minimize', () => {
    notifyHostHidden(true);
  });
  win.on('hide', () => {
    notifyHostHidden(true);
  });
  win.once('closed', () => {
    if (mainWindowRef === win) {
      mainWindowRef = null;
    }
  });

  win.webContents.on('did-create-window', (child, details) => {
    if (details.frameName !== PICTURE_IN_PICTURE_FRAME_NAME) return;
    trackAuxiliaryWindow(child);
  });
};

export const hideMainWindow = (win: BrowserWindow): void => {
  const gen = ++visibilityGeneration;
  notifyHostHidden(true);

  if (win.isDestroyed()) return;
  if (!win.isVisible() || win.isMinimized()) {
    win.hide();
    return;
  }

  detachVideoSurfaceBeforeHide(win).finally(() => {
    if (gen !== visibilityGeneration || win.isDestroyed()) return;
    win.hide();
  });
};

export const minimizeMainWindow = (win: BrowserWindow): void => {
  const gen = ++visibilityGeneration;
  notifyHostHidden(true);

  if (win.isDestroyed()) return;
  if (!win.isVisible() || win.isMinimized()) {
    win.minimize();
    return;
  }

  detachVideoSurfaceBeforeHide(win).finally(() => {
    if (gen !== visibilityGeneration || win.isDestroyed()) return;
    win.minimize();
  });
};

export const showMainWindow = (win: BrowserWindow): void => {
  visibilityGeneration += 1;
  notifyHostHidden(false);
  if (win.isDestroyed()) return;
  if (!win.webContents.isDestroyed()) {
    win.webContents
      .executeJavaScript(
        `document.documentElement?.removeAttribute(${JSON.stringify(VIDEO_SURFACE_DETACHED_ATTR)})`,
      )
      .catch(() => undefined);
  }
  win.setSkipTaskbar(false);
  if (win.isMinimized()) win.restore();
  win.show();
};
