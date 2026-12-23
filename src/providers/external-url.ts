export const GLASSY_PROTOCOL = 'glassymusic';
export const LEGACY_APP_PROTOCOL =
  '\u0079\u006f\u0075\u0074\u0075\u0062\u0065\u006d\u0075\u0073\u0069\u0063';
export const SUPPORTED_PROTOCOLS = [
  GLASSY_PROTOCOL,
  LEGACY_APP_PROTOCOL,
] as const;

export const MUSIC_HOSTNAME = 'music.\u0079\u006f\u0075\u0074\u0075\u0062\u0065.com';

export type ExternalAction =
  | { type: 'url'; url: string }
  | { type: 'command'; command: string; args: string[] };

const safeDecodeURIComponent = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

export function normalizeMusicUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  const parsed = URL.parse(trimmed);
  if (!parsed) {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  if (parsed.hostname.toLowerCase() !== MUSIC_HOSTNAME) {
    return null;
  }

  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') {
    return null;
  }

  parsed.protocol = 'https:';
  return parsed.toString();
}

const extractOpenQueryUrl = (query: string): string | null => {
  // Preserve unencoded inner query strings (e.g. ?url=https://...&list=...)
  // that URLSearchParams would otherwise split at the first '&'.
  if (/^url=https?:\/\//i.test(query)) {
    return normalizeMusicUrl(query.slice(4));
  }

  const params = new URLSearchParams(query);
  const candidate = params.get('url');
  return candidate ? normalizeMusicUrl(candidate) : null;
};

export function parseProtocolUri(raw: string): ExternalAction | null {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();

  const matchedScheme = SUPPORTED_PROTOCOLS.find((scheme) =>
    lower.startsWith(`${scheme}://`),
  );
  if (!matchedScheme) {
    return null;
  }

  const rest = trimmed.slice(matchedScheme.length + 3);
  if (!rest) {
    return null;
  }

  // Direct URL shorthand: <scheme>://https://...
  if (/^https?:\/\//i.test(rest)) {
    const normalized = normalizeMusicUrl(rest);
    return normalized ? { type: 'url', url: normalized } : null;
  }

  // Query form: <scheme>://open?url=... or <scheme>://open/?url=...
  const openQueryMatch = /^open\/?\?(.+)$/i.exec(rest);
  if (openQueryMatch) {
    const normalized = extractOpenQueryUrl(openQueryMatch[1]);
    return normalized ? { type: 'url', url: normalized } : null;
  }

  // Path form: <scheme>://open/https://...
  const openPathMatch = /^open\/(.+)$/i.exec(rest);
  if (openPathMatch) {
    const candidate = openPathMatch[1];
    const normalized =
      normalizeMusicUrl(candidate) ??
      normalizeMusicUrl(safeDecodeURIComponent(candidate));
    return normalized ? { type: 'url', url: normalized } : null;
  }

  const withoutTrailingSlash = rest.endsWith('/') ? rest.slice(0, -1) : rest;
  const decoded = safeDecodeURIComponent(withoutTrailingSlash);
  const parts = decoded.split(' ');
  const command = parts.shift() ?? '';

  if (!command) {
    return null;
  }

  if (command.toLowerCase() === 'open') {
    const normalized = normalizeMusicUrl(parts.join(' '));
    return normalized ? { type: 'url', url: normalized } : null;
  }

  return { type: 'command', command, args: parts };
}

export function parseExternalInput(raw: string): ExternalAction | null {
  const protocolAction = parseProtocolUri(raw);
  if (protocolAction) {
    return protocolAction;
  }

  const directUrl = normalizeMusicUrl(raw);
  if (directUrl) {
    return { type: 'url', url: directUrl };
  }

  return null;
}

export function extractExternalActionFromArgv(
  argv: readonly string[],
): ExternalAction | null {
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) {
      continue;
    }

    const action = parseExternalInput(arg);
    if (action) {
      return action;
    }
  }

  return null;
}
