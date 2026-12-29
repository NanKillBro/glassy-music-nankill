const STYLE_ID = 'glassy-hide-comments-tab';
const TAB_ATTR = 'data-glassy-comments-tab';
// Match mergetheme.js's `display: flex !important` selector specificity (0,2,3) + attr.
const HIDE_CSS = `ytmusic-player-page tp-yt-paper-tabs.tab-header-container tp-yt-paper-tab.tab-header[${TAB_ATTR}] { display: none !important; }`;

interface RawTabShape {
  tabRenderer?: RawTabShape;
  content?: {
    sectionListRenderer?: unknown;
    musicQueueRenderer?: unknown;
  };
  endpoint?: unknown;
}

interface PlayerPageElement extends HTMLElement {
  tabs?: RawTabShape[];
}

interface PaperTabsElement extends HTMLElement {
  select?: (index: number) => void;
}

/**
 * Matches YTM's player-page Comments tab without relying on localized labels or
 * tab position: Up next uses `content.musicQueueRenderer` and Lyrics/Related
 * use `endpoint.browseEndpoint`, while Comments uses `content.sectionListRenderer`
 * with neither.
 */
export function isCommentsTabRenderer(rawTab: unknown): boolean {
  if (!rawTab || typeof rawTab !== 'object') {
    return false;
  }
  const candidate = rawTab as RawTabShape;
  const tab =
    candidate.tabRenderer && typeof candidate.tabRenderer === 'object'
      ? candidate.tabRenderer
      : candidate;
  return Boolean(
    tab.content?.sectionListRenderer &&
      !tab.content.musicQueueRenderer &&
      !tab.endpoint,
  );
}

export interface CommentsTabController {
  setEnabled: (enabled: boolean) => void;
  sync: () => void;
}

export function createCommentsTabController(
  doc: Document = document,
): CommentsTabController {
  let enabled = false;
  let playerPage: PlayerPageElement | null = null;
  let observedTabsContainer: Element | null = null;
  let tabsObserver: MutationObserver | null = null;
  let taggedTab: HTMLElement | null = null;

  const ensureStyle = () => {
    if (doc.getElementById(STYLE_ID)) {
      return;
    }
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = HIDE_CSS;
    doc.head.appendChild(style);
  };

  const removeStyle = () => {
    doc.getElementById(STYLE_ID)?.remove();
  };

  const clearTaggedTab = () => {
    if (taggedTab?.hasAttribute(TAB_ATTR)) {
      taggedTab.removeAttribute(TAB_ATTR);
    }
    taggedTab = null;
  };

  const disconnectObserver = () => {
    tabsObserver?.disconnect();
    tabsObserver = null;
    observedTabsContainer = null;
  };

  const selectFallbackTab = (
    tabsHost: PaperTabsElement,
    tabs: HTMLElement[],
    hiddenIndex: number,
  ) => {
    const target = tabs[hiddenIndex];
    const isSelected =
      target.classList.contains('iron-selected') ||
      target.getAttribute('aria-selected') === 'true';
    if (!isSelected) {
      return;
    }

    const fallbackIndex = tabs.findIndex(
      (tab, index) =>
        index !== hiddenIndex &&
        !tab.hasAttribute(TAB_ATTR) &&
        tab.getAttribute('aria-disabled') !== 'true',
    );
    if (fallbackIndex < 0) {
      return;
    }

    if (typeof tabsHost.select === 'function') {
      tabsHost.select(fallbackIndex);
    } else {
      tabs[fallbackIndex].click();
    }
  };

  const attachTabsObserver = (tabsHost: PaperTabsElement) => {
    const container = tabsHost.querySelector('#tabsContent') ?? tabsHost;
    if (observedTabsContainer === container && tabsObserver) {
      return;
    }
    disconnectObserver();
    observedTabsContainer = container;
    tabsObserver = new MutationObserver(() => {
      sync();
    });
    // Direct childList only so playback updates never fire this observer.
    tabsObserver.observe(container, { childList: true });
  };

  const sync = () => {
    if (!enabled) {
      return;
    }

    if (!playerPage?.isConnected) {
      playerPage = doc.querySelector<PlayerPageElement>('ytmusic-player-page');
    }
    if (!playerPage) {
      return;
    }

    const tabsHost = playerPage.querySelector<PaperTabsElement>(
      'tp-yt-paper-tabs.tab-header-container',
    );
    if (!tabsHost) {
      return;
    }

    attachTabsObserver(tabsHost);

    const rawTabs = playerPage.tabs;
    const tabEls = Array.from(
      tabsHost.querySelectorAll<HTMLElement>('tp-yt-paper-tab.tab-header'),
    );
    if (!Array.isArray(rawTabs) || rawTabs.length !== tabEls.length) {
      return;
    }

    const commentsIndex = rawTabs.findIndex(isCommentsTabRenderer);
    if (commentsIndex < 0) {
      clearTaggedTab();
      return;
    }

    const commentsTab = tabEls[commentsIndex];
    if (taggedTab && taggedTab !== commentsTab) {
      clearTaggedTab();
    }
    if (!commentsTab.hasAttribute(TAB_ATTR)) {
      commentsTab.setAttribute(TAB_ATTR, '1');
    }
    taggedTab = commentsTab;

    selectFallbackTab(tabsHost, tabEls, commentsIndex);
  };

  const onVideoDataChange = () => {
    sync();
  };

  const setEnabled = (nextEnabled: boolean) => {
    if (nextEnabled === enabled) {
      return;
    }
    enabled = nextEnabled;

    if (enabled) {
      ensureStyle();
      doc.addEventListener('videodatachange', onVideoDataChange);
      sync();
    } else {
      doc.removeEventListener('videodatachange', onVideoDataChange);
      disconnectObserver();
      clearTaggedTab();
      removeStyle();
      playerPage = null;
    }
  };

  return { setEnabled, sync };
}
