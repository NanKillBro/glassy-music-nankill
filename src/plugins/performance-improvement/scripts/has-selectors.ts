const FILTER_ATTR = 'show-filter-search';
const SECTION_LIST_TAG = 'ytmusic-section-list-renderer';
const SECTION_FILTER_ATTR = 'pi-filter-search';

const DROPPED_PARTS = [
  /\.ytp-/,
  /ytmusicGridCarouselShelf/,
  /ytwChannelBlocks/,
  /#items\.ytmusic-carousel:has/,
  /^:has\(/,
];

const SECTION_FILTER_HAS = new RegExp(
  `${SECTION_LIST_TAG}:has\\([\\w-]+\\[${FILTER_ATTR}\\]\\)`,
  'g',
);

const processedSheets = new WeakSet<CSSStyleSheet>();
let initialized = false;

const splitSelectors = (selectorText: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < selectorText.length; i++) {
    const char = selectorText[i];
    if (char === '(') depth++;
    else if (char === ')') depth--;
    else if (char === ',' && depth === 0) {
      parts.push(selectorText.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(selectorText.slice(start).trim());
  return parts;
};

// Skip Better Lyrics / Glassy / extension stylesheets so custom :has() rules
// (e.g. mergetheme.js .ytmusicGridCarouselShelfContents thumbnail overlays) are never stripped.
const isNonYtmStyleSheet = (sheet: CSSStyleSheet): boolean => {
  if (sheet.href?.startsWith('chrome-extension://')) return true;
  const owner = sheet.ownerNode;
  if (owner instanceof HTMLStyleElement) {
    const id = owner.id;
    if (
      id.includes('blyrics') ||
      id.includes('nankill') ||
      id.includes('glassy')
    ) {
      return true;
    }
    const text = owner.textContent ?? '';
    if (
      text.includes('MERGED THEME') ||
      text.includes('--blyrics-') ||
      text.includes('glassy-transparent-player') ||
      text.includes('data-pi-')
    ) {
      return true;
    }
  }
  return false;
};

const rewriteSelector = (selectorText: string): string[] =>
  splitSelectors(selectorText)
    .filter(
      (part) =>
        !part.includes(':has(') ||
        !DROPPED_PARTS.some((pattern) => pattern.test(part)),
    )
    .map((part) =>
      part.replace(
        SECTION_FILTER_HAS,
        `${SECTION_LIST_TAG}[${SECTION_FILTER_ATTR}]`,
      ),
    );

const rewriteRules = (rules: CSSRuleList) => {
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    if (rule instanceof CSSStyleRule) {
      if (!rule.selectorText.includes(':has(')) continue;
      const parts = rewriteSelector(rule.selectorText);
      const parent = rule.parentRule ?? rule.parentStyleSheet;
      if (parts.length === 0 && parent && 'deleteRule' in parent) {
        parent.deleteRule(i);
      } else {
        const nextSelector = parts.join(', ');
        if (nextSelector !== rule.selectorText) {
          rule.selectorText = nextSelector;
        }
      }
    } else if (rule instanceof CSSGroupingRule) {
      rewriteRules(rule.cssRules);
    }
  }
};

const rewriteSheet = (sheet: CSSStyleSheet | null) => {
  if (!sheet || processedSheets.has(sheet)) return;
  processedSheets.add(sheet);
  if (isNonYtmStyleSheet(sheet)) return;
  try {
    rewriteRules(sheet.cssRules);
  } catch {
    // Cross-origin sheets without CORS cannot be read.
  }
};

const syncSectionFilter = (shelf: Element) => {
  shelf
    .closest(SECTION_LIST_TAG)
    ?.toggleAttribute(SECTION_FILTER_ATTR, shelf.hasAttribute(FILTER_ATTR));
};

export const injectHasSelectorFix = () => {
  if (initialized) return;
  initialized = true;

  for (const sheet of document.styleSheets) rewriteSheet(sheet);

  for (const shelf of document.querySelectorAll(`[${FILTER_ATTR}]`)) {
    syncSectionFilter(shelf);
  }

  document.addEventListener(
    'load',
    (event) => {
      if (event.target instanceof HTMLLinkElement) {
        rewriteSheet(event.target.sheet);
      }
    },
    true,
  );

  // YTM also injects Polymer <style> elements directly into <head> after initial plugin startup.
  if (document.head) {
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLStyleElement) {
            rewriteSheet(node.sheet);
          } else if (node instanceof HTMLLinkElement && node.sheet) {
            rewriteSheet(node.sheet);
          }
        }
      }
    }).observe(document.head, { childList: true });
  }

  new MutationObserver((records) => {
    for (const record of records) syncSectionFilter(record.target as Element);
  }).observe(document, {
    subtree: true,
    attributeFilter: [FILTER_ATTR],
  });
};
