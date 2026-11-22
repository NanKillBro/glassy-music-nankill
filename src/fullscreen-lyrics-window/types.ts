export type FullscreenMode = 'music' | 'lyrics' | 'window';

export type FullscreenLyricsWindowConfig = {
  openOnStart: boolean;
  alwaysOnTop: boolean;
  rememberBounds: boolean;
  windowX?: number;
  windowY?: number;
  windowWidth: number;
  windowHeight: number;
  windowMaximized: boolean;
};
