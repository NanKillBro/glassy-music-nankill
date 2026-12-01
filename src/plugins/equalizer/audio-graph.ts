import {
  AUDIO_LINE_PRIORITY,
  insertLineNode,
  registerMediaSource,
  removeLineNode,
} from '@/utils/audio-line';

import {
  bandsToFilterConfigs,
  resolveEffectiveBands,
  type FilterConfig,
} from './presets';

import type { EqualizerPluginConfig } from './constants';

const LINE_NODE_ID = 'equalizer';
const RESPONSE_PROBE_POINTS = 256;
const MIN_PROBE_HZ = 10;
const MAX_PROBE_HZ = 20_000;
const SMOOTH_TIME_CONSTANT_S = 0.015;

const VALID_FILTER_TYPES = new Set<BiquadFilterType>([
  'lowpass',
  'highpass',
  'bandpass',
  'lowshelf',
  'highshelf',
  'peaking',
  'notch',
  'allpass',
]);

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

const finiteOr = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

export const sanitizeFilterConfig = (
  filter: FilterConfig | null | undefined,
  sampleRate: number,
): FilterConfig | null => {
  if (!filter || !VALID_FILTER_TYPES.has(filter.type)) return null;
  const nyquist = Math.max(MIN_PROBE_HZ * 2, (sampleRate || 48_000) / 2);
  const maxFreq = nyquist * 0.99;
  return {
    type: filter.type,
    frequency: clamp(finiteOr(filter.frequency, 1000), MIN_PROBE_HZ, maxFreq),
    Q: clamp(finiteOr(filter.Q, 1), 0.0001, 1000),
    gain: clamp(finiteOr(filter.gain, 0), -40, 40),
  };
};

export const resolveActiveFilters = (
  config: Partial<EqualizerPluginConfig>,
): FilterConfig[] => {
  const graphic = bandsToFilterConfigs(resolveEffectiveBands(config));
  const custom = Array.isArray(config.filters) ? config.filters : [];
  return graphic.concat(custom);
};

type BiquadCoeffs = {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
};

