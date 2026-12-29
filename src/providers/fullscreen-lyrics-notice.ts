import {
  FULLSCREEN_WINDOW_NOTICE_STATE,
  FULLSCREEN_WINDOW_NOTICE_STATE_REQUEST,
} from '@/fullscreen-lyrics-window/channels';
import { t } from '@/i18n';

import type { FullscreenNoticeState } from '@/fullscreen-lyrics-window/types';

const TAB_HEADER_CLASS = 'tab-header style-scope ytmusic-player-page';
const NOTICE_ID = 'blfw-duplicate-lyrics-notice';
const NOTICE_VISIBLE_CLASS = 'blfw-duplicate-lyrics-notice--visible';
const KARAOKE_ACTIVE_ATTR = 'blyrics-karaoke';
const PLAYER_PAGE_STATES = new Set([
  'PLAYER_PAGE_OPEN',
  'FULLSCREEN',
  'MINIPLAYER_IN_PLAYER_PAGE',
]);

let initialized = false;
let fullscreenOpen = false;
let noticeEnabled = true;
let dismissed = false;
let rafId: number | null = null;
let notice: HTMLDivElement | null = null;
let observer: MutationObserver | null = null;
let observedPlayerPage: Element | null = null;
let observedLyricsTab: Element | null = null;
let observedTabParent: Element | null = null;
let observedAppLayout: Element | null = null;
let usingBodyFallback = false;

function shouldWatch(): boolean {
  return fullscreenOpen && noticeEnabled && !dismissed;
}

function getLyricsTab(): HTMLElement | undefined {
  return document.getElementsByClassName(TAB_HEADER_CLASS)[1] as
    | HTMLElement
    | undefined;
}

function isLyricsTabShowing(): boolean {
  if (
    document
      .querySelector('ytmusic-app-layout')
      ?.hasAttribute(KARAOKE_ACTIVE_ATTR)
  ) {
    return false;
  }

  const tab = getLyricsTab();
  if (!tab || tab.getAttribute('aria-selected') !== 'true') return false;

  const playerState = document
    .getElementById('player-page')
    ?.getAttribute('player-ui-state');
  if (playerState && !PLAYER_PAGE_STATES.has(playerState)) return false;

  const tabRenderer =
    document.querySelector<HTMLElement>('#tab-renderer') ??
    document.getElementById('tab-renderer');
  return (
    !tabRenderer ||
    tabRenderer.checkVisibility?.({ visibilityProperty: true }) !== false
  );
}

function disconnectObserver(): void {
  observer?.disconnect();
  observer = null;
  observedPlayerPage = null;
  observedLyricsTab = null;
  observedTabParent = null;
  observedAppLayout = null;
  usingBodyFallback = false;
}

function cancelScheduledSync(): void {
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function syncObserver(): void {
  if (!shouldWatch()) {
    disconnectObserver();
    return;
  }

  const playerPage = document.getElementById('player-page');
  const lyricsTab = getLyricsTab() ?? null;
  const tabParent = lyricsTab?.parentElement ?? null;
  const appLayout = document.querySelector('ytmusic-app-layout');

  if (playerPage && lyricsTab) {
    if (
      observer &&
      !usingBodyFallback &&
      observedPlayerPage === playerPage &&
      observedLyricsTab === lyricsTab &&
      observedTabParent === tabParent &&
      observedAppLayout === appLayout &&
      playerPage.isConnected &&
      lyricsTab.isConnected &&
      (!tabParent || tabParent.isConnected) &&
      (!appLayout || appLayout.isConnected)
    ) {
      return;
    }

    disconnectObserver();
    observer = new MutationObserver(schedule);
    observer.observe(playerPage, {
      attributes: true,
      attributeFilter: ['player-ui-state'],
    });
    observer.observe(lyricsTab, {
      attributes: true,
      attributeFilter: ['aria-selected'],
    });
    if (tabParent) {
      observer.observe(tabParent, { childList: true });
    }
    if (appLayout) {
      observer.observe(appLayout, {
        attributes: true,
        attributeFilter: [KARAOKE_ACTIVE_ATTR],
      });
    }
    observedPlayerPage = playerPage;
    observedLyricsTab = lyricsTab;
    observedTabParent = tabParent;
    observedAppLayout = appLayout;
    usingBodyFallback = false;
    return;
  }

  // Player page or tab headers have not mounted yet; watch until they appear.
  if (observer && usingBodyFallback) return;
  disconnectObserver();
  if (!document.body) return;
  observer = new MutationObserver(schedule);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-selected', 'player-ui-state'],
  });
  usingBodyFallback = true;
}

function ensureNotice(): HTMLDivElement {
  if (notice) return notice;

  const element = document.createElement('div');
  element.id = NOTICE_ID;
  element.className = 'blfw-duplicate-lyrics-notice';
  element.setAttribute('role', 'status');

  const text = document.createElement('span');
  text.textContent = t('main.fullscreen-lyrics-notice.message');
  element.append(text);

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'blfw-duplicate-lyrics-notice__dismiss';
  dismiss.textContent = t('main.fullscreen-lyrics-notice.dismiss');
  dismiss.addEventListener('click', (event) => {
    event.stopPropagation();
    dismissed = true;
    cancelScheduledSync();
    sync();
  });
  element.append(dismiss);

  document.body.append(element);
  notice = element;
  return element;
}

function sync(): void {
  rafId = null;
  syncObserver();
  const visible = shouldWatch() && isLyricsTabShowing();
  if (!visible) {
    notice?.classList.remove(NOTICE_VISIBLE_CLASS);
    return;
  }
  const wasCreated = notice === null;
  const el = ensureNotice();
  if (wasCreated) {
    rafId = requestAnimationFrame(() => {
      rafId = null;
      if (shouldWatch() && isLyricsTabShowing()) {
        el.classList.add(NOTICE_VISIBLE_CLASS);
      }
    });
    return;
  }
  el.classList.add(NOTICE_VISIBLE_CLASS);
}

function schedule(): void {
  if (!shouldWatch()) {
    cancelScheduledSync();
    disconnectObserver();
    notice?.classList.remove(NOTICE_VISIBLE_CLASS);
    return;
  }
  if (rafId !== null) return;
  rafId = requestAnimationFrame(sync);
}

export function setupFullscreenLyricsNotice(): void {
  if (initialized) return;
  initialized = true;

  window.ipcRenderer.on(
    FULLSCREEN_WINDOW_NOTICE_STATE,
    (_event, state: FullscreenNoticeState) => {
      fullscreenOpen = state?.open === true;
      noticeEnabled = state?.enabled !== false;
      schedule();
    },
  );
  window.ipcRenderer.send(FULLSCREEN_WINDOW_NOTICE_STATE_REQUEST);
}
