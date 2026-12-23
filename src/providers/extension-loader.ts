import path from 'node:path';

import { app, session } from 'electron';

const inFlightLoads = new Map<string, Promise<Electron.Extension | null>>();

export function resolveBundledExtensionDir(folder: string): string {
  const basePath = app.isPackaged
    ? process.resourcesPath
    : path.join(__dirname, '../../');
  return path.join(basePath, 'extensions', folder);
}

/**
 * Deduplicates session.loadExtension() calls by resolved path so early
 * app.whenReady() preloading and plugin backend.start() share one promise
 * and never race win.webContents.loadURL().
 */
export function loadExtensionOnce(
  extensionPath: string,
  label: string,
): Promise<Electron.Extension | null> {
  const resolved = path.resolve(extensionPath);

  const existing = session.defaultSession
    .getAllExtensions()
    .find((ext) => path.resolve(ext.path) === resolved);
  if (existing) {
    return Promise.resolve(existing);
  }

  const pending = inFlightLoads.get(resolved);
  if (pending) return pending;

  console.log(`Loading ${label} from:`, extensionPath);
  const promise = session.defaultSession
    .loadExtension(extensionPath)
    .then((ext) => {
      console.log(`${label} loaded! ID:`, ext.id);
      return ext;
    })
    .catch((err) => {
      console.error(`Failed to load ${label}:`, err);
      inFlightLoads.delete(resolved);
      return null;
    });

  inFlightLoads.set(resolved, promise);
  return promise;
}
