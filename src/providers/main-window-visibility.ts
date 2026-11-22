import is from 'electron-is';

import type { BrowserWindow } from 'electron';

const PICTURE_IN_PICTURE_FRAME_NAME = 'blyrics-pip';

const auxiliaryWindows = new Set<BrowserWindow>();

export const trackAuxiliaryWindow = (win: BrowserWindow): void => {
  auxiliaryWindows.add(win);
  win.once('closed', () => {
    auxiliaryWindows.delete(win);
  });
};

export const trackPictureInPictureWindow = (win: BrowserWindow): void => {
  win.webContents.on('did-create-window', (child, details) => {
    if (details.frameName !== PICTURE_IN_PICTURE_FRAME_NAME) return;
    trackAuxiliaryWindow(child);
  });
};

const hasAuxiliaryWindow = (): boolean => {
  for (const win of auxiliaryWindows) {
    if (!win.isDestroyed()) return true;
  }
  return false;
};

export const hideMainWindow = (win: BrowserWindow): void => {
  // Linux window managers stop presenting a hidden window's child surfaces and throttle
  // hidden video/compositor pipelines, stalling floating/fullscreen windows. Minimizing keeps them alive.
  if (is.linux() && hasAuxiliaryWindow()) {
    win.setSkipTaskbar(true);
    win.minimize();
    return;
  }

  win.hide();
};

export const showMainWindow = (win: BrowserWindow): void => {
  win.setSkipTaskbar(false);
  if (win.isMinimized()) win.restore();
  win.show();
};
