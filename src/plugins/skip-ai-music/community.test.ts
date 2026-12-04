import { expect, test } from '@playwright/test';

import { parseCommunityArtists } from './community';
import { shouldSkipTrack } from './match';
import { defaultConfig } from './types';

test('parses the current Zoundhub directory format', () => {
  expect(
    parseCommunityArtists({
      reference_year: 2026,
      total: 2,
      artists: [
        { name: ' Band A ', sh_score: 93.2, rating: 5, zscore: 0.69 },
        { name: 'Band B', sh_score: 89.9 },
      ],
    }),
  ).toEqual([
    { name: 'Band A', score: 93.2 },
    { name: 'Band B', score: 89.9 },
  ]);
});

test('retains support for legacy arrays and wrapped lists', () => {
  const artists = [
    { name: 'Legacy Band', submithub_score: 95 },
    { name: 'Numeric Score', submithub_score: '91.5' },
  ];
  const expected = [
    { name: 'Legacy Band', score: 95 },
    { name: 'Numeric Score', score: 91.5 },
  ];

  expect(parseCommunityArtists(artists)).toEqual(expected);
  expect(parseCommunityArtists({ artists })).toEqual(expected);
});

test('prefers the current score field over a legacy score', () => {
  expect(
    parseCommunityArtists([
      { name: 'Band', sh_score: 42, submithub_score: 99 },
      { name: 'Legacy Fallback', sh_score: null, submithub_score: 92 },
    ]),
  ).toEqual([
    { name: 'Band', score: 42 },
    { name: 'Legacy Fallback', score: 92 },
  ]);
});

test('ignores removed artists and invalid names', () => {
  expect(
    parseCommunityArtists([
      { name: 'Removed', sh_score: 100, removed: true },
      { name: '', sh_score: 100 },
      { name: '   ', sh_score: 100 },
      { name: 42, sh_score: 100 },
      { sh_score: 100 },
      null,
      'Band',
      { name: 'Valid Band', sh_score: 99 },
    ]),
  ).toEqual([{ name: 'Valid Band', score: 99 }]);
});

test('ignores missing, invalid, and out-of-range scores', () => {
  const invalidScores = [
    null,
    undefined,
    '',
    '   ',
    'unknown',
    true,
    false,
    [],
    {},
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1,
    101,
  ];

  expect(
    parseCommunityArtists(
      invalidScores.map((score) => ({ name: 'Unscored', sh_score: score })),
    ),
  ).toEqual([]);
});

test('preserves percentage boundaries and numeric strings', () => {
  expect(
    parseCommunityArtists([
      { name: 'Zero', sh_score: 0 },
      { name: 'Maximum', sh_score: 100 },
      { name: 'Numeric String', sh_score: ' 93.2 ' },
    ]),
  ).toEqual([
    { name: 'Zero', score: 0 },
    { name: 'Maximum', score: 100 },
    { name: 'Numeric String', score: 93.2 },
  ]);
});

test('rejects unsupported response shapes', () => {
  for (const data of [null, undefined, 'error', 42, {}, { artists: {} }, []]) {
    expect(parseCommunityArtists(data)).toEqual([]);
  }
});

test('current scores retain the configured threshold and allowlist behavior', () => {
  const artists = parseCommunityArtists({
    artists: [
      { name: 'High Score', sh_score: 93.2 },
      { name: 'At Threshold', sh_score: 90 },
      { name: 'Low Score', sh_score: 89.9 },
      { name: 'No Score', sh_score: null },
    ],
  });
  const communityArtists = artists
    .filter(({ score }) => score >= defaultConfig.communityMinScore)
    .map(({ name }) => name);

  expect(communityArtists).toEqual(['High Score', 'At Threshold']);
  for (const artist of communityArtists) {
    expect(
      shouldSkipTrack(
        { artist, title: 'Track' },
        defaultConfig,
        communityArtists,
      ),
    ).toMatchObject({ skip: true, reason: 'community-artist' });
  }
  expect(
    shouldSkipTrack(
      { artist: 'High Score', title: 'Track' },
      { ...defaultConfig, allowedArtists: ['High Score'] },
      communityArtists,
    ),
  ).toMatchObject({ skip: false, reason: 'allowed-artist' });
  expect(
    shouldSkipTrack(
      { artist: 'Low Score', title: 'Track' },
      defaultConfig,
      communityArtists,
    ).skip,
  ).toBe(false);
});
