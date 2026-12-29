const APP_SHELL_CACHE = 'yt-appshell-assets';
const APP_SHELL_HOME_PATH = '/app_shell_home';
const FONT_CACHE = 'glassy-offline-fonts';
const FONT_STYLE_ID = 'glassy-offline-fonts';
const WAAPI_STUB_HEADER = 'X-Glassy-Waapi-Stub';
const WAAPI_POLYFILL_RE = /web-animations/i;
const MUSIC_ORIGIN =
  'https://music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com';

const GOOGLE_FONT_CSS_RE = /^https?:\/\/fonts\.googleapis\.com\/css2?\?/i;
const GOOGLE_FONT_FILE_RE =
  /^https:\/\/fonts\.gstatic\.com\/.+\.woff2(?:\?.*)?$/i;

export const isAppOffline = (): boolean =>
  !navigator.onLine ||
  Boolean(document.querySelector('ytmusic-app[is-network-banner-visible]'));

const createWaapiStubResponse = (): Response =>
  new Response('', {
    status: 200,
    headers: {
      'Content-Type': 'text/javascript; charset=utf-8',
      [WAAPI_STUB_HEADER]: '1',
    },
  });

export const syncWaapiPolyfillCache = async (
  disablePolyfill: boolean,
): Promise<boolean> => {
  if (!('caches' in window)) return false;

  const cache = await window.caches.open(APP_SHELL_CACHE);
  const requests = await cache.keys();
  let updated = false;

  for (const request of requests) {
    if (!WAAPI_POLYFILL_RE.test(request.url)) continue;

    const existing = await cache.match(request);
    const isStub = existing?.headers.get(WAAPI_STUB_HEADER) === '1';

    if (disablePolyfill) {
      if (!isStub) {
        await cache.put(request, createWaapiStubResponse());
        updated = true;
      }
    } else if (isStub) {
      await cache.delete(request);
      updated = true;
    }
  }

  return updated;
};

const normalizeFontUrl = (href: string): string | null => {
  try {
    const parsed = new URL(href, window.location.href);
    if (parsed.protocol === 'http:') parsed.protocol = 'https:';
    return GOOGLE_FONT_CSS_RE.test(parsed.href) ? parsed.href : null;
  } catch {
    return null;
  }
};

const collectGoogleFontCssUrls = (): string[] => {
  const urls = new Set<string>();
  const links = document.querySelectorAll<HTMLLinkElement>(
    'link[rel="stylesheet"][href]',
  );
  for (const link of links) {
    const normalized = normalizeFontUrl(link.getAttribute('href') ?? '');
    if (normalized) urls.add(normalized);
  }

  const customFonts = window.mainConfig.get('options.customFonts') as
    | {
        youtubeUI?: {
          enabled?: boolean;
          useGoogleFont?: boolean;
          family?: string;
          weight?: number;
        };
        lyrics?: {
          enabled?: boolean;
          useGoogleFont?: boolean;
          family?: string;
          weight?: number;
        };
      }
    | undefined;
  for (const cfg of [customFonts?.youtubeUI, customFonts?.lyrics]) {
    if (!cfg?.enabled || !cfg.useGoogleFont || !cfg.family) continue;
    const family = cfg.family
      .replace(/[<>{};"]/g, '')
      .trim()
      .replace(/ /g, '+');
    const weight = Number.isFinite(cfg.weight) ? cfg.weight : 400;
    if (family) {
      urls.add(
        `https://fonts.googleapis.com/css2?family=${family}:wght@${weight}&display=swap`,
      );
    }
  }

  return [...urls];
};

const collectLoadedGoogleFontFiles = (): string[] => {
  const files = new Set<string>();
  for (const entry of performance.getEntriesByType('resource')) {
    if (GOOGLE_FONT_FILE_RE.test(entry.name)) {
      files.add(entry.name);
    }
  }
  return [...files];
};

const PREFERRED_SUBSET_RE = /\b(latin|latin-ext|vietnamese)\b/i;
const URL_IN_CSS_RE =
  /url\((['"]?)(https:\/\/fonts\.gstatic\.com\/[^)'"]+\.woff2(?:\?[^)'"]*)?)\1\)/gi;

const unicodeRangeMatchesLatinOrVi = (rangeText: string): boolean => {
  for (const part of rangeText.split(',')) {
    const m = /U\+([0-9A-Fa-f?]+)(?:-([0-9A-Fa-f]+))?/i.exec(part.trim());
    if (!m) continue;
    const rawStart = m[1];
    const start = rawStart.includes('?')
      ? Number.parseInt(rawStart.replace(/\?/g, '0'), 16)
      : Number.parseInt(rawStart, 16);
    const end = m[2]
      ? Number.parseInt(m[2], 16)
      : rawStart.includes('?')
        ? Number.parseInt(rawStart.replace(/\?/g, 'F'), 16)
        : start;
    // Basic Latin / Latin-1 / Latin-Ext (0x0000-0x02AF), Vietnamese (0x1E00-0x1EFF), punctuation (0x2000-0x206F)
    if (
      (start <= 0x02af && end >= 0x0020) ||
      (start <= 0x1eff && end >= 0x1e00) ||
      (start <= 0x206f && end >= 0x2000)
    ) {
      return true;
    }
  }
  return false;
};

const extractFontUrlsFromCss = (cssText: string): string[] => {
  const allUrls = new Set<string>();
  const selectedUrls = new Set<string>();
  const blockRe = /(?:\/\*\s*([^*]+?)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(cssText)) !== null) {
    const comment = match[1] ?? '';
    const body = match[2] ?? '';
    const rangeMatch = /unicode-range\s*:\s*([^;]+)/i.exec(body);
    const blockUrls: string[] = [];
    let urlMatch: RegExpExecArray | null;
    URL_IN_CSS_RE.lastIndex = 0;
    while ((urlMatch = URL_IN_CSS_RE.exec(body)) !== null) {
      blockUrls.push(urlMatch[2]);
      allUrls.add(urlMatch[2]);
    }
    if (blockUrls.length === 0) continue;

    if (
      PREFERRED_SUBSET_RE.test(comment) ||
      !rangeMatch ||
      unicodeRangeMatchesLatinOrVi(rangeMatch[1])
    ) {
      for (const u of blockUrls) selectedUrls.add(u);
    }
  }

  return allUrls.size <= 12 ? [...allUrls] : [...selectedUrls];
};

