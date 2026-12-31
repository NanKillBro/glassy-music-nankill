import i18next from 'i18next';
import { setTheme } from 'mdui/functions/setTheme.js';
import 'mdui/mdui.css';

import { setupFullscreenControls } from '@/fullscreen-lyrics-window/controls';
import { loadI18n, setLanguage, t as i18t } from '@/i18n';
import { registerMediaSource } from '@/utils/audio-line';
import {
  defaultTrustedTypePolicy,
  registerWindowDefaultTrustedTypePolicy,
} from '@/utils/trusted-types';

import {
  createContext,
  forceLoadRendererPlugin,
  forceUnloadRendererPlugin,
  getAllLoadedRendererPlugins,
  getLoadedRendererPlugin,
  loadAllRendererPlugins,
} from './loader/renderer';
import { createCommentsTabController } from './providers/comments-tab';
import { startingPages } from './providers/extracted-data';
import { setupFullscreenLyricsNotice } from './providers/fullscreen-lyrics-notice';
import { isAppOffline, setupOfflineShell } from './providers/offline-shell';
import { setupSongInfo } from './providers/song-info-front';
import { setupVideoSurfaceKeeper } from './providers/video-surface-keeper-front';

import type { MusicPlayer } from '@/types/music-player';
import type { MusicPlayerAppElement } from '@/types/music-player-app-element';
import type { QueueResponse } from '@/types/music-player-desktop-internal';
import type { PluginConfig } from '@/types/plugins';
import type { QueueElement } from '@/types/queue';
import type { SearchBoxElement } from '@/types/search-box-element';

setTheme('dark');

let api: (Element & MusicPlayer) | null = null;
let isPluginLoaded = false;
let isApiLoaded = false;
let isSongInfoAttached = false;
let firstDataLoaded = false;

const PLUGIN_API_READY_RETRY_DELAYS = [300, 800] as const;
const VIDEO_WAIT_TIMEOUT_MS = 5000;
const VIDEO_WAIT_POLL_MS = 250;

registerWindowDefaultTrustedTypePolicy();

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });

const waitForVideoElement = async (
  playerApi: Element,
): Promise<HTMLVideoElement | null> => {
  const find = () =>
    playerApi.querySelector('video') ?? document.querySelector('video');

  const immediate = find();
  if (immediate) return immediate;

  return await new Promise<HTMLVideoElement | null>((resolve) => {
    let settled = false;
    const finish = (el: HTMLVideoElement | null) => {
      if (settled) return;
      settled = true;
      observer.disconnect();
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      resolve(el);
    };

    const observer = new MutationObserver(() => {
      const found = find();
      if (found) finish(found);
    });
    observer.observe(playerApi, { childList: true, subtree: true });

    const pollTimer = window.setInterval(() => {
      const found = find();
      if (found) finish(found);
    }, VIDEO_WAIT_POLL_MS);

    const timeoutTimer = window.setTimeout(() => {
      finish(find());
    }, VIDEO_WAIT_TIMEOUT_MS);
  });
};

const invokePluginOnPlayerApiReady = async (
  id: string,
  plugin: ReturnType<typeof getAllLoadedRendererPlugins>[string],
  playerApi: Element & MusicPlayer,
) => {
  if (typeof plugin.renderer === 'function') return;
  const hook = plugin.renderer?.onPlayerApiReady;
  if (!hook) return;

  const maxAttempts = PLUGIN_API_READY_RETRY_DELAYS.length + 1;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await hook.call(plugin.renderer, playerApi, createContext(id));
      return;
    } catch (error) {
      lastError = error;
      if (attempt < maxAttempts) {
        const delay = PLUGIN_API_READY_RETRY_DELAYS[attempt - 1];
        console.warn(
          `[YTMusic] Plugin "${id}" onPlayerApiReady failed (attempt ${attempt}/${maxAttempts}), retrying in ${delay}ms:`,
          error,
        );
        await sleep(delay);
      }
    }
  }

  console.error(
    `[YTMusic] Plugin "${id}" onPlayerApiReady failed after ${maxAttempts} attempts:`,
    lastError,
  );
};

