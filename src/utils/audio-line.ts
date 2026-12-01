/**
 * Shared owner of the Web Audio line carrying the player <video>'s audio from
 * its single MediaElementAudioSourceNode to AudioContext.destination.
 *
 * Plugins splice single nodes or { input, output } segments by stable id,
 * ordered by canonical DSP priority so output faders always stay post-effects.
 */

export type AudioLineSegment = {
  input: AudioNode;
  output: AudioNode;
};

export type AudioLineEntry = AudioNode | AudioLineSegment;

export const AUDIO_LINE_PRIORITY = {
  crossfade: 5,
  effectsBus: 8,
  pitchShift: 10,
  equalizer: 20,
  audioCompressor: 30,
  smoothTransitions: 80,
} as const;

const DEFAULT_LINE_PRIORITY = 50;
const EFFECTS_BUS_ID = 'effects-bus';

type LineEntry = {
  id: string;
  priority: number;
  segment: AudioLineSegment;
};

type LineState = {
  entries: LineEntry[];
  effectsBus: GainNode | null;
  auxFeedActive: boolean;
};

const lineStates = new WeakMap<MediaElementAudioSourceNode, LineState>();
const elementSources = new WeakMap<
  HTMLVideoElement,
  MediaElementAudioSourceNode
>();

const isAudioLineSegment = (entry: AudioLineEntry): entry is AudioLineSegment =>
  'input' in entry && 'output' in entry && !('connect' in entry);

const normalizeEntry = (entry: AudioLineEntry): AudioLineSegment =>
  isAudioLineSegment(entry) ? entry : { input: entry, output: entry };

const getState = (source: MediaElementAudioSourceNode): LineState => {
  let state = lineStates.get(source);
  if (!state) {
    state = { entries: [], effectsBus: null, auxFeedActive: false };
    lineStates.set(source, state);
  }
  return state;
};

export const registerMediaSource = (
  video: HTMLVideoElement,
  source: MediaElementAudioSourceNode,
): void => {
  if (!elementSources.has(video)) {
    elementSources.set(video, source);
  }
};

export const getOrCreateMediaSource = (
  video: HTMLVideoElement,
  context: AudioContext,
): MediaElementAudioSourceNode => {
  const existing = elementSources.get(video);
  if (existing) return existing;
  const source = context.createMediaElementSource(video);
  elementSources.set(video, source);
  return source;
};

export const insertLineNode = (
  context: AudioContext,
  source: MediaElementAudioSourceNode,
  id: string,
  entry: AudioLineEntry,
  priority: number = DEFAULT_LINE_PRIORITY,
): boolean => {
  let state: LineState;
  try {
    state = getState(source);
  } catch {
    return false;
  }

  const segment = normalizeEntry(entry);
  const existingIndex = state.entries.findIndex((item) => item.id === id);
  const destination = context.destination;

  try {
    if (existingIndex === -1) {
      let insertAt = state.entries.length;
      for (let i = 0; i < state.entries.length; i++) {
        if (state.entries[i].priority > priority) {
          insertAt = i;
          break;
        }
      }

      const previous: AudioNode =
        insertAt > 0 ? state.entries[insertAt - 1].segment.output : source;
      const next: AudioNode =
        insertAt < state.entries.length
          ? state.entries[insertAt].segment.input
          : destination;

      segment.output.connect(next);
      try {
        previous.connect(segment.input);
      } catch {
        try {
          segment.output.disconnect(next);
        } catch {
          // already detached
        }
        return false;
      }
      try {
        // Bypassed edge may not exist on a newly created replacement source.
        previous.disconnect(next);
      } catch {
        // nothing to remove
      }
      state.entries.splice(insertAt, 0, { id, priority, segment });
      return true;
    }

    const existing = state.entries[existingIndex];
    if (existing.priority !== priority) {
      if (!removeLineNode(context, source, id)) return false;
      return insertLineNode(context, source, id, segment, priority);
    }

    const oldSegment = existing.segment;
    if (
      oldSegment.input === segment.input &&
      oldSegment.output === segment.output
    ) {
      return true;
    }

    const previous: AudioNode =
      existingIndex > 0
        ? state.entries[existingIndex - 1].segment.output
        : source;
    const next: AudioNode =
      existingIndex < state.entries.length - 1
        ? state.entries[existingIndex + 1].segment.input
        : destination;

    const outputChanged = oldSegment.output !== segment.output;
    const inputChanged = oldSegment.input !== segment.input;

    if (outputChanged) {
      segment.output.connect(next);
    }
    if (inputChanged) {
      try {
        previous.connect(segment.input);
      } catch {
        if (outputChanged) {
          try {
            segment.output.disconnect(next);
          } catch {
            // already detached
          }
        }
        return false;
      }
    }
    if (inputChanged) {
      try {
        previous.disconnect(oldSegment.input);
      } catch {
        // nothing to remove
      }
    }
    if (outputChanged) {
      try {
        oldSegment.output.disconnect(next);
      } catch {
        // nothing to remove
      }
    }
    existing.segment = segment;
    return true;
  } catch {
    return false;
  }
};

export const removeLineNode = (
  context: AudioContext,
  source: MediaElementAudioSourceNode,
  id: string,
): boolean => {
  const state = lineStates.get(source);
  if (!state) return true;
  const index = state.entries.findIndex((item) => item.id === id);
  if (index === -1) return true;

  const { segment } = state.entries[index];
  const previous: AudioNode =
    index > 0 ? state.entries[index - 1].segment.output : source;
  const next: AudioNode =
    index < state.entries.length - 1
      ? state.entries[index + 1].segment.input
      : context.destination;

  try {
    previous.connect(next);
  } catch {
    return false;
  }
  try {
    previous.disconnect(segment.input);
  } catch {
    // nothing to remove
  }
  try {
    segment.output.disconnect(next);
  } catch {
    // nothing to remove
  }
  state.entries.splice(index, 1);
  if (id === EFFECTS_BUS_ID) {
    state.effectsBus = null;
  }
  return true;
};

/**
 * Returns a shared unity GainNode spliced just before the effects stages
 * (pitch-shift -> equalizer -> audio-compressor -> smooth-transitions) so
 * auxiliary Web Audio sources like Crossfade Type 2 pass through the same
 * effects chain as the player <video>.
 */
export const getOrCreateEffectsBus = (
  context: AudioContext,
  source: MediaElementAudioSourceNode,
): GainNode | null => {
  let state: LineState;
  try {
    state = getState(source);
  } catch {
    return null;
  }
  if (state.effectsBus) return state.effectsBus;

  try {
    const bus = context.createGain();
    bus.gain.value = 1;
    if (
      !insertLineNode(
        context,
        source,
        EFFECTS_BUS_ID,
        bus,
        AUDIO_LINE_PRIORITY.effectsBus,
      )
    ) {
      return null;
    }
    state.effectsBus = bus;
    return bus;
  } catch {
    return null;
  }
};

export const removeEffectsBus = (
  context: AudioContext,
  source: MediaElementAudioSourceNode,
): boolean => {
  const state = lineStates.get(source);
  if (state) state.auxFeedActive = false;
  return removeLineNode(context, source, EFFECTS_BUS_ID);
};

export const setAuxFeedActive = (
  source: MediaElementAudioSourceNode | null,
  active: boolean,
): void => {
  if (!source) return;
  const state = lineStates.get(source);
  if (state) state.auxFeedActive = active;
};

export const isAuxFeedActive = (
  source: MediaElementAudioSourceNode | null,
): boolean => {
  if (!source) return false;
  return lineStates.get(source)?.auxFeedActive ?? false;
};