const computeBiquadCoeffs = (
  filter: FilterConfig,
  sampleRate: number,
): BiquadCoeffs | null => {
  if (filter.type === 'allpass') return null;

  const w0 = (2 * Math.PI * filter.frequency) / sampleRate;
  const cosw0 = Math.cos(w0);
  const sinw0 = Math.sin(w0);
  const A = 10 ** (filter.gain / 40);

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  switch (filter.type) {
    case 'peaking': {
      const alpha = sinw0 / (2 * Math.max(filter.Q, 0.0001));
      const alphaMulA = alpha * A;
      const alphaDivA = alpha / A;
      b0 = 1 + alphaMulA;
      b1 = -2 * cosw0;
      b2 = 1 - alphaMulA;
      a0 = 1 + alphaDivA;
      a1 = -2 * cosw0;
      a2 = 1 - alphaDivA;
      break;
    }

    case 'lowshelf': {
      const alpha = (sinw0 / 2) * Math.SQRT2;
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      const aPlus = A + 1;
      const aMinus = A - 1;
      const aMinusCos = aMinus * cosw0;
      const aPlusCos = aPlus * cosw0;
      b0 = A * (aPlus - aMinusCos + twoSqrtAAlpha);
      b1 = 2 * A * (aMinus - aPlusCos);
      b2 = A * (aPlus - aMinusCos - twoSqrtAAlpha);
      a0 = aPlus + aMinusCos + twoSqrtAAlpha;
      a1 = -2 * (aMinus + aPlusCos);
      a2 = aPlus + aMinusCos - twoSqrtAAlpha;
      break;
    }

    case 'highshelf': {
      const alpha = (sinw0 / 2) * Math.SQRT2;
      const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
      const aPlus = A + 1;
      const aMinus = A - 1;
      const aMinusCos = aMinus * cosw0;
      const aPlusCos = aPlus * cosw0;
      b0 = A * (aPlus + aMinusCos + twoSqrtAAlpha);
      b1 = -2 * A * (aMinus + aPlusCos);
      b2 = A * (aPlus + aMinusCos - twoSqrtAAlpha);
      a0 = aPlus - aMinusCos + twoSqrtAAlpha;
      a1 = 2 * (aMinus - aPlusCos);
      a2 = aPlus - aMinusCos - twoSqrtAAlpha;
      break;
    }

    case 'lowpass': {
      const qLinear = 10 ** (filter.Q / 20);
      const alpha = sinw0 / (2 * qLinear);
      const oneMinusCos = 1 - cosw0;
      b0 = oneMinusCos / 2;
      b1 = oneMinusCos;
      b2 = oneMinusCos / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }

    case 'highpass': {
      const qLinear = 10 ** (filter.Q / 20);
      const alpha = sinw0 / (2 * qLinear);
      const onePlusCos = 1 + cosw0;
      b0 = onePlusCos / 2;
      b1 = -onePlusCos;
      b2 = onePlusCos / 2;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }

    case 'bandpass': {
      const alpha = sinw0 / (2 * Math.max(filter.Q, 0.0001));
      b0 = alpha;
      b1 = 0;
      b2 = -alpha;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }

    case 'notch': {
      const alpha = sinw0 / (2 * Math.max(filter.Q, 0.0001));
      b0 = 1;
      b1 = -2 * cosw0;
      b2 = 1;
      a0 = 1 + alpha;
      a1 = -2 * cosw0;
      a2 = 1 - alpha;
      break;
    }
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
};

export const evaluateCombinedResponse = (
  filters: readonly FilterConfig[],
  freqs: Float32Array,
  sampleRate = 48_000,
): Float32Array => {
  const totalMag = new Float32Array(freqs.length);
  totalMag.fill(1);
  if (filters.length === 0) return totalMag;

  const rate = sampleRate || 48_000;
  for (const raw of filters) {
    const filter = sanitizeFilterConfig(raw, rate);
    if (!filter) continue;
    const coeffs = computeBiquadCoeffs(filter, rate);
    if (!coeffs) continue;

    for (let i = 0; i < freqs.length; i++) {
      const w = (2 * Math.PI * freqs[i]) / rate;
      const c1 = Math.cos(w);
      const s1 = Math.sin(w);
      const c2 = Math.cos(2 * w);
      const s2 = Math.sin(2 * w);

      const b1c1 = coeffs.b1 * c1;
      const b2c2 = coeffs.b2 * c2;
      const b1s1 = coeffs.b1 * s1;
      const b2s2 = coeffs.b2 * s2;
      const a1c1 = coeffs.a1 * c1;
      const a2c2 = coeffs.a2 * c2;
      const a1s1 = coeffs.a1 * s1;
      const a2s2 = coeffs.a2 * s2;

      const nr = coeffs.b0 + b1c1 + b2c2;
      const ni = -b1s1 - b2s2;
      const dr = 1 + a1c1 + a2c2;
      const di = -a1s1 - a2s2;
      const drSq = dr * dr;
      const diSq = di * di;
      const denom = drSq + diSq;
      if (denom <= 0) continue;

      const nrDr = nr * dr;
      const niDi = ni * di;
      const niDr = ni * dr;
      const nrDi = nr * di;
      const hr = (nrDr + niDi) / denom;
      const hi = (niDr - nrDi) / denom;
      const mag = Math.hypot(hr, hi);
      if (Number.isFinite(mag) && mag >= 0) {
        totalMag[i] *= mag;
      }
    }
  }

  return totalMag;
};

const buildProbeFrequencies = (
  centerFrequencies: readonly number[],
  sampleRate: number,
): Float32Array<ArrayBuffer> => {
  const nyquist = Math.max(MIN_PROBE_HZ * 2, (sampleRate || 48_000) / 2);
  const maxProbeHz = Math.min(MAX_PROBE_HZ, nyquist * 0.99);
  const logMin = Math.log(MIN_PROBE_HZ);
  const logSpan = Math.log(maxProbeHz) - logMin;

  // Include each filter's center frequency so narrow high-Q peaks are never missed.
  const probeCount = RESPONSE_PROBE_POINTS + centerFrequencies.length;
  const freqs = new Float32Array(probeCount);
  for (let i = 0; i < RESPONSE_PROBE_POINTS; i++) {
    const ratio = i / (RESPONSE_PROBE_POINTS - 1);
    const offset = ratio * logSpan;
    freqs[i] = Math.exp(logMin + offset);
  }
  for (let i = 0; i < centerFrequencies.length; i++) {
    freqs[RESPONSE_PROBE_POINTS + i] = clamp(
      centerFrequencies[i],
      MIN_PROBE_HZ,
      nyquist * 0.99,
    );
  }
  return freqs;
};

export const computeAutoPreampGainFromSpecs = (
  filters: readonly FilterConfig[],
  sampleRate = 48_000,
): number => {
  if (filters.length === 0) return 1;
  const freqs = buildProbeFrequencies(
    filters.map((filter) => filter.frequency),
    sampleRate,
  );
  const totalMag = evaluateCombinedResponse(filters, freqs, sampleRate);
  let maxMag = 1;
  for (let i = 0; i < totalMag.length; i++) {
    if (totalMag[i] > maxMag) {
      maxMag = totalMag[i];
    }
  }
  return 1 / maxMag;
};

export const computeAutoPreampGain = (
  filters: BiquadFilterNode[],
  sampleRate: number,
): number => {
  if (filters.length === 0) return 1;

  const freqs = buildProbeFrequencies(
    filters.map((filter) => filter.frequency.value),
    sampleRate,
  );
  const probeCount = freqs.length;
  const totalMag = new Float32Array(probeCount);
  totalMag.fill(1);
  const mag = new Float32Array(probeCount);
  const phase = new Float32Array(probeCount);

  for (const filter of filters) {
    filter.getFrequencyResponse(freqs, mag, phase);
    for (let i = 0; i < probeCount; i++) {
      const m = mag[i];
      if (Number.isFinite(m) && m >= 0) {
        totalMag[i] *= m;
      }
    }
  }

  let maxMag = 1;
  for (let i = 0; i < probeCount; i++) {
    if (totalMag[i] > maxMag) {
      maxMag = totalMag[i];
    }
  }

  return 1 / maxMag;
};

const hasMatchingStructure = (
  previous: readonly FilterConfig[],
  next: readonly FilterConfig[],
): boolean => {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) {
    if (
      previous[i].type !== next[i].type ||
      Math.abs(previous[i].frequency - next[i].frequency) > 1e-3 ||
      Math.abs(previous[i].Q - next[i].Q) > 1e-4
    ) {
      return false;
    }
  }
  return true;
};

