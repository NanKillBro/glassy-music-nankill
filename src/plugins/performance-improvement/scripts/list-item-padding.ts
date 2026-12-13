const LIST_ITEM_TAG = 'ytmusic-responsive-list-item-renderer';

type Badge = Record<string, { icon?: { iconType?: string } } | undefined>;
type ComputePadding = (data?: { badges?: Badge[] }) => boolean;
type ListItemController = { computeShouldAddPaddingToMenu: ComputePadding };

const hasRssBadge = (badges?: Badge[]): boolean =>
  Boolean(
    badges?.some((badge) =>
      Object.values(badge ?? {}).some(
        (value) => value?.icon?.iconType === 'RSS',
      ),
    ),
  );

let patched = false;

const patchController = () => {
  if (patched) return;
  const element = document.createElement(LIST_ITEM_TAG) as HTMLElement & {
    polymerController?: ListItemController;
  };

  let proto: ListItemController | null = element.polymerController ?? null;
  while (proto && !Object.hasOwn(proto, 'computeShouldAddPaddingToMenu')) {
    proto = Object.getPrototypeOf(proto) as ListItemController | null;
  }
  if (!proto || typeof proto.computeShouldAddPaddingToMenu !== 'function') {
    return;
  }

  const original = proto.computeShouldAddPaddingToMenu;
  // Reading menu clientWidth per row forces a full-document reflow; only RSS rows can return true.
  proto.computeShouldAddPaddingToMenu = function (data) {
    return hasRssBadge(data?.badges) ? original.call(this, data) : false;
  };
  patched = true;
};

export const injectListItemPaddingFix = () => {
  customElements
    .whenDefined(LIST_ITEM_TAG)
    .then(patchController)
    .catch(console.error);
};
