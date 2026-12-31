export const BETTER_LYRICS_LOCALES = [
  'cs',
  'de',
  'en',
  'es',
  'fil',
  'fr',
  'hu',
  'id',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt_BR',
  'pt_PT',
  'ro',
  'ru',
  'th',
  'tr',
  'uk',
  'uz',
  'vi',
  'zh_CN',
  'zh_TW',
] as const;

export type BetterLyricsLocale = (typeof BETTER_LYRICS_LOCALES)[number];

const BETTER_LYRICS_LOCALE_SET = new Set<string>(BETTER_LYRICS_LOCALES);

const APP_TO_BL_LOCALE_MAP: Record<string, BetterLyricsLocale> = {
  'pt-BR': 'pt_BR',
  'pt': 'pt_PT',
  'zh-CN': 'zh_CN',
  'zh-TW': 'zh_TW',
};

const BL_TO_APP_LOCALE_MAP: Record<string, string> = {
  pt_BR: 'pt-BR',
  pt_PT: 'pt',
  zh_CN: 'zh-CN',
  zh_TW: 'zh-TW',
};

export const BETTER_LYRICS_TRANSLATION_CODES = new Set<string>([
  'af',
  'ak',
  'am',
  'ar',
  'as',
  'ay',
  'az',
  'be',
  'bho',
  'bm',
  'bn',
  'bs',
  'ca',
  'ceb',
  'ckb',
  'co',
  'cs',
  'cy',
  'da',
  'de',
  'doi',
  'dv',
  'ee',
  'el',
  'en',
  'eo',
  'es',
  'et',
  'eu',
  'fa',
  'fi',
  'fil',
  'fr',
  'fy',
  'ga',
  'gd',
  'gl',
  'gn',
  'gom',
  'gu',
  'ha',
  'haw',
  'he',
  'hi',
  'hmn',
  'hr',
  'ht',
  'hu',
  'hy',
  'id',
  'ig',
  'ilo',
  'is',
  'it',
  'ja',
  'jv',
  'ka',
  'kk',
  'km',
  'kn',
  'ko',
  'kri',
  'ku',
  'ky',
  'la',
  'lb',
  'lg',
  'ln',
  'lo',
  'lt',
  'lus',
  'lv',
  'mai',
  'mg',
  'mi',
  'mk',
  'ml',
  'mn',
  'mni-Mtei',
  'mr',
  'ms',
  'mt',
  'my',
  'ne',
  'nl',
  'no',
  'nso',
  'ny',
  'om',
  'or',
  'pa',
  'pl',
  'ps',
  'pt',
  'qu',
  'ro',
  'ru',
  'rw',
  'sa',
  'sd',
  'si',
  'sk',
  'sl',
  'sm',
  'sn',
  'so',
  'sq',
  'sr',
  'st',
  'su',
  'sv',
  'sw',
  'ta',
  'te',
  'tg',
  'th',
  'ti',
  'tk',
  'tl',
  'tr',
  'ts',
  'tt',
  'ug',
  'uk',
  'ur',
  'uz',
  'vi',
  'xh',
  'yi',
  'yo',
  'zh-CN',
  'zh-TW',
  'zu',
]);

const APP_TO_TRANSLATION_MAP: Record<string, string | null> = {
  'be-Latn': 'be',
  'kmr': 'ku',
  'nb': 'no',
  'pt-BR': 'pt',
  'sah': null,
};

export const GLASSY_APP_LANGUAGE_KEY = 'glassy-app-language';
export const GLASSY_UI_LANGUAGE_ATTR = 'data-glassy-language';
export const GLASSY_TRANSLATION_LANGUAGE_ATTR =
  'data-glassy-translation-language';
export const GLASSY_LANGUAGE_EVENT = 'glassy:language-changed';

export interface SyncedLanguagePayload {
  appLanguage: string;
  uiLanguage: BetterLyricsLocale | 'auto';
  translationLanguage: string | null;
}

export function appToBetterLyricsLocale(
  appLang?: string,
): BetterLyricsLocale | 'auto' {
  if (!appLang) return 'auto';
  const mapped = APP_TO_BL_LOCALE_MAP[appLang];
  if (mapped) return mapped;
  const normalized = appLang.replace(/-/g, '_');
  if (BETTER_LYRICS_LOCALE_SET.has(normalized)) {
    return normalized as BetterLyricsLocale;
  }
  return 'auto';
}

export function betterLyricsToAppLocale(
  blLocale?: string,
  availableAppLanguages?: readonly string[],
): string | null {
  if (!blLocale || blLocale === 'auto') return null;
  const candidate = BL_TO_APP_LOCALE_MAP[blLocale] ?? blLocale.replace(/_/g, '-');
  if (availableAppLanguages && !availableAppLanguages.includes(candidate)) {
    return null;
  }
  return candidate;
}

export function appToTranslationLanguage(appLang?: string): string | null {
  if (!appLang) return null;
  if (Object.hasOwn(APP_TO_TRANSLATION_MAP, appLang)) {
    return APP_TO_TRANSLATION_MAP[appLang];
  }
  if (BETTER_LYRICS_TRANSLATION_CODES.has(appLang)) {
    return appLang;
  }
  const base = appLang.split('-')[0];
  if (base && BETTER_LYRICS_TRANSLATION_CODES.has(base)) {
    return base;
  }
  return null;
}

export function resolveSyncedLanguagePayload(
  appLang?: string,
): SyncedLanguagePayload {
  const resolvedApp = appLang || 'en';
  return {
    appLanguage: resolvedApp,
    uiLanguage: appToBetterLyricsLocale(resolvedApp),
    translationLanguage: appToTranslationLanguage(resolvedApp),
  };
}

export function buildPublishLanguageScript(appLang?: string): string {
  const payload = resolveSyncedLanguagePayload(appLang);
  return `(function(){try{var p=${JSON.stringify(payload)};localStorage.setItem(${JSON.stringify(GLASSY_APP_LANGUAGE_KEY)},JSON.stringify(p));var r=document.documentElement;if(r){r.setAttribute(${JSON.stringify(GLASSY_UI_LANGUAGE_ATTR)},p.uiLanguage);if(p.translationLanguage){r.setAttribute(${JSON.stringify(GLASSY_TRANSLATION_LANGUAGE_ATTR)},p.translationLanguage);}else{r.removeAttribute(${JSON.stringify(GLASSY_TRANSLATION_LANGUAGE_ATTR)});}}window.dispatchEvent(new CustomEvent(${JSON.stringify(GLASSY_LANGUAGE_EVENT)},{detail:p}));}catch(e){}})();`;
}
