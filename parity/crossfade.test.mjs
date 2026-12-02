import assert from 'node:assert/strict';
import { test } from 'node:test';

import { native } from './helpers.mjs';

const POINTS = 64;

function referenceEqualPower(peak, direction) {
  return Float32Array.from({ length: POINTS }, (_, i) => {
    const x = i / 63;
    return peak * (direction === 'in' ? Math.sin((x * Math.PI) / 2) : Math.cos((x * Math.PI) / 2));
  });
}

function referenceLinear(from, to) {
  const curve = new Float32Array(POINTS);
  const step = (to - from) / 63;
  let value = from;
  for (let i = 0; i < POINTS; i++) {
    curve[i] = value;
    value += step;
  }
  return curve;
}

function referenceMusical(peak, direction, fadeScaling) {
  if (fadeScaling === 'equalPower' || (!['linear', 'logarithmic'].includes(fadeScaling) && !(typeof fadeScaling === 'number' && fadeScaling > 0))) {
    return referenceEqualPower(peak, direction);
  }
  if (fadeScaling === 'linear') {
    return Float32Array.from({ length: POINTS }, (_, i) => {
      const x = i / 63;
      return peak * (direction === 'in' ? x : 1 - x);
    });
  }
  const dynamicRange = fadeScaling === 'logarithmic' ? 3 : fadeScaling / 20;
  return Float32Array.from({ length: POINTS }, (_, i) => {
    const x = i / 63;
    const input = direction === 'in' ? x : 1 - x;
    const volume = input === 0 ? 0 : 10 ** ((input - 1) * dynamicRange);
    return peak * volume;
  });
}

function assertCurve(actual, expected) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= 1e-7, `curve point ${i}: ${actual[i]} != ${expected[i]}`);
  }
}

for (const direction of ['in', 'out']) {
  for (const peak of [0.01, 0.5, 1]) {
    test(`equal-power curve parity (${direction}, ${peak})`, () => {
      assertCurve(native.crossfadeEqualPowerCurve(peak, direction), referenceEqualPower(peak, direction));
    });
  }

  for (const fadeScaling of ['linear', 'equalPower', 'logarithmic', 40, 'invalid']) {
    test(`musical curve parity (${direction}, ${fadeScaling})`, () => {
      assertCurve(
        native.crossfadeMusicalCurve(0.75, direction, fadeScaling),
        referenceMusical(0.75, direction, fadeScaling),
      );
    });
  }
}

test('linear curve parity', () => {
  assert.deepEqual(
    Array.from(native.crossfadeLinearCurve(0.85, 0)),
    Array.from(referenceLinear(0.85, 0)),
  );
});

for (const direction of ['in', 'out']) {
  for (const fadeScaling of ['linear', 'equalPower', 'logarithmic', 40]) {
    test(`preloaded curve parity (${direction}, ${fadeScaling})`, () => {
      const peak = 0.63;
      const samples = native.crossfadeMusicalCurve(1, direction, fadeScaling);
      assertCurve(
        Float32Array.from(samples, (sample) => sample * peak),
        referenceMusical(peak, direction, fadeScaling),
      );
    });
  }
}

test('preloaded linear curve parity', () => {
  const samples = native.crossfadeLinearCurve(0, 1);
  assertCurve(
    Float32Array.from(samples, (sample) => -1 + sample),
    referenceLinear(-1, 0),
  );
});
