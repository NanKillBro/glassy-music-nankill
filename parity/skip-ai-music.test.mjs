import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

import { native, readOriginal } from './helpers.mjs';

const keywords = [
  'ai cover',
  'ai generated',
  'ai remix',
  'ai version',
  'nightcore',
  'sped up',
  'suno',
  'udio',
];
const sourcePath = 'src/plugins/skip-ai-music/match.ts';
const original = readOriginal(sourcePath);
const current = readFileSync(new URL(`../${sourcePath}`, import.meta.url), 'utf8');

function loadMatcher(source) {
  const moduleText = stripTypeScriptTypes(
    source
      .replace(/^import .*?;\r?\n/m, '')
      .replace(/^export /gm, ''),
    { mode: 'transform' },
  );
  return new Function(
    'COMMON_AI_KEYWORDS',
    `${moduleText}\nreturn { shouldSkipTrack, buildCommunityArtistSet };`,
  )(keywords);
}

const before = loadMatcher(original);
const after = loadMatcher(current);

function config(overrides = {}) {
  return {
    allowedArtists: [],
    blockedArtists: [],
    blockedKeywords: [],
    blockedSongs: [],
    dislikeOnSkip: false,
    enabled: true,
    skipCommonKeywords: false,
    useCommunityList: true,
    communityMinScore: 90,
    ...overrides,
  };
}

function rustInput(input, settings, communityArtists = []) {
  const normalize = (value) => value.normalize('NFKC');
  const communitySet = before.buildCommunityArtistSet(communityArtists);
  return {
    artist: normalize(input.artist || ''),
    title: normalize(input.title || ''),
    allowedArtists: settings.allowedArtists.map(normalize),
    blockedArtists: settings.blockedArtists.map(normalize),
    blockedKeywords: settings.blockedKeywords.map((value) => ({
      value: normalize(value),
      matched: value,
    })),
    blockedSongs: settings.blockedSongs.map(({ artist, title }) => ({
      artist: normalize(artist),
      title: normalize(title),
      originalArtist: artist,
      originalTitle: title,
    })),
    communityArtists: [...communitySet],
    useCommunityList: settings.useCommunityList,
    skipCommonKeywords: settings.skipCommonKeywords,
  };
}

const cases = [
  ['allowed artists override every skip rule', { artist: 'Fake AI Band feat. Host', title: 'AI cover' }, config({ allowedArtists: ['Fake AI Band'], blockedArtists: ['Fake AI Band'], blockedKeywords: ['AI cover'], skipCommonKeywords: true })],
  ['artist names use whole-name matches', { artist: 'Princess Nokia', title: 'Mine' }, config({ blockedArtists: ['Prince'] })],
  ['featured artists can be blocked', { artist: 'Real Artist feat. Fake AI Band', title: 'Collab' }, config({ blockedArtists: ['Fake AI Band'] })],
  ['artist bylines remove channel metadata', { artist: 'Slop Studio • Topic', title: 'Track' }, config(), ['Slop Studio']],
  ['blocked songs match featured artist tokens', { artist: 'Original feat. Someone', title: 'Cover Song' }, config({ blockedSongs: [{ artist: 'Original', title: 'Cover Song' }] })],
  ['artist-specific blocked songs allow covers', { artist: 'Someone Else', title: 'Cover Song' }, config({ blockedSongs: [{ artist: 'Original', title: 'Cover Song' }] })],
  ['title-only blocked songs match any artist', { artist: 'Anyone', title: 'Cover Song' }, config({ blockedSongs: [{ artist: '', title: 'Cover Song' }] })],
  ['keywords respect whole-phrase boundaries', { artist: 'Band', title: 'Afterpiece sped up' }, config({ blockedKeywords: ['after', 'sped up'] })],
  ['common keywords are opt-in', { artist: 'Band', title: 'Love (AI Cover)' }, config({ skipCommonKeywords: false })],
  ['common keywords can skip titles', { artist: 'Band', title: 'Love (AI Cover)' }, config({ skipCommonKeywords: true })],
  ['NFKC names match their compatibility forms', { artist: 'ＡＩ　Ｂａｎｄ', title: 'Song' }, config({ blockedArtists: ['AI Band'] })],
  ['separator splitting supports multilingual names', { artist: 'First & Second vs. Third', title: 'Song' }, config({ blockedArtists: ['Third'] })],
  ['configured keyword text is preserved for the result', { artist: 'Band', title: 'Song Remix' }, config({ blockedKeywords: ['Ｒｅｍｉｘ'] })],
];

for (const [name, input, settings, communityArtists] of cases) {
  test(`skip matching parity: ${name}`, () => {
    const expected = before.shouldSkipTrack(input, settings, communityArtists);
    const currentResult = after.shouldSkipTrack(input, settings, communityArtists);
    const nativeResult = native.shouldSkipAiTrack(
      rustInput(input, settings, communityArtists),
    );
    assert.deepEqual(currentResult, expected);
    assert.deepEqual(nativeResult, expected);
  });
}
