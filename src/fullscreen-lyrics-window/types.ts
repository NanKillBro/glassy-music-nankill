export type FullscreenMode = 'music' | 'lyrics' | 'window';

export type FullscreenLyricsWindowConfig = {
  alwaysOnTop: boolean;
  rememberBounds: boolean;
  windowX?: number;
  windowY?: number;
  windowWidth: number;
  windowHeight: number;
  windowMaximized: boolean;
  showTimeline: boolean;
  showDuplicateLyricsNotice: boolean;
};

export type FullscreenNoticeState = {
  open: boolean;
  enabled: boolean;
};
