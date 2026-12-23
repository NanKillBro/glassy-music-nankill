import path from 'node:path';

import { app, type BrowserWindow } from 'electron';

import {
  GLASSY_PROTOCOL,
  LEGACY_APP_PROTOCOL,
  SUPPORTED_PROTOCOLS,
} from './external-url';
import { getSongControls } from './song-controls';

export { GLASSY_PROTOCOL, SUPPORTED_PROTOCOLS };
export const APP_PROTOCOL = LEGACY_APP_PROTOCOL;

let protocolHandler: ((cmd: string, ...args: string[]) => void) | undefined;

export function setupProtocolHandler(win: BrowserWindow) {
  for (const scheme of SUPPORTED_PROTOCOLS) {
    if (process.defaultApp && process.argv.length >= 2) {
      app.setAsDefaultProtocolClient(scheme, process.execPath, [
        path.resolve(process.argv[1]),
      ]);
    } else {
      app.setAsDefaultProtocolClient(scheme);
    }
  }

  const songControls = getSongControls(win);

  protocolHandler = ((cmd: keyof typeof songControls, ...args) => {
    if (Object.keys(songControls).includes(cmd)) {
      // @ts-expect-error: cmd is a key of songControls
      songControls[cmd](...args);
    }
  }) as (cmd: string, ...args: string[]) => void;
}

export function handleProtocol(cmd: string, ...args: string[]) {
  protocolHandler?.(cmd, ...args);
}

export function changeProtocolHandler(
  f: (cmd: string, ...args: string[]) => void,
) {
  protocolHandler = f;
}
