import assert from 'node:assert/strict';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';

import { native, readOriginal } from './helpers.mjs';

const moduleText = stripTypeScriptTypes(
  readOriginal('src/plugins/sponsorblock/segments.ts')
    .replace(/^import .*?;\r?\n/m, '')
    .replace(/^export /gm, ''),
  { mode: 'transform' },
);
const reference = new Function(`${moduleText}\nreturn { sortSegments };`)();

const cases = [
  [[ [0, 3], [7, 8], [5, 6] ], [[0, 3], [5, 6], [7, 8]]],
  [[[0, 5], [6, 8], [4, 6]], [[0, 8]]],
  [[[0, 6], [7, 8], [4, 6]], [[0, 6], [7, 8]]],
  [[[3, 5], [1, 3], [5, 9]], [[1, 9]]],
  [[], []],
];

for (const [input, expected] of cases) {
  test(`SponsorBlock segment parity: ${JSON.stringify(input)}`, () => {
    assert.deepEqual(reference.sortSegments(structuredClone(input)), expected);
    assert.deepEqual(native.sortSponsorSegments(structuredClone(input)), expected);
  });
}
