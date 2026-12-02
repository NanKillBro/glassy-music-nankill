import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

import { native, readOriginal } from './helpers.mjs';

function loadModule(path, exported, globals, original) {
  const source = original
    ? readOriginal(path)
    : readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const body = source
    .replace(/^import [\s\S]*?;\r?\n/gm, '')
    .replace(/^export /gm, '');
  return new Function(
    ...Object.keys(globals),
    `${stripTypeScriptTypes(body)}\nreturn { ${exported.join(', ')} };`,
  )(...Object.values(globals));
}

const MediaType = {
  Audio: 'AUDIO',
  OriginalMusicVideo: 'ORIGINAL_MUSIC_VIDEO',
  UserGeneratedContent: 'USER_GENERATED_CONTENT',
  PodcastEpisode: 'PODCAST_EPISODE',
};
const SongInfoEvent = {
  VideoSrcChanged: 'peard:video-src-changed',
  PlayOrPaused: 'peard:play-or-paused',
  TimeChanged: 'peard:time-changed',
};
const song = {
  title: '가',
  artist: 'Artist',
  album: 'A',
  url: 'https://music.youtube.com/watch?v=track',
  artistUrl: 'https://music.youtube.com/channel/artist',
  imageSrc: 'https://example.com/cover.jpg',
  videoId: 'track',
  mediaType: MediaType.Audio,
  songDuration: 319,
  isPaused: false,
  elapsedSeconds: 7,
};

function replayDiscord(original) {
  const events = [];
  let now = 50_500;
  const TimerKey = { ClearActivity: 'clear', UpdateTimeout: 'update' };
  class TimerManager {
    timers = new Map();
    set(key, callback, delay) {
      this.clear(key);
      events.push(['set timer', key, delay]);
      this.timers.set(key, callback);
    }
    clear(key) {
      if (this.timers.delete(key)) events.push(['clear timer', key]);
    }
    fire(key) {
      this.timers.get(key)?.();
    }
  }
  class DiscordClient {
    isConnected = true;
    user = {
      async setActivity(activity) {
        events.push(['activity', activity]);
      },
      clearActivity() {
        events.push(['clear activity']);
      },
    };
    on() {}
  }

  const globals = {
    native,
    ActivityType: { Listening: 2 },
    Date: { now: () => now },
  };
  const utilities = loadModule(
    'src/plugins/discord/utils.ts',
    original
      ? [
          'buildDiscordButtons',
          'padHangulFields',
          'sanitizeActivityText',
          'isSeek',
        ]
      : ['buildDiscordActivity'],
    { ...globals, HANGUL_FILLER: '\u3164' },
    original,
  );
  const { DiscordService } = loadModule(
    'src/plugins/discord/discord-service.ts',
    ['DiscordService'],
    {
      ...globals,
      ...utilities,
      clientId: 'test-client',
      DiscordClient,
      TimerManager,
      TimerKey,
      PROGRESS_THROTTLE_MS: 15_000,
      is: { dev: () => false },
    },
    original,
  );

  const config = {
    playOnYouTubeMusic: true,
    hideGitHubButton: false,
    hideDurationLeft: false,
    statusDisplayType: 1,
    activityTimeoutEnabled: true,
    activityTimeoutTime: 8_000,
  };
  const service = new DiscordService({}, config);
  service.ready = true;

  for (const [offset, update, changedConfig] of [
    [0, {}, {}],
    [1_000, { elapsedSeconds: 8 }, {}],
    [15_000, { elapsedSeconds: 10 }, {}],
    [
      15_200,
      {
        elapsedSeconds: 12.25,
        alternativeTitle: `\uFEFF${'a'.repeat(124)}💿tail`,
      },
      {},
    ],
    [15_300, { isPaused: true, album: null, tags: [null] }, {}],
    [15_400, { isPaused: true, tags: ['\u0085'], alternativeTitle: 'Z' }, {}],
    [15_500, { title: '', artist: '', videoId: '' }, {}],
    [
      32_000,
      { title: '', artist: '\u2028', tags: [''], url: undefined },
      { hideGitHubButton: true },
    ],
    [32_100, { videoId: 'new', album: '  ', elapsedSeconds: Number.NaN }, {}],
    [
      32_200,
      { videoId: 'third', alternativeTitle: undefined, artist: 'ɐ' },
      { hideDurationLeft: true },
    ],
  ]) {
    now = 50_500 + offset;
    const info = { ...song, ...update };
    Object.assign(config, changedConfig);
    service.updateActivity(info);
    events.push(['song after listeners', info]);

    if (offset === 15_000) service.timerManager.fire(TimerKey.UpdateTimeout);
    if (offset === 15_400) service.timerManager.fire(TimerKey.ClearActivity);
  }
  return events;
}

