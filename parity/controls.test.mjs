import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { compileFunction } from 'node:vm';

import { native, readOriginal } from './helpers.mjs';

const providerPath = 'src/providers/song-controls.ts';
const originalSource = await readOriginal(providerPath);
const rustSource = await readFile(
  new URL(`../${providerPath}`, import.meta.url),
  'utf8',
);

function compileProvider(source) {
  const body = stripTypeScriptTypes(source)
    .replace(/^import .+$/gm, '')
    .replace('export const getSongControls', 'const getSongControls');
  return compileFunction(`${body}\nreturn getSongControls;`, [
    'ipcMain',
    'LikeType',
    'native',
  ]);
}

const original = compileProvider(originalSource);
const migrated = compileProvider(rustSource);

function createRecorder(provider) {
  const calls = [];
  const listeners = new Map();
  const ipcMain = {
    once(channel, listener) {
      calls.push(['once', channel]);
      listeners.set(channel, listener);
    },
  };
  const win = {
    setFullScreen(value) {
      calls.push(['fullscreen', value]);
    },
    webContents: {
      send(...args) {
        calls.push(['send', ...args]);
        if (args[0] === 'peard:search') {
          listeners.get('peard:search-results')?.({}, { results: [args[1]] });
        }
      },
      sendInputEvent(event) {
        calls.push(['input', event]);
      },
    },
  };
  const controls = provider(
    ipcMain,
    { Like: 'LIKE', Dislike: 'DISLIKE' },
    native,
  )(win);
  return { controls, calls };
}

async function replay(provider, command, args) {
  const { controls, calls } = createRecorder(provider);
  try {
    const returned = await controls[command](...args);
    return { calls, returned };
  } catch (error) {
    return { calls, error: { name: error.name, message: error.message } };
  }
}

test('playback command registry and function arity match upstream', () => {
  const old = createRecorder(original).controls;
  const current = createRecorder(migrated).controls;
  const signatures = (controls) =>
    Object.entries(controls).map(([key, value]) => [key, value.length]);
  assert.deepStrictEqual(signatures(current), signatures(old));
});

test('original and Rust controllers produce the same ordered Electron effects', async () => {
  const commands = Object.keys(createRecorder(original).controls);
  const cases = commands.map((command) => [command, []]);

  for (const command of [
    'seekTo',
    'goBack',
    'goForward',
    'switchRepeat',
    'setVolume',
    'removeSongFromQueue',
    'setQueueIndex',
  ]) {
    for (const arg of [
      undefined,
      null,
      0,
      -0,
      42.5,
      NaN,
      Infinity,
      '42',
      false,
      {},
      [],
      ['junk'],
      ['  '],
      [' -0 '],
      ['0xA'],
      ['0b101'],
      ['\uFEFF2.5'],
      [null],
      [undefined],
      [false],
      [3n],
      [Symbol('bad numeric argument')],
      new Proxy(['8'], {}),
    ]) {
      cases.push([command, [arg]]);
    }
  }

  for (const arg of [
    undefined,
    null,
    true,
    false,
    'true',
    1,
    ['true'],
    ['True'],
    ['false'],
    [true],
    [null],
    [],
    new Proxy(['true'], {}),
  ]) {
    cases.push(['setFullscreen', [arg]], ['shuffle', [arg]]);
  }

  cases.push(
    ['addSongToQueue', ['動画🎶', 'INSERT_AFTER_CURRENT_VIDEO']],
    ['addSongToQueue', [['video-id'], 'INSERT_AT_END']],
    ['addSongToQueue', [[], undefined]],
    ['addSongToQueue', [[null], 'INSERT_AT_END']],
    ['addSongToQueue', [[false], 'INSERT_AT_END']],
    ['moveSongInQueue', [2, 3]],
    ['moveSongInQueue', [['2'], ['3']]],
    ['moveSongInQueue', [[], [-0]]],
    ['moveSongInQueue', [2, undefined]],
    [
      'moveSongInQueue',
      [undefined, [Symbol('second argument is still converted')]],
    ],
    ['search', ['Nhã nhạc 🎵', undefined, 'continuation']],
    ['search', ['query', 'filter']],
    ['search', ['query', null, 'continuation']],
  );

  for (const [index, [command, args]] of cases.entries()) {
    assert.deepStrictEqual(
      await replay(migrated, command, args),
      await replay(original, command, args),
      `case ${index}: ${command}`,
    );
  }
});

test('protocol argument access preserves getters and conversion order', async () => {
  async function run(provider) {
    const reads = [];
    const getArgument = (name, value) => {
      const argument = [];
      Object.defineProperty(argument, 0, {
        get() {
          reads.push(`${name}: get`);
          return {
            valueOf() {
              reads.push(`${name}: convert`);
              return value;
            },
          };
        },
      });
      return argument;
    };
    const result = await replay(provider, 'moveSongInQueue', [
      getArgument('from', 1),
      getArgument('to', 2),
    ]);
    return { ...result, reads };
  }

  assert.deepStrictEqual(await run(migrated), await run(original));
});

test('exceptions raised by protocol argument getters reach the caller', async () => {
  const argument = Object.defineProperty([], 0, {
    get() {
      throw new RangeError('failed to read protocol argument');
    },
  });
  assert.deepStrictEqual(
    await replay(migrated, 'goBack', [argument]),
    await replay(original, 'goBack', [argument]),
  );
});
