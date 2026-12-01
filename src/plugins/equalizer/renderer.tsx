import { Show, createSignal } from 'solid-js';
import { render } from 'solid-js/web';

import { t } from '@/i18n';

import { EqualizerAudioGraph, resolveActiveFilters } from './audio-graph';
import { EqualizerButton } from './components/equalizer-button';
import { EqualizerPanel } from './components/equalizer-panel';
import {
  FLAT_BANDS,
  IPC_TOGGLE_PANEL,
  type EqualizerPluginConfig,
  type EqualizerPresetSelection,
} from './constants';
import {
  bandsToFilterConfigs,
  graphicPresetBands,
  isFlatBands,
  matchGraphicPreset,
  resolveEffectiveBands,
  type FilterConfig,
  type GraphicPresetId,
} from './presets';

import type { RendererContext } from '@/types/contexts';

const PLAYER_BAR_SELECTOR = '.right-controls-buttons';
const PERSIST_DEBOUNCE_MS = 250;

const [bands, setBands] = createSignal<number[]>([...FLAT_BANDS]);
const [customFilters, setCustomFilters] = createSignal<FilterConfig[]>([]);
const [activePreset, setActivePreset] =
  createSignal<EqualizerPresetSelection>('flat');
const [autoPreamp, setAutoPreamp] = createSignal(true);
const [panelOpen, setPanelOpen] = createSignal(false);
const [sampleRate, setSampleRate] = createSignal(48_000);

const graph = new EqualizerAudioGraph();

const buttonContainer = document.createElement('div');
buttonContainer.style.display = 'contents';
const panelContainer = document.createElement('div');
panelContainer.style.display = 'contents';

let isRunning = false;
let showControl = true;
let rendererContext: RendererContext<EqualizerPluginConfig> | null = null;
let playerBarObserver: MutationObserver | null = null;
let disposeButton: (() => void) | null = null;
let disposePanel: (() => void) | null = null;
let persistTimer: number | null = null;
let lastSelfWriteKey: string | null = null;

const serializeStateKey = (
  nextBands: readonly number[],
  nextPreset: EqualizerPresetSelection,
  nextAutoPreamp: boolean,
): string => `${nextPreset}|${nextAutoPreamp ? 1 : 0}|${nextBands.join(',')}`;

const pushGraphFilters = () => {
  const filters = bandsToFilterConfigs(bands()).concat(customFilters());
  graph.setAutoPreamp(autoPreamp());
  graph.setFilters(filters);
};

const flushPersist = () => {
  persistTimer = null;
  if (!rendererContext) return;
  const currentBands = bands();
  const currentPreset = activePreset();
  const currentAutoPreamp = autoPreamp();
  lastSelfWriteKey = serializeStateKey(
    currentBands,
    currentPreset,
    currentAutoPreamp,
  );
  Promise.resolve(
    rendererContext.setConfig({
      bands: [...currentBands],
      activePreset: currentPreset,
      autoPreamp: currentAutoPreamp,
      presets: { 'bass-booster': currentPreset === 'bass-booster' },
    }),
  ).catch(() => {});
};

const schedulePersist = (immediate = false) => {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  if (immediate) {
    flushPersist();
  } else {
    persistTimer = window.setTimeout(flushPersist, PERSIST_DEBOUNCE_MS);
  }
};

const handleBandChange = (index: number, gainDb: number) => {
  const next = [...bands()];
  next[index] = gainDb;
  setBands(next);
  setActivePreset(matchGraphicPreset(next));
  pushGraphFilters();
  attachFromBus();
  schedulePersist(false);
};

const handlePresetSelect = (presetId: GraphicPresetId) => {
  const next = [...graphicPresetBands[presetId]];
  setBands(next);
  setActivePreset(presetId);
  pushGraphFilters();
  attachFromBus();
  schedulePersist(true);
};

const handleAutoPreampToggle = () => {
  setAutoPreamp((prev) => !prev);
  pushGraphFilters();
  schedulePersist(true);
};

const handleReset = () => {
  handlePresetSelect('flat');
};

const attachFromBus = () => {
  const bus = window.__blyricsAudio;
  if (!bus) return;
  if (bus.context.sampleRate) setSampleRate(bus.context.sampleRate);
  graph.attach(bus.source, bus.context, bus.element);
};

const onAudioCanPlay = ({
  detail: { audioSource, audioContext, video },
}: CustomEvent<Compressor>) => {
  if (!isRunning) return;
  if (audioContext.sampleRate) setSampleRate(audioContext.sampleRate);
  graph.attach(audioSource, audioContext, video);
};

