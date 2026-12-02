import { type BrowserWindow } from 'electron';

import { native } from '@/native';
import {
  registerCallback,
  type SongInfo,
  SongInfoEvent,
} from '@/providers/song-info';
import { createBackend } from '@/utils';

import { LastFmScrobbler } from './services/lastfm';
import { ListenbrainzScrobbler } from './services/listenbrainz';

import type { ScrobblerPluginConfig } from './index';
import type { ScrobblerBase } from './services/base';

export type SetConfType = (
  conf: Partial<Omit<ScrobblerPluginConfig, 'enabled'>>,
) => void | Promise<void>;

export const backend = createBackend<
  {
    config?: ScrobblerPluginConfig;
    window?: BrowserWindow;
    enabledScrobblers: Map<string, ScrobblerBase>;
    toggleScrobblers(
      config: ScrobblerPluginConfig,
      window: BrowserWindow,
    ): void;
    createSessions(
      config: ScrobblerPluginConfig,
      setConfig: SetConfType,
    ): Promise<void>;
    setConfig?: SetConfType;
  },
  ScrobblerPluginConfig
>({
  enabledScrobblers: new Map(),

  toggleScrobblers(config: ScrobblerPluginConfig, window: BrowserWindow) {
    if (config.scrobblers.lastfm && config.scrobblers.lastfm.enabled) {
      this.enabledScrobblers.set('lastfm', new LastFmScrobbler(window));
    } else {
      this.enabledScrobblers.delete('lastfm');
    }

    if (
      config.scrobblers.listenbrainz &&
      config.scrobblers.listenbrainz.enabled
    ) {
      this.enabledScrobblers.set('listenbrainz', new ListenbrainzScrobbler());
    } else {
      this.enabledScrobblers.delete('listenbrainz');
    }
  },

  async createSessions(config: ScrobblerPluginConfig, setConfig: SetConfType) {
    for (const [, scrobbler] of this.enabledScrobblers) {
      if (!scrobbler.isSessionCreated(config)) {
        await scrobbler.createSession(config, setConfig);
      }
    }
  },

  async start({ getConfig, setConfig, window }) {
    const config = (this.config = await getConfig());
    // This will store the timeout that will trigger addScrobble
    let scrobbleTimer: NodeJS.Timeout | undefined;

    this.window = window;
    this.toggleScrobblers(config, window);
    await this.createSessions(config, setConfig);
    this.setConfig = setConfig;

    registerCallback((songInfo: SongInfo, event) => {
      const config = this.config!;
      const plan = native.scrobblePlan({
        isTimeChanged: event === SongInfoEvent.TimeChanged,
        isPaused: Boolean(songInfo.isPaused),
        scrobbleOtherMedia: Boolean(config.scrobbleOtherMedia),
        mediaType: songInfo.mediaType,
        duration: songInfo.songDuration,
        elapsedSeconds: songInfo.elapsedSeconds ?? 0,
      });
      if (plan.clearTimer) clearTimeout(scrobbleTimer);
      if (!plan.nowPlaying) return;

      if (plan.delayMs != null) {
        scrobbleTimer = setTimeout(
          (info, scheduledConfig) => {
            this.enabledScrobblers.forEach((scrobbler) =>
              scrobbler.addScrobble(info, scheduledConfig, setConfig),
            );
          },
          plan.delayMs,
          songInfo,
          config,
        );
      }

      this.enabledScrobblers.forEach((scrobbler) =>
        scrobbler.setNowPlaying(songInfo, config, setConfig),
      );
    });
  },

  async onConfigChange(newConfig: ScrobblerPluginConfig) {
    this.enabledScrobblers.clear();

    this.toggleScrobblers(newConfig, this.window!);
    for (const [scrobblerName, scrobblerConfig] of Object.entries(
      newConfig.scrobblers,
    )) {
      if (scrobblerConfig.enabled) {
        const scrobbler = this.enabledScrobblers.get(scrobblerName);
        if (
          this.config?.scrobblers?.[
            scrobblerName as keyof typeof newConfig.scrobblers
          ]?.enabled !== scrobblerConfig.enabled &&
          scrobbler &&
          !scrobbler.isSessionCreated(newConfig) &&
          this.setConfig
        ) {
          await scrobbler.createSession(newConfig, this.setConfig);
        }
      }
    }

    this.config = newConfig;
  },
});
