import { Mutex } from 'async-mutex';
import { type BrowserWindow, ipcMain, nativeImage, net } from 'electron';

import * as config from '@/config';
import { native } from '@/native';

import type { GetPlayerResponse } from '@/types/get-player-response';

export enum MediaType {
  /**
   * Audio uploaded by the original artist
   */
  Audio = 'AUDIO',
  /**
   * Official music video uploaded by the original artist
   */
  OriginalMusicVideo = 'ORIGINAL_MUSIC_VIDEO',
  /**
   * Normal video uploaded by a user
   */
  UserGeneratedContent = 'USER_GENERATED_CONTENT',
  /**
   * Podcast episode
   */
  PodcastEpisode = 'PODCAST_EPISODE',
  OtherVideo = 'OTHER_VIDEO',
}

export interface SongInfo {
  title: string;
  alternativeTitle?: string;
  artist: string;
  artistUrl?: string;
  views: number;
  uploadDate?: string;
  imageSrc?: string | null;
  image?: Electron.NativeImage | null;
  isPaused?: boolean;
  songDuration: number;
  elapsedSeconds?: number;
  url?: string;
  album?: string | null;
  videoId: string;
  playlistId?: string;
  mediaType: MediaType;
  tags?: string[];
}

// Grab the native image using the src
export const getImage = async (src: string): Promise<Electron.NativeImage> => {
  const result = await net.fetch(src);
  const output = nativeImage.createFromBuffer(
    Buffer.from(await result.arrayBuffer()),
  );
  if (output.isEmpty() && !src.endsWith('.jpg') && src.includes('.jpg')) {
    // Fix hidden webp files (https://github.com/pear-devs/pear-desktop/issues/315)
    return getImage(src.slice(0, src.lastIndexOf('.jpg') + 4));
  }

  return output;
};

export type ArtworkResolution = 'low' | 'medium' | 'high';

const handleData = async (
  data: GetPlayerResponse,
  win: Electron.BrowserWindow,
): Promise<SongInfo | null> => {
  if (!data) {
    return null;
  }

  // Fill songInfo with empty values
  const songInfo: SongInfo = {
    title: '',
    alternativeTitle: '',
    artist: '',
    artistUrl: '',
    views: 0,
    uploadDate: '',
    imageSrc: '',
    image: null,
    isPaused: undefined,
    songDuration: 0,
    elapsedSeconds: 0,
    url: '',
    album: undefined,
    videoId: '',
    playlistId: '',
    mediaType: MediaType.Audio,
    tags: [],
  } satisfies SongInfo;

  const microformat = data.microformat?.microformatDataRenderer;
  if (microformat) {
    const metadata = native.normalizeTrackMicroformat({
      canonicalUrl: microformat.urlCanonical ?? undefined,
      ownerChannelId:
        microformat.pageOwnerDetails?.externalChannelId ?? undefined,
      alternateTitles: microformat.linkAlternates.map(
        (link) => link.title || '',
      ),
    });
    songInfo.uploadDate = microformat.uploadDate;
    songInfo.url = metadata.url;
    songInfo.playlistId =
      URL.parse(microformat.urlCanonical)?.searchParams?.get('list') ?? '';
    songInfo.artistUrl = metadata.artistUrl ?? '';
    // Used for options.resumeOnStart
    config.set('url', microformat.urlCanonical);
    songInfo.alternativeTitle = metadata.alternativeTitle;
    songInfo.tags = Array.isArray(microformat.tags) ? microformat.tags : [];
  }

  const { videoDetails } = data;
  if (videoDetails) {
    const thumbnailUrl =
      videoDetails.thumbnail?.thumbnails?.at(-1)?.url ?? undefined;
    const podcastTrackingCode = data.responseContext?.serviceTrackingParams
      ?.at(0)
      ?.params?.find((it) => it.key === 'ipcc')?.value;
    const metadata = native.normalizeTrackMetadata({
      title: videoDetails.title || undefined,
      artist: videoDetails.author || undefined,
      ownerName: microformat?.pageOwnerDetails?.name || undefined,
      musicVideoType: videoDetails.musicVideoType ?? undefined,
      podcastParticipantAsArtist: !!config.get(
        'options.usePodcastParticipantAsArtist',
      ),
      podcastTrackingCode: podcastTrackingCode ?? undefined,
      thumbnailUrl,
      artworkResolution: config.get('options.artworkResolution') ?? undefined,
    });
    songInfo.title = metadata.title ?? videoDetails.title;
    songInfo.artist =
      metadata.artist ??
      (metadata.useOwnerName
        ? data.microformat.microformatDataRenderer.pageOwnerDetails.name
        : videoDetails.author);
    songInfo.mediaType = metadata.mediaType;
    songInfo.imageSrc = metadata.imageSrc;
    songInfo.views = Number(videoDetails.viewCount);
    songInfo.songDuration = Number(videoDetails.lengthSeconds);
    songInfo.elapsedSeconds = videoDetails.elapsedSeconds;
    songInfo.isPaused = videoDetails.isPaused;
    songInfo.videoId = videoDetails.videoId;
    songInfo.album = videoDetails.album; // Will be undefined if video exist

    if (
      songInfo.imageSrc &&
      !(await net.fetch(songInfo.imageSrc, { method: 'HEAD' })).ok
    ) {
      songInfo.imageSrc = thumbnailUrl;
    }

    if (songInfo.imageSrc) songInfo.image = await getImage(songInfo.imageSrc);

    win.webContents.send('peard:update-song-info', songInfo);
  }

  return songInfo;
};