const registerPlayerApi = (playerApi: Element & MusicPlayer) => {
  if (isSongInfoAttached) return;
  isSongInfoAttached = true;

  // Inject song-info provider
  setupSongInfo(playerApi);
  if (playerApi.getPlayerResponse?.()?.videoDetails?.videoId) {
    firstDataLoaded = true;
  } else {
    const dataLoadedListener = (name: string) => {
      if (!firstDataLoaded && name === 'dataloaded') {
        firstDataLoaded = true;
        playerApi.removeEventListener('videodatachange', dataLoadedListener);
      }
    };
    playerApi.addEventListener('videodatachange', dataLoadedListener);
  }
};

const triggerApiLoaded = async (playerApi: Element & MusicPlayer) => {
  registerPlayerApi(playerApi);
  if (!isPluginLoaded || isApiLoaded) return;
  api = playerApi;
  isApiLoaded = true;
  await onApiLoaded();
};

async function listenForApiLoad() {
  if (!isApiLoaded) {
    const found =
      document.querySelector<Element & MusicPlayer>('#movie_player');
    if (found) {
      await triggerApiLoaded(found);
    }
  }
}

const syncOsAttribute = () => {
  let osType = 'Unknown';
  if (window.electronIs.osx()) {
    osType = 'Macintosh';
  } else if (window.electronIs.windows()) {
    osType = 'Windows';
  } else if (window.electronIs.linux()) {
    osType = 'Linux';
  }
  document.documentElement?.setAttribute('data-os', osType);
};

