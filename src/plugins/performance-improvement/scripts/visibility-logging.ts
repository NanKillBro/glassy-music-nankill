const PROBE_TAG = 'yt-formatted-string';
const LIST_ITEM_TAG = 'ytmusic-responsive-list-item-renderer';

const LOGGING_ONLY_TAGS = new Set([
  'yt-formatted-string',
  'ytmusic-menu-renderer',
  'ytmusic-like-button-renderer',
  'ytmusic-thumbnail-renderer',
  'ytmusic-item-thumbnail-overlay-renderer',
  'ytmusic-play-button-renderer',
]);

type VisibilityOption = { state?: string };
type VisibilityKey = { element: Element; option: VisibilityOption };
type VisibilityMonitor = {
  handlers?: Map<Element, Map<VisibilityOption, unknown>>;
  observe: (
    this: VisibilityMonitor,
    element: Element,
    callback: unknown,
    option: VisibilityOption,
  ) => VisibilityKey;
  unobserveByKey?: (key: VisibilityKey) => void;
};

// Keep list-row prescan observers (used to mark rows rendered) and image lazy-loading observers.
const isLoggingOnly = (element: Element, option?: VisibilityOption): boolean =>
  LOGGING_ONLY_TAGS.has(element.localName) ||
  (element.localName === LIST_ITEM_TAG && option?.state !== 'prescan');

let patched = false;

const patchMonitor = () => {
  if (patched) return;
  const element = document.createElement(PROBE_TAG) as HTMLElement & {
    polymerController?: { visibilityObserver?: VisibilityMonitor };
  };
  const monitor = element.polymerController?.visibilityObserver;
  if (!monitor) return;

  const proto = Object.getPrototypeOf(monitor) as VisibilityMonitor | null;
  if (!proto || typeof proto.observe !== 'function') return;

  const original = proto.observe;
  proto.observe = function (target, callback, option) {
    return isLoggingOnly(target, option)
      ? { element: target, option }
      : original.call(this, target, callback, option);
  };

  if (
    monitor.handlers instanceof Map &&
    typeof monitor.unobserveByKey === 'function'
  ) {
    for (const [target, options] of monitor.handlers) {
      if (!(options instanceof Map)) continue;
      for (const option of [...options.keys()]) {
        if (isLoggingOnly(target, option)) {
          monitor.unobserveByKey({ element: target, option });
        }
      }
    }
  }
  patched = true;
};

export const injectVisibilityLoggingFix = () => {
  customElements.whenDefined(PROBE_TAG).then(patchMonitor).catch(console.error);
};