export enum SongInfoEvent {
  VideoSrcChanged = 'peard:video-src-changed',
  PlayOrPaused = 'peard:play-or-paused',
  TimeChanged = 'peard:time-changed',
}

// This variable will be filled with the callbacks once they register
export type SongInfoCallback = (
  songInfo: SongInfo,
  event: SongInfoEvent,
) => void;
const callbacks: Set<SongInfoCallback> = new Set();

// This function will allow plugins to register callback that will be triggered when data changes
export const registerCallback = (callback: SongInfoCallback) => {
  callbacks.add(callback);
};

export const unregisterCallback = (callback: SongInfoCallback) => {
  callbacks.delete(callback);
};

const registerProvider = (win: BrowserWindow) => {
  const dataMutex = new Mutex();
  let songInfo: SongInfo | null = null;

  // This will be called when the song-info-front finds a new request with song data
  ipcMain.on('peard:video-src-changed', async (_, data: GetPlayerResponse) => {
    const tempSongInfo = await dataMutex.runExclusive<SongInfo | null>(
      async () => {
        songInfo = await handleData(data, win);
        return songInfo;
      },
    );

    if (tempSongInfo) {
      for (const c of callbacks) {
        c(tempSongInfo, SongInfoEvent.VideoSrcChanged);
      }
    }
  });
  ipcMain.on(
    'peard:play-or-paused',
    async (
      _,
      {
        isPaused,
        elapsedSeconds,
      }: { isPaused: boolean; elapsedSeconds: number },
    ) => {
      const tempSongInfo = await dataMutex.runExclusive<SongInfo | null>(() => {
        if (!songInfo) {
          return null;
        }

        songInfo.isPaused = isPaused;
        songInfo.elapsedSeconds = elapsedSeconds;

        return songInfo;
      });

      if (tempSongInfo) {
        for (const c of callbacks) {
          c(tempSongInfo, SongInfoEvent.PlayOrPaused);
        }
      }
    },
  );

  ipcMain.on('peard:time-changed', async (_, seconds: number) => {
    const tempSongInfo = await dataMutex.runExclusive<SongInfo | null>(() => {
      if (!songInfo) {
        return null;
      }

      songInfo.elapsedSeconds = seconds;

      return songInfo;
    });

    if (tempSongInfo) {
      for (const c of callbacks) {
        c(tempSongInfo, SongInfoEvent.TimeChanged);
      }
    }
  });
};

export function cleanupName(name: string): string {
  return name ? native.cleanupSongName(name) : name;
}

export const setupSongInfo = registerProvider;
