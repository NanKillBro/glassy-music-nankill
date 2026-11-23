'use strict';

// oxlint-disable-next-line typescript/no-require-imports
const { contextBridge, ipcRenderer } = require('electron');

// Must stay self-contained (only require('electron')) for sandbox: true.
// Channel names match ./channels.ts.
const FULLSCREEN_VIDEO_PORT = 'blfw:video-port';
const FULLSCREEN_WINDOW_VISIBILITY = 'blfw:window-visibility';
const FULLSCREEN_WINDOW_VISIBILITY_MESSAGE = 'blfw-window-visibility';
const FULLSCREEN_WINDOW_FULLSCREEN_TOGGLE = 'blfw:window-fullscreen-toggle';
const FULLSCREEN_WINDOW_FULLSCREEN_STATE = 'blfw:window-fullscreen-state';
const FULLSCREEN_WINDOW_FULLSCREEN_STATE_MESSAGE =
  'blfw-window-fullscreen-state';
const FULLSCREEN_WINDOW_SET_ZOOM = 'blfw:window-set-zoom';
const FULLSCREEN_WINDOW_OPTIONS = 'blfw:window-options';
const FULLSCREEN_WINDOW_OPTIONS_MESSAGE = 'blfw-window-options';

const targetOrigin = () =>
  window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*';

contextBridge.exposeInMainWorld('blfwHost', {
  toggleFullscreen: () => {
    ipcRenderer.send(FULLSCREEN_WINDOW_FULLSCREEN_TOGGLE);
  },
  setZoom: (factor) => {
    if (typeof factor === 'number' && Number.isFinite(factor)) {
      ipcRenderer.send(FULLSCREEN_WINDOW_SET_ZOOM, factor);
    }
  },
});

ipcRenderer.on(FULLSCREEN_VIDEO_PORT, (event) => {
  window.postMessage({ type: 'blfw-video-port' }, targetOrigin(), event.ports);
});

ipcRenderer.on(FULLSCREEN_WINDOW_VISIBILITY, (_event, visible) => {
  window.postMessage(
    {
      type: FULLSCREEN_WINDOW_VISIBILITY_MESSAGE,
      visible: visible === true,
    },
    targetOrigin(),
  );
});

ipcRenderer.on(FULLSCREEN_WINDOW_FULLSCREEN_STATE, (_event, fullscreen) => {
  window.postMessage(
    {
      type: FULLSCREEN_WINDOW_FULLSCREEN_STATE_MESSAGE,
      fullscreen: fullscreen === true,
    },
    targetOrigin(),
  );
});

ipcRenderer.on(FULLSCREEN_WINDOW_OPTIONS, (_event, showTimeline) => {
  window.postMessage(
    {
      type: FULLSCREEN_WINDOW_OPTIONS_MESSAGE,
      showTimeline: showTimeline === true,
    },
    targetOrigin(),
  );
});
