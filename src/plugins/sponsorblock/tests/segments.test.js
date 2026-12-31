import { test, expect } from '@playwright/test';

import { computeEffectiveBounds, sortSegments } from '../segments';

test('Segment sorting', () => {
  expect(
    sortSegments([
      [0, 3],
      [7, 8],
      [5, 6],
    ]),
  ).toEqual([
    [0, 3],
    [5, 6],
    [7, 8],
  ]);

  expect(
    sortSegments([
      [0, 5],
      [6, 8],
      [4, 6],
    ]),
  ).toEqual([[0, 8]]);

  expect(
    sortSegments([
      [0, 6],
      [7, 8],
      [4, 6],
    ]),
  ).toEqual([
    [0, 6],
    [7, 8],
  ]);
});

test('Effective bounds fold leading and trailing skip segments', () => {
  expect(computeEffectiveBounds([], 240)).toEqual({ start: 0, end: 240 });
  expect(
    computeEffectiveBounds(
      [
        [0, 35.2],
        [90, 105],
        [215, 240],
      ],
      240,
    ),
  ).toEqual({ start: 35.2, end: 215 });
  expect(
    computeEffectiveBounds(
      [
        [0.4, 15],
        [15.3, 30],
        [215, 238.9],
      ],
      240,
    ),
  ).toEqual({ start: 30, end: 215 });
  expect(computeEffectiveBounds([[0, 240]], 240)).toEqual({
    start: 0,
    end: 240,
  });
});