const cacheGoogleFontsForOffline = async (): Promise<void> => {
  if (!('caches' in window) || isAppOffline()) return;

  const cache = await window.caches.open(FONT_CACHE);
  const cssUrls = collectGoogleFontCssUrls();
  const fontUrlsToCache = new Set<string>(collectLoadedGoogleFontFiles());

  await Promise.allSettled(
    cssUrls.map(async (cssUrl) => {
      let cssRes = await cache.match(cssUrl);
      if (!cssRes) {
        const fetched = await fetch(cssUrl, {
          mode: 'cors',
          credentials: 'omit',
        });
        if (fetched.ok) {
          await cache.put(cssUrl, fetched.clone());
          cssRes = fetched;
        }
      }
      if (cssRes) {
        const cssText = await cssRes.text();
        for (const u of extractFontUrlsFromCss(cssText)) {
          fontUrlsToCache.add(u);
        }
      }
    }),
  );

  const missingFontUrls: string[] = [];
  for (const fontUrl of fontUrlsToCache) {
    if (!(await cache.match(fontUrl))) {
      missingFontUrls.push(fontUrl);
    }
  }

  const concurrency = 6;
  for (let i = 0; i < missingFontUrls.length; i += concurrency) {
    if (isAppOffline()) return;
    const batch = missingFontUrls.slice(i, i + concurrency);
    await Promise.allSettled(
      batch.map(async (fontUrl) => {
        const res = await fetch(fontUrl, { mode: 'cors', credentials: 'omit' });
        if (res.ok) await cache.put(fontUrl, res);
      }),
    );
  }
};

