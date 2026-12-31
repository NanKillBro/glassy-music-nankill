import is from 'electron-is';

import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import { sortSegments } from './segments';

import type { Segment, SkipSegment, SponsorBlockSkipPayload } from './types';
import type { GetPlayerResponse } from '@/types/get-player-response';
import type { MusicPlayer } from '@/types/music-player';

export type SponsorBlockPluginConfig = {
  enabled: boolean;
  apiURL: string;
  categories: (
    | 'sponsor'
    | 'intro'
    | 'outro'
    | 'interaction'
    | 'selfpromo'
    | 'music_offtopic'
  )[];
};

const MAX_CACHE_ENTRIES = 50;
const FETCH_TIMEOUT_MS = 5000;

const getPlayerVideo = (): HTMLVideoElement | null =>
  document.querySelector<HTMLVideoElement>('#movie_player video') ??
  document.querySelector<HTMLVideoElement>(
    'video.video-stream.html5-main-video',
  );

let currentSegments: Segment[] = [];
let currentVideoId: string | null = null;
let crossfadeTransitionActive = false;
let boundVideo: HTMLVideoElement | null = null;
let activePlayerApi: MusicPlayer | null = null;

const getCurrentVideoId = (): string | null => {
  try {
    const id = activePlayerApi?.getVideoData?.()?.video_id;
    if (id) return id;
  } catch {
    // Ignore
  }
  return null;
};

const applySkip = (target: HTMLVideoElement | null) => {
  if (!target || crossfadeTransitionActive || !currentSegments.length) return;
  const activeId = getCurrentVideoId();
  if (activeId && currentVideoId && activeId !== currentVideoId) return;

  for (const segment of currentSegments) {
    if (
      target.currentTime >= segment[0] &&
      target.currentTime < segment[1] - 0.25
    ) {
      target.currentTime = segment[1];
      if (window.electronIs.dev()) {
        console.log('SponsorBlock: skipping segment', segment);
      }
      break;
    }
  }
};

const resetSegments = () => {
  currentSegments = [];
};

const timeUpdateListener = (e: Event) => {
  if (e.target instanceof HTMLVideoElement) {
    applySkip(e.target);
  }
};

const bindVideo = (video: HTMLVideoElement | null) => {
  if (!video || video === boundVideo) return;
  if (boundVideo) {
    boundVideo.removeEventListener('timeupdate', timeUpdateListener);
    boundVideo.removeEventListener('emptied', resetSegments);
  }
  boundVideo = video;
  video.addEventListener('timeupdate', timeUpdateListener);
  // Reset segments on song end
  video.addEventListener('emptied', resetSegments);
};

const onVideoDataChange = (e: Event) => {
  const customEvent = e as CustomEvent<{
    videoData?: { videoId?: string; isUpcoming?: boolean };
  }>;
  if (customEvent.detail?.videoData?.isUpcoming) return;
  const videoId = customEvent.detail?.videoData?.videoId;
  if (videoId && videoId !== currentVideoId) {
    currentVideoId = videoId;
    currentSegments = [];
  }
  bindVideo(getPlayerVideo());
};

const onCrossfadeTransitionActive = (e: Event) => {
  const detail = (e as CustomEvent<{ active?: boolean }>).detail;
  const nextActive = Boolean(detail?.active);
  crossfadeTransitionActive = nextActive;
  if (!nextActive) {
    applySkip(getPlayerVideo());
  }
};

