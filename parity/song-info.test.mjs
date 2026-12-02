import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

import { native, readOriginal } from './helpers.mjs';

const sourcePath = 'src/providers/song-info.ts';
const original = readOriginal(sourcePath);
const migrated = readFileSync(
  new URL(`../${sourcePath}`, import.meta.url),
  'utf8',
);

function loadProvider(source, options = {}) {
  const calls = [];
  const net = {
    async fetch(url, init) {
      const method = init?.method ?? 'GET';
      calls.push(['fetch', method, url]);
      return {
        ok: method !== 'HEAD' || !options.rejectArtworkHead,
        arrayBuffer: () => new TextEncoder().encode(url).buffer,
      };
    },
  };
  const nativeImage = {
    createFromBuffer(buffer) {
      const url = buffer.toString();
      calls.push(['image', url]);
      return {
        url,
        isEmpty: () => url.endsWith('.jpg.gif') && !!options.retryHiddenWebp,
      };
    },
  };
  const config = {
    get: (key) => options[key],
    set: (...args) => calls.push(['persist', ...args]),
  };
  const win = {
    webContents: {
      send: (channel, song) => {
        // Electron's native image is represented here by the URL that made it.
        const payload = {
          ...song,
          image: song.image && { url: song.image.url },
        };
        calls.push(['send', channel, payload]);
      },
    },
  };

  const declaration = source.indexOf('export enum MediaType');
  assert.notEqual(declaration, -1);
  const moduleText = stripTypeScriptTypes(
    source.slice(declaration).replace(/^export /gm, ''),
    { mode: 'transform' },
  );
  const provider = new Function(
    'native',
    'nativeImage',
    'net',
    'config',
    `${moduleText}\nreturn { cleanupName, handleData };`,
  )(native, nativeImage, net, config);
  return { provider, calls, win };
}

test('track and download title cleanup matches the pinned TypeScript', () => {
  const before = loadProvider(original).provider;
  const after = loadProvider(migrated).provider;
  const names = [
    undefined,
    null,
    '',
    'NameVEVO',
    'Artiste\ufeff- topic',
    'Artiste- TOPIC',
    'ArtisteVEVO - Topic',
    'Bài hát [OFFICIAL MUSIC VIDEO] (Live)',
    '曲 |official lyrics| 版',
    'First (Official Video) Second (Official Video)',
    'Bản nhạc (Audio Video)',
    'Track [Visualizer]',
    'Track (Performance Video)',
    'Track [Clip Official]',
    'Track (Video Version)',
    'Track [HQ\u00a0audio]',
    'Track [4K upgrade]',
    'Track\u0085(Live)',
    'Track (Live)\n',
    'Track (official\nvideo)',
    'Track (official\rvideo)',
    'Track (official\u2028video)',
    'Track (official\u2029video)',
    'Track [LIVE] extra',
    'Track [Officıal]',
    'Song\u0000 🎵 (Live)',
    'Track\ud800 (4K)',
    'Track\udfff (official🏝️)',
  ];
  for (const name of names) {
    assert.equal(
      after.cleanupName(name),
      before.cleanupName(name),
      JSON.stringify(name),
    );
  }
});

function response({ details = {}, microformat = {}, tracking = '1' } = {}) {
  return {
    microformat: {
      microformatDataRenderer: {
        urlCanonical:
          'https://music.youtube.com/watch?v=id&list=%E9%9B%A8+%2B&list=second',
        pageOwnerDetails: {
          name: 'Artist - Topic',
          externalChannelId: 'UC-artist',
        },
        linkAlternates: [
          {},
          { title: '' },
          { title: '別の曲名🎵' },
          { title: 'ignored' },
        ],
        uploadDate: '2024-01-01',
        tags: ['音楽', 'Música'],
        ...microformat,
      },
    },
    responseContext: {
      serviceTrackingParams: [
        {
          params: [
            { key: 'ignored', value: '1' },
            { key: 'ipcc', value: tracking },
          ],
        },
        { params: [{ key: 'ipcc', value: tracking === '0' ? '1' : '0' }] },
      ],
    },
    videoDetails: {
      title: 'Bài hát [Official Music Video] (Live)',
      author: 'ParticipantVEVO',
      viewCount: '0x20',
      lengthSeconds: '90.5',
      elapsedSeconds: 0,
      isPaused: false,
      videoId: 'id',
      album: 'Álbum',
      musicVideoType: 'MUSIC_VIDEO_TYPE_ATV',
      thumbnail: {
        thumbnails: [
          { url: 'https://art.example/lower.jpg' },
          { url: 'https://art.example/hq720.jpg=w256-h256-no_ii?query' },
        ],
      },
      ...details,
    },
  };
}

const metadataCases = [
  ['missing player response', null],
  ['empty player response', {}],
  ['audio and medium artwork', response()],
  ['missing video data', { ...response(), videoDetails: undefined }],
  [
    'official video and low artwork',
    response({
      details: { musicVideoType: 'MUSIC_VIDEO_TYPE_OMV' },
    }),
    { 'options.artworkResolution': 'low' },
  ],
  [
    'user video and high artwork',
    response({
      details: { musicVideoType: 'MUSIC_VIDEO_TYPE_UGC' },
    }),
    { 'options.artworkResolution': 'high' },
  ],
  [
    'podcast with owner credit',
    response({
      details: { musicVideoType: 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' },
    }),
  ],
  [
    'podcast with participant credit',
    response({
      details: { musicVideoType: 'MUSIC_VIDEO_TYPE_PODCAST_EPISODE' },
    }),
    { 'options.usePodcastParticipantAsArtist': true },
  ],
  [
    'unknown video type credited to owner without tracking',
    response({
      details: { musicVideoType: undefined },
      tracking: null,
    }),
  ],
  [
    'unknown video type credited to participant',
    response({
      details: { musicVideoType: '' },
      tracking: '0',
    }),
  ],
  [
    'missing optional fields, empty names, null album, and invalid views',
    response({
      details: {
        title: '',
        author: null,
        album: null,
        thumbnail: undefined,
        viewCount: 'unknown',
      },
      microformat: {
        urlCanonical: undefined,
        pageOwnerDetails: undefined,
        linkAlternates: [],
        tags: null,
      },
    }),
  ],
  [
    'empty artwork URL after query removal',
    response({
      details: { thumbnail: { thumbnails: [{ url: '?query_only' }] } },
    }),
  ],
  [
    'original artwork fallback and hidden WebP repair',
    response({
      details: {
        thumbnail: {
          thumbnails: [{ url: 'https://art.example/default.jpg.gif' }],
        },
      },
    }),
    { rejectArtworkHead: true, retryHiddenWebp: true },
  ],
  [
    'metadata retains a malformed JavaScript UTF-16 sequence',
    response({
      details: {
        title: '\ud800 (live)',
        author: '\u0000',
        thumbnail: undefined,
      },
      microformat: {
        urlCanonical: 'bad\ud800&fragment',
        pageOwnerDetails: { externalChannelId: '\udfff' },
        linkAlternates: [{ title: '🎵\ud800' }],
      },
    }),
  ],
];

for (const [label, input, options] of metadataCases) {
  test(`track metadata replay: ${label}`, async () => {
    const before = loadProvider(original, options);
    const after = loadProvider(migrated, options);
    const expected = await before.provider.handleData(input, before.win);
    const actual = await after.provider.handleData(input, after.win);
    const portable = (song) =>
      song?.image ? { ...song, image: { url: song.image.url } } : song;
    assert.deepEqual(portable(actual), portable(expected));
    assert.deepEqual(after.calls, before.calls);
  });
}
