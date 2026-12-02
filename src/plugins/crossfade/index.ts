Warning: truncated output (original token count: 21070)
Total output lines: 2129

import prompt from 'custom-electron-prompt';
import { dialog, type BrowserWindow } from 'electron';
import { Howl } from 'howler';
import {
  Innertube,
  Platform,
  UniversalCache,
  type Types,
  type YT,
  type YTMusic,
} from '\u0079\u006f\u0075\u0074\u0075\u0062\u0065i.js';

import {
  get as getRootConfig,
  setMenuOption as setRootMenuOption,
} from '@/config';
import { t } from '@/i18n';
import { getNetFetchAsFetch } from '@/plugins/utils/main';
import promptOptions from '@/providers/prompt-options';
import { createPlugin } from '@/utils';

import { CrossfadeAudioGraph, type CrossfadeRampHandle } from './audio-graph';
import { VolumeFader } from './fader';
import {
  Type2Engine,
  isQueueReadable,
  readNextTrack,
  setRustCrossfadeCurveBundle,
  type RustCrossfadeCurveBundle,
} from './handoff';

import type { PoTokenMinter } from './po-token';
import type { RendererContext } from '@/types/contexts';
import type { MusicPlayer } from '@/types/music-player';

export type CrossfadePluginConfig = {
  enabled: boolean;
  type: 1 | 2;
  fadeInDuration: number;
  fadeOutDuration: number;
  secondsBeforeEnd: number;
  fadeScaling: 'linear' | 'logarithmic' | 'equalPower' | number;
  usePoToken: boolean;
};

// Largest audio stream the type-2 preload downloads (long mixes/podcasts
// are skipped rather than held in RAM).
const MAX_AUDIO_BYTES = 40 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 60_000;

// Duration of the handoff cross-ramp between the player's <video> and the
// preloaded shadow audio at the moment one track hands off to the next:
// the video ramps down to 0 while the shadow ramps up to the user's volume,
// replacing the older instant-swap (shadow straight to full volume + hard
// video mute 150ms later). Both sources carry the same content, so the
// overlap masks the residual handoff offset (seek-completion latency, clock
// skew, encode offset) instead of exposing it as an audible gap/repeat.
const HANDOFF_CROSSFADE_MS = 300;

