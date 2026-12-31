const LIST_ITEM_TAG = 'ytmusic-responsive-list-item-renderer';
const ALWAYS_SYNC_ANCESTOR = 'ytmusic-player-bar, ytmusic-miniplayer';

const ITEM_TAGS = [
  LIST_ITEM_TAG,
  'ytmusic-like-button-renderer',
  'ytmusic-play-button-renderer',
  'ytmusic-player-queue',
  'ytmusic-player-queue-item',
  'ytmusic-playlist-panel-video-wrapper-renderer',
] as const;

type ReduxController = {
  hostElement?: Element;
  updateReduxProperties: (this: ReduxController) => void;
};

type Original = ReduxController['updateReduxProperties'];

const targets = new WeakMap<ReduxController, Element | null>();
const nearTargets = new WeakSet<Element>();
const knownTargets = new WeakSet<Element>();
const pending = new WeakMap<Element, Map<ReduxController, Original>>();
const patchedTags = new Set<string>();

let observer: IntersectionObserver | null = null;

const getObserver = (): IntersectionObserver => {
  if (!observer) {
    observer = new IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          if (!isIntersecting) {
            nearTargets.delete(target);
            continue;
          }
          nearTargets.add(target);
          const controllers = pending.get(target);
          pending.delete(target);
          controllers?.forEach((original, controller) =>
            original.call(controller),
          );
        }
      },
      { rootMargin: '150% 0px' },
    );
  }
  return observer;
};

const patchTag = (tag: string) => {
  if (patchedTags.has(tag)) return;
  const element = document.createElement(tag) as HTMLElement & {
    polymerController?: ReduxController;
  };

  let proto: ReduxController | null = element.polymerController ?? null;
  while (proto && !Object.hasOwn(proto, 'updateReduxProperties')) {
    proto = Object.getPrototypeOf(proto) as ReduxController | null;
  }
  if (!proto || typeof proto.updateReduxProperties !== 'function') return;

  const original = proto.updateReduxProperties;
  proto.updateReduxProperties = function () {
    const host = this.hostElement;
    // Keep player-bar controls synced even when hidden/occluded (read by Better Lyrics PiP & Fullscreen Window).
    if (host?.closest(ALWAYS_SYNC_ANCESTOR)) {
      return original.call(this);
    }

    let target = targets.get(this);
    // Re-resolve if Polymer reparented the element across rows and the cached target no longer contains host.
    if (!target || !host || !target.contains(host)) {
      target = host?.closest(LIST_ITEM_TAG) ?? host ?? null;
      targets.set(this, target);
    }
    if (!target || nearTargets.has(target)) return original.call(this);

    if (!knownTargets.has(target)) {
      knownTargets.add(target);
      getObserver().observe(target);
      return original.call(this);
    }

    let controllers = pending.get(target);
    if (!controllers) pending.set(target, (controllers = new Map()));
    controllers.set(this, original);
  };
  patchedTags.add(tag);
};

export const injectOffscreenReduxFix = () => {
  for (const tag of ITEM_TAGS) {
    customElements
      .whenDefined(tag)
      .then(() => patchTag(tag))
      .catch(console.error);
  }
};
