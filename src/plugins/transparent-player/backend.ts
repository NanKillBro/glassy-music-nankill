import is from 'electron-is';

import { createBackend } from '@/utils';

import { IPC_FULLSCREEN_STATE, resolveTransparentConfig } from './constants';
import {
  MACOS_MATERIALS,
  MaterialType,
  WINDOWS_MATERIALS,
  type TransparentPlayerConfig,
} from './types';

import type { BackendContext } from '@/types/contexts';
import type { BrowserWindow } from 'electron';

const applyWindowSurface = (
  window: BrowserWindow,
  material: MaterialType,
  opaque: boolean,
) => {
  if (window.isDestroyed()) return;

  if (is.windows()) {
    if (!opaque && WINDOWS_MATERIALS.includes(material)) {
      window.setBackgroundMaterial(
        material as Parameters<BrowserWindow['setBackgroundMaterial']>[0],
      );
    } else {
      window.setBackgroundMaterial('none');
    }
  } else if (is.macOS()) {
    if (!opaque && MACOS_MATERIALS.includes(material)) {
      window.setVibrancy(
        material as Parameters<BrowserWindow['setVibrancy']>[0],
      );
    } else {
      window.setVibrancy(null);
    }
  }

  // Keep the native surface clear (#00000000) while transparent so CSS controls
  // the exact tint alpha without double-blending or flickering during slider drags.
  window.setBackgroundColor(opaque ? '#000000' : '#00000000');
};

export const backend = createBackend<
  {
    window: BrowserWindow | null;
    currentConfig: TransparentPlayerConfig | null;
    isWindowFullscreen: boolean;
    onEnterFullScreen: (() => void) | null;
    onLeaveFullScreen: (() => void) | null;
    syncWindowSurface: () => void;
  },
  TransparentPlayerConfig
>({
  window: null,
  currentConfig: null,
  isWindowFullscreen: false,
  onEnterFullScreen: null,
  onLeaveFullScreen: null,

  syncWindowSurface() {
    if (!this.window || this.window.isDestroyed() || !this.currentConfig) {
      return;
    }
    const opaque =
      this.isWindowFullscreen && !this.currentConfig.transparentFullscreen;
    applyWindowSurface(this.window, this.currentConfig.type, opaque);
  },

  async start({ window, getConfig }: BackendContext<TransparentPlayerConfig>) {
    this.window = window;
    this.currentConfig = resolveTransparentConfig(await getConfig());
    this.isWindowFullscreen = window.isFullScreen();

    this.onEnterFullScreen = () => {
      this.isWindowFullscreen = true;
      this.syncWindowSurface();
      if (this.window && !this.window.isDestroyed()) {
        this.window.webContents.send(IPC_FULLSCREEN_STATE, true);
      }
    };

    this.onLeaveFullScreen = () => {
      this.isWindowFullscreen = false;
      this.syncWindowSurface();
      if (this.window && !this.window.isDestroyed()) {
        this.window.webContents.send(IPC_FULLSCREEN_STATE, false);
      }
    };

    window.on('enter-full-screen', this.onEnterFullScreen);
    window.on('leave-full-screen', this.onLeaveFullScreen);

    this.syncWindowSurface();
    if (!window.isDestroyed()) {
      window.webContents.send(IPC_FULLSCREEN_STATE, this.isWindowFullscreen);
    }
  },

  onConfigChange(newConfig) {
    this.currentConfig = resolveTransparentConfig(newConfig);
    this.syncWindowSurface();
  },

  stop({ window }) {
    if (this.onEnterFullScreen) {
      window.off('enter-full-screen', this.onEnterFullScreen);
      this.onEnterFullScreen = null;
    }
    if (this.onLeaveFullScreen) {
      window.off('leave-full-screen', this.onLeaveFullScreen);
      this.onLeaveFullScreen = null;
    }
    applyWindowSurface(window, MaterialType.NONE, true);
    this.window = null;
    this.currentConfig = null;
    this.isWindowFullscreen = false;
  },
});