export default createPlugin({
  name: () => t('plugins.sponsorblock.name'),
  description: () => t('plugins.sponsorblock.description'),
  restartNeeded: true,
  config: {
    enabled: true,
    apiURL: 'https://sponsor.ajay.app',
    categories: [
      'sponsor',
      'intro',
      'outro',
      'interaction',
      'selfpromo',
      'music_offtopic',
    ] as SponsorBlockPluginConfig['categories'],
  },
  backend: {
    async start({ getConfig, ipc }) {
      const config = await getConfig();
      const { apiURL, categories } = config;

      const cache = new Map<string, Segment[]>();
      const inFlight = new Map<string, Promise<Segment[]>>();

      const setCached = (videoId: string, segments: Segment[]) => {
        cache.delete(videoId);
        cache.set(videoId, segments);
        while (cache.size > MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cache.delete(oldest);
        }
      };

      const fetchSegments = async (videoId: string): Promise<Segment[]> => {
        if (!videoId) return [];

        const cached = cache.get(videoId);
        if (cached) {
          setCached(videoId, cached);
          return cached;
        }

        const existing = inFlight.get(videoId);
        if (existing) return existing;

        const sponsorBlockURL = `${apiURL}/api/skipSegments?videoID=${encodeURIComponent(
          videoId,
        )}&categories=${JSON.stringify(categories)}`;

        const request = (async (): Promise<Segment[]> => {
          try {
            const resp = await fetch(sponsorBlockURL, {
              method: 'GET',
              headers: {
                'Content-Type': 'application/json',
              },
              redirect: 'follow',
              signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            if (resp.status === 404) {
              setCached(videoId, []);
              return [];
            }
            if (resp.status !== 200) {
              return [];
            }

            const raw = (await resp.json()) as SkipSegment[];
            const segments = sortSegments(
              raw.map((submission) => submission.segment),
            );
            setCached(videoId, segments);
            return segments;
          } catch (error) {
            if (is.dev()) {
              console.log('error on sponsorblock request:', error);
            }
            return [];
          } finally {
            inFlight.delete(videoId);
          }
        })();

        inFlight.set(videoId, request);
        return request;
      };

      // Shared cached lookup so crossfade can resolve current/next track
      // segments ahead of time without duplicating SponsorBlock API requests.
      ipc.handle('sponsorblock:get-segments', (videoId: string) =>
        fetchSegments(videoId),
      );

      ipc.on('peard:video-src-changed', async (data: GetPlayerResponse) => {
        const videoId = data?.videoDetails?.videoId;
        if (!videoId) return;
        const segments = await fetchSegments(videoId);
        ipc.send('sponsorblock-skip', {
          videoId,
          segments,
        } satisfies SponsorBlockSkipPayload);
      });
    },
    stop({ ipc }) {
      ipc.removeHandler('sponsorblock:get-segments');
    },
  },
  renderer: {
    start({ ipc }) {
      ipc.on(
        'sponsorblock-skip',
        (payload: SponsorBlockSkipPayload | Segment[]) => {
          if (Array.isArray(payload)) {
            currentSegments = payload;
          } else {
            const activeId = getCurrentVideoId();
            if (activeId && payload.videoId !== activeId) return;
            currentVideoId = payload.videoId;
            currentSegments = payload.segments;
          }
          const video = getPlayerVideo();
          bindVideo(video);
          if (video && !video.paused) {
            applySkip(video);
          }
        },
      );
    },
    onPlayerApiReady(playerApi: MusicPlayer) {
      activePlayerApi = playerApi;
      currentVideoId = getCurrentVideoId();
      const video = getPlayerVideo();
      bindVideo(video);
      document.addEventListener('videodatachange', onVideoDataChange);
      document.addEventListener(
        'crossfade:transition-active',
        onCrossfadeTransitionActive,
      );
      if (video && !video.paused) {
        applySkip(video);
      }
    },
    stop() {
      document.removeEventListener('videodatachange', onVideoDataChange);
      document.removeEventListener(
        'crossfade:transition-active',
        onCrossfadeTransitionActive,
      );
      if (boundVideo) {
        boundVideo.removeEventListener('timeupdate', timeUpdateListener);
        boundVideo.removeEventListener('emptied', resetSegments);
        boundVideo = null;
      }
      activePlayerApi = null;
      currentVideoId = null;
      currentSegments = [];
      crossfadeTransitionActive = false;
    },
  },
});
