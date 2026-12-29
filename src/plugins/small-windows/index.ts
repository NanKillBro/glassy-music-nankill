import { t } from '@/i18n';
import { isGlassyMergeTheme } from '@/plugins/better-lyrics/theme';
import { createPlugin } from '@/utils';

import style from './style.css?inline';

const STYLE_ELEMENT_ID = 'glassy-small-windows-style';
const MERGETHEME_STYLE_ID = 'force-nankill-skibidi-theme';

const LAYOUT_SWITCH_SELECTOR = [
  'ytmusic-player-page',
  'ytmusic-player-page canvas',
  'ytmusic-player',
  '#main-panel.ytmusic-player-page',
  '#side-panel.ytmusic-player-page',
  '#player-controls.ytmusic-player-page',
  'ytmusic-player-bar',
  'ytmusic-miniplayer',
  '#player-bar-background',
  '#contentContainer',
  '.content-info-wrapper',
  '.top-row-buttons',
  'tp-yt-paper-tab',
].join(', ');

type Teardown = () => void;
type PlayerControlsElement = HTMLElement & {
  inst?: { onVideoProgress?: (seconds: number) => void };
};
type MoviePlayerElement = HTMLElement & {
  getCurrentTime?: () => number;
};

let teardowns: Teardown[] = [];

function clickPlayerBar(bar: Element | null, legacySelector: string) {
  if (!(bar instanceof HTMLElement)) return;
  if (bar.matches('ytmusic-miniplayer')) {
    bar.click();
  } else {
    bar.querySelector<HTMLElement>(legacySelector)?.click();
  }
}

function ensureStyleOrder(styleEl: HTMLStyleElement) {
  if (!document.head) return;
  const mergeStyle = document.getElementById(MERGETHEME_STYLE_ID);
  if (mergeStyle) {
    if (
      styleEl.parentNode !== document.head ||
      (mergeStyle.compareDocumentPosition(styleEl) &
        Node.DOCUMENT_POSITION_PRECEDING) !==
        0
    ) {
      mergeStyle.after(styleEl);
    }
    return;
  }
  if (styleEl.parentNode !== document.head) {
    document.head.appendChild(styleEl);
  }
}

function teardownAll() {
  for (const fn of teardowns) {
    try {
      fn();
    } catch {
      // Ignore cleanup errors during unload
    }
  }
  teardowns = [];
}

