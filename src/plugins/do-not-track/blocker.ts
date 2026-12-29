import fs, { promises } from 'node:fs';
import path from 'node:path';

import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { app, net } from 'electron';
import * as z from 'zod';

let blocker: ElectronBlocker | undefined;

const TbSourcesSchema = z.object({
  tb: z.array(z.string()),
});

export const loadTrackerBlockerEngine = async (
  session?: Electron.Session,
  cache: boolean = true,
  additionalBlockLists: string[] = [],
  disableDefaultLists: boolean | unknown[] = false,
) => {
  // Only use cache if no additional blocklists are passed
  const cacheDirectory = path.join(app.getPath('userData'), 'tb_cache');
  if (!fs.existsSync(cacheDirectory)) {
    fs.mkdirSync(cacheDirectory);
  }
  const cachingOptions =
    cache && additionalBlockLists.length === 0
      ? {
          path: path.join(cacheDirectory, 'tb-engine.bin'),
          read: promises.readFile,
          write: promises.writeFile,
        }
      : undefined;
  try {
    let defaultLists: string[] = [];
    if (
      !(
        (disableDefaultLists && !Array.isArray(disableDefaultLists)) ||
        (Array.isArray(disableDefaultLists) && disableDefaultLists.length > 0)
      )
    ) {
      try {
        const tbSources = TbSourcesSchema.safeParse(
          await (
            await net.fetch(
              'https://raw.githubusercontent.com/organization/tb-list/refs/heads/main/tb.json',
            )
          ).json(),
        );
        if (tbSources.success) {
          defaultLists = tbSources.data.tb;
        }
      } catch (error) {
        if (cachingOptions && fs.existsSync(cachingOptions.path)) {
          blocker = ElectronBlocker.deserialize(
            await promises.readFile(cachingOptions.path),
          );
          if (session) {
            blocker.enableBlockingInSession(session);
          }
          return;
        }
        throw error;
      }
    }

    const lists = [...defaultLists, ...additionalBlockLists];

    blocker = await ElectronBlocker.fromLists(
      (url: string) => net.fetch(url),
      lists,
      {
        enableCompression: true,
        // When generating the engine for caching, do not load network filters
        // So that enhancing the session works as expected
        // Allowing to define multiple webRequest listeners
        loadNetworkFilters: session !== undefined,
      },
      cachingOptions,
    );
    if (session) {
      blocker.enableBlockingInSession(session);
    }
  } catch (error) {
    console.error('Error loading blocker engine', error);
  }
};

export const unloadTrackerBlockerEngine = (session: Electron.Session) => {
  if (blocker) {
    blocker.disableBlockingInSession(session);
  }
};

export const isBlockerEnabled = (session: Electron.Session) =>
  blocker !== undefined && blocker.isBlockingEnabled(session);