const injectCachedOfflineFonts = async (): Promise<void> => {
  if (!('caches' in window) || document.getElementById(FONT_STYLE_ID)) return;

  const cache = await window.caches.open(FONT_CACHE);
  const requests = await cache.keys();
  if (requests.length === 0) return;

  const blobUrls = new Map<string, string>();
  const cssParts: string[] = [];

  for (const req of requests) {
    if (!GOOGLE_FONT_FILE_RE.test(req.url)) continue;
    const res = await cache.match(req);
    if (!res) continue;
    const blob = await res.blob();
    blobUrls.set(req.url, URL.createObjectURL(blob));
  }
  if (blobUrls.size === 0) return;

  const fontFaceBlockRe = /@font-face\s*\{[^}]*\}/g;
  const urlRe = /url\((['"]?)(https:\/\/fonts\.gstatic\.com\/[^)'"]+)\1\)/g;

  for (const req of requests) {
    if (!GOOGLE_FONT_CSS_RE.test(req.url)) continue;
    const res = await cache.match(req);
    if (!res) continue;
    const cssText = await res.text();
    const blocks = cssText.match(fontFaceBlockRe);
    if (!blocks) continue;

    for (const block of blocks) {
      let hasCachedFile = false;
      const rewritten = block.replace(urlRe, (full, _q, fontUrl: string) => {
        const localUrl = blobUrls.get(fontUrl);
        if (!localUrl) return full;
        hasCachedFile = true;
        return `url("${localUrl}")`;
      });
      if (hasCachedFile) cssParts.push(rewritten);
    }
  }

  if (cssParts.length === 0 || document.getElementById(FONT_STYLE_ID)) {
    for (const url of blobUrls.values()) URL.revokeObjectURL(url);
    return;
  }
  const style = document.createElement('style');
  style.id = FONT_STYLE_ID;
  style.textContent = cssParts.join('\n');
  document.head.appendChild(style);
};

const setupOfflineFonts = (): void => {
  if (!('caches' in window)) return;

  let injected = false;
  const tryInjectOffline = () => {
    if (injected) return;
    injected = true;
    injectCachedOfflineFonts().catch((error) => {
      injected = false;
      console.warn('[OfflineShell] Failed to inject cached fonts:', error);
    });
  };

  if (isAppOffline()) {
    tryInjectOffline();
    return;
  }

  window.addEventListener('offline', tryInjectOffline, { once: true });

  let appObserverAttached = false;
  const attachOfflineBannerObserver = () => {
    if (appObserverAttached) return;
    const appEl = document.querySelector('ytmusic-app');
    if (!appEl) return;
    appObserverAttached = true;
    const appObserver = new MutationObserver(() => {
      if (isAppOffline()) {
        appObserver.disconnect();
        tryInjectOffline();
      }
    });
    appObserver.observe(appEl, {
      attributes: true,
      attributeFilter: ['is-network-banner-visible'],
    });
  };
  attachOfflineBannerObserver();

  // Also catch dead-WAN / proxy offline where navigator.onLine stays true.
  const links = document.querySelectorAll<HTMLLinkElement>(
    'link[rel="stylesheet"][href]',
  );
  for (const link of links) {
    if (!normalizeFontUrl(link.getAttribute('href') ?? '')) continue;
    link.addEventListener('error', tryInjectOffline, { once: true });
  }

  window.setTimeout(() => {
    attachOfflineBannerObserver();
    if (isAppOffline()) {
      tryInjectOffline();
      return;
    }

    document.fonts.ready
      .then(() => {
        const missingYouTubeFont =
          !document.fonts.check('500 16px "YouTube Sans"') ||
          !document.fonts.check('400 16px "Roboto"');
        if (missingYouTubeFont || isAppOffline()) {
          tryInjectOffline();
        }
      })
      .catch(() => {});

    cacheGoogleFontsForOffline().catch((error) => {
      console.warn('[OfflineShell] Failed to cache offline fonts:', error);
    });
  }, 1500);
};

export const setupOfflineShell = (): void => {
  if (
    window.location.origin !== MUSIC_ORIGIN ||
    !('caches' in window) ||
    !('serviceWorker' in navigator)
  ) {
    return;
  }

  setupOfflineFonts();

  const disablePolyfill =
    window.mainConfig.get('options.disableWebAnimationsPolyfill') ?? true;
  const appShellHomeUrl = `${MUSIC_ORIGIN}${APP_SHELL_HOME_PATH}`;
  let refreshRequested = false;

  const runSync = () => {
    syncWaapiPolyfillCache(disablePolyfill).catch((error) => {
      console.warn('[OfflineShell] Failed to sync WAAPI cache stub:', error);
    });
  };

  const healOfflineShell = async (registration: ServiceWorkerRegistration) => {
    const cacheUpdated = await syncWaapiPolyfillCache(disablePolyfill);

    if (isAppOffline() || refreshRequested) return;

    const cache = await window.caches.open(APP_SHELL_CACHE);
    const hasShell = Boolean(await cache.match(appShellHomeUrl));

    // Profiles created while web-animations* was cancelled for sw.js are missing /app_shell_home.
    // Re-caching is also needed if a user re-enables the polyfill after it was stubbed.
    const needsShellRefresh = !hasShell || (!disablePolyfill && cacheUpdated);
    if (!needsShellRefresh) return;

    if (!hasShell) {
      await new Promise((resolve) => window.setTimeout(resolve, 2000));
      if (isAppOffline() || (await cache.match(appShellHomeUrl))) {
        await syncWaapiPolyfillCache(disablePolyfill);
        return;
      }
    }

    const worker = navigator.serviceWorker.controller ?? registration.active;
    if (!worker) return;

    refreshRequested = true;
    worker.postMessage({ type: 'refresh_shell' });

    if (!disablePolyfill) return;

    for (const delayMs of [1500, 3000, 5000]) {
      await new Promise((resolve) => window.setTimeout(resolve, delayMs));
      const shellReady = Boolean(await cache.match(appShellHomeUrl));
      await syncWaapiPolyfillCache(disablePolyfill);
      if (shellReady) break;
    }
  };

  navigator.serviceWorker.addEventListener('controllerchange', runSync);

  navigator.serviceWorker.ready
    .then((registration) => {
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          if (installing.state === 'activated') {
            runSync();
          }
        });
      });
      return healOfflineShell(registration);
    })
    .catch((error) => {
      console.warn('[OfflineShell] Service worker check failed:', error);
    });
};
