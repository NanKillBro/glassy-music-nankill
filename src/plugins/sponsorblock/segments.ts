// Segments are an array [ [start, end], … ]
import type { Segment } from './types';

export const LEADING_SEGMENT_TOLERANCE_S = 0.5;
export const TRAILING_SEGMENT_TOLERANCE_S = 1.5;

export interface EffectiveBounds {
  /** First playable second after any leading skip segments (0 if none). */
  start: number;
  /** Effective end of playable audio before any trailing skip segments. */
  end: number;
}

export const sortSegments = (segments: readonly Segment[]): Segment[] => {
  const sorted: Segment[] = segments
    .map(([start, end]): Segment => [start, end])
    .sort((segment1, segment2) =>
      segment1[0] === segment2[0]
        ? segment1[1] - segment2[1]
        : segment1[0] - segment2[0],
    );

  const compiledSegments: Segment[] = [];
  let currentSegment: Segment | undefined;

  for (const segment of sorted) {
    if (!currentSegment) {
      currentSegment = segment;
      continue;
    }

    if (currentSegment[1] < segment[0]) {
      compiledSegments.push(currentSegment);
      currentSegment = segment;
      continue;
    }

    currentSegment[1] = Math.max(currentSegment[1], segment[1]);
  }

  if (currentSegment) {
    compiledSegments.push(currentSegment);
  }

  return compiledSegments;
};

/**
 * Computes the playable `[start, end]` range of a track after folding leading
 * and trailing SponsorBlock skip segments. Mid-track segments are left intact.
 */
export const computeEffectiveBounds = (
  segments: readonly Segment[],
  duration: number,
): EffectiveBounds => {
  if (!Number.isFinite(duration) || duration <= 0) {
    return { start: 0, end: 0 };
  }
  if (!segments.length) {
    return { start: 0, end: duration };
  }

  const clamped: Segment[] = [];
  for (const [rawStart, rawEnd] of segments) {
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const s = Math.max(0, rawStart);
    const e = Math.min(duration, rawEnd);
    if (e <= s || s >= duration) continue;
    clamped.push([s, e]);
  }
  if (!clamped.length) {
    return { start: 0, end: duration };
  }

  const merged = sortSegments(clamped);

  let start = 0;
  for (const [s, e] of merged) {
    if (s <= start + LEADING_SEGMENT_TOLERANCE_S) {
      if (e > start) start = e;
    } else {
      break;
    }
  }

  let end = duration;
  for (let i = merged.length - 1; i >= 0; i--) {
    const [s, e] = merged[i];
    if (e >= end - TRAILING_SEGMENT_TOLERANCE_S) {
      if (s < end) end = s;
    } else {
      break;
    }
  }

  // If skip segments cover virtually the whole track, fall back to raw bounds
  // so callers never slice an empty buffer or divide by zero.
  if (end - start < 2) {
    return { start: 0, end: duration };
  }

  return { start, end };
};
