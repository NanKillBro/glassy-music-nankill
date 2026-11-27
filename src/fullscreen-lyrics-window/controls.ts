import {
  FULLSCREEN_APPLY_MODE_EVENT,
  FULLSCREEN_WINDOW_OPEN,
} from './channels';
import controlsCss from './controls.css?inline';

import type { FullscreenMode } from './types';

const MENU_ID = 'blfw-mode-menu';
const STYLE_ID = 'blfw-mode-menu-style';
const MODES: readonly FullscreenMode[] = ['music', 'lyrics', 'window'];

let menu: HTMLElement | null = null;
let anchor: HTMLElement | null = null;
let installed = false;
let outsidePointerHandler: ((event: PointerEvent) => void) | null = null;
let keyHandler: ((event: KeyboardEvent) => void) | null = null;
let activeMockRestore: (() => void) | null = null;

const isFullscreenMode = (value: unknown): value is FullscreenMode =>
  typeof value === 'string' && MODES.includes(value as FullscreenMode);

function isPlayerFullscreen(): boolean {
  return (
    document
      .querySelector('ytmusic-player-page')
      ?.hasAttribute('player-fullscreened') === true ||
    document
      .querySelector('ytmusic-player-bar')
      ?.hasAttribute('player-fullscreened') === true ||
    document.querySelector('#layout')?.hasAttribute('player-fullscreened') ===
      true
  );
}

function getFullscreenButton(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      'yt-icon-button.fullscreen-button.ytmusic-player',
    ) ?? document.querySelector<HTMLElement>('yt-icon-button.fullscreen-button')
  );
}

function getExitFullscreenButton(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>(
      'yt-icon-button.exit-fullscreen-button.ytmusic-player',
    ) ??
    document.querySelector<HTMLElement>('yt-icon-button.exit-fullscreen-button')
  );
}

function restoreFullscreenApi(
  ownFullscreenElementDescriptor: PropertyDescriptor | undefined,
  requestFullscreenDescriptor: PropertyDescriptor | undefined,
): void {
  if (ownFullscreenElementDescriptor) {
    Object.defineProperty(
      document,
      'fullscreenElement',
      ownFullscreenElementDescriptor,
    );
  } else {
    Reflect.deleteProperty(document, 'fullscreenElement');
  }
  if (requestFullscreenDescriptor) {
    Object.defineProperty(
      Element.prototype,
      'requestFullscreen',
      requestFullscreenDescriptor,
    );
  }
}

function clickNativeFullscreen(button: HTMLElement): void {
  button.click();
  window.dispatchEvent(new Event('resize'));
}

function mockFullscreenRequest(): () => void {
  activeMockRestore?.();

  const ownFullscreenElementDescriptor = Object.getOwnPropertyDescriptor(
    document,
    'fullscreenElement',
  );
  const requestFullscreenDescriptor = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'requestFullscreen',
  );

  let restored = false;
  let restoreTimer: number | null = null;
  let fallbackTimer: number | null = null;

  const restore = () => {
    if (restored) return;
    restored = true;
    if (activeMockRestore === restore) activeMockRestore = null;
    if (restoreTimer !== null) window.clearTimeout(restoreTimer);
    if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
    document.removeEventListener('fullscreenchange', onFullscreenChange, true);
    restoreFullscreenApi(
      ownFullscreenElementDescriptor,
      requestFullscreenDescriptor,
    );
  };

  activeMockRestore = restore;

  const onFullscreenChange = () => {
    if (restoreTimer !== null) window.clearTimeout(restoreTimer);
    restoreTimer = window.setTimeout(restore, 500);
  };

  try {
    Object.defineProperty(document, 'fullscreenElement', {
      get: () => document.documentElement,
      configurable: true,
    });
    Element.prototype.requestFullscreen =
      function requestFullscreen(): Promise<void> {
        document.dispatchEvent(new Event('fullscreenchange'));
        return Promise.resolve();
      };

    document.addEventListener('fullscreenchange', onFullscreenChange, true);
    fallbackTimer = window.setTimeout(restore, 4000);
  } catch (error) {
    restore();
    throw error;
  }

  return restore;
}