async function onApiLoaded() {
  // Workaround for macOS traffic lights (re-applied in case YTM replaces <html>)
  syncOsAttribute();

  // Workaround for #2459
  document
    .querySelector('button.video-button.ytmusic-av-toggle')
    ?.addEventListener('click', () =>
      window.dispatchEvent(new Event('resize')),
    );

  window.ipcRenderer.on('peard:previous-video', () => {
    const button =
      document.querySelector<HTMLElement>('.previous-button.ytmusic-player-bar') ??
      document.querySelector<HTMLElement>(
        '.ytmusicPlayerControlsPreviousButton button',
      );
    if (button) {
      button.click();
    } else {
      api?.previousVideo();
    }
  });
  window.ipcRenderer.on('peard:next-video', () => {
    const button =
      document.querySelector<HTMLElement>('.next-button.ytmusic-player-bar') ??
      document.querySelector<HTMLElement>(
        '.ytmusicPlayerControlsNextButton button',
      );
    if (button) {
      button.click();
    } else {
      api?.nextVideo();
    }
  });
  window.ipcRenderer.on('peard:play', (_) => {
    api?.playVideo();
  });
  window.ipcRenderer.on('peard:pause', (_) => {
    api?.pauseVideo();
  });
  window.ipcRenderer.on('peard:toggle-play', (_) => {
    const state = api?.getPlayerState();
    if (state === 2 || state === 5) api?.playVideo();
    else api?.pauseVideo();
  });

  // When another device takes over playback, YouTube stops the player with a
  // heartbeat.stop error and asks whether to switch back. Declining (or
  // auto-dismissing the dialog) leaves isError set, making playVideo() a no-op;
  // re-cueing at the current timestamp clears it without reclaiming playback.
  let pendingMultideviceCleanup: (() => void) | null = null;
  api!.addEventListener('onDetailedError', (error) => {
    if (!('errorCode' in error) || error.errorCode !== 'heartbeat.stop') return;

    pendingMultideviceCleanup?.();

    const recoverIfStillErrored = () => {
      if (!api?.getPlayerStateObject?.().isError) return;
      const videoId = api.getVideoData()?.video_id;
      if (!videoId) return;
      api.cueVideoById(
        videoId,
        api.getCurrentTime(),
        api.getUserPlaybackQualityPreference(),
      );
    };

    const onOverlayClosed = ({ target }: Event) => {
      if (
        !(target instanceof Element) ||
        !target.querySelector('yt-confirm-dialog-renderer')
      ) {
        return;
      }
      cleanup();
      recoverIfStillErrored();
    };

    // Guard against dismiss-multidevice-popup closing the dialog before
    // onDetailedError attaches the iron-overlay-closed listener.
    const fallbackTimer = window.setTimeout(() => {
      const hasOpenConfirmDialog = Array.from(
        document.querySelectorAll<HTMLElement & { opened?: boolean }>(
          'tp-yt-paper-dialog',
        ),
      ).some(
        (dialog) =>
          (dialog.opened || dialog.hasAttribute('opened')) &&
          Boolean(dialog.querySelector('yt-confirm-dialog-renderer')),
      );
      if (hasOpenConfirmDialog) return;
      cleanup();
      recoverIfStillErrored();
    }, 500);

    const cleanup = () => {
      document.removeEventListener('iron-overlay-closed', onOverlayClosed);
      window.clearTimeout(fallbackTimer);
      if (pendingMultideviceCleanup === cleanup) {
        pendingMultideviceCleanup = null;
      }
    };

    pendingMultideviceCleanup = cleanup;
    document.addEventListener('iron-overlay-closed', onOverlayClosed);
  });
  window.ipcRenderer.on('peard:seek-to', (_, t: number) => api!.seekTo(t));
  window.ipcRenderer.on('peard:seek-by', (_, t: number) => api!.seekBy(t));
  window.ipcRenderer.on('peard:shuffle', (_, target?: boolean) => {
    const playerBar = document.querySelector<
      HTMLElement & { queue: { shuffle: () => void } }
    >('ytmusic-player-bar');
    if (playerBar) {
      if (typeof target !== 'boolean' || isShuffled() !== target) {
        playerBar.queue.shuffle();
      }
      return;
    }

    const shuffleButton = document.querySelector<HTMLButtonElement>(
      '.ytmusicPlayerControlsShuffleButton button',
    );
    if (
      shuffleButton &&
      (typeof target !== 'boolean' ||
        (shuffleButton.getAttribute('aria-pressed') === 'true') !== target)
    ) {
      shuffleButton.click();
    }
  });

  const getQueueState = () =>
    document.querySelector<QueueElement>('#queue')?.queue.store.store.getState();

  const isShuffled = () => {
    const stored = getQueueState()?.queue.shuffleEnabled;
    if (typeof stored === 'boolean') {
      return stored;
    }

    const isShuffled =
      document
        .querySelector<HTMLElement>('ytmusic-player-bar')
        ?.attributes.getNamedItem('shuffle-on') ?? null;
    if (isShuffled !== null) {
      return true;
    }

    return (
      document.querySelector<HTMLButtonElement>(
        '.ytmusicPlayerControlsShuffleButton button',
      )?.getAttribute('aria-pressed') === 'true'
    );
  };

  window.ipcRenderer.on('peard:get-shuffle', () => {
    window.ipcRenderer.send('peard:get-shuffle-response', isShuffled());
  });

  window.ipcRenderer.on(
    'peard:update-like',
    (_, status: 'LIKE' | 'DISLIKE' = 'LIKE') => {
      document
        .querySelector<
          HTMLElement & { updateLikeStatus: (status: string) => void }
        >('#like-button-renderer')
        ?.updateLikeStatus(status);
    },
  );
  window.ipcRenderer.on('peard:switch-repeat', (_, repeat = 1) => {
    for (let i = 0; i < repeat; i++) {
      const playerBar = document.querySelector<
        HTMLElement & { onRepeatButtonClick: () => void }
      >('ytmusic-player-bar');
      if (playerBar) {
        playerBar.onRepeatButtonClick();
        continue;
      }
      document
        .querySelector<HTMLButtonElement>(
          '.ytmusicPlayerControlsRepeatButton button',
        )
        ?.click();
    }
  });
  window.ipcRenderer.on('peard:update-volume', (_, volume: number) => {
    const playerBar = document.querySelector<
      HTMLElement & { updateVolume: (volume: number) => void }
    >('ytmusic-player-bar');
    if (playerBar) {
      playerBar.updateVolume(volume);
    } else {
      api?.setVolume(volume);
    }
  });

  const isFullscreen = () => {
    const isFullscreen =
      document
        .querySelector<HTMLElement>('ytmusic-player-bar')
        ?.attributes.getNamedItem('player-fullscreened') ?? null;

    return isFullscreen !== null;
  };

  const clickFullscreenButton = (isFullscreenValue: boolean) => {
    const fullscreen = isFullscreen();
    if (isFullscreenValue === fullscreen) {
      return;
    }

    if (fullscreen) {
      document.querySelector<HTMLElement>('.exit-fullscreen-button')?.click();
    } else {
      document.querySelector<HTMLElement>('.fullscreen-button')?.click();
    }
  };

  window.ipcRenderer.on('peard:get-fullscreen', () => {
    window.ipcRenderer.send('peard:set-fullscreen', isFullscreen());
  });

  window.ipcRenderer.on(
    'peard:click-fullscreen-button',
    (_, fullscreen: boolean | undefined) => {
      clickFullscreenButton(fullscreen ?? false);
    },
  );

  window.ipcRenderer.on('peard:toggle-mute', (_) => {
    document
      .querySelector<HTMLElement & { onVolumeClick: () => void }>(
        'ytmusic-player-bar',
      )
      ?.onVolumeClick();
  });

  window.ipcRenderer.on('peard:get-queue', () => {
    const queue = document.querySelector<QueueElement>('#queue');
    window.ipcRenderer.send('peard:get-queue-response', {
      items: queue?.queue.getItems(),
      autoPlaying: queue?.queue.autoPlaying,
      continuation: queue?.queue.continuation,
    } satisfies QueueResponse);
  });

  window.ipcRenderer.on(
    'peard:add-to-queue',
    (_, videoId: string, queueInsertPosition: string) => {
      const queue = document.querySelector<QueueElement>('#queue');
      const app = document.querySelector<MusicPlayerAppElement>('ytmusic-app');
      if (!app) return;

      const store = queue?.queue.store.store;
      if (!store) return;

      app.networkManager
        .fetch('/music/get_queue', {
          queueContextParams: store.getState().queue.queueContextParams,
          queueInsertPosition,
          videoIds: [videoId],
        })
        .then((result) => {
          if (
            result &&
            typeof result === 'object' &&
            'queueDatas' in result &&
            Array.isArray(result.queueDatas)
          ) {
            const queueItems = store.getState().queue.items;
            const queueItemsLength = queueItems.length ?? 0;
            queue?.dispatch({
              type: 'ADD_ITEMS',
              payload: {
                nextQueueItemId: store.getState().queue.nextQueueItemId,
                index:
                  queueInsertPosition === 'INSERT_AFTER_CURRENT_VIDEO'
                    ? queueItems.findIndex(
                      (it) =>
                        (
                          it.playlistPanelVideoRenderer ||
                          it.playlistPanelVideoWrapperRenderer
                            ?.primaryRenderer.playlistPanelVideoRenderer
                        )?.selected,
                    ) + 1 || queueItemsLength
                    : queueItemsLength,
                items: result.queueDatas
                  .map((it) =>
                    typeof it === 'object' && it && 'content' in it
                      ? it.content
                      : null,
                  )
                  .filter(Boolean),
                shuffleEnabled: false,
                shouldAssignIds: true,
              },
            });
          }
        });
    },
  );
  window.ipcRenderer.on(
    'peard:move-in-queue',
    (_, fromIndex: number, toIndex: number) => {
      const queue = document.querySelector<QueueElement>('#queue');
      queue?.dispatch({
        type: 'MOVE_ITEM',
        payload: {
          fromIndex,
          toIndex,
        },
      });
    },
  );
  window.ipcRenderer.on('peard:remove-from-queue', (_, index: number) => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.dispatch({
      type: 'REMOVE_ITEM',
      payload: index,
    });
  });
  window.ipcRenderer.on('peard:set-queue-index', (_, index: number) => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.dispatch({
      type: 'SET_INDEX',
      payload: index,
    });
  });
  window.ipcRenderer.on('peard:clear-queue', () => {
    const queue = document.querySelector<QueueElement>('#queue');
    queue?.queue.store.store.dispatch({
      type: 'SET_PLAYER_PAGE_INFO',
      payload: { open: false },
    });
    queue?.dispatch({
      type: 'CLEAR',
    });
  });

  window.ipcRenderer.on(
    'peard:search',
    async (_, query: string, params?: string, continuation?: string) => {
      const app = document.querySelector<MusicPlayerAppElement>('ytmusic-app');
      const searchBox =
        document.querySelector<SearchBoxElement>('ytmusic-search-box');

      if (!app || !searchBox) return;

      const result = await app.networkManager.fetch<
        unknown,
        {
          query: string;
          params?: string;
          continuation?: string;
          suggestStats?: unknown;
        }
      >('/search', {
        query,
        params,
        continuation,
        suggestStats: searchBox.getSearchboxStats(),
      });

      window.ipcRenderer.send('peard:search-results', result);
    },
  );

  const video = await waitForVideoElement(api!);
  let audioContext: AudioContext | null = null;
  let audioSource: MediaElementAudioSourceNode | null = null;

  if (video) {
    try {
      // Extensions (e.g. shaders-glassy audioGraph) can capture <video> before onApiLoaded()
      // and publish the shared bus on window.__blyricsAudio; adopt it instead of throwing
      // InvalidStateError from a duplicate createMediaElementSource().
      const existingBus = window.__blyricsAudio;
      if (
        existingBus?.element === video &&
        existingBus.context &&
        existingBus.source
      ) {
        audioContext = existingBus.context;
        audioSource = existingBus.source;
        registerMediaSource(video, audioSource);
      } else {
        audioContext = new AudioContext();
        audioSource = audioContext.createMediaElementSource(video);
        audioSource.connect(audioContext.destination);
        registerMediaSource(video, audioSource);

        // Expose the audio bus for extensions that need to share the player's audio graph
        window.__blyricsAudio = {
          version: 1,
          context: audioContext,
          source: audioSource,
          element: video,
        };
      }
    } catch (error) {
      console.error(
        '[YTMusic] Failed to initialize renderer audio graph:',
        error,
      );
      audioContext = null;
      audioSource = null;
    }
  } else {
    console.error(
      `[YTMusic] Timed out waiting for <video> after ${VIDEO_WAIT_TIMEOUT_MS}ms; skipping audio graph setup`,
    );
  }

  await Promise.allSettled(
    Object.entries(getAllLoadedRendererPlugins()).map(([id, plugin]) =>
      invokePluginOnPlayerApiReady(id, plugin, api!),
    ),
  );

  if (
    firstDataLoaded ||
    Boolean(api?.getPlayerResponse?.()?.videoDetails?.videoId)
  ) {
    document.dispatchEvent(
      new CustomEvent('videodatachange', { detail: { name: 'dataloaded' } }),
    );
  }

  if (video && audioContext && audioSource) {
    const readyAudioContext = audioContext;
    const readyAudioSource = audioSource;
    const audioCanPlayEventDispatcher = () => {
      document.dispatchEvent(
        new CustomEvent('peard:audio-can-play', {
          detail: {
            audioContext: readyAudioContext,
            audioSource: readyAudioSource,
            video,
          },
        }),
      );
    };

    const loadstartListener = () => {
      // Emit "audioCanPlay" for each video
      video.addEventListener('canplaythrough', audioCanPlayEventDispatcher, {
        once: true,
      });
    };

    if (video.readyState === 4 /* HAVE_ENOUGH_DATA (loaded) */) {
      audioCanPlayEventDispatcher();
    } else if (video.readyState > 0) {
      video.addEventListener('canplaythrough', audioCanPlayEventDispatcher, {
        once: true,
      });
    }

    video.addEventListener('loadstart', loadstartListener, { passive: true });
  }

  window.ipcRenderer.send('peard:player-api-loaded');

  // Navigate to "Starting page" unless this load was triggered by an external link
  const skipStartingPage = (
    window as Window & { __glassySkipStartingPage?: boolean }
  ).__glassySkipStartingPage;
  const startingPage: string = window.mainConfig.get('options.startingPage');
  if (
    !isAppOffline() &&
    !skipStartingPage &&
    startingPage &&
    startingPages[startingPage]
  ) {
    document
      .querySelector<MusicPlayerAppElement>('ytmusic-app')
      ?.navigate(startingPages[startingPage]);
  }

  // Remove upgrade button
  if (window.mainConfig.get('options.removeUpgradeButton')) {
    const itemsSelector = 'ytmusic-guide-section-renderer #items';
    let selector = 'ytmusic-guide-entry-renderer:last-child';

    const upgradeBtnIcon = document.querySelector<SVGGElement>(
      'iron-iconset-svg[name="yt-sys-icons"] #\u0079\u006f\u0075\u0074\u0075\u0062\u0065_music_monochrome',
    );
    if (upgradeBtnIcon) {
      const path = upgradeBtnIcon.firstChild as SVGPathElement;
      const data = path.getAttribute('d')!.substring(0, 15);
      selector = `ytmusic-guide-entry-renderer:has(> tp-yt-paper-item > yt-icon path[d^="${data}"])`;
    }

    const styles = document.createElement('style');
    styles.textContent = `${itemsSelector} ${selector} { display: none; }`;

    document.head.appendChild(styles);
  }

  // Hide / Force show like buttons
  const likeButtonsOptions: string = window.mainConfig.get(
    'options.likeButtons',
  );
  if (likeButtonsOptions) {
    const style = document.createElement('style');
    style.textContent = `
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls-buttons.ytmusic-player-bar, #like-button-renderer {
        display: ${likeButtonsOptions === 'hide' ? 'none' : 'inherit'
      } !important;
      }
      ytmusic-player-bar[is-mweb-player-bar-modernization-enabled] .middle-controls.ytmusic-player-bar {
        justify-content: ${likeButtonsOptions === 'hide' ? 'flex-start' : 'space-between'
      } !important;
      }`;

    document.head.appendChild(style);
  }

  // Swap like button order
  if (window.mainConfig.get('options.swapLikeButtonsOrder')) {
    const style = document.createElement('style');
    style.textContent = `
      #like-button-renderer {
        display: inline-flex;
        flex-direction: row-reverse;
      }`;

    document.head.appendChild(style);
  }

  // Hide player-page comments tab (zero overhead when off)
  const commentsTabController = createCommentsTabController();
  if (window.mainConfig.get('options.hideCommentsButton')) {
    commentsTabController.setEnabled(true);
  }
  window.ipcRenderer.on(
    'peard:toggle-comments-button',
    (_: unknown, enabled: boolean) => {
      commentsTabController.setEnabled(Boolean(enabled));
    },
  );

  // Custom Fonts injection
  {
    const fontStyleId = 'glassy-custom-fonts';
    let fontStyle = document.getElementById(fontStyleId) as HTMLStyleElement | null;
    if (!fontStyle) {
      fontStyle = document.createElement('style');
      fontStyle.id = fontStyleId;
      document.head.appendChild(fontStyle);
    }

    const applyCustomFonts = (cfg: {
      youtubeUI: { enabled: boolean; useGoogleFont?: boolean; family: string; size: number; sizeUnit: string; weight: number };
      lyrics: { enabled: boolean; useGoogleFont?: boolean; family: string; size: number; sizeUnit: string; weight: number };
    } | null) => {
      if (!fontStyle) return;
      if (!cfg) {
        fontStyle.textContent = '';
        return;
      }

      const yt = cfg.youtubeUI;
      const ly = cfg.lyrics;

      // Sanitize font family names (strip dangerous chars)
      const sanitize = (s: string) => s.replace(/[<>{};"]/g, '');
      const getGoogleUrl = (fam: string, wght: number) => {
        const name = fam.trim().replace(/ /g, '+');
        return `@import url('https://fonts.googleapis.com/css2?family=${name}:wght@${wght}&display=swap');`;
      };

      let css = '';
      let imports = '';

      if (yt?.enabled) {
        const family = sanitize(yt.family || 'Inter');
        const size = (Number.isFinite(yt.size) && yt.size > 0) ? yt.size : 14;
        const unit = yt.sizeUnit === 'rem' ? 'rem' : 'px';
        const weight = (Number.isFinite(yt.weight) && yt.weight >= 100 && yt.weight <= 900) ? yt.weight : 400;

        if (yt.useGoogleFont) {
          imports += getGoogleUrl(family, weight) + '\n';
        }

        css += `
        /* Custom Font — YouTube Music UI & Song Info */
        yt-formatted-string, input, label, button, h2,
        tp-yt-paper-item, #title, #icon-label,
        .ytmusic-player-bar, .dialog-title, .title,
        .subtitle, .tab-content, .promo-title, [role="text"],
        #blyrics-song-info p {
          font-family: "${family}" !important;
          font-weight: ${weight} !important;
        }

        /* Apply the custom size ONLY to the Song Info text, not global UI */
        #blyrics-song-info p {
          font-size: ${size}${unit} !important;
        }
        `;
      }

      if (ly?.enabled) {
        const family = sanitize(ly.family || 'Satoshi');
        const size = (Number.isFinite(ly.size) && ly.size > 0) ? ly.size : 3;
        const unit = ly.sizeUnit === 'rem' ? 'rem' : 'px';
        const weight = (Number.isFinite(ly.weight) && ly.weight >= 100 && ly.weight <= 900) ? ly.weight : 700;

        if (ly.useGoogleFont) {
          imports += getGoogleUrl(family, weight) + '\n';
        }

        css += `
        /* Custom Font — Lyrics (Better Lyrics) */
        :root {
          --blyrics-font-family: "${family}" !important;
          --blyrics-font-size: ${size}${unit} !important;
          --blyrics-font-weight: ${weight} !important;
          --blyrics-footer-font-family: "${family}" !important;
          --blyrics-footer-font-weight: ${weight} !important;
        }
        `;
      }

      fontStyle.textContent = imports + css;
    };

    // Apply on load
    applyCustomFonts(window.mainConfig.get('options.customFonts'));

    // Listen for live updates from main process
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    window.ipcRenderer.on('peard:custom-fonts-changed', (_: unknown, data: any) => {
      applyCustomFonts(data);
    });
  }
}

const definePearTransElements = () => {
  customElements.define(
    'pear-trans',
    class extends HTMLElement {
      connectedCallback() {
        const key = this.getAttribute('key');
        if (key) {
          const targetHtml = i18t(key);
          (this.innerHTML as string | TrustedHTML) = defaultTrustedTypePolicy
            ? defaultTrustedTypePolicy.createHTML(targetHtml)
            : targetHtml;
        }
      }
    },
  );
};

const preload = async () => {
  await loadI18n();
  await setLanguage(window.mainConfig.get('options.language') ?? 'en');
  window.i18n = {
    t: i18t.bind(i18next),
  };
  definePearTransElements();
};

const main = async () => {
  syncOsAttribute();
  setupOfflineShell();
  await loadAllRendererPlugins();
  setupFullscreenControls();
  setupVideoSurfaceKeeper();
  setupFullscreenLyricsNotice();
  isPluginLoaded = true;

  window.ipcRenderer.on('plugin:unload', async (_event, id: string) => {
    await forceUnloadRendererPlugin(id);
  });
  window.ipcRenderer.on('plugin:enable', async (_event, id: string) => {
    await forceLoadRendererPlugin(id);
    if (api) {
      const plugin = getLoadedRendererPlugin(id);
      if (plugin) {
        await invokePluginOnPlayerApiReady(id, plugin, api);
      }
    }
  });

  window.ipcRenderer.on(
    'config-changed',
    (_event, id: string, newConfig: PluginConfig) => {
      const plugin = getAllLoadedRendererPlugins()[id];
      if (plugin && typeof plugin.renderer !== 'function') {
        plugin.renderer?.onConfigChange?.call(plugin.renderer, newConfig);
      }
    },
  );

  // Wait for complete load of the api
  await listenForApiLoad();

  // Blocks the "Are You Still There?" popup by setting the last active time to Date.now every 15min
  setInterval(() => (window._lact = Date.now()), 900_000);

  // Setup back to front logger
  if (window.electronIs.dev()) {
    window.ipcRenderer.on('log', (_event, log: string) => {
      console.log(JSON.parse(log));
    });
  }
};

const waitForDomContentLoaded = (): Promise<void> =>
  new Promise<void>((resolve) => {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => resolve(), {
        once: true,
      });
    } else {
      resolve();
    }
  });

const attachPlayerObserver = () => {
  if (document.body?.dataset?.os) {
    document.body.dataset.os = navigator.userAgent;
  }

  const handlePlayerFound = (playerApi: Element & MusicPlayer) => {
    observer.disconnect();
    triggerApiLoaded(playerApi).catch((error) => {
      console.error('[YTMusic] Failed to initialize player API:', error);
    });
  };

  const observer = new MutationObserver(() => {
    const playerApi =
      document.querySelector<Element & MusicPlayer>('#movie_player');
    if (playerApi) {
      handlePlayerFound(playerApi);
    }
  });

  const existing =
    document.querySelector<Element & MusicPlayer>('#movie_player');
  if (existing) {
    handlePlayerFound(existing);
    return;
  }

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
};

Promise.all([waitForDomContentLoaded(), preload()]).then(() => {
  attachPlayerObserver();
  return main();
});