export default createPlugin({
  name: () => t('plugins.small-windows.name'),
  description: () => t('plugins.small-windows.description'),
  restartNeeded: true,
  config: {
    enabled: false,
  },
  renderer: {
    start: async () => {
      teardownAll();

      const blEnabled =
        await window.mainConfig.plugins.isEnabled('better-lyrics');
      const blOptions = window.mainConfig.plugins.getOptions<{
        activeTheme?: string;
      }>('better-lyrics');
      if (!blEnabled || !isGlassyMergeTheme(blOptions?.activeTheme)) {
        return;
      }

      // Inject after mergetheme.js so responsive overrides win equal-specificity ties
      let styleEl = document.getElementById(
        STYLE_ELEMENT_ID,
      ) as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ELEMENT_ID;
      }
      styleEl.textContent = style;
      ensureStyleOrder(styleEl);

      if (document.head && !document.getElementById(MERGETHEME_STYLE_ID)) {
        const headObserver = new MutationObserver(() => {
          if (!styleEl) return;
          ensureStyleOrder(styleEl);
          if (document.getElementById(MERGETHEME_STYLE_ID)) {
            headObserver.disconnect();
          }
        });
        headObserver.observe(document.head, { childList: true });
        teardowns.push(() => headObserver.disconnect());
      }
      teardowns.push(() => {
        document.getElementById(STYLE_ELEMENT_ID)?.remove();
      });

      const phoneLayoutQuery = window.matchMedia('(max-width: 615px)');
      const floatingPlayerQuery = window.matchMedia(
        '(max-width: 615px) and (max-height: 480px), (max-width: 299px)',
      );
      const noLyricsRoomQuery = window.matchMedia(
        '(max-width: 615px) and (max-height: 299px), (max-width: 299px)',
      );

      // YTM's phone player only learns the time while playing, showing NaN:NaN when built paused.
      let pausedTimeTimer: number | null = null;
      const clearPausedTimeTimer = () => {
        if (pausedTimeTimer !== null) {
          window.clearInterval(pausedTimeTimer);
          pausedTimeTimer = null;
        }
      };
      const onPhoneLayoutChange = () => {
        clearPausedTimeTimer();
        if (!phoneLayoutQuery.matches) return;
        let checks = 0;
        pausedTimeTimer = window.setInterval(() => {
          const controls = document.querySelector<PlayerControlsElement>(
            'ytmusic-player-controls',
          );
          if (
            controls
              ?.querySelector('.current-time')
              ?.textContent?.includes('NaN')
          ) {
            const player =
              document.querySelector<MoviePlayerElement>('#movie_player');
            const currentTime = player?.getCurrentTime?.();
            if (
              typeof currentTime === 'number' &&
              Number.isFinite(currentTime)
            ) {
              controls.inst?.onVideoProgress?.(currentTime);
            }
          }
          if (++checks >= 20) {
            clearPausedTimeTimer();
          }
        }, 50);
      };
      phoneLayoutQuery.addEventListener('change', onPhoneLayoutChange);
      teardowns.push(() => {
        phoneLayoutQuery.removeEventListener('change', onPhoneLayoutChange);
        clearPausedTimeTimer();
      });

      // Automatically open/close the player page when resizing into/out of floating player bounds.
      let openedByFloating = false;
      let closeFloatingTimer: number | null = null;

      const openPlayerWhenFloating = () => {
        if (!floatingPlayerQuery.matches) return;
        const layout = document.querySelector('ytmusic-app-layout');
        const page = document.querySelector('ytmusic-player-page');
        if (!layout?.hasAttribute('player-visible') || !page) return;

        if (!layout.hasAttribute('player-page-open')) {
          openedByFloating = true;
          clickPlayerBar(
            layout.querySelector(':scope > [slot="player-bar"]'),
            '.content-info-wrapper',
          );
        }
        if (!noLyricsRoomQuery.matches) return;

        requestAnimationFrame(() => {
          if (page.getAttribute('player-page-ui-state') === 'TABS_VIEW') {
            clickPlayerBar(
              page.querySelector('ytmusic-player-bar, ytmusic-miniplayer'),
              '.content-info-wrapper',
            );
          }
        });
      };

      const closePlayerAfterFloating = () => {
        if (floatingPlayerQuery.matches || !openedByFloating) return;
        if (closeFloatingTimer !== null) {
          window.clearTimeout(closeFloatingTimer);
        }
        closeFloatingTimer = window.setTimeout(() => {
          closeFloatingTimer = null;
          if (floatingPlayerQuery.matches || !openedByFloating) return;
          openedByFloating = false;
          const layout = document.querySelector('ytmusic-app-layout');
          if (!layout?.hasAttribute('player-page-open')) return;
          clickPlayerBar(
            layout.querySelector(':scope > [slot="player-bar"]'),
            '.toggle-player-page-button',
          );
        }, 100);
      };

      floatingPlayerQuery.addEventListener('change', openPlayerWhenFloating);
      floatingPlayerQuery.addEventListener('change', closePlayerAfterFloating);
      noLyricsRoomQuery.addEventListener('change', openPlayerWhenFloating);
      teardowns.push(() => {
        floatingPlayerQuery.removeEventListener(
          'change',
          openPlayerWhenFloating,
        );
        floatingPlayerQuery.removeEventListener(
          'change',
          closePlayerAfterFloating,
        );
        noLyricsRoomQuery.removeEventListener('change', openPlayerWhenFloating);
        if (closeFloatingTimer !== null) {
          window.clearTimeout(closeFloatingTimer);
          closeFloatingTimer = null;
        }
      });

      // Jump layout-switch animations to their end so pages don't trail behind a resize.
      let layoutSwitchTimer: number | null = null;
      const finishLayoutAnimation = (event: Event) => {
        const target = event.target;
        if (
          !(target instanceof Element) ||
          !target.matches(LAYOUT_SWITCH_SELECTOR)
        ) {
          return;
        }
        for (const animation of target.getAnimations()) {
          if (animation.effect?.getComputedTiming().endTime !== Infinity) {
            animation.finish();
          }
        }
      };

      const stopSkippingLayoutAnimations = () => {
        document.removeEventListener(
          'transitionrun',
          finishLayoutAnimation,
          true,
        );
        document.removeEventListener(
          'animationstart',
          finishLayoutAnimation,
          true,
        );
        if (layoutSwitchTimer !== null) {
          window.clearTimeout(layoutSwitchTimer);
          layoutSwitchTimer = null;
        }
      };

      const skipLayoutSwitchAnimations = () => {
        document.addEventListener('transitionrun', finishLayoutAnimation, true);
        document.addEventListener(
          'animationstart',
          finishLayoutAnimation,
          true,
        );
        if (layoutSwitchTimer !== null) {
          window.clearTimeout(layoutSwitchTimer);
        }
        layoutSwitchTimer = window.setTimeout(
          stopSkippingLayoutAnimations,
          500,
        );
      };

      phoneLayoutQuery.addEventListener('change', skipLayoutSwitchAnimations);
      floatingPlayerQuery.addEventListener(
        'change',
        skipLayoutSwitchAnimations,
      );
      teardowns.push(() => {
        phoneLayoutQuery.removeEventListener(
          'change',
          skipLayoutSwitchAnimations,
        );
        floatingPlayerQuery.removeEventListener(
          'change',
          skipLayoutSwitchAnimations,
        );
        stopSkippingLayoutAnimations();
      });

      // Narrow windows hide the menu, logo, and buttons beside an open search box.
      const syncSearchOpenState = () => {
        const box = document.querySelector(
          'ytmusic-nav-bar ytmusic-search-box',
        );
        box
          ?.closest('ytmusic-nav-bar')
          ?.classList.toggle(
            'glassy-search-open',
            box.matches('[has-query], [opened]'),
          );
      };
      syncSearchOpenState();

      if (document.documentElement) {
        const searchOpenObserver = new MutationObserver((records) => {
          for (const record of records) {
            if (
              record.target instanceof Element &&
              record.target.localName === 'ytmusic-search-box'
            ) {
              syncSearchOpenState();
              return;
            }
          }
        });
        searchOpenObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['opened', 'has-query'],
          subtree: true,
        });
        teardowns.push(() => {
          searchOpenObserver.disconnect();
          document
            .querySelector('ytmusic-nav-bar.glassy-search-open')
            ?.classList.remove('glassy-search-open');
        });
      }
    },
    stop: () => {
      teardownAll();
    },
  },
});