function clickLyricsOnlyFullscreen(button: HTMLElement): void {
  let restore = () => {};
  try {
    restore = mockFullscreenRequest();
    clickNativeFullscreen(button);
  } catch (error) {
    restore();
    console.error(
      '[Fullscreen] Could not enter lyrics-only fullscreen:',
      error,
    );
  }
}

function openPlayerPage(): void {
  document.querySelector<HTMLElement>('ytmusic-player-bar')?.click();
}

function openFullscreenMode(mode: FullscreenMode, allowRetry = true): void {
  if (mode === 'window') {
    window.ipcRenderer.send(FULLSCREEN_WINDOW_OPEN);
    return;
  }

  if (isPlayerFullscreen()) {
    const isOsFullscreen =
      activeMockRestore === null && Boolean(document.fullscreenElement);
    const currentMode: FullscreenMode = isOsFullscreen ? 'music' : 'lyrics';
    const exitButton = getExitFullscreenButton();
    if (exitButton) {
      exitButton.click();
      if (currentMode === mode || !allowRetry) {
        return;
      }
      window.setTimeout(() => openFullscreenMode(mode, false), 150);
      return;
    }
  }

  const button = getFullscreenButton();
  if (!button) {
    if (!allowRetry) return;
    openPlayerPage();
    window.setTimeout(() => openFullscreenMode(mode, false), 500);
    return;
  }

  if (mode === 'music') {
    clickNativeFullscreen(button);
  } else {
    clickLyricsOnlyFullscreen(button);
  }
}

function closeModeMenu(immediate = false): void {
  const openMenu = menu;
  menu = null;

  if (openMenu) {
    openMenu.classList.remove('is-open');
    openMenu.classList.add('is-closing');
    if (immediate) {
      openMenu.remove();
    } else {
      window.setTimeout(() => openMenu.remove(), 140);
    }
  }

  if (anchor) {
    anchor.removeAttribute('aria-expanded');
    anchor = null;
  }
  if (outsidePointerHandler) {
    document.removeEventListener('pointerdown', outsidePointerHandler, true);
    outsidePointerHandler = null;
  }
  if (keyHandler) {
    document.removeEventListener('keydown', keyHandler, true);
    keyHandler = null;
  }
  window.removeEventListener('resize', closeModeMenuFromEvent);
}

const closeModeMenuFromEvent = (): void => closeModeMenu();

function focusMenuItem(direction: 1 | -1): void {
  if (!menu) return;
  const items = Array.from(
    menu.querySelectorAll<HTMLElement>('.blfw-mode-item'),
  );
  if (items.length === 0) return;
  const current = items.indexOf(document.activeElement as HTMLElement);
  const next =
    current < 0
      ? direction === 1
        ? 0
        : items.length - 1
      : (current + direction + items.length) % items.length;
  items[next].focus();
}

