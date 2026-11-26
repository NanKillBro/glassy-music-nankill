import Store from 'electron-store';

import { blockers } from '@/plugins/do-not-track/types';
import { DefaultPresetList, type Preset } from '@/plugins/downloader/types';

import { defaultConfig as defaults } from './defaults';

import type { TrackerBlockerConfig } from '@/plugins/do-not-track';

export type IStore = InstanceType<
  typeof import('conf').default<Record<string, unknown>>
>;

const migrations = {
  '>=4.3.0'(store: IStore) {
    // The plugin is gone; a saved key would otherwise make
    // config.plugins.isEnabled('tacet') report true for a missing plugin.
    store.delete('plugins.tacet');
    // Old engine and GlassyFlow Turbo were removed; drop the obsolete engine key
    // and normalize legacy scroll modes to Super.
    store.delete('plugins.better-lyrics.engine');
    const scrollingMode = store.get('plugins.better-lyrics.scrollingMode');
    if (
      scrollingMode === 'glassyflow-turbo' ||
      scrollingMode === 'glassyflow'
    ) {
      store.set('plugins.better-lyrics.scrollingMode', 'glassyflow-super');
    }
  },
  '>=4.2.0'(store: IStore) {
    // Plugin defaults only reach profiles that never persisted them. Locked
    // plugins are force-enabled through setPartial(), which writes the full
    // default object, so nearly every pre-4.2.0 profile has engine 'old' and
    // scrollingMode 'glassyflow-turbo'.
    const betterLyricsConfig = store.get('plugins.better-lyrics') as
      | { engine?: 'old' | 'new'; scrollingMode?: string }
      | undefined;
    if (betterLyricsConfig?.engine === 'old') {
      store.set('plugins.better-lyrics.engine', 'new');
    }
    if (betterLyricsConfig?.scrollingMode === 'glassyflow-turbo') {
      store.set('plugins.better-lyrics.scrollingMode', 'glassyflow-super');
    }
    if (betterLyricsConfig?.scrollingMode === 'glassyflow') {
      store.set('plugins.better-lyrics.scrollingMode', 'glassyflow-super');
    }

    const smoothTransitionsConfig = store.get('plugins.smooth-transitions') as
      | { enabled?: boolean }
      | undefined;
    if (smoothTransitionsConfig?.enabled === false) {
      store.set('plugins.smooth-transitions.enabled', true);
    }

    const shortcutsConfig = store.get('plugins.shortcuts') as
      | { enabled?: boolean }
      | undefined;
    if (shortcutsConfig?.enabled === false) {
      store.set('plugins.shortcuts.enabled', true);
    }
  },
  '>=3.12.1'(store: IStore) {
    // A removed lyrics provider can no longer be the preferred one.
    const key = 'plugins.synced-lyrics.preferredProvider';
    const preferred = store.get(key) as string | undefined;
    const removedProviders = ['MusixMatch'];
    if (preferred && removedProviders.includes(preferred)) {
      store.delete(key);
    }
  },
  '>=3.12.0'(store: IStore) {
    const blockerConfig = store.get('plugins.adblocker') as TrackerBlockerConfig;
    if (blockerConfig) {
      if (!Object.values(blockers).includes(blockerConfig.blocker)) {
        blockerConfig.blocker = blockers.InPlayer;
      }
      store.set('plugins.do-not-track', blockerConfig);
      store.delete('plugins.adblocker');
    }
  },
  '>=3.10.0'(store: IStore) {
    const lyricGeniusConfig = store.get('plugins.lyrics-genius') as
      | {
        enabled?: boolean;
        romanizedLyrics?: boolean;
      }
      | undefined;

    if (lyricGeniusConfig) {
      const syncedLyricsConfig = store.get('plugins.synced-lyrics') as
        | { enabled: boolean; [key: string]: unknown }
        | undefined;

      if (
        !syncedLyricsConfig ||
        syncedLyricsConfig?.enabled !== lyricGeniusConfig?.enabled
      ) {
        store.set('plugins.synced-lyrics', {
          ...syncedLyricsConfig,
          enabled: lyricGeniusConfig.enabled,
        });
      }

      store.delete('plugins.lyrics-genius');
    }
  },
  '>=3.3.0'(store: IStore) {
    const lastfmConfig = store.get('plugins.lastfm') as {
      enabled?: boolean;
      token?: string;
      session_key?: string;
      api_root?: string;
      api_key?: string;
      secret?: string;
    };
    if (lastfmConfig) {
      let scrobblerConfig = store.get('plugins.scrobbler') as
        | {
          enabled?: boolean;
          scrobblers?: {
            lastfm?: {
              enabled?: boolean;
              token?: string;
              sessionKey?: string;
              apiRoot?: string;
              apiKey?: string;
              secret?: string;
            };
          };
        }
        | undefined;

      if (!scrobblerConfig) {
        scrobblerConfig = {
          enabled: lastfmConfig.enabled,
        };
      }

      if (!scrobblerConfig.scrobblers) {
        scrobblerConfig.scrobblers = {
          lastfm: {},
        };
      }

      scrobblerConfig.scrobblers.lastfm = {
        enabled: lastfmConfig.enabled,
        token: lastfmConfig.token,
        sessionKey: lastfmConfig.session_key,
        apiRoot: lastfmConfig.api_root,
        apiKey: lastfmConfig.api_key,
        secret: lastfmConfig.secret,
      };
      store.set('plugins.scrobbler', scrobblerConfig);
      store.delete('plugins.lastfm');
    }
  },
  '>=3.0.0'(store: IStore) {
    const discordConfig = store.get('plugins.discord') as Record<
      string,
      unknown
    >;
    if (discordConfig) {
      const oldActivityTimoutEnabled = store.get(
        'plugins.discord.activityTimoutEnabled',
      ) as boolean | undefined;
      const oldActivityTimoutTime = store.get(
        'plugins.discord.activityTimoutTime',
      ) as number | undefined;
      if (oldActivityTimoutEnabled !== undefined) {
        discordConfig.activityTimeoutEnabled = oldActivityTimoutEnabled;
        store.set('plugins.discord', discordConfig);
      }
      if (oldActivityTimoutTime !== undefined) {
        discordConfig.activityTimeoutTime = oldActivityTimoutTime;
        store.set('plugins.discord', discordConfig);
      }
    }
  },
  '>=2.1.3'(store: IStore) {
    const listenAlong = store.get('plugins.discord.listenAlong');
    if (listenAlong !== undefined) {
      store.set(
        'plugins.discord.playOn\u0059\u006f\u0075\u0054\u0075\u0062\u0065\u004d\u0075\u0073\u0069\u0063',
        listenAlong,
      );
      store.delete('plugins.discord.listenAlong');
    }
  },
  '>=2.1.0'(store: IStore) {
    const originalPreset = store.get('plugins.downloader.preset') as
      | string
      | undefined;
    if (originalPreset) {
      if (originalPreset !== 'opus') {
        store.set('plugins.downloader.selectedPreset', 'Custom');
        store.set('plugins.downloader.customPresetSetting', {
          extension: 'mp3',
          ffmpegArgs:
            (store.get('plugins.downloader.ffmpegArgs') as string[]) ??
            DefaultPresetList['mp3 (256kbps)'].ffmpegArgs,
        } satisfies Preset);
      } else {
        store.set('plugins.downloader.selectedPreset', 'Source');
        store.set('plugins.downloader.customPresetSetting', {
          extension: null,
          ffmpegArgs:
            (store.get('plugins.downloader.ffmpegArgs') as string[]) ?? [],
        } satisfies Preset);
      }
      store.delete('plugins.downloader.preset');
      store.delete('plugins.downloader.ffmpegArgs');
    }
  },
  '>=1.20.0'(store: IStore) {
    store.delete('plugins.visualizer'); // default value is now in the plugin

    if (store.get('plugins.notifications.toastStyle') === undefined) {
      const pluginOptions = store.get('plugins.notifications') || {};
      store.set('plugins.notifications', {
        ...pluginOptions,
      });
    }

    if (store.get('options.ForceShowLikeButtons')) {
      store.delete('options.ForceShowLikeButtons');
      store.set('options.likeButtons', 'force');
    }
  },
  '>=1.17.0'(store: IStore) {
    store.delete('plugins.picture-in-picture'); // default value is now in the plugin

    if (store.get('plugins.video-toggle.mode') === undefined) {
      store.set('plugins.video-toggle.mode', 'custom');
    }
  },
  '>=1.14.0'(store: IStore) {
    if (
      typeof store.get('plugins.precise-volume.globalShortcuts') !== 'object'
    ) {
      store.set('plugins.precise-volume.globalShortcuts', {});
    }

    if (store.get('plugins.hide-video-player.enabled')) {
      store.delete('plugins.hide-video-player');
      store.set('plugins.video-toggle.enabled', true);
    }
  },
  '>=1.13.0'(store: IStore) {
    if (store.get('plugins.discord.listenAlong') === undefined) {
      store.set('plugins.discord.listenAlong', true);
    }
  },
  '>=1.12.0'(store: IStore) {
    const options = store.get('plugins.shortcuts') as
      | Record<
        string,
        | {
          action: string;
          shortcut: unknown;
        }[]
        | Record<string, unknown>
      >
      | undefined;
    if (options) {
      let updated = false;
      for (const optionType of ['global', 'local']) {
        if (
          Object.hasOwn(options, optionType) &&
          Array.isArray(options[optionType])
        ) {
          const optionsArray = options[optionType] as {
            action: string;
            shortcut: unknown;
          }[];
          const updatedOptions: Record<string, unknown> = {};
          for (const optionObject of optionsArray) {
            if (optionObject.action && optionObject.shortcut) {
              updatedOptions[optionObject.action] = optionObject.shortcut;
            }
          }

          options[optionType] = updatedOptions;
          updated = true;
        }
      }
      if (updated) {
        store.set('plugins.shortcuts', options);
      }
    }
  },
  '>=1.11.0'(store: IStore) {
    if (store.get('options.resumeOnStart') === undefined) {
      store.set('options.resumeOnStart', true);
    }
  },
  '>=1.7.0'(store: IStore) {
    const enabledPlugins = store.get('plugins') as string[];
    if (!Array.isArray(enabledPlugins)) {
      console.warn('Plugins are not in array format, cannot migrate');
      return;
    }

    // Include custom options
    // oxlint-disable-next-line typescript/no-explicit-any
    const plugins: Record<string, any> = {
      adblocker: {
        enabled: true,
        cache: true,
        additionalBlockLists: [],
      },
      downloader: {
        enabled: false,
        ffmpegArgs: [], // E.g. ["-b:a", "192k"] for an audio bitrate of 192kb/s
        downloadFolder: undefined, // Custom download folder (absolute path)
      },
    };

    for (const enabledPlugin of enabledPlugins) {
      // oxlint-disable-next-line typescript/no-unsafe-assignment
      plugins[enabledPlugin] = {
        ...plugins[enabledPlugin],
        enabled: true,
      };
    }

    store.set('plugins', plugins);
  },
};

export const store = new Store({
  defaults: {
    ...defaults,
    // README: 'plugin' uses deepmerge to populate the default values, so it is not necessary to include it here
  },
  clearInvalidConfig: false,
  migrations,
});
