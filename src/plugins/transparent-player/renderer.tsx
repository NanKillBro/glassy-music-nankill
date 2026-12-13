import { Show, createSignal } from 'solid-js';
import { render } from 'solid-js/web';

import { TransparencyPanel } from './components/transparency-panel';
import {
  DEFAULT_CONFIG,
  IPC_FULLSCREEN_STATE,
  IPC_TOGGLE_PANEL,
  clampOpacity,
  resolveTransparentConfig,
} from './constants';

import type { TransparentPlayerConfig } from './types';
import type { RendererContext } from '@/types/contexts';

const PERSIST_DEBOUNCE_MS = 180;

const [opacity, setOpacity] = createSignal(DEFAULT_CONFIG.opacity);
const [shaderOpacity, setShaderOpacity] = createSignal(
  DEFAULT_CONFIG.shaderOpacity,
);
const [homepageBlurOpacity, setHomepageBlurOpacity] = createSignal(
  DEFAULT_CONFIG.homepageBlurOpacity,
);
const [transparentFullscreen, setTransparentFullscreen] = createSignal(
  DEFAULT_CONFIG.transparentFullscreen,
);
const [panelOpen, setPanelOpen] = createSignal(false);

const panelContainer = document.createElement('div');
panelContainer.style.display = 'contents';

let isRunning = false;
let isWindowFullscreen = false;
let rendererContext: RendererContext<TransparentPlayerConfig> | null = null;
let disposePanel: (() => void) | null = null;
let persistTimer: number | null = null;
let lastSelfWriteKey: string | null = null;
let playerPageObserver: MutationObserver | null = null;
let playerPageWaitObserver: MutationObserver | null = null;
let layoutObserver: MutationObserver | null = null;
let layoutWaitObserver: MutationObserver | null = null;

const serializeStateKey = (
  nextOpacity: number,
  nextShaderOpacity: number,
  nextHomepageBlurOpacity: number,
  nextTransparentFullscreen: boolean,
): string =>
  `${nextOpacity}|${nextShaderOpacity}|${nextHomepageBlurOpacity}|${nextTransparentFullscreen ? 1 : 0}`;

const applyCssVariables = () => {
  const root = document.documentElement;
  root.style.setProperty(
    '--ytmd-transparent-player-opacity',
    opacity().toString(),
  );
  root.style.setProperty(
    '--glassy-transparent-shader-opacity',
    shaderOpacity().toString(),
  );
  root.style.setProperty(
    '--glassy-transparent-homepage-blur-opacity',
    homepageBlurOpacity().toString(),
  );
  root.classList.toggle('glassy-opaque-fullscreen', !transparentFullscreen());
};

const syncFullscreenClass = () => {
  const playerPage = document.getElementById('player-page');
  const isDomFullscreen =
    Boolean(document.fullscreenElement) ||
    Boolean(playerPage?.hasAttribute('player-fullscreened'));
  document.documentElement.classList.toggle(
    'glassy-is-fullscreen',
    isWindowFullscreen || isDomFullscreen,
  );
};

const syncKawarpState = () => {
  const hasPlayerKawarp = Boolean(
    document.getElementById('better-lyrics-kawarp-player'),
  );
  if (hasPlayerKawarp) {
    document.documentElement.dataset.glassyKawarpActive = 'true';
  } else {
    delete document.documentElement.dataset.glassyKawarpActive;
  }
};

const attachPlayerPageObserver = () => {
  const playerPage = document.getElementById('player-page');
  if (!playerPage) return false;

  playerPageObserver?.disconnect();
  playerPageObserver = new MutationObserver(() => {
    syncKawarpState();
    syncFullscreenClass();
  });
  // Direct childList + player-fullscreened attribute only (never subtree: true)
  // so lyric ticks inside #player-page never wake this observer.
  playerPageObserver.observe(playerPage, {
    childList: true,
    attributes: true,
    attributeFilter: ['player-fullscreened'],
  });
  syncKawarpState();
  syncFullscreenClass();
  return true;
};

const syncPlayerPageOpenClass = () => {
  const layout = document.querySelector('ytmusic-app-layout#layout');
  document.documentElement.classList.toggle(
    'glassy-player-page-open',
    Boolean(layout?.hasAttribute('player-page-open')),
  );
};