function openModeMenu(button: HTMLElement): void {
  closeModeMenu(true);
  document
    .querySelectorAll(`#${MENU_ID}`)
    .forEach((element) => element.remove());

  const element = document.createElement('div');
  element.id = MENU_ID;
  element.className = 'blfw-mode-menu';
  element.setAttribute('role', 'menu');
  element.setAttribute('aria-label', 'Fullscreen mode');
  element.innerHTML = `
    <div class="blfw-mode-menu-header">Fullscreen mode</div>
    <button class="blfw-mode-item" type="button" role="menuitem" data-mode="music">
      <span class="blfw-mode-icon">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3H1v6a1 1 0 002 0V5h4a1 1 0 000-2Zm16 6V3h-6a1 1 0 100 2h4v4a1 1 0 002 0ZM2 14a1 1 0 00-1 1v6h6a1 1 0 000-2H3v-4a1 1 0 00-1-1Zm20 0a1 1 0 00-1 1v4h-4a1 1 0 000 2h6v-6a1 1 0 00-1-1Z"/></svg>
      </span>
      <span class="blfw-mode-copy">
        <span class="blfw-mode-label">OS fullscreen</span>
        <span class="blfw-mode-description">Player fullscreen with OS fullscreen</span>
      </span>
    </button>
    <button class="blfw-mode-item" type="button" role="menuitem" data-mode="lyrics">
      <span class="blfw-mode-icon">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zM7 8h6v2H7V8zm0 4h4v2H7v-2zm0 4h7v2H7v-2zm9-9v4.55c-.39-.24-.85-.38-1.34-.38-1.47 0-2.66 1.19-2.66 2.66s1.19 2.66 2.66 2.66 2.66-1.19 2.66-2.66V9h2V7h-3z"/></svg>
      </span>
      <span class="blfw-mode-copy">
        <span class="blfw-mode-label">Windowed fullscreen</span>
        <span class="blfw-mode-description">Player fullscreen without OS fullscreen</span>
      </span>
    </button>
    <div class="blfw-mode-divider"></div>
    <button class="blfw-mode-item" type="button" role="menuitem" data-mode="window">
      <span class="blfw-mode-icon">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zM7 8h6v2H7V8zm0 4h4v2H7v-2zm0 4h7v2H7v-2z"/><path d="M17 3h4v4h-2V6.59l-4.29 4.29-1.41-1.41L17.59 5H17V3z"/></svg>
      </span>
      <span class="blfw-mode-copy">
        <span class="blfw-mode-label">Separate lyrics window</span>
        <span class="blfw-mode-description">Now-playing &amp; lyrics in its own window</span>
      </span>
    </button>
  `;

  document.body.appendChild(element);

  const buttonRect = button.getBoundingClientRect();
  const menuWidth = element.offsetWidth;
  const menuHeight = element.offsetHeight;
  let left = Math.round(buttonRect.right - menuWidth);
  left = Math.max(8, Math.min(left, window.innerWidth - menuWidth - 8));
  let top = Math.round(buttonRect.bottom + 8);
  if (top + menuHeight > window.innerHeight - 8) {
    top = Math.max(8, Math.round(buttonRect.top - menuHeight - 8));
  }
  element.style.left = `${left}px`;
  element.style.top = `${top}px`;

  menu = element;
  anchor = button;
  button.setAttribute('aria-expanded', 'true');

  element
    .querySelectorAll<HTMLButtonElement>('.blfw-mode-item')
    .forEach((item) => {
      item.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        const mode = item.dataset.mode;
        closeModeMenu();
        if (isFullscreenMode(mode)) {
          openFullscreenMode(mode);
        }
      });
    });

  outsidePointerHandler = (event: PointerEvent) => {
    const target = event.target;
    if (
      target instanceof Node &&
      (menu?.contains(target) === true || anchor?.contains(target) === true)
    ) {
      return;
    }
    closeModeMenu();
  };
  document.addEventListener('pointerdown', outsidePointerHandler, true);

  keyHandler = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeModeMenu();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusMenuItem(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusMenuItem(-1);
    }
  };
  document.addEventListener('keydown', keyHandler, true);

  window.addEventListener('resize', closeModeMenuFromEvent);

  requestAnimationFrame(() => {
    if (menu !== element) return;
    element.classList.add('is-open');
    element.querySelector<HTMLElement>('.blfw-mode-item')?.focus();
  });
}

function handleDocumentClick(event: MouseEvent): void {
  if (!event.isTrusted) return;

  const target = event.target;
  if (!(target instanceof Element)) return;

  const button = target.closest<HTMLElement>(
    'yt-icon-button.fullscreen-button',
  );
  if (!button) return;
  if (!button.closest('.top-row-buttons.ytmusic-player')) return;

  if (menu) {
    event.preventDefault();
    event.stopImmediatePropagation();
    closeModeMenu();
    return;
  }

  if (isPlayerFullscreen()) return;

  event.preventDefault();
  event.stopImmediatePropagation();
  openModeMenu(button);
}

export function setupFullscreenControls(): void {
  if (installed) return;
  installed = true;

  document.querySelector('.fullscreen-window-button')?.remove();
  document.querySelector('.fullscreen-lyrics-button')?.remove();

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = controlsCss;
    document.head.appendChild(style);
  }

  document.addEventListener('click', handleDocumentClick, true);
  window.addEventListener(FULLSCREEN_APPLY_MODE_EVENT, (event) => {
    const mode = (event as CustomEvent<unknown>).detail;
    if (isFullscreenMode(mode)) {
      closeModeMenu();
      openFullscreenMode(mode);
    }
  });
}