const mountPanelRoot = () => {
  if (!document.body.contains(panelContainer)) {
    document.body.append(panelContainer);
  }
  disposePanel ??= render(
    () => (
      <Show when={panelOpen()}>
        <EqualizerPanel
          activePreset={activePreset()}
          autoPreamp={autoPreamp()}
          bands={bands()}
          customFilters={customFilters()}
          onAutoPreampToggle={handleAutoPreampToggle}
          onBandChange={handleBandChange}
          onClose={() => setPanelOpen(false)}
          onPresetSelect={handlePresetSelect}
          onReset={handleReset}
          sampleRate={sampleRate()}
        />
      </Show>
    ),
    panelContainer,
  );
};

const unmountPanelRoot = () => {
  setPanelOpen(false);
  panelContainer.remove();
  disposePanel?.();
  disposePanel = null;
};

const mountButton = () => {
  const playerBar = document.querySelector(PLAYER_BAR_SELECTOR);
  if (!playerBar || playerBar.contains(buttonContainer)) return;

  disposeButton ??= render(
    () => (
      <EqualizerButton
        active={!isFlatBands(bands()) || customFilters().length > 0}
        label={t('plugins.equalizer.name')}
        onToggle={() => setPanelOpen((prev) => !prev)}
        open={panelOpen()}
      />
    ),
    buttonContainer,
  );

  playerBar.prepend(buttonContainer);
};

const unmountButton = () => {
  buttonContainer.remove();
  disposeButton?.();
  disposeButton = null;
};

const observePlayerBar = () => {
  mountButton();
  playerBarObserver?.disconnect();
  const anchor = document.querySelector('ytmusic-player-bar') ?? document.body;
  playerBarObserver = new MutationObserver(() => mountButton());
  playerBarObserver.observe(anchor, { childList: true, subtree: true });
};

const unobservePlayerBar = () => {
  playerBarObserver?.disconnect();
  playerBarObserver = null;
  unmountButton();
};

const applyIncomingConfig = (config: Partial<EqualizerPluginConfig>) => {
  const effectiveBands = resolveEffectiveBands(config);
  const preset = matchGraphicPreset(effectiveBands);
  const nextAutoPreamp = config.autoPreamp ?? true;
  const incomingKey = serializeStateKey(effectiveBands, preset, nextAutoPreamp);

  // Skip our own debounced write echo so active drags never snap backward.
  if (lastSelfWriteKey !== null && incomingKey === lastSelfWriteKey) {
    lastSelfWriteKey = null;
  } else {
    setBands(effectiveBands);
    setActivePreset(preset);
    setAutoPreamp(nextAutoPreamp);
    setCustomFilters(Array.isArray(config.filters) ? config.filters : []);
    graph.setAutoPreamp(nextAutoPreamp);
    graph.setFilters(resolveActiveFilters(config));
    attachFromBus();
  }

  const nextShowControl = config.showPlayerBarControl ?? true;
  if (nextShowControl !== showControl) {
    showControl = nextShowControl;
    if (showControl) observePlayerBar();
    else unobservePlayerBar();
  }
};

export const onRendererStart = async (
  context: RendererContext<EqualizerPluginConfig>,
) => {
  isRunning = true;
  rendererContext = context;

  const config = await context.getConfig();
  if (!isRunning) return;

  showControl = config.showPlayerBarControl ?? true;
  lastSelfWriteKey = null;
  const effectiveBands = resolveEffectiveBands(config);
  setBands(effectiveBands);
  setActivePreset(matchGraphicPreset(effectiveBands));
  setAutoPreamp(config.autoPreamp ?? true);
  setCustomFilters(Array.isArray(config.filters) ? config.filters : []);

  graph.setAutoPreamp(autoPreamp());
  graph.setFilters(resolveActiveFilters(config));

  document.addEventListener('peard:audio-can-play', onAudioCanPlay, {
    passive: true,
  });
  context.ipc.on(IPC_TOGGLE_PANEL, () => setPanelOpen((prev) => !prev));

  attachFromBus();
  mountPanelRoot();
  if (showControl) observePlayerBar();
};

export const onPlayerApiReady = () => {
  if (!isRunning) return;
  attachFromBus();
  mountPanelRoot();
  if (showControl) observePlayerBar();
};

export const onConfigChange = (newConfig: EqualizerPluginConfig) => {
  if (!isRunning) return;
  applyIncomingConfig(newConfig);
};

export const onRendererStop = (
  context: RendererContext<EqualizerPluginConfig>,
) => {
  isRunning = false;
  rendererContext = null;
  lastSelfWriteKey = null;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }

  document.removeEventListener('peard:audio-can-play', onAudioCanPlay);
  context.ipc.removeAllListeners(IPC_TOGGLE_PANEL);
  unobservePlayerBar();
  unmountPanelRoot();
  graph.detach();
};