const attachLayoutObserver = () => {
  const layout = document.querySelector('ytmusic-app-layout#layout');
  if (!layout) return false;

  layoutObserver?.disconnect();
  layoutObserver = new MutationObserver(() => {
    syncPlayerPageOpenClass();
  });
  layoutObserver.observe(layout, {
    attributes: true,
    attributeFilter: ['player-page-open'],
  });
  syncPlayerPageOpenClass();
  return true;
};

const watchLayout = () => {
  if (attachLayoutObserver()) return;

  layoutWaitObserver?.disconnect();
  const root = document.querySelector('ytmusic-app') ?? document.body;
  if (!root) return;
  layoutWaitObserver = new MutationObserver(() => {
    if (attachLayoutObserver()) {
      layoutWaitObserver?.disconnect();
      layoutWaitObserver = null;
    }
  });
  layoutWaitObserver.observe(root, { childList: true, subtree: true });
};

const watchPlayerPage = () => {
  if (attachPlayerPageObserver()) return;

  playerPageWaitObserver?.disconnect();
  const root = document.querySelector('ytmusic-app') ?? document.body;
  if (!root) return;
  playerPageWaitObserver = new MutationObserver(() => {
    if (attachPlayerPageObserver()) {
      playerPageWaitObserver?.disconnect();
      playerPageWaitObserver = null;
    }
  });
  playerPageWaitObserver.observe(root, { childList: true, subtree: true });
};

const onFullscreenChange = () => {
  syncFullscreenClass();
};

