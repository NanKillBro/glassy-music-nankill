import { createRequire } from 'node:module';
import { join } from 'node:path';

import { app } from 'electron';

import type { MediaType } from '@/providers/song-info';

interface PlaybackControlEffect {
  channel?: string;
  args: unknown[];
  fullscreen?: boolean;
  openSearchBox?: boolean;
  replyChannel?: string;
}

interface NativeAddon {
  planPlaybackControl(
    command: string,
    args: unknown[],
  ): PlaybackControlEffect | null | undefined;
  cleanupSongName(name: string): string;
  normalizeTrackMetadata(input: {
    title?: string;
    artist?: string;
    ownerName?: string;
    musicVideoType?: string;
    podcastParticipantAsArtist: boolean;
    podcastTrackingCode?: string;
    thumbnailUrl?: string;
    artworkResolution?: string;
  }): {
    title?: string;
    artist?: string;
    useOwnerName: boolean;
    mediaType: MediaType;
    imageSrc?: string;
  };
  normalizeTrackMicroformat(input: {
    canonicalUrl?: string;
    ownerChannelId?: string;
    alternateTitles: string[];
  }): { url?: string; artistUrl?: string; alternativeTitle?: string };
  discordActivity(input: {
    title: string;
    artist: string;
    album?: string;
    alternativeTitle?: string;
    firstTag?: string;
    url?: string;
    isPaused: boolean;
    includePlayButton: boolean;
    hideGitHubButton: boolean;
    hideDurationLeft: boolean;
    songDuration: number;
    elapsedSeconds?: number;
    nowMs: number;
  }): {
    title: string;
    artist: string;
    album?: string;
    details: string;
    state: string;
    largeImageText?: string;
    buttons?: { label: string; url: string }[];
    startTimestamp?: number;
    endTimestamp?: number;
  };
  discordUpdate(input: {
    hasPrevious: boolean;
    songChanged: boolean;
    pauseChanged: boolean;
    oldElapsedSeconds: number;
    elapsedSeconds: number;
    nowMs: number;
    lastProgressUpdate: number;
    throttleMs: number;
  }): { mode: 'immediate' | 'throttled' | 'scheduled'; delayMs: number };
  discordClearDelay(
    isPaused: boolean,
    enabled: boolean,
    timeoutMs: number,
  ): number | null | undefined;
  scrobblePlan(input: {
    isTimeChanged: boolean;
    isPaused: boolean;
    scrobbleOtherMedia: boolean;
    mediaType: string;
    duration: number;
    elapsedSeconds: number;
  }): { clearTimer: boolean; nowPlaying: boolean; delayMs?: number | null };
  shouldSkipAiTrack(input: {
    artist: string;
    title: string;
    allowedArtists: string[];
    blockedArtists: string[];
    blockedKeywords: { value: string; matched: string }[];
    blockedSongs: {
      artist: string;
      title: string;
      originalArtist: string;
      originalTitle: string;
    }[];
    communityArtists: string[];
    useCommunityList: boolean;
    skipCommonKeywords: boolean;
  }): {
    skip: boolean;
    matched?: string | null;
    reason?: string | null;
  };
  sortSponsorSegments(segments: [number, number][]): [number, number][];
  crossfadeEqualPowerCurve(peak: number, direction: 'in' | 'out'): number[];
  crossfadeLinearCurve(from: number, to: number): number[];
  crossfadeMusicalCurve(
    peak: number,
    direction: 'in' | 'out',
    fadeScaling: string | number,
  ): number[];
}

const addonPath = join(
  app.isPackaged ? process.resourcesPath : import.meta.dirname,
  'glassy-native.node',
);

export const native = createRequire(import.meta.url)(addonPath) as NativeAddon;
