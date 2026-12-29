import type { FullscreenLyricsWindowConfig } from '@/fullscreen-lyrics-window/types';

export interface WindowSizeConfig {
  width: number;
  height: number;
}

export interface WindowPositionConfig {
  x: number;
  y: number;
}

export interface FontSettingConfig {
  enabled: boolean;
  useGoogleFont?: boolean;
  family: string;
  size: number;
  sizeUnit: 'px' | 'rem';
  weight: number;
}

export interface CustomFontsConfig {
  youtubeUI: FontSettingConfig;
  lyrics: FontSettingConfig;
}

export interface CustomCssConfig {
  enabled: boolean;
  css: string;
}

export interface LinuxWebgpuConfig {
  enabled: boolean;
  gpuId?: string;
  confirmed?: boolean;
  bootPending?: boolean;
  autoReverted?: 'crash' | 'self-test' | 'unconfirmed' | 'gpu-crashed';
}

export interface DefaultConfig {
  'window-size': WindowSizeConfig;
  'window-maximized': boolean;
  'window-position': WindowPositionConfig;
  'url': string;
  'options': {
    language?: string;
    tray: boolean;
    appVisible: boolean;
    autoUpdates: boolean;
    alwaysOnTop: boolean;
    hideMenu: boolean;
    hideMenuWarned: boolean;
    startAtLogin: boolean;
    disableHardwareAcceleration: boolean;
    removeUpgradeButton: boolean;
    hideCommentsButton?: boolean;
    restartOnConfigChanges: boolean;
    trayClickPlayPause: boolean;
    autoResetAppCache: boolean;
    resumeOnStart: boolean;
    artworkResolution?: 'low' | 'medium' | 'high';
    likeButtons: string;
    swapLikeButtonsOrder: boolean;
    proxy: string;
    startingPage: string;
    overrideUserAgent: boolean;
    usePodcastParticipantAsArtist: boolean;
    themes: string[];
    customCss?: CustomCssConfig;
    customWindowTitle?: string;
    customFonts: CustomFontsConfig;
    disableMinSize?: boolean;
    disableSplash?: boolean;
    backgroundThrottling?: boolean;
    disableWebAnimationsPolyfill?: boolean;
    handleExternalLinks?: boolean;
    linuxWebgpu?: LinuxWebgpuConfig;
    fullscreenWindow?: FullscreenLyricsWindowConfig;
  };
  'plugins': Record<string, unknown>;
}

export const defaultConfig: DefaultConfig = {
  'window-size': {
    width: 1100,
    height: 550,
  },
  'window-maximized': false,
  'window-position': {
    x: -1,
    y: -1,
  },
  'url': 'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com',
  'options': {
    tray: false,
    appVisible: true,
    autoUpdates: true,
    alwaysOnTop: false,
    hideMenu: false,
    hideMenuWarned: false,
    startAtLogin: false,
    disableHardwareAcceleration: false,
    removeUpgradeButton: false,
    // Optional, not just defaulted: existing config files read undefined as false.
    hideCommentsButton: false,
    restartOnConfigChanges: false,
    trayClickPlayPause: false,
    autoResetAppCache: false,
    resumeOnStart: true,
    // Optional, not just defaulted: get() never falls back to defaults for
    // existing config files (see disableSplash note), so read sites must
    // treat undefined as 'medium'.
    artworkResolution: 'medium',
    likeButtons: '',
    swapLikeButtonsOrder: false,
    proxy: '',
    startingPage: '',
    overrideUserAgent: false,
    usePodcastParticipantAsArtist: false,
    themes: [],
    customCss: {
      enabled: true,
      css: '',
    },
    customFonts: {
      youtubeUI: { enabled: false, useGoogleFont: false, family: 'Inter', size: 14, sizeUnit: 'px', weight: 400 },
      lyrics: { enabled: false, useGoogleFont: false, family: 'Satoshi', size: 3, sizeUnit: 'rem', weight: 700 },
    },
    disableMinSize: false,
    // Negative on purpose. conf merges `defaults` shallowly and get() never
    // falls back to them, so a key added under `options` reads back as
    // undefined for everyone who already has a config file — a `showSplash:
    // true` default would mean "no splash" for every existing install.
    disableSplash: false,
    // Mirrors the webPreferences flag: true = Chromium throttles timers when
    // the window is hidden/occluded. Undefined/false preserves the historical
    // hardcoded `backgroundThrottling: false` (see the disableSplash comment).
    backgroundThrottling: false,
    // On by default: GlassyFlow Super relies on native WAAPI, and YouTube's
    // polyfill replaces document.timeline with a synthetic clock that breaks
    // Super's startTime handling. Existing profiles already read undefined as
    // true (see the read-site fallbacks).
    disableWebAnimationsPolyfill: true,
    // On by default: existing profiles read undefined as true at read sites.
    handleExternalLinks: true,
    fullscreenWindow: {
      alwaysOnTop: false,
      rememberBounds: true,
      windowWidth: 1600,
      windowHeight: 900,
      windowMaximized: false,
      showTimeline: false,
      showDuplicateLyricsNotice: true,
    },
  },
  'plugins': {},
};