const smoothSetParam = (
  param: AudioParam,
  value: number,
  context: AudioContext,
) => {
  if (
    typeof param.setTargetAtTime === 'function' &&
    typeof context.currentTime === 'number'
  ) {
    param.setTargetAtTime(value, context.currentTime, SMOOTH_TIME_CONSTANT_S);
  } else {
    param.value = value;
  }
};

const disconnectInternalChain = (nodes: AudioNode[]) => {
  for (let i = 0; i < nodes.length - 1; i++) {
    try {
      nodes[i].disconnect(nodes[i + 1]);
    } catch {
      // already detached
    }
  }
};

export class EqualizerAudioGraph {
  private context: AudioContext | null = null;
  private source: MediaElementAudioSourceNode | null = null;
  private activePreamp: GainNode | null = null;
  private activeBiquads: BiquadFilterNode[] = [];
  private activeSpecs: FilterConfig[] = [];
  private filters: FilterConfig[] = [];
  private autoPreamp = true;
  private isInserted = false;

  attach(
    source: MediaElementAudioSourceNode,
    context: AudioContext,
    video?: HTMLVideoElement | null,
  ): boolean {
    if (video) registerMediaSource(video, source);

    if (this.source === source && this.context === context) {
      if (this.isInserted || this.filters.length === 0) return true;
      return this.applyFilters();
    }

    if (this.source && this.context) {
      this.detach();
    }

    this.source = source;
    this.context = context;
    return this.applyFilters();
  }

