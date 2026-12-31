import prompt from 'custom-electron-prompt';
import { type BrowserWindow } from 'electron';
import {
  Innertube,
  Platform,
  UniversalCache,
  type Types,
  type YT,
  type YTMusic,
} from '\u0079\u006f\u0075\u0074\u0075\u0062\u0065i.js';

import { t } from '@/i18n';
import { computeEffectiveBounds } from '@/plugins/sponsorblock/segments';
import { getNetFetchAsFetch } from '@/plugins/utils/main';
import promptOptions from '@/providers/prompt-options';
import { createPlugin } from '@/utils';

import { CrossfadeAudioGraph } from './audio-graph';
import { VolumeFader } from './fader';
import { Type2Engine, isQueueReadable, readNextTrack } from './handoff';

import type { PoTokenMinter } from './po-token';
import type { Segment } from '@/plugins/sponsorblock/types';
import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

export type CrossfadePluginConfig = {
  enabled: boolean;
  fadeInDuration: number;
  fadeOutDuration: number;
  secondsBeforeEnd: number;
  fadeScaling: 'linear' | 'logarithmic' | 'equalPower' | number;
  usePoToken: boolean;
};

// Largest audio stream crossfade will download and decode (livestreams and
// multi-hour mixes/podcasts are skipped rather than held in RAM).
const MAX_AUDIO_BYTES = 40 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

const setupPlatformShimEval = () => {
  // youtubei.js initializes Platform.shim.eval to a throwing stub, so assign unconditionally.
  Platform.shim.eval = (data: Types.BuildScriptResult) => {
    // oxlint-disable-next-line typescript/no-unsafe-return,typescript/no-implied-eval,typescript/no-unsafe-call
    return new Function(data.output)();
  };
};

const getCookieFromWindow = async (win?: BrowserWindow) => {
  if (!win) return undefined;
  try {
    return (
      await win.webContents.session.cookies.get({
        url: 'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com',
      })
    )
      .map((it) => `${it.name}=${it.value}`)
      .join(';');
  } catch {
    return undefined;
  }
};

const AUTH_COOKIE_NAMES = new Set([
  'SID',
  'SAPISID',
  '__Secure-1PSID',
  '__Secure-3PSID',
  'LOGIN_INFO',
]);

const hasAuthCookie = (cookie?: string) =>
  (cookie ?? '').split(';').some((part) => {
    const name = part.split('=')[0]?.trim();
    return name !== undefined && AUTH_COOKIE_NAMES.has(name);
  });

/**
 * Reads a response body up to `maxBytes`, aborting the stream immediately if
 * the header or streamed chunks exceed the cap (guards against chunked
 * livestreams or un-lengthed multi-hour streams).
 */