const setupPlatformShimEval = () => {
  if (!Platform.shim.eval) {
    Platform.shim.eval = (
      data: Types.BuildScriptResult,
      env: Record<string, Types.VMPrimative>,
    ) => {
      const properties = [];

      if (env.n) {
        properties.push(`n: exportedVars.nFunction("${env.n}")`);
      }

      if (env.sig) {
        properties.push(`sig: exportedVars.sigFunction("${env.sig}")`);
      }

      const code = `${data.output}\nreturn { ${properties.join(', ')} }`;

      // oxlint-disable-next-line typescript/no-unsafe-return,typescript/no-implied-eval,typescript/no-unsafe-call
      return new Function(code)();
    };
  }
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

let minterPromise: Promise<PoTokenMinter | null> | null = null;

export default createPlugin<
  unknown,
  unknown,
  {
    config?: CrossfadePluginConfig;
    ipc?: RendererContext<CrossfadePluginConfig>['ipc'];
    cleanup?: () => void;
    curveTableGeneration: number;
    loadCurveTables: () => Promise<void>;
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
     * Which handoff implementation to use.
     *
     * Type 1 fades the player against a shadow copy of the current track
     * (the original behaviour; JS-timed ramps, needs background throttling
     * off). Type 2 downloads and decodes both songs and plays them from Web
     * Audio at the exact switch point, swapping the player out
     * phase-cancelled and back in sample-locked — the next song starts on
     * time regardless of how long the player takes to load it, and every
     * audible event runs on the audio clock (throttle-proof).
     *
     * @default 2
     */
    type: 2,
    /**
     * The duration of the fade in and fade out in milliseconds.
     *
     * @default 5000ms
     */
    fadeInDuration: 8000,
    /**
     * The duration of the fade in and fade out in milliseconds.
     *
     * @default 5000ms
     */
    fadeOutDuration: 8000,
    /**
     * The duration of the fade in and fade out in seconds.
     *
     * @default 10s
     */
    secondsBeforeEnd: 8,
    /**
     * The scaling algorithm to use for the fade.
     * (or a positive number in dB)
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
            {
              label: t(
                'plugins.crossfade.prompt.options.multi-input.type.label',
              ),
              selectOptions: {
                1: t('plugins.crossfade.prompt.options.multi-input.type.1'),
                2: t('plugins.crossfade.prompt.options.multi-input.type.2'),
              },
              value: options.type,
            },
          ],
          resizable: true,
          height: 430,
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

      let type: 1 | 2 = Number(res[4]) === 2 ? 2 : 1;

      // Type 1 drives its fade with JS timers, which Chromium throttles while
      // the window is hidden/occluded when background throttling is enabled;
      // type 2 schedules every audible event on the audio clock.
      if (
        type === 1 &&
        (getRootConfig('options.backgroundThrottling') ?? false)
      ) {
        const { response } = await dialog.showMessageBox(win, {
          type: 'warning',
          title: t('plugins.crossfade.prompt.throttle-warning.title'),
          message: t('plugins.crossfade.prompt.throttle-warning.message'),
          buttons: [
            t(
              'plugins.crossfade.prompt.throttle-warning.buttons.disable-throttling',
            ),
            t(
              'plugins.crossfade.prompt.throttle-warning.buttons.switch-to-type-2',
            ),
            t('plugins.crossfade.prompt.throttle-warning.buttons.use-anyway'),
            t('plugins.crossfade.prompt.throttle-warning.buttons.cancel'),
          ],
          defaultId: 0,
          cancelId: 3,
        });
        if (response === 0) {
          setRootMenuOption('options.backgroundThrottling', false);
          dialog.showMessageBox(win, {
            type: 'info',
            title: 'Restart Required',
            message: 'A restart is required for this setting to apply.',
          });
        } else if (response === 1) {
          type = 2;
        } else if (response !== 2) {
          // Esc / window close — abort without changing anything
          return undefined;
        }
      }

      return {
        type,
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

      ipc.handle(
        'crossfade:curve-tables',
        async (_event: unknown, preference: unknown) => {
          const fadeScaling =
            typeof preference === 'string' || typeof preference === 'number'
              ? preference
              : 'logarithmic';
          const { native } = await import('@/native');
          return {
            fadeScaling,
            equalPowerIn: native.crossfadeEqualPowerCurve(1, 'in'),
            equalPowerOut: native.crossfadeEqualPowerCurve(1, 'out'),
            linearUnit: native.crossfadeLinearCurve(0, 1),
            musicalIn: native.crossfadeMusicalCurve(1, 'in', fadeScaling),
            musicalOut: native.crossfadeMusicalCurve(1, 'out', fadeScaling),
          };
        },
      );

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

          const format = info.chooseFormat({
            type: 'audio',
            quality: 'best',
          });
          if (!format) {
            return { format: null, url: null, poToken, usePoToken };
          }

          const url = await format.decipher(ytInstance.session.player);
          return { format, url, poToken, usePoToken };
        });
      };

      ipc.handle(
        'audio-url',
        async (videoID: string): Promise<string | null> => {
          try {
            console.log(
              `[Crossfade Backend] Fetching audio URL for video: ${videoID}`,
            );
            const { format, url, poToken } = awai…13070 tokens truncated…hy the trigger would not fire right now, if it would not.
        let blockedBy: string | null = null;
        if (duration <= secondsBeforeEnd + 2) {
          // Track must be long enough to support crossfade
          blockedBy = `track-too-short (duration ${fmtSec(duration)} <= secondsBeforeEnd+2)`;
        } else if (currentTime < 25) {
          // Protect against YouTube's initial preloaded chunk (usually ~20-30s)
          blockedBy = 'start-protection (currentTime < 25s)';
        } else if (currentTime < secondsBeforeEnd) {
          // Must not trigger in the very beginning
          blockedBy = `start-protection (currentTime < secondsBeforeEnd=${secondsBeforeEnd}s)`;
        }

        // Forensics snapshot for [Missed Crossfade] on natural end.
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
          howlDuration,
          howlSeek,
          threshold,
          blockedBy,
        };

        // Once-per-second debug trace of the armed trigger evaluation.
        // Enable "Verbose" in DevTools console levels to see these.
        const traceAt = Date.now();
        if (traceAt - lastTraceAt >= 1000) {
          lastTraceAt = traceAt;
          log.debug(
            `[Monitor] t=${fmtSec(currentTime)} src=${durationSource} chosen=${fmtSec(duration)} video=${fmtSec(Number.isFinite(video.duration) ? video.duration : null)} api=${fmtSec(playerDuration)} howl=${fmtSec(howlDuration)}@${fmtSec(howlSeek)}${syncedAudio?.playing() ? '' : ' (idle)'} threshold=${fmtSec(threshold)}${blockedBy ? ` blocked=${blockedBy}` : ''}`,
          );
        }

        if (blockedBy) return;

        // Type 2: arm the next-track decode and the position measurement
        // ahead of the trigger.
        if (type2Enabled()) maybePreloadNext(duration, currentTime);

        // Check if threshold is reached
        if (currentTime >= threshold) {
          if (type2Enabled()) {
            // With no next track (queue end, autoplay off) or repeat-one,
            // advancing early would cut the song short — let it play out /
            // restart naturally instead of crossfading into nothing.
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
        lastSeekTime = 0;
        queueEndSkipLogged = false;
        // Forensics state is per-track; start clean for the new track.
        lastTriggerEval = null;
        mismatchWarnedTrackId = null;

        // If manual track change while not transitioning
        if (state !== 'TRANSITIONING') {
          log.info(
            '[Track Change] Non-transition track change. Resetting state to IDLE.',
          );
          if (engine.active) engine.abort();
          fadeInFader?.cancelFade();
          fadeOutFader?.cancelFade();
          handoffAudioFader?.cancelFade();
          handoffAudioFader = null;
          handoffVideoFader?.cancelFade();
          handoffVideoFader = null;
          if (syncedAudio) {
            syncedAudio.unload();
            syncedAudio = null;
          }
          const video = getPlayerVideo();
          guardVolume = null;
          guardMuted = null;
          if (video) {
            video.muted = false;
            if (video.volume === 0) {
              video.volume = getUserVolume();
            }
          }
          // Graph abort: a manual skip can interrupt a transition whose
          // gain is still down, so ease the line back to rest over ~150ms
          // (audio resumes at full level, no silence) and close the
          // transition window. A no-op when the graph is unclaimed.
          graph.rampTo(1, 150);
          graph.setTransitionActive(false);
          state = 'IDLE';
        } else if (engine.active && newVideoId !== engine.expectedNextId) {
          // The player brought in a different song than the decoded copy
          // plays (queue changed under the advance): the precise handoff is
          // impossible.
          flushTransition(
            `player brought ${newVideoId} instead of ${engine.expectedNextId ?? '?'}`,
          );
        }

        bindVideoListeners(getPlayerVideo());

        // Type 2 owns the track: the decoded copy replaces the Howl shadow
        // (no audio-url fetch, no shadow sync). The Howl only comes back as
        // a lazy backup from maybePreloadNext when copies fall behind.
        if (type2Enabled() && engine.available()) {
          engine.ensureCurrent(newVideoId).then((ok) => {
            log.info(
              `[Type2] Copy ${ok ? 'ready' : 'unavailable'} for ${newVideoId}.`,
            );
          });
        } else {
          // Preload audio for this new track for its upcoming crossfade transition
          loadTrackAudio(newVideoId);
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

      // Set up video listeners
      let currentBoundVideo: HTMLVideoElement | null = null;
      const onSeeking = () => {
        if (engine.active) {
          // NEVER flush on 'seeking': the engine's own alignment seeks can
          // legally interleave seeked/seeking events, and YouTube re-scrubs
          // the element after a track load. User intent is detected on the
          // player bar (onUserSeekIntent below), not here.
          if (engine.advanced && !engine.handoverStarted && !engine.ownsSeek) {
            engine.realign();
          }
          return;
        }
        if (syncedAudio && syncedAudio.state() === 'loaded') {
          const video = getPlayerVideo();
          if (video) {
            syncedAudio.seek(video.currentTime);
            lastSeekTime = Date.now();
          }
        }
      };
      const onPause = () => {
        if (engine.active && !engine.advanced) {
          // Paused before the player was swapped out: abandon the copies
          // and let normal playback continue when it resumes. (After the
          // advance, load-related pauses are tolerated and a persistent
          // user pause is caught by the engine's own watchdog.)
          flushTransition('player paused before the swap');
          return;
        }
        if (syncedAudio && syncedAudio.state() === 'loaded') {
          syncedAudio.pause();
        }
      };
      const onPlay = () => {
        if (syncedAudio && syncedAudio.state() === 'loaded') {
          const video = getPlayerVideo();
          if (video) {
            syncedAudio.seek(video.currentTime);
            lastSeekTime = Date.now();
            if (!syncedAudio.playing()) {
              syncedAudio.play();
            }
          }
        }
      };

      // Natural end of the <video>. In the intended flow the crossfade has
      // already advanced the player `secondsBeforeEnd` before the end, so an
      // `ended` while IDLE means the trigger window was missed or the track
      // was never armed. Explain with the last evaluation snapshot.
      const onEnded = () => {
        if (state !== 'IDLE') return;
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
            `[Missed Crossfade] Track ${currentTrackId} ended naturally at ${fmtSec(endedAt)}; trigger stayed blocked: ${snap.blockedBy}. Snapshot: chosen=${fmtSec(snap.duration)} (${snap.durationSource}), video=${fmtSec(snap.videoDuration)}, playerApi=${fmtSec(snap.playerDuration)}, howl=${fmtSec(snap.howlDuration)}@${fmtSec(snap.howlSeek)}, threshold=${fmtSec(snap.threshold)}.`,
          );
          return;
        }
        const shortBy = snap.threshold - (endedAt ?? 0);
        log.warn(
          `[Missed Crossfade] Track ${currentTrackId} ended naturally at ${fmtSec(endedAt)} without reaching the threshold ${fmtSec(snap.threshold)} (${fmtSec(Math.abs(shortBy))} ${shortBy > 0 ? 'before' : 'after'} it). Snapshot: chosen=${fmtSec(snap.duration)} (${snap.durationSource}), video=${fmtSec(snap.videoDuration)}, playerApi=${fmtSec(snap.playerDuration)}, howl=${fmtSec(snap.howlDuration)}@${fmtSec(snap.howlSeek)}, threshold=${fmtSec(snap.threshold)}. ` +
            'If the video ended BEFORE its threshold, the chosen duration is longer than the video stream (audio longer than video → the crossfade can never fire for this track).',
        );
      };

      // Reverts foreign volume/muted writes on the player <video> while the
      // guard is armed (guard state non-null). YouTube re-applies its stored
      // volume on track load and on videodatachange, which would otherwise
      // surface as a brief full-volume blast of the incoming track — both
      // before the fade-in starts and mid-fade. Crossfade's own writes
      // always match the guard (they update it first), so this only fires
      // for foreign writes; user volume changes made during a transition
      // are also treated as foreign and deferred, as the fade already does.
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
          currentBoundVideo.removeEventListener('play', onPlay);
          currentBoundVideo.removeEventListener('ended', onEnded);
          currentBoundVideo.removeEventListener('volumechange', onVolumeChange);
        }
        currentBoundVideo = v;
        v.addEventListener('timeupdate', onTimeUpdate);
        v.addEventListener('seeking', onSeeking);
        v.addEventListener('pause', onPause);
        v.addEventListener('play', onPlay);
        v.addEventListener('ended', onEnded);
        v.addEventListener('volumechange', onVolumeChange);
      };

      bindVideoListeners(getPlayerVideo());

      const intervalTimer = setInterval(() => {
        onTimeUpdate();
      }, 500);

      // A pointerdown on the player bar is a user seek intent: while a
      // type-2 transition is in flight the decoded copies cannot follow an
      // arbitrary scrub, so the transition is flushed (same philosophy as
      // automix's input-based cancel).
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
        // Type-2 copies play outside the player's line, so nothing else
        // here can silence them.
        engine.dispose();
        // Graph next: gain back to 1 and the line node removed before any
        // listener teardown, so audio can never stay stuck silent.
        graph.dispose();
        // Whether the element is currently under element-mode control at
        // this moment (guard armed) — only then do the element restores
        // below have anything to undo. In graph mode the element was never
        // muted or zeroed by crossfade.
        const elementWasGuarded = guardVolume !== null || guardMuted !== null;
        clearInterval(intervalTimer);
        if (cooldownTimer) clearTimeout(cooldownTimer);
        transitionToken++;
        if (fadeInPollTimer) clearInterval(fadeInPollTimer);
        if (fadeInTimeoutTimer) clearTimeout(fadeInTimeoutTimer);
        fadeInFader?.cancelFade();
        fadeOutFader?.cancelFade();
        handoffAudioFader?.cancelFade();
        handoffVideoFader?.cancelFade();
        if (syncedAudio) {
          syncedAudio.unload();
          syncedAudio = null;
        }
        guardVolume = null;
        guardMuted = null;
        if (currentBoundVideo) {
          currentBoundVideo.removeEventListener('timeupdate', onTimeUpdate);
          currentBoundVideo.removeEventListener('seeking', onSeeking);
          currentBoundVideo.removeEventListener('pause', onPause);
          currentBoundVideo.removeEventListener('play', onPlay);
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

      // Check initial video on startup
      const initialId = getCurrentVideoId();
      if (initialId) {
        log.info(`[Startup] Detected currently active track: ${initialId}`);
        handleTrackChange(initialId);
      }
    },
  },
});