  setAutoPreamp(enabled: boolean): boolean {
    this.autoPreamp = enabled;
    if (!(this.context && this.activePreamp && this.isInserted)) return true;

    const targetGain = enabled
      ? computeAutoPreampGainFromSpecs(
          this.activeSpecs,
          this.context.sampleRate,
        )
      : 1;
    smoothSetParam(this.activePreamp.gain, targetGain, this.context);
    return true;
  }

  setFilters(filters: FilterConfig[]): boolean {
    this.filters = filters;
    if (!(this.source && this.context)) return false;
    return this.applyFilters();
  }

  detach(): boolean {
    const source = this.source;
    const context = this.context;
    if (!(source && context)) {
      this.clearActiveState();
      return false;
    }

    if (this.isInserted) {
      if (!removeLineNode(context, source, LINE_NODE_ID)) return false;
      this.teardownActiveChain();
    }

    this.source = null;
    this.context = null;
    return true;
  }

  private clearActiveState() {
    this.activePreamp = null;
    this.activeBiquads = [];
    this.activeSpecs = [];
    this.isInserted = false;
  }

  private teardownActiveChain() {
    if (this.activePreamp) {
      disconnectInternalChain([this.activePreamp, ...this.activeBiquads]);
    }
    this.clearActiveState();
  }

  private applyFilters(): boolean {
    const source = this.source;
    const context = this.context;
    if (!(source && context)) return false;

    const sanitized: FilterConfig[] = [];
    for (const filter of this.filters) {
      const normalized = sanitizeFilterConfig(filter, context.sampleRate);
      if (normalized) sanitized.push(normalized);
    }

    if (sanitized.length === 0) {
      if (this.isInserted) {
        if (!removeLineNode(context, source, LINE_NODE_ID)) return false;
        this.teardownActiveChain();
      }
      return true;
    }

    // Mutate gain params in place while dragging sliders so audio stays click-free.
    if (
      this.isInserted &&
      this.activePreamp &&
      hasMatchingStructure(this.activeSpecs, sanitized)
    ) {
      for (let i = 0; i < sanitized.length; i++) {
        smoothSetParam(this.activeBiquads[i].gain, sanitized[i].gain, context);
      }
      const targetPreamp = this.autoPreamp
        ? computeAutoPreampGainFromSpecs(sanitized, context.sampleRate)
        : 1;
      smoothSetParam(this.activePreamp.gain, targetPreamp, context);
      this.activeSpecs = sanitized;
      return true;
    }

    const preamp = context.createGain();
    const biquads = sanitized.map((filter) => {
      const node = context.createBiquadFilter();
      node.type = filter.type;
      node.frequency.value = filter.frequency;
      node.Q.value = filter.Q;
      node.gain.value = filter.gain;
      return node;
    });

    preamp.gain.value = this.autoPreamp
      ? computeAutoPreampGain(biquads, context.sampleRate)
      : 1;

    const chain: AudioNode[] = [preamp, ...biquads];
    for (let i = 0; i < chain.length - 1; i++) {
      chain[i].connect(chain[i + 1]);
    }

    const inserted = insertLineNode(
      context,
      source,
      LINE_NODE_ID,
      { input: preamp, output: biquads[biquads.length - 1] },
      AUDIO_LINE_PRIORITY.equalizer,
    );
    if (!inserted) {
      disconnectInternalChain(chain);
      return false;
    }

    const previousChain = this.activePreamp
      ? [this.activePreamp, ...this.activeBiquads]
      : [];
    this.activePreamp = preamp;
    this.activeBiquads = biquads;
    this.activeSpecs = sanitized;
    this.isInserted = true;
    disconnectInternalChain(previousChain);
    return true;
  }
}
