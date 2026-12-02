import { ActivityType } from 'discord-api-types/v10';

import { native } from '@/native';

import type { DiscordPluginConfig } from './index';
import type { SongInfo } from '@/providers/song-info';
import type { SetActivity } from '@xhayper/discord-rpc/dist/structures/ClientUser';

export function buildDiscordActivity(
  songInfo: SongInfo,
  config: DiscordPluginConfig,
): SetActivity {
  const activity = native.discordActivity({
    title: songInfo.title ?? '',
    artist: songInfo.artist ?? '',
    album: songInfo.album ?? undefined,
    alternativeTitle: songInfo.alternativeTitle ?? undefined,
    firstTag: songInfo.tags?.at(0) ?? undefined,
    url: songInfo.url ?? undefined,
    isPaused: Boolean(songInfo.isPaused),
    includePlayButton: Boolean(config.playOnYouTubeMusic),
    hideGitHubButton: Boolean(config.hideGitHubButton),
    hideDurationLeft: Boolean(config.hideDurationLeft),
    songDuration: songInfo.songDuration,
    elapsedSeconds:
      typeof songInfo.elapsedSeconds === 'number'
        ? songInfo.elapsedSeconds
        : undefined,
    nowMs: Date.now(),
  });

  // The original provider shares this mutable object with other callbacks.
  if (songInfo.title && songInfo.title !== activity.title) {
    songInfo.title = activity.title;
  }
  if (songInfo.artist && songInfo.artist !== activity.artist) {
    songInfo.artist = activity.artist;
  }
  if (activity.album != null && activity.album !== songInfo.album) {
    songInfo.album = activity.album;
  }

  const payload: SetActivity = {
    type: ActivityType.Listening,
    statusDisplayType: config.statusDisplayType,
    details: activity.details,
    detailsUrl: songInfo.url ?? undefined,
    state: activity.state,
    stateUrl: songInfo.artistUrl,
    largeImageKey: songInfo.imageSrc ?? undefined,
    largeImageText: activity.largeImageText ?? undefined,
    buttons: activity.buttons ?? undefined,
  };

  if (activity.startTimestamp != null) {
    payload.startTimestamp = activity.startTimestamp;
    payload.endTimestamp = activity.endTimestamp;
  }

  return payload;
}