const readResponseCapped = async (
  response: Response,
  maxBytes: number,
): Promise<Uint8Array | null> => {
  const headerLen = Number(response.headers.get('content-length'));
  if (Number.isFinite(headerLen) && headerLen > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }

  if (!response.body) {
    const buf = new Uint8Array(await response.arrayBuffer());
    return buf.byteLength > maxBytes ? null : buf;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
};

let minterPromise: Promise<PoTokenMinter | null> | null = null;

export default createPlugin<
  unknown,
  unknown,
  {
    config?: CrossfadePluginConfig;
    ipc?: RendererContext<CrossfadePluginConfig>['ipc'];
    cleanup?: () => void;
    /** Guards the async graph init against a stop() landing mid-await. */
    setupGeneration: number;
  },
  CrossfadePluginConfig
>({
  name: () => t('plugins.crossfade.name'),
  description: () => t('plugins.crossfade.description'),
  restartNeeded: true,
  config: {
    enabled: false,
    /**
     * The duration of the fade in in milliseconds.
     *
     * @default 8000ms
     */
    fadeInDuration: 8000,
    /**
     * The duration of the fade out in milliseconds.
     *
     * @default 8000ms
     */
    fadeOutDuration: 8000,
    /**
     * How many seconds before the track end to begin crossfading.
     *
     * @default 8s
     */
    secondsBeforeEnd: 8,
    /**
     * The scaling algorithm to use for the fade (or a positive number in dB).
     *
     * @default 'linear'
     */
    fadeScaling: 'linear',
    /**
     * Opt-in stream path: mint a content-bound BotGuard PoToken for each
     * video and fetch with a bounded range. Needed on profiles that are not
     * signed in to Google; off keeps the original path.
     *
     * @default false
     */
    usePoToken: false,
  },
  async menu({ window, getConfig, refresh, setConfig }) {
    const config = await getConfig();

    const promptCrossfadeValues = async (
      win: BrowserWindow,
      options: CrossfadePluginConfig,
    ): Promise<
      Omit<CrossfadePluginConfig, 'enabled' | 'usePoToken'> | undefined
    > => {
      const res = await prompt(
        {
          title: t('plugins.crossfade.prompt.options'),
          type: 'multiInput',
          multiInputOptions: [
            {
              label: t(
                'plugins.crossfade.prompt.options.multi-input.fade-in-duration',
              ),
              value: options.fadeInDuration,
              inputAttrs: {
                type: 'number',
                required: true,
                min: '0',
                step: '100',
              },
            },
            {
              label: t(
                'plugins.crossfade.prompt.options.multi-input.fade-out-duration',
              ),
              value: options.fadeOutDuration,
              inputAttrs: {
                type: 'number',
                required: true,
                min: '0',
                step: '100',
              },
            },
            {
              label: t(
                'plugins.crossfade.prompt.options.multi-input.seconds-before-end',
              ),
              value: options.secondsBeforeEnd,
              inputAttrs: {
                type: 'number',
                required: true,
                min: '0',
              },
            },
            {
              label: t(
                'plugins.crossfade.prompt.options.multi-input.fade-scaling.label',
              ),
              selectOptions: {
                linear: t(
                  'plugins.crossfade.prompt.options.multi-input.fade-scaling.linear',
                ),
                logarithmic: t(
                  'plugins.crossfade.prompt.options.multi-input.fade-scaling.logarithmic',
                ),
                equalPower: 'Equal Power',
              },
              value: options.fadeScaling,
            },
          ],
          resizable: true,
          height: 360,
          ...promptOptions(),
        },
        win,
      ).catch(console.error);

      if (!res) {
        return undefined;
      }

      let fadeScaling: 'linear' | 'logarithmic' | 'equalPower' | number;
      if (
        res[3] === 'linear' ||
        res[3] === 'logarithmic' ||
        res[3] === 'equalPower'
      ) {
        fadeScaling = res[3];
      } else if (isFinite(Number(res[3]))) {
        fadeScaling = Number(res[3]);
      } else {
        fadeScaling = options.fadeScaling;
      }

      return {
        fadeInDuration: Number(res[0]),
        fadeOutDuration: Number(res[1]),
        secondsBeforeEnd: Number(res[2]),
        fadeScaling,
      };
    };

    return [
      {
        label: t('plugins.crossfade.menu.use-po-token'),
        type: 'checkbox',
        checked: config.usePoToken ?? false,
        async click(item) {
          await setConfig({ usePoToken: item.checked });
          await refresh();
        },
      },
      {
        label: t('plugins.crossfade.menu.advanced'),
        async click() {
          const newOptions = await promptCrossfadeValues(
            window,
            await getConfig(),
          );
          if (newOptions) {
            setConfig(newOptions);
          }
        },
      },
    ];
  },

  backend: {
    start({ getConfig, ipc, window }) {
      setupPlatformShimEval();

      let sessionAuthenticated = false;
      let warnedAboutPoTokenOff = false;
      let ytPromise: Promise<Innertube> | null = null;
      const getYt = async (): Promise<Innertube> => {
        if (!ytPromise) {
          const creation = (async () => {
            const cookie = await getCookieFromWindow(window);
            sessionAuthenticated = hasAuthCookie(cookie);
            const instance = await Innertube.create({
              cache: new UniversalCache(false),
              cookie,
              generate_session_locally: true,
              fetch: getNetFetchAsFetch(),
            });
            console.log(
              `[Crossfade Backend] Innertube ready (auth: ${sessionAuthenticated ? 'yes' : 'no'}, visitorData: ${instance.session.context.client.visitorData ? 'yes' : 'no'}).`,
            );
            return instance;
          })();
          ytPromise = creation;
          creation.catch(() => {
            if (ytPromise === creation) ytPromise = null;
          });
        }
        return ytPromise;
      };

      minterPromise = null;
      const getMinter = (): Promise<PoTokenMinter | null> => {
        if (!minterPromise) {
          minterPromise = import('./po-token')
            .then(({ createPoTokenMinter }) => createPoTokenMinter(window))
            .catch((error) => {
              console.warn(
                '[Crossfade Backend] PoToken minter unavailable:',
                error,
              );
              return null;
            });
        }
        return minterPromise;
      };

      // A content-bound PoToken only authorizes the video it was minted for,
      // so token setup + getInfo + decipher must not interleave between tracks.
      let resolveQueue: Promise<unknown> = Promise.resolve();
      const enqueueResolve = <T>(task: () => Promise<T>): Promise<T> => {
        const run = resolveQueue.then(task, task);
        resolveQueue = run.catch(() => undefined);
        return run;
      };

      const resolveAudio = async (videoID: string) => {
        const ytInstance = await getYt();
        const config = await getConfig();
        const usePoToken = config.usePoToken ?? false;
        const minter = usePoToken ? await getMinter() : null;

        return enqueueResolve(async () => {
          const poToken = usePoToken
            ? ((await minter?.mint(videoID)) ?? null)
            : null;

          if (!usePoToken && !sessionAuthenticated && !warnedAboutPoTokenOff) {
            warnedAboutPoTokenOff = true;
            console.warn(
              '[Crossfade Backend] Logged-out profile: the original stream path can fail with HTTP 403. Enable "Use PoToken" in Crossfade settings to use the new path.',
            );
          }
          if (usePoToken && !poToken && !sessionAuthenticated) {
            console.warn(
              `[Crossfade Backend] No content-bound PoToken for ${videoID} and no Google auth cookie; googlevideo will reject the stream with HTTP 403.`,
            );
          }

          if (ytInstance.session.player) {
            ytInstance.session.player.po_token = poToken ?? undefined;
          }

          let info: YTMusic.TrackInfo | YT.VideoInfo;
          try {
            info = await ytInstance.music.getInfo(
              videoID,
              poToken ? { po_token: poToken } : undefined,
            );
          } catch (error) {
            console.warn(
              `[Crossfade Backend] yt.music.getInfo failed for ${videoID}, falling back to yt.getInfo:`,
              error,
            );
            info = await ytInstance.getInfo(
              videoID,
              poToken ? { po_token: poToken } : undefined,
            );
          }

          if (info.basic_info?.is_live) {
            return {
              format: null,
              url: null,
              poToken,
              usePoToken,
              isLive: true,
            };
          }

          const format = info.chooseFormat({
            type: 'audio',
            quality: 'best',
          });
          if (!format) {
            return {
              format: null,
              url: null,
              poToken,
              usePoToken,
              isLive: false,
            };
          }

          const url = await format.decipher(ytInstance.session.player);
          return { format, url, poToken, usePoToken, isLive: false };
        });
      };

      // Downloads the deciphered audio stream for decodeAudioData (used for
      // both the outgoing tail and the incoming head copies). Serialized so
      // prefetching never starves playback, and strictly capped at MAX_AUDIO_BYTES.
      let downloadQueue: Promise<unknown> = Promise.resolve();
      const downloadAudioData = async (
        videoID: string,
      ): Promise<Uint8Array | null> => {
        try {
          let { format, url, usePoToken, isLive } = await resolveAudio(videoID);
          if (isLive) {
            console.info(
              `[Crossfade Backend] Skipping live stream ${videoID}.`,
            );
            return null;
          }
          if (
            !format ||
            !url ||
            (format.content_length ?? 0) > MAX_AUDIO_BYTES
          ) {
            console.warn(
              `[Crossfade Backend] No usable audio stream for ${videoID} (itag ${format?.itag ?? '?'}, bytes ${format?.content_length ?? '?'}).`,
            );
            return null;
          }

          const fetchStream = async (
            streamUrl: string,
            contentLength: number | undefined,
            ranged: boolean,
          ) =>
            getNetFetchAsFetch()(streamUrl, {
              // With the PoToken path, a plain full GET is throttled
              // (~30-50 KB/s); a bounded range returns the same bytes fast.
              headers:
                ranged && contentLength && contentLength > 0
                  ? { Range: `bytes=0-${contentLength - 1}` }
                  : undefined,
              signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
            });

          let response = await fetchStream(
            url,
            format?.content_length,
            usePoToken,
          );
          if (response.status === 403 && usePoToken) {
            console.warn(
              `[Crossfade Backend] Stream fetch for ${videoID} returned 403; refreshing PoToken and retrying once.`,
            );
            const minter = await getMinter();
            await minter?.reset();
            ({ format, url, usePoToken, isLive } = await resolveAudio(videoID));
            if (
              isLive ||
              !url ||
              (format?.content_length ?? 0) > MAX_AUDIO_BYTES
            ) {
              return null;
            }
            response = await fetchStream(
              url,
              format?.content_length,
              usePoToken,
            );
          }

          if (!response.ok) {
            console.warn(
              `[Crossfade Backend] Stream fetch for ${videoID} failed: HTTP ${response.status}`,
            );
            return null;
          }
          const bytes = await readResponseCapped(response, MAX_AUDIO_BYTES);
          if (!bytes) {
            console.warn(
              `[Crossfade Backend] Stream for ${videoID} exceeded ${MAX_AUDIO_BYTES} byte limit; skipping.`,
            );
            return null;
          }
          console.log(
            `[Crossfade Backend] Downloaded ${videoID}: ${bytes.byteLength} bytes (HTTP ${response.status}).`,
          );
          return bytes;
        } catch (error) {
          console.warn(
            `[Crossfade Backend] audio-data download failed for ${videoID}:`,
            error,
          );
          return null;
        }
      };
      ipc.handle(
        'audio-data',
        (videoID: string): Promise<Uint8Array | null> => {
          const result = downloadQueue.then(() => downloadAudioData(videoID));
          downloadQueue = result.catch(() => null);
          return result;
        },
      );
    },
    async stop({ ipc }) {
      ipc.removeHandler('audio-data');
      const minter = minterPromise ? await minterPromise : null;
      minterPromise = null;
      await minter?.dispose();
    },
    async onConfigChange(newConfig) {
      if (newConfig.usePoToken) return;

      // The setting applies from the next resolve; drop the hidden window
      // right away so disabling the option also frees its renderer process.
      const minter = minterPromise ? await minterPromise : null;
      minterPromise = null;
      await minter?.dispose();
    },
  },

  renderer: {
    setupGeneration: 0,
    async start({ ipc, getConfig }) {
      this.config = await getConfig();
      this.ipc = ipc;
    },
    stop() {
      this.setupGeneration++;
      this.cleanup?.();
      this.cleanup = undefined;
    },
    onConfigChange(newConfig) {
      this.config = newConfig;
    },
    async onPlayerApiReady(playerApi: MusicPlayer) {
      // The graph init awaits (step-aside checks + registry seeding) can
      // resolve after a stop() cleared this.cleanup - it would then wire
      // the graph with nothing left to remove it. The generation counter
      // is bumped by every stop(), so a stale setup disposes its
      // half-built graph and bails instead (same pattern as
      // smooth-transitions).
      const generation = ++this.setupGeneration;
      const graph = new CrossfadeAudioGraph();
      try {
        await graph.init();
      } catch (err) {
        // Without a context the graph can never be claimed, so every
        // transition simply uses element mode.
        console.error(
          '[CrossfadeGraph] init failed; element mode applies',
          err,
        );
      }
      let sponsorBlockEnabled = false;
      try {
        sponsorBlockEnabled =
          (await window.mainConfig?.plugins?.isEnabled?.('sponsorblock')) ??
          false;
      } catch {
        sponsorBlockEnabled = false;
      }
      if (generation !== this.setupGeneration) {
        graph.dispose();
        return;
      }

      type CrossfadeState = 'IDLE' | 'TRANSITIONING' | 'COOLDOWN';

      let state: CrossfadeState = 'IDLE';
      let currentTrackId: string | null = null;
      let currentTrackSegments: Segment[] = [];
      let currentTrackSegmentsId: string | null = null;
      let cooldownTimer: ReturnType<typeof setTimeout> | null = null;
      let fadeInFader: VolumeFader | null = null;
      let fadeInPollTimer: ReturnType<typeof setInterval> | null = null;
      let fadeInTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
      let detachIncomingListeners: (() => void) | null = null;
      let transitionToken = 0;
      // Foreign-write guard (element mode): while a transition is in flight,
      // these hold the volume/mute state crossfade last intended for the
      // player <video>, reverting YouTube's track-load volume re-applies.
      let guardVolume: number | null = null;
      let guardMuted: boolean | null = null;

      type DurationSource = 'type2' | 'playerApi' | 'videoElement' | 'unknown';
      type TriggerEval = {
        at: number;
        trackId: string | null;
        currentTime: number;
        duration: number;
        durationSource: DurationSource;
        videoDuration: number | null;
        playerDuration: number | null;
        threshold: number;
        blockedBy: string | null;
      };
      let lastTriggerEval: TriggerEval | null = null;
      let lastTraceAt = 0;
      // When crossfade fails to load or start for the active track, latch it
      // so the track plays out normally and the error is logged once.
      let crossfadeFailedTrackId: string | null = null;

      const log = {
        info: (msg: string, ...args: unknown[]) => {
          console.info(
            `%c[Crossfade]%c ${msg}`,
            'color: #00bcd4; font-weight: bold;',
            'color: inherit;',
            ...args,
          );
        },
        warn: (msg: string, ...args: unknown[]) => {
          console.warn(
            `%c[Crossfade]%c ${msg}`,
            'color: #ff9800; font-weight: bold;',
            'color: inherit;',
            ...args,
          );
        },
        error: (msg: string, ...args: unknown[]) => {
          console.error(
            `%c[Crossfade]%c ${msg}`,
            'color: #f44336; font-weight: bold;',
            'color: inherit;',
            ...args,
          );
        },
        debug: (msg: string, ...args: unknown[]) => {
          console.debug(
            `%c[Crossfade]%c ${msg}`,
            'color: #9c27b0; font-weight: bold;',
            'color: inherit;',
            ...args,
          );
        },
      };

      const fmtSec = (v: number | null | undefined) =>
        typeof v === 'number' && Number.isFinite(v) ? `${v.toFixed(1)}s` : '?';

      const markCrossfadeFailed = (trackId: string | null, reason: string) => {
        if (!trackId || crossfadeFailedTrackId === trackId) return;
        crossfadeFailedTrackId = trackId;
        log.error(
          `[Crossfade] Disabled for track ${trackId}: ${reason}. Letting song play normally.`,
        );
      };

      const getSponsorBlockSegments = async (
        videoId: string,
      ): Promise<Segment[]> => {
        if (!sponsorBlockEnabled || !videoId || !this.ipc) return [];
        try {
          const res = (await this.ipc.invoke(
            'sponsorblock:get-segments',
            videoId,
          )) as Segment[] | null | undefined;
          return Array.isArray(res) ? res : [];
        } catch {
          return [];
        }
      };

      const refreshCurrentSegments = (videoId: string) => {
        if (!sponsorBlockEnabled || !videoId) return;
        getSponsorBlockSegments(videoId).then((segments) => {
          if (currentTrackId !== videoId) return;
          currentTrackSegments = segments;
          currentTrackSegmentsId = videoId;
        });
      };

      // Decodes both songs and plays them from the shared AudioContext (see handoff.ts).
      const engine = new Type2Engine(
        (channel, ...args) =>
          this.ipc?.invoke(channel, ...args) as Promise<unknown>,
        log,
        graph,
        sponsorBlockEnabled ? getSponsorBlockSegments : undefined,
      );

      log.info('Renderer player API ready. Config:', this.config);

      const getVideoIDFromURL = (url: string) => {
        try {
          return new URLSearchParams(url.split('?')?.at(-1)).get('v');
        } catch {
          return null;
        }
      };

      // Anchor on the YTM player container / element classes so animated art
      // <video> elements (#bls-video) can never be grabbed by mistake.
      const getPlayerVideo = (): HTMLVideoElement | null =>
        document.querySelector<HTMLVideoElement>('#movie_player video') ??
        document.querySelector<HTMLVideoElement>(
          'video.video-stream.html5-main-video',
        );

      const getUserVolume = (): number => {
        try {
          if (typeof playerApi?.getVolume === 'function') {
            const vol = playerApi.getVolume();
            if (Number.isFinite(vol) && vol > 0) {
              return Math.min(Math.max(vol / 100, 0), 1);
            }
          }
        } catch {
          // Ignore
        }
        const video = getPlayerVideo();
        if (video && video.volume > 0) {
          return video.volume;
        }
        return 1;
      };

      const getCurrentVideoId = (): string | null => {
        try {
          const videoData = playerApi?.getVideoData?.();
          if (videoData?.video_id) return videoData.video_id;
        } catch {
          // Ignore
        }
        return getVideoIDFromURL(window.location.href);
      };

      const videoVolumeTarget = (video: HTMLVideoElement) => ({
        get volume() {
          return video.volume;
        },
        set volume(value: number) {
          guardVolume = value;
          video.volume = value;
        },
      });

      const setCooldown = (ms: number) => {
        state = 'COOLDOWN';
        if (cooldownTimer) clearTimeout(cooldownTimer);
        cooldownTimer = setTimeout(() => {
          state = 'IDLE';
          log.info(`[State] Cooldown of ${ms}ms elapsed. State is now IDLE.`);
        }, ms);
      };

      const clearIncomingWatchers = () => {
        if (fadeInPollTimer) {
          clearInterval(fadeInPollTimer);
          fadeInPollTimer = null;
        }
        if (fadeInTimeoutTimer) {
          clearTimeout(fadeInTimeoutTimer);
          fadeInTimeoutTimer = null;
        }
        detachIncomingListeners?.();
        detachIncomingListeners = null;
      };

      // Aborts the current transition and restores plain playback.
      const flushTransition = (reason: string) => {
        log.warn(`[Transition] Flushing crossfade: ${reason}.`);
        transitionToken++;
        clearIncomingWatchers();
        fadeInFader?.cancelFade();
        fadeInFader = null;
        if (engine.active) engine.abort();
        guardVolume = null;
        guardMuted = null;
        graph.rampTo(1, 150);
        graph.setTransitionActive(false);
        const vid = getPlayerVideo();
        if (vid) {
          vid.muted = false;
          if (vid.volume < 0.001) vid.volume = getUserVolume();
        }
        setCooldown(1500);
      };

      // Downloads and decodes the next track's start ahead of the trigger,
      // and measures the player offset from its audio while it is clearly
      // audible (see handoff.ts).
      const PRELOAD_LEAD_S = 45;
      let preloadingId: string | null = null;
      let preloadFailedId: string | null = null;
      let preloadFailedAt = 0;
      let queueEndSkipLogged = false;
      const maybePreloadNext = (duration: number, currentTime: number) => {
        if (!engine.available()) return;
        const remaining = duration - currentTime;
        const lead = Math.max(
          PRELOAD_LEAD_S,
          (this.config?.secondsBeforeEnd ?? 10) + 10,
        );
        if (remaining > lead || remaining <= 0) return;

        const video = getPlayerVideo();
        if (video && currentTrackId && !video.paused && !video.seeking) {
          engine.maybeMeasure(currentTrackId, video);
        }

        const next = readNextTrack(currentTrackId);
        const nextId =
          next && next.videoId !== currentTrackId ? next.videoId : null;

        if (preloadingId || !nextId) return;
        if (engine.hasCopy(nextId)) return;
        if (
          preloadFailedId === nextId &&
          Date.now() - preloadFailedAt < 30_000
        ) {
          return;
        }
        preloadingId = nextId;
        log.info(`[Type2] Preloading next track ${nextId}...`);
        engine.preloadNext(nextId).then((ok) => {
          if (preloadingId === nextId) preloadingId = null;
          if (!ok) {
            preloadFailedId = nextId;
            preloadFailedAt = Date.now();
            log.error(`[Type2] Preload failed for ${nextId}.`);
          } else {
            log.info(`[Type2] Preload ready for ${nextId}.`);
          }
        });
      };

      const startCrossfade = (trackDuration: number) => {
        const video = getPlayerVideo();
        if (!video) return;

        const outgoingTrackId = currentTrackId;
        const targetVolume = getUserVolume();
        const fadeInDuration = this.config?.fadeInDuration ?? 5000;

        let useGraph = graph.claim(video);

        let started = false;
        if (engine.available()) {
          const next = readNextTrack(currentTrackId);
          const expectedNextId =
            next && next.repeatMode !== 'ONE' && next.videoId !== currentTrackId
              ? next.videoId
              : null;
          if (expectedNextId) {
            started = engine.begin({
              currentTrackId: currentTrackId ?? '',
              expectedNextId,
              video,
              duration: trackDuration,
              peak: video.muted ? 0 : Math.min(Math.max(video.volume, 0), 1),
              fadeInMs: fadeInDuration,
              fadeOutMs: this.config?.fadeOutDuration ?? 5000,
              fadeScaling: this.config?.fadeScaling ?? 'linear',
              useGraph,
              setPlayerVolume: (v: number) => {
                const el = getPlayerVideo();
                if (el) videoVolumeTarget(el).volume = v;
              },
              setPlayerVolumeTarget: () =>
                videoVolumeTarget(getPlayerVideo() ?? video),
              getPlayerVideo,
              getCurrentVideoId,
              onAdvance: () => {
                // Announce the automatic advance so smooth-transitions lets
                // it through untouched.
                document.dispatchEvent(
                  new CustomEvent('crossfade:auto-advance'),
                );
                if (typeof playerApi?.nextVideo === 'function') {
                  playerApi.nextVideo();
                } else {
                  document
                    .querySelector<HTMLButtonElement>('.next-button')
                    ?.click();
                }
              },
              onHandoverDone: () => {
                log.info('[Type2] Hand-over completed.');
                clearIncomingWatchers();
                fadeInFader?.cancelFade();
                fadeInFader = null;
                guardVolume = null;
                guardMuted = null;
                graph.setTransitionActive(false);
                setCooldown(3000);
              },
            });
            if (!started) {
              log.warn(
                '[Type2] Engine refused the handoff (copies/correlation unavailable).',
              );
            }
          }
        }

        if (!started) {
          graph.setTransitionActive(false);
          guardVolume = null;
          guardMuted = null;
          markCrossfadeFailed(
            currentTrackId,
            'audio handoff unavailable (copies/correlation missing or stream ineligible)',
          );
          return;
        }

        const activeTransitionToken = ++transitionToken;
        clearIncomingWatchers();

        state = 'TRANSITIONING';
        graph.setTransitionActive(useGraph);

        log.info(
          `[Transition] Crossfade started (${useGraph ? 'graph' : 'element'} mode)! Track: ${currentTrackId}, Time: ${video.currentTime.toFixed(1)}s / ${trackDuration.toFixed(1)}s (video element: ${video.duration.toFixed(1)}s)`,
        );

        if (!useGraph) {
          guardVolume = video.volume;
          guardMuted = video.muted;
        }

        log.info(
          `[Transition] Trigger context: chosen=${fmtSec(trackDuration)} (source: ${lastTriggerEval?.durationSource ?? 'unknown'}), video=${fmtSec(Number.isFinite(video.duration) ? video.duration : null)}, playerApi=${fmtSec(lastTriggerEval?.playerDuration ?? null)}, threshold=${fmtSec(trackDuration - (this.config?.secondsBeforeEnd ?? 10))}`,
        );

        // Recovery fade-in if the engine drops ownership mid-handoff (e.g.
        // unexpected song loaded after advance or copy ran out).
        let hasFadedIn = false;
        const doFadeIn = () => {
          if (
            hasFadedIn ||
            engine.active ||
            activeTransitionToken !== transitionToken ||
            state !== 'TRANSITIONING'
          ) {
            return;
          }

          const activeVideo = getPlayerVideo();
          const activeVideoId = getCurrentVideoId();
          const isStillOutgoingTrack =
            activeVideoId === null || activeVideoId === outgoingTrackId;
          if (
            !activeVideo ||
            activeVideo.paused ||
            activeVideo.currentTime <= 0 ||
            (activeVideo === video &&
              isStillOutgoingTrack &&
              activeVideo.currentTime > 2)
          ) {
            return;
          }

          hasFadedIn = true;
          clearIncomingWatchers();
          fadeInFader?.cancelFade();

          if (useGraph && graph.isClaimed(activeVideo)) {
            log.info(
              `[Graph] Recovering incoming track fade-in on audio line (gain → 1) over ${fadeInDuration}ms...`,
            );
            const ramp = graph.rampTo(
              1,
              fadeInDuration,
              this.config?.fadeScaling,
              () => {
                log.info('[Graph] Next track fade-in completed.');
                setCooldown(3000);
                graph.setTransitionActive(false);
              },
            );
            if (ramp) return;
            log.warn(
              '[Graph] Fade-in ramp could not be scheduled; falling back to element mode.',
            );
            useGraph = false;
          } else if (useGraph) {
            useGraph = false;
          }

          const videoTarget = videoVolumeTarget(activeVideo);
          videoTarget.volume = 0;
          guardMuted = false;
          activeVideo.muted = false;
          fadeInFader = new VolumeFader(videoTarget, {
            initialVolume: 0,
            fadeScaling: this.config?.fadeScaling,
            fadeDuration: fadeInDuration,
          });
          fadeInFader.fadeTo(targetVolume, () => {
            log.info('[Transition] Next track fade-in completed.');
            fadeInFader = null;
            guardVolume = null;
            guardMuted = null;
            setCooldown(3000);
          });
        };

        graph.onSwap((newVideo, previousGain) => {
          if (engine.active) {
            flushTransition('player <video> was replaced mid-handoff');
            return;
          }
          if (!useGraph) return;
          const wasRamping = graph.isRamping();
          if (graph.claim(newVideo)) {
            graph.snapTo(previousGain);
            if (wasRamping && hasFadedIn) {
              hasFadedIn = false;
              if (fadeInPollTimer) clearInterval(fadeInPollTimer);
              fadeInPollTimer = setInterval(doFadeIn, 100);
            }
          } else {
            useGraph = false;
            guardVolume = 0;
            guardMuted = true;
            newVideo.volume = 0;
            newVideo.muted = true;
          }
        });

        const advanceIncoming = () => {
          if (engine.active) {
            const owned = engine.onIncomingTick();
            if (engine.handoverStarted) hasFadedIn = true;
            if (!owned) doFadeIn();
            return;
          }
          doFadeIn();
        };
        video.addEventListener('playing', advanceIncoming);
        video.addEventListener('timeupdate', advanceIncoming);
        detachIncomingListeners = () => {
          video.removeEventListener('playing', advanceIncoming);
          video.removeEventListener('timeupdate', advanceIncoming);
        };

        fadeInPollTimer = setInterval(advanceIncoming, 100);
        fadeInTimeoutTimer = setTimeout(() => {
          doFadeIn();
          clearIncomingWatchers();
          if (!hasFadedIn) {
            if (engine.active) {
              log.warn(
                '[Type2] Hand-over did not start within the fade-in window; aborting the decoded copies.',
              );
              engine.abort();
            }
            log.warn(
              '[Transition] 10s fade-in window elapsed without the next video ever playing; resetting state to IDLE.',
            );
            state = 'IDLE';
            guardVolume = null;
            guardMuted = null;
            if (useGraph) {
              graph.snapTo(1);
              graph.setTransitionActive(false);
            }
            const vid = getPlayerVideo();
            if (!useGraph && vid) {
              vid.muted = false;
              if (vid.volume === 0) {
                vid.volume = targetVolume;
              }
            }
          }
        }, 10000);
      };

      const onTimeUpdate = () => {
        const video = getPlayerVideo();
        if (!video) return;
        bindVideoListeners(video);

        if (state !== 'IDLE') return;
        if (video.paused || video.seeking) return;

        const currentTime = video.currentTime;
        if (!Number.isFinite(currentTime)) return;

        let duration = 0;
        let rawDuration = 0;
        let durationSource: DurationSource = 'unknown';
        let playerDuration: number | null = null;
        if (typeof playerApi?.getDuration === 'function') {
          const pDur = playerApi.getDuration();
          if (Number.isFinite(pDur) && pDur > 0) playerDuration = pDur;
        }
        const type2Duration = engine.cachedEffectiveEnd(currentTrackId ?? '');
        const type2RawDuration = engine.cachedDuration(currentTrackId ?? '');
        if (type2Duration !== null) {
          rawDuration = type2RawDuration ?? type2Duration;
          duration = type2Duration;
          durationSource = 'type2';
        } else if (playerDuration !== null) {
          rawDuration = playerDuration;
          duration = playerDuration;
          durationSource = 'playerApi';
        }
        if (
          duration <= 0 &&
          Number.isFinite(video.duration) &&
          video.duration > 0
        ) {
          rawDuration = video.duration;
          duration = video.duration;
          durationSource = 'videoElement';
        }

        if (!Number.isFinite(duration) || duration <= 0) return;

        // Apply SponsorBlock trailing-outro trimming before the current track
        // finishes decoding.
        if (
          durationSource !== 'type2' &&
          sponsorBlockEnabled &&
          currentTrackSegmentsId === currentTrackId &&
          currentTrackSegments.length > 0
        ) {
          duration = computeEffectiveBounds(currentTrackSegments, duration).end;
        }
        const hasTrailingSegment = duration < rawDuration;

        const secondsBeforeEnd = this.config?.secondsBeforeEnd ?? 10;
        const threshold = duration - secondsBeforeEnd;

        let blockedBy: string | null = null;
        if (duration <= secondsBeforeEnd + 2) {
          blockedBy = `track-too-short (duration ${fmtSec(duration)} <= secondsBeforeEnd+2)`;
        } else if (
          currentTime < 25 &&
          !(hasTrailingSegment && durationSource === 'type2')
        ) {
          // Protect against YouTube's initial preloaded chunk (usually ~20-30s)
          blockedBy = 'start-protection (currentTime < 25s)';
        } else if (currentTime < secondsBeforeEnd) {
          blockedBy = `start-protection (currentTime < secondsBeforeEnd=${secondsBeforeEnd}s)`;
        }

        lastTriggerEval = {
          at: Date.now(),
          trackId: currentTrackId,
          currentTime,
          duration,
          durationSource,
          videoDuration: Number.isFinite(video.duration)
            ? video.duration
            : null,
          playerDuration,
          threshold,
          blockedBy,
        };

        const traceAt = Date.now();
        if (traceAt - lastTraceAt >= 1000) {
          lastTraceAt = traceAt;
          log.debug(
            `[Monitor] t=${fmtSec(currentTime)} src=${durationSource} chosen=${fmtSec(duration)} video=${fmtSec(Number.isFinite(video.duration) ? video.duration : null)} api=${fmtSec(playerDuration)} threshold=${fmtSec(threshold)}${blockedBy ? ` blocked=${blockedBy}` : ''}`,
          );
        }

        if (blockedBy) return;

        maybePreloadNext(duration, currentTime);

        if (currentTime >= threshold) {
          if (crossfadeFailedTrackId === currentTrackId) return;

          // With no next track (queue end, autoplay off) or repeat-one,
          // advancing early would cut the song short — let it play out.
          const next = readNextTrack(currentTrackId);
          if (
            isQueueReadable() &&
            (!next ||
              next.repeatMode === 'ONE' ||
              next.videoId === currentTrackId)
          ) {
            if (!queueEndSkipLogged) {
              queueEndSkipLogged = true;
              log.info(
                `[Type2] No next track to hand off to (${next ? 'repeat-one' : 'queue end'}); letting the song play out.`,
              );
            }
            return;
          }
          if (!engine.available()) {
            markCrossfadeFailed(
              currentTrackId,
              'Type 2 audio engine unavailable',
            );
            return;
          }
          if (!engine.hasCopy(currentTrackId ?? '')) {
            markCrossfadeFailed(
              currentTrackId,
              'current track audio copy failed to load or is not ready',
            );
            return;
          }
          if (next && next.videoId !== currentTrackId) {
            if (preloadFailedId === next.videoId) {
              markCrossfadeFailed(
                currentTrackId,
                `next track ${next.videoId} failed to preload`,
              );
              return;
            }
            if (!engine.hasCopy(next.videoId)) {
              markCrossfadeFailed(
                currentTrackId,
                `next track ${next.videoId} audio copy is not ready`,
              );
              return;
            }
          }
          startCrossfade(duration);
        }
      };

      const handleTrackChange = (newVideoId: string) => {
        if (!newVideoId || newVideoId === currentTrackId) return;

        log.info(
          `[Track Change] Track changed from ${currentTrackId ?? 'none'} to ${newVideoId}. Current state: ${state}`,
        );
        currentTrackId = newVideoId;
        currentTrackSegments = [];
        currentTrackSegmentsId = null;
        queueEndSkipLogged = false;
        lastTriggerEval = null;
        crossfadeFailedTrackId = null;
        refreshCurrentSegments(newVideoId);

        if (state !== 'TRANSITIONING') {
          log.info(
            '[Track Change] Non-transition track change. Resetting state to IDLE.',
          );
          clearIncomingWatchers();
          if (engine.active) engine.abort();
          fadeInFader?.cancelFade();
          fadeInFader = null;
          const video = getPlayerVideo();
          guardVolume = null;
          guardMuted = null;
          if (video) {
            video.muted = false;
            if (video.volume === 0) {
              video.volume = getUserVolume();
            }
          }
          graph.rampTo(1, 150);
          graph.setTransitionActive(false);
          state = 'IDLE';
        } else if (engine.active && newVideoId !== engine.expectedNextId) {
          flushTransition(
            `player brought ${newVideoId} instead of ${engine.expectedNextId ?? '?'}`,
          );
        }

        bindVideoListeners(getPlayerVideo());

        if (engine.available()) {
          engine.ensureCurrent(newVideoId).then((ok) => {
            if (!ok) {
              if (currentTrackId === newVideoId) {
                markCrossfadeFailed(
                  newVideoId,
                  'audio copy unavailable or skipped (too large / live / decode failed)',
                );
              } else {
                log.error(`[Type2] Copy unavailable for ${newVideoId}.`);
              }
            } else {
              log.info(`[Type2] Copy ready for ${newVideoId}.`);
            }
          });
        }
      };

      const onVideoDataChange = (event: Event) => {
        const customEvent = event as CustomEvent<{
          name: string;
          videoData?: { videoId?: string; isUpcoming?: boolean };
        }>;
        if (customEvent.detail?.videoData?.isUpcoming) return;

        const videoId = customEvent.detail?.videoData?.videoId;
        if (videoId) {
          handleTrackChange(videoId);
        }
      };

      const onNavigate = (event: NavigateEvent) => {
        const nextVideoID = getVideoIDFromURL(event.destination?.url ?? '');
        if (nextVideoID) {
          handleTrackChange(nextVideoID);
        }
      };

      let currentBoundVideo: HTMLVideoElement | null = null;
      const onSeeking = () => {
        if (engine.active) {
          // NEVER flush on 'seeking': the engine's own alignment seeks can
          // legally interleave seeked/seeking events, and YouTube re-scrubs
          // the element after a track load. User intent is detected on the
          // player bar (onUserSeekIntent below).
          if (engine.advanced && !engine.handoverStarted && !engine.ownsSeek) {
            engine.realign();
          }
        }
      };
      const onPause = () => {
        if (engine.active && !engine.advanced) {
          flushTransition('player paused before the swap');
        }
      };

      const onEnded = () => {
        if (state !== 'IDLE') return;
        if (crossfadeFailedTrackId === currentTrackId) {
          log.info(
            `[Crossfade] Track ${currentTrackId ?? '?'} ended naturally (crossfade was skipped for this track).`,
          );
          return;
        }
        const videoEl = getPlayerVideo();
        const endedAt =
          videoEl && Number.isFinite(videoEl.currentTime)
            ? videoEl.currentTime
            : null;
        const snap = lastTriggerEval;
        if (!snap || snap.trackId !== currentTrackId) {
          log.warn(
            `[Missed Crossfade] Track ${currentTrackId ?? '?'} ended naturally at ${fmtSec(endedAt)} with no trigger evaluation on record (normal only for the last queue item).`,
          );
          return;
        }
        if (snap.blockedBy) {
          log.warn(
            `[Missed Crossfade] Track ${currentTrackId} ended naturally at ${fmtSec(endedAt)}; trigger stayed blocked: ${snap.blockedBy}. Snapshot: chosen=${fmtSec(snap.duration)} (${snap.durationSource}), video=${fmtSec(snap.videoDuration)}, playerApi=${fmtSec(snap.playerDuration)}, threshold=${fmtSec(snap.threshold)}.`,
          );
          return;
        }
        const shortBy = snap.threshold - (endedAt ?? 0);
        log.warn(
          `[Missed Crossfade] Track ${currentTrackId} ended naturally at ${fmtSec(endedAt)} without reaching the threshold ${fmtSec(snap.threshold)} (${fmtSec(Math.abs(shortBy))} ${shortBy > 0 ? 'before' : 'after'} it). Snapshot: chosen=${fmtSec(snap.duration)} (${snap.durationSource}), video=${fmtSec(snap.videoDuration)}, playerApi=${fmtSec(snap.playerDuration)}, threshold=${fmtSec(snap.threshold)}.`,
        );
      };

      const onVolumeChange = () => {
        if (guardVolume === null) return;
        const video = getPlayerVideo();
        if (!video) return;
        if (Math.abs(video.volume - guardVolume) > 0.001) {
          log.info(
            `[Guard] Foreign video volume write reverted: ${video.volume.toFixed(3)} -> ${guardVolume.toFixed(3)} at t=${video.currentTime.toFixed(2)}s (hidden=${document.hidden}).`,
          );
          video.volume = guardVolume;
        }
        if (guardMuted !== null && video.muted !== guardMuted) {
          log.info(
            `[Guard] Foreign video mute write reverted: muted ${video.muted} -> ${guardMuted} at t=${video.currentTime.toFixed(2)}s (hidden=${document.hidden}).`,
          );
          video.muted = guardMuted;
        }
      };

      const bindVideoListeners = (v: HTMLVideoElement | null) => {
        if (!v || v === currentBoundVideo) return;
        if (currentBoundVideo) {
          currentBoundVideo.removeEventListener('timeupdate', onTimeUpdate);
          currentBoundVideo.removeEventListener('seeking', onSeeking);
          currentBoundVideo.removeEventListener('pause', onPause);
          currentBoundVideo.removeEventListener('ended', onEnded);
          currentBoundVideo.removeEventListener('volumechange', onVolumeChange);
        }
        currentBoundVideo = v;
        v.addEventListener('timeupdate', onTimeUpdate);
        v.addEventListener('seeking', onSeeking);
        v.addEventListener('pause', onPause);
        v.addEventListener('ended', onEnded);
        v.addEventListener('volumechange', onVolumeChange);
      };

      bindVideoListeners(getPlayerVideo());

      const intervalTimer = setInterval(() => {
        onTimeUpdate();
      }, 500);

      // A pointerdown on the player bar is a user seek intent: while a
      // transition is in flight the decoded copies cannot follow an arbitrary
      // scrub, so flush cleanly.
      const onUserSeekIntent = (event: PointerEvent) => {
        if (!engine.active) return;
        const target = event.target as Element | null;
        if (target?.closest?.('ytmusic-player-bar')) {
          flushTransition('user seek (player bar)');
        }
      };
      document.addEventListener('pointerdown', onUserSeekIntent, true);

      document.addEventListener('videodatachange', onVideoDataChange);
      window.navigation?.addEventListener('navigate', onNavigate);

      this.cleanup = () => {
        log.info('[Cleanup] Removing crossfade event listeners and audio.');
        engine.dispose();
        graph.dispose();
        const elementWasGuarded = guardVolume !== null || guardMuted !== null;
        clearInterval(intervalTimer);
        if (cooldownTimer) clearTimeout(cooldownTimer);
        transitionToken++;
        clearIncomingWatchers();
        fadeInFader?.cancelFade();
        fadeInFader = null;
        guardVolume = null;
        guardMuted = null;
        if (currentBoundVideo) {
          currentBoundVideo.removeEventListener('timeupdate', onTimeUpdate);
          currentBoundVideo.removeEventListener('seeking', onSeeking);
          currentBoundVideo.removeEventListener('pause', onPause);
          currentBoundVideo.removeEventListener('ended', onEnded);
          currentBoundVideo.removeEventListener('volumechange', onVolumeChange);
          if (elementWasGuarded) {
            currentBoundVideo.muted = false;
            if (currentBoundVideo.volume === 0) currentBoundVideo.volume = 1;
          }
          currentBoundVideo = null;
        }
        document.removeEventListener('pointerdown', onUserSeekIntent, true);
        document.removeEventListener('videodatachange', onVideoDataChange);
        window.navigation?.removeEventListener('navigate', onNavigate);
      };

      const initialId = getCurrentVideoId();
      if (initialId) {
        log.info(`[Startup] Detected currently active track: ${initialId}`);
        handleTrackChange(initialId);
      }
    },
  },
});
