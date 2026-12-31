export type BetterLyricsEngine = 'old' | 'new';

export const DEFAULT_BETTER_LYRICS_ENGINE: BetterLyricsEngine = 'old';

export function normalizeBetterLyricsEngine(
  value: unknown,
): BetterLyricsEngine {
  return value === 'new' ? 'new' : 'old';
}

export function isNewBetterLyricsEngine(value: unknown): boolean {
  return normalizeBetterLyricsEngine(value) === 'new';
}

export function betterLyricsExtensionFolder(
  value: unknown,
): 'bl-dev' | 'bl-gpu' {
  return isNewBetterLyricsEngine(value) ? 'bl-gpu' : 'bl-dev';
}
