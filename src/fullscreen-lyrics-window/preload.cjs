'use strict';

// oxlint-disable-next-line typescript/no-require-imports
const { ipcRenderer } = require('electron');

// Must stay self-contained (only require('electron')) for sandbox: true.
// Channel names match ./channels.ts.
const FULLSCREEN_VIDEO_PORT = 'blfw:video-port';
const FULLSCREEN_WINDOW_VISIBILITY = 'blfw:window-visibility';
const FULLSCREEN_WINDOW_VISIBILITY_MESSAGE = 'blfw-window-visibility';

const targetOrigin = () =>
  window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : '*';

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
