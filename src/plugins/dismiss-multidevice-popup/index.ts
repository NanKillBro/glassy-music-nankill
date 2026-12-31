import { t } from '@/i18n';
import { createPlugin } from '@/utils';

const CONFIRM_DIALOG = 'yt-confirm-dialog-renderer';
const PAPER_DIALOG = 'tp-yt-paper-dialog';
const POPUP_CONTAINER = 'ytmusic-popup-container';

type ContinuePlaybackRenderer = HTMLElement & {
  data?: {
    confirmButton?: {
      buttonRenderer?: {
        navigationEndpoint?: {
          watchEndpoint?: {
            continuePlayback?: boolean;
          };
        };
      };
    };
  };
};

type PaperDialogElement = HTMLElement & {
  opened?: boolean;
  close?: () => void;
};

function isContinuePlaybackPrompt(el: Element): boolean {
  const data = (el as ContinuePlaybackRenderer).data;
  return (
    data?.confirmButton?.buttonRenderer?.navigationEndpoint?.watchEndpoint
      ?.continuePlayback === true
  );
}

function isDialogOpen(dialog: PaperDialogElement): boolean {
  return Boolean(dialog.opened) || dialog.hasAttribute('opened');
}

export default createPlugin<
  unknown,
  unknown,
  {
    bodyObserver?: MutationObserver;
    popupObserver?: MutationObserver;
    observedPopupContainer?: Element | null;
    onOverlayOpened?: (ev: Event) => void;
  }
>({
  name: () => t('plugins.dismiss-multidevice-popup.name'),
  description: () => t('plugins.dismiss-multidevice-popup.description'),
  addedVersion: '3.12.X',
  restartNeeded: false,
  renderer: {
    start() {
      this.bodyObserver?.disconnect();
      this.popupObserver?.disconnect();
      this.observedPopupContainer = null;
      if (this.onOverlayOpened) {
        document.removeEventListener(
          'iron-overlay-opened',
          this.onOverlayOpened,
          true,
        );
      }

      const dismiss = () => {
        for (const renderer of document.querySelectorAll(CONFIRM_DIALOG)) {
          if (!isContinuePlaybackPrompt(renderer)) continue;
          const dialog = renderer.closest<PaperDialogElement>(PAPER_DIALOG);
          if (!dialog || !isDialogOpen(dialog)) continue;
          if (typeof dialog.close === 'function') {
            dialog.close();
          } else {
            dialog.remove();
          }
        }
      };

      // Scope attribute observation to ytmusic-popup-container and only the
      // `opened` attribute so reused dialogs dismiss immediately without a
      // document.body style MutationObserver.
      const attachPopupObserver = () => {
        const container = document.querySelector(POPUP_CONTAINER);
        if (!container || container === this.observedPopupContainer) return;
        this.popupObserver?.disconnect();
        this.observedPopupContainer = container;
        this.popupObserver = new MutationObserver((mutations) => {
          for (const mutation of mutations) {
            if (
              mutation.type === 'attributes' &&
              mutation.target instanceof Element &&
              mutation.target.matches(PAPER_DIALOG)
            ) {
              dismiss();
              return;
            }
          }
        });
        this.popupObserver.observe(container, {
          subtree: true,
          attributes: true,
          attributeFilter: ['opened'],
        });
      };

      attachPopupObserver();
      dismiss();

      this.onOverlayOpened = (ev: Event) => {
        const target = ev.target;
        if (
          target instanceof Element &&
          (target.matches(PAPER_DIALOG) ||
            Boolean(target.querySelector(CONFIRM_DIALOG)))
        ) {
          dismiss();
        }
      };
      document.addEventListener(
        'iron-overlay-opened',
        this.onOverlayOpened,
        true,
      );

      this.bodyObserver = new MutationObserver((mutations) => {
        if (!this.observedPopupContainer?.isConnected) {
          attachPopupObserver();
        }
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (
              node instanceof Element &&
              (node.matches(POPUP_CONTAINER) ||
                node.matches(PAPER_DIALOG) ||
                node.matches(CONFIRM_DIALOG) ||
                Boolean(node.querySelector(CONFIRM_DIALOG)))
            ) {
              attachPopupObserver();
              dismiss();
              return;
            }
          }
        }
      });
      this.bodyObserver.observe(document.body, {
        childList: true,
        subtree: true,
      });
    },
    stop() {
      this.bodyObserver?.disconnect();
      this.bodyObserver = undefined;
      this.popupObserver?.disconnect();
      this.popupObserver = undefined;
      this.observedPopupContainer = null;
      if (this.onOverlayOpened) {
        document.removeEventListener(
          'iron-overlay-opened',
          this.onOverlayOpened,
          true,
        );
        this.onOverlayOpened = undefined;
      }
    },
  },
});
