export type ScoredArtist = {
  name: string;
  score: number;
};

type CommunityArtistEntry = {
  name?: unknown;
  removed?: unknown;
  sh_score?: unknown;
  submithub_score?: unknown;
};

export const parseCommunityArtists = (data: unknown): ScoredArtist[] => {
  const artists: ScoredArtist[] = [];

  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!entry || typeof entry != 'object') {
        continue;
      }

      const item = entry as CommunityArtistEntry;
      if (item.removed || typeof item.name != 'string' || !item.name.trim()) {
        continue;
      }

      const score = item.sh_score ?? item.submithub_score;
      if (
        typeof score != 'number' &&
        (typeof score != 'string' || !score.trim())
      ) {
        continue;
      }

      const value = Number(score);
      if (!Number.isFinite(value) || value < 0 || value > 100) {
        continue;
      }

      artists.push({ name: item.name.trim(), score: value });
    }
    return artists;
  }

  if (data && typeof data == 'object') {
    const record = data as { artists?: unknown };
    if (Array.isArray(record.artists)) {
      return parseCommunityArtists(record.artists);
    }
  }

  return artists;
};