async function replayScrobbling(original) {
  const events = [];
  let callback;
  let timer;
  const service = (name) =>
    class {
      isSessionCreated() {
        return true;
      }
      setNowPlaying(info) {
        events.push([name, 'now playing', info.videoId]);
      }
      addScrobble(info) {
        events.push([name, 'scrobble', info.videoId]);
      }
    };
  const { backend } = loadModule(
    'src/plugins/scrobbler/main.ts',
    ['backend'],
    {
      native,
      MediaType,
      SongInfoEvent,
      LastFmScrobbler: service('Last.fm'),
      ListenbrainzScrobbler: service('ListenBrainz'),
      createBackend: (value) => value,
      registerCallback: (value) => {
        callback = value;
      },
      clearTimeout: (value) => {
        if (value && value === timer) timer = undefined;
        events.push(['clear timer']);
      },
      setTimeout: (fn, delay, ...args) => {
        events.push(['set timer', delay]);
        timer = () => fn(...args);
        return timer;
      },
    },
    original,
  );
  const config = {
    scrobbleOtherMedia: false,
    scrobblers: { lastfm: { enabled: true }, listenbrainz: { enabled: true } },
  };
  await backend.start({
    getConfig: async () => config,
    setConfig() {},
    window: {},
  });

  for (const [event, update, scrobbleOtherMedia, fire] of [
    [SongInfoEvent.VideoSrcChanged, {}, false, false],
    [SongInfoEvent.TimeChanged, { elapsedSeconds: 51 }, false, true],
    [SongInfoEvent.PlayOrPaused, { isPaused: true }, false, false],
    [SongInfoEvent.PlayOrPaused, { elapsedSeconds: 160 }, false, false],
    [
      SongInfoEvent.VideoSrcChanged,
      { songDuration: 601, elapsedSeconds: 238.5 },
      false,
      true,
    ],
    [
      SongInfoEvent.VideoSrcChanged,
      { mediaType: MediaType.OriginalMusicVideo },
      false,
      false,
    ],
    [
      SongInfoEvent.VideoSrcChanged,
      { mediaType: MediaType.UserGeneratedContent },
      false,
      false,
    ],
    [
      SongInfoEvent.VideoSrcChanged,
      { mediaType: MediaType.PodcastEpisode },
      true,
      true,
    ],
    [SongInfoEvent.VideoSrcChanged, { songDuration: Number.NaN }, false, false],
    [
      SongInfoEvent.VideoSrcChanged,
      { songDuration: 1, elapsedSeconds: undefined },
      false,
      true,
    ],
  ]) {
    config.scrobbleOtherMedia = scrobbleOtherMedia;
    callback({ ...song, ...update }, event);
    if (fire) timer?.();
  }
  return events;
}

test('Discord payloads, metadata mutations, and timer decisions match upstream', () => {
  assert.deepEqual(replayDiscord(false), replayDiscord(true));
});

test('Last.fm and ListenBrainz policy effects match upstream', async () => {
  assert.deepEqual(await replayScrobbling(false), await replayScrobbling(true));
});