const flushPersist = () => {
  persistTimer = null;
  if (!rendererContext) return;
  const nextOpacity = opacity();
  const nextShaderOpacity = shaderOpacity();
  const nextHomepageBlurOpacity = homepageBlurOpacity();
  const nextTransparentFullscreen = transparentFullscreen();

  lastSelfWriteKey = serializeStateKey(
    nextOpacity,
    nextShaderOpacity,
    nextHomepageBlurOpacity,
    nextTransparentFullscreen,
  );

  Promise.resolve(
    rendererContext.setConfig({
      opacity: nextOpacity,
      shaderOpacity: nextShaderOpacity,
      homepageBlurOpacity: nextHomepageBlurOpacity,
      transparentFullscreen: nextTransparentFullscreen,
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

const handleOpacityChange = (value: number) => {
  setOpacity(clampOpacity(value, DEFAULT_CONFIG.opacity));
  applyCssVariables();
  schedulePersist(false);
};

const handleShaderOpacityChange = (value: number) => {
  setShaderOpacity(clampOpacity(value, DEFAULT_CONFIG.shaderOpacity));
  applyCssVariables();
  schedulePersist(false);
};

const handleHomepageBlurOpacityChange = (value: number) => {
  setHomepageBlurOpacity(
    clampOpacity(value, DEFAULT_CONFIG.homepageBlurOpacity),
  );
  applyCssVariables();
  schedulePersist(false);
};

const handleTransparentFullscreenChange = (value: boolean) => {
  setTransparentFullscreen(value);
  applyCssVariables();
  syncFullscreenClass();
  schedulePersist(true);
};

const handleReset = () => {
  setOpacity(DEFAULT_CONFIG.opacity);
  setShaderOpacity(DEFAULT_CONFIG.shaderOpacity);
  setHomepageBlurOpacity(DEFAULT_CONFIG.homepageBlurOpacity);
  setTransparentFullscreen(DEFAULT_CONFIG.transparentFullscreen);
  applyCssVariables();
  syncFullscreenClass();
  schedulePersist(true);
};

const mountPanelRoot = () => {
  if (!document.body.contains(panelContainer)) {
    document.body.append(panelContainer);
  }
  disposePanel ??= render(
    () => (
      <Show when={panelOpen()}>
        <TransparencyPanel
          homepageBlurOpacity={homepageBlurOpacity()}
          onClose={() => setPanelOpen(false)}
          onHomepageBlurOpacityChange={handleHomepageBlurOpacityChange}
          onOpacityChange={handleOpacityChange}
          onReset={handleReset}
          onShaderOpacityChange={handleShaderOpacityChange}
          onTransparentFullscreenChange={handleTransparentFullscreenChange}
          opacity={opacity()}
          shaderOpacity={shaderOpacity()}
          transparentFullscreen={transparentFullscreen()}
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

const applyIncomingConfig = (raw: Partial<TransparentPlayerConfig>) => {
  const next = resolveTransparentConfig(raw);
  const incomingKey = serializeStateKey(
    next.opacity,
    next.shaderOpacity,
    next.homepageBlurOpacity,
    next.transparentFullscreen,
  );

  // Skip our own debounced write echo so active slider drags never jump.
  if (lastSelfWriteKey !== null && incomingKey === lastSelfWriteKey) {
    lastSelfWriteKey = null;
    return;
  }

  setOpacity(next.opacity);
  setShaderOpacity(next.shaderOpacity);
  setHomepageBlurOpacity(next.homepageBlurOpacity);
  setTransparentFullscreen(next.transparentFullscreen);
  applyCssVariables();
  syncFullscreenClass();
};

export const onRendererStart = async (
  context: RendererContext<TransparentPlayerConfig>,
) => {
  isRunning = true;
  rendererContext = context;
  lastSelfWriteKey = null;

  const config = resolveTransparentConfig(await context.getConfig());
  if (!isRunning) return;

  setOpacity(config.opacity);
  setShaderOpacity(config.shaderOpacity);
  setHomepageBlurOpacity(config.homepageBlurOpacity);
  setTransparentFullscreen(config.transparentFullscreen);

  if (config.enabled) {
    document.documentElement.classList.add('glassy-transparent-player');
    document.body.classList.add('transparent-background-color');
    document.body.classList.add('transparent-player-backdrop-filter');
    document.body.classList.add('transparent-player');
    applyCssVariables();
    syncKawarpState();
    syncFullscreenClass();
    syncPlayerPageOpenClass();
    watchPlayerPage();
    watchLayout();
  }

  document.addEventListener('fullscreenchange', onFullscreenChange);
  context.ipc.on(IPC_TOGGLE_PANEL, () => setPanelOpen((prev) => !prev));
  context.ipc.on(IPC_FULLSCREEN_STATE, (fullscreen: boolean) => {
    isWindowFullscreen = Boolean(fullscreen);
    syncFullscreenClass();
  });

  mountPanelRoot();
};

export const onPlayerApiReady = () => {
  if (!isRunning) return;
  watchPlayerPage();
  watchLayout();
  mountPanelRoot();
};

export const onConfigChange = (newConfig: TransparentPlayerConfig) => {
  if (!isRunning) return;
  applyIncomingConfig(newConfig);
};

export const onRendererStop = (
  context: RendererContext<TransparentPlayerConfig>,
) => {
  isRunning = false;
  rendererContext = null;
  lastSelfWriteKey = null;
  isWindowFullscreen = false;

  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }

  playerPageObserver?.disconnect();
  playerPageObserver = null;
  playerPageWaitObserver?.disconnect();
  playerPageWaitObserver = null;
  layoutObserver?.disconnect();
  layoutObserver = null;
  layoutWaitObserver?.disconnect();
  layoutWaitObserver = null;

  document.removeEventListener('fullscreenchange', onFullscreenChange);
  context.ipc.removeAllListeners(IPC_TOGGLE_PANEL);
  context.ipc.removeAllListeners(IPC_FULLSCREEN_STATE);

  unmountPanelRoot();

  const root = document.documentElement;
  root.classList.remove(
    'glassy-transparent-player',
    'glassy-opaque-fullscreen',
    'glassy-is-fullscreen',
    'glassy-player-page-open',
  );
  delete root.dataset.glassyKawarpActive;
  root.style.removeProperty('--ytmd-transparent-player-opacity');
  root.style.removeProperty('--glassy-transparent-shader-opacity');
  root.style.removeProperty('--glassy-transparent-homepage-blur-opacity');

  document.body.classList.remove(
    'transparent-background-color',
    'transparent-player-backdrop-filter',
    'transparent-player',
  );
};
