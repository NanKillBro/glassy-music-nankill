import { type Menu, type MenuItem } from 'electron';
import {
  createEffect,
  createResource,
  createSignal,
  Index,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from 'solid-js';
import { css } from 'solid-styled-components';
import { TransitionGroup } from 'solid-transition-group';

import { cacheNoArgs } from '@/providers/decorators';

import { IconButton } from './IconButton';
import { MenuButton } from './MenuButton';
import { Panel } from './Panel';
import { PanelItem } from './PanelItem';
import { WindowController } from './WindowController';

import type { InAppMenuConfig } from '../constants';
import type { RendererContext } from '@/types/contexts';

const titleStyle = cacheNoArgs(
  () => css`
    -webkit-app-region: drag;
    box-sizing: border-box;

    position: fixed;
    top: 8px;
    left: 8px;
    z-index: 10000000;

    width: max-content;
    height: var(--menu-bar-height, 32px);

    display: flex;
    flex-flow: row;
    justify-content: flex-start;
    align-items: center;
    gap: 4px;

    color: #f1f1f1;
    font-size: 12px;
    padding: 4px 4px 4px var(--offset-left, 4px);
    background-color: color-mix(
      in srgb,
      var(--titlebar-background-color, #030303) 60%,
      transparent
    );
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);

    user-select: none;

    transition:
      opacity 200ms ease 0s,
      transform 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s,
      background-color 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s;

    &[data-macos='true'] {
      padding: 4px 4px 4px 74px;
    }

    &[data-fullscreen='true']:not([data-show='true']) {
      transform: translateY(calc(-1 * (var(--menu-bar-height, 32px) + 8px)));
    }
  `,
);

const topDragAreaStyle = cacheNoArgs(
  () => css`
    -webkit-app-region: drag;
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    height: 32px;
    z-index: 9999998;
    background: transparent;
  `,
);

const windowControlContainerStyle = cacheNoArgs(
  () => css`
    position: fixed;
    top: 8px;
    right: 8px;
    z-index: 10000000;
    box-sizing: border-box;

    height: var(--menu-bar-height, 32px);

    display: flex;
    flex-flow: row;
    justify-content: flex-end;
    align-items: center;

    color: #f1f1f1;
    padding: 4px;
    background-color: color-mix(
      in srgb,
      var(--titlebar-background-color, #030303) 60%,
      transparent
    );
    border-radius: 8px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.2);

    transition:
      opacity 200ms ease 0s,
      transform 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s,
      background-color 300ms cubic-bezier(0.2, 0, 0.6, 1) 0s;

    &[data-fullscreen='true']:not([data-show='true']) {
      transform: translateY(calc(-1 * (var(--menu-bar-height, 32px) + 8px)));
    }
  `,
);

const separatorStyle = cacheNoArgs(
  () => css`
    min-height: 1px;
    height: 1px;
    margin: 4px 0;

    background-color: rgba(255, 255, 255, 0.2);
  `,
);

const animationStyle = cacheNoArgs(() => ({
  enter: css`
    opacity: 0;
    transform: translateX(-50%) scale(0.8);
  `,
  enterActive: css`
    transition:
      opacity 0.1s cubic-bezier(0.33, 1, 0.68, 1),
      transform 0.1s cubic-bezier(0.33, 1, 0.68, 1);
  `,
  exitTo: css`
    opacity: 0;
    transform: translateX(-50%) scale(0.8);
  `,
  exitActive: css`
    transition:
      opacity 0.1s cubic-bezier(0.32, 0, 0.67, 0),
      transform 0.1s cubic-bezier(0.32, 0, 0.67, 0);
  `,
  move: css`
    transition: all 0.1s cubic-bezier(0.65, 0, 0.35, 1);
  `,
  fakeTarget: css`
    position: absolute;
    opacity: 0;
  `,
  fake: css`
    transition: all 0.00000000001s;
  `,
}));

export type PanelRendererProps = {
  items: Electron.Menu['items'];
  level?: number[];
  onClick?: (commandId: number, radioGroup?: MenuItem[]) => void;
};
const PanelRenderer = (props: PanelRendererProps) => {
  const radioGroup = () => props.items.filter((it) => it.type === 'radio');

  return (
    <Index each={props.items}>
      {(subItem) => (
        <Show when={subItem().visible}>
          <Switch>
            <Match when={subItem().type === 'normal'}>
              <PanelItem
                chip={subItem().sublabel}
                commandId={subItem().commandId}
                name={subItem().label}
                onClick={() => props.onClick?.(subItem().commandId)}
                toolTip={subItem().toolTip}
                type={'normal'}
              />
            </Match>
            <Match when={subItem().type === 'submenu'}>
              <PanelItem
                checked={subItem().checked === true}
                chip={subItem().sublabel}
                commandId={subItem().commandId}
                level={[...(props.level ?? []), subItem().commandId]}
                name={subItem().label}
                toolTip={subItem().toolTip}
                type={'submenu'}
              >
                <PanelRenderer
                  items={subItem().submenu?.items ?? []}
                  level={[...(props.level ?? []), subItem().commandId]}
                  onClick={props.onClick}
                />
              </PanelItem>
            </Match>
            <Match when={subItem().type === 'checkbox'}>
              <PanelItem
                checked={subItem().checked}
                chip={subItem().sublabel}
                commandId={subItem().commandId}
                name={subItem().label}
                onChange={() => props.onClick?.(subItem().commandId)}
                toolTip={subItem().toolTip}
                type={'checkbox'}
              />
            </Match>
            <Match when={subItem().type === 'radio'}>
              <PanelItem
                checked={subItem().checked}
                chip={subItem().sublabel}
                commandId={subItem().commandId}
                name={subItem().label}
                onChange={() =>
                  props.onClick?.(subItem().commandId, radioGroup())
                }
                toolTip={subItem().toolTip}
                type={'radio'}
              />
            </Match>
            <Match when={subItem().type === 'separator'}>
              <hr class={separatorStyle()} />
            </Match>
          </Switch>
        </Show>
      )}
    </Index>
  );
};

export type TitleBarProps = {
  ipc: RendererContext<InAppMenuConfig>['ipc'];
  isMacOS?: boolean;
  enableController?: boolean;
  initialCollapsed?: boolean;
};
export const TitleBar = (props: TitleBarProps) => {
  const [collapsed, setCollapsed] = createSignal(props.initialCollapsed);
  const narrow = window.matchMedia('(max-width: 480px)');
  const [squeezed, setSqueezed] = createSignal(narrow.matches);
  const isMenuHidden = () => collapsed() || squeezed();
  const toggleMenu = () => {
    const hide = !isMenuHidden();
    setSqueezed(false);
    setCollapsed(hide);
  };
  const [ignoreTransition, setIgnoreTransition] = createSignal(false);
  const [openTarget, setOpenTarget] = createSignal<HTMLElement | null>(null);
  const [menu, setMenu] = createSignal<Menu | null>(null);
  const [mouseY, setMouseY] = createSignal(0);
  const [isPlayerFullscreen, setIsPlayerFullscreen] = createSignal(false);
  let scrollRafHandle: number | null = null;
  let scrollListener: (() => void) | undefined;
  let ytmusicAppLayout: HTMLElement | null = null;
  let fullscreenObserver: MutationObserver | null = null;
  let navigateFinishListener: (() => void) | undefined;
  let proxiedScrollTop = false;
  let syncSqueezed: (() => void) | undefined;

  const [data, { refetch }] = createResource(
    async () => (await props.ipc.invoke('get-menu')) as Promise<Menu | null>,
  );
  const [isMaximized, { refetch: refetchMaximize }] = createResource(
    async () =>
      (await props.ipc.invoke('window-is-maximized')) as Promise<boolean>,
  );

  const handleToggleMaximize = async () => {
    if (isMaximized()) {
      await props.ipc.invoke('window-unmaximize');
    } else {
      await props.ipc.invoke('window-maximize');
    }
    await refetchMaximize();
  };
  const handleMinimize = async () => {
    await props.ipc.invoke('window-minimize');
  };
  const handleClose = async () => {
    await props.ipc.invoke('window-close');
  };

  const refreshMenuItem = async (originalMenu: Menu, commandId: number) => {
    const menuItem = (await window.ipcRenderer.invoke(
      'get-menu-by-id',
      commandId,
    )) as MenuItem | null;

    const newMenu = structuredClone(originalMenu);
    const stack = [...(newMenu?.items ?? [])];
    let now: MenuItem | undefined = stack.pop();
    while (now) {
      const index =
        now?.submenu?.items?.findIndex((it) => it.commandId === commandId) ??
        -1;

      if (index >= 0) {
        if (menuItem) now?.submenu?.items?.splice(index, 1, menuItem);
        else now?.submenu?.items?.splice(index, 1);
      }
      if (now?.submenu) {
        stack.push(...now.submenu.items);
      }

      now = stack.pop();
    }

    return newMenu;
  };

  const handleItemClick = async (
    commandId: number,
    radioGroup?: MenuItem[],
  ) => {
    const menuData = menu();
    if (!menuData) return;

    if (Array.isArray(radioGroup)) {
      let newMenu = menuData;
      for (const item of radioGroup) {
        newMenu = await refreshMenuItem(newMenu, item.commandId);
      }

      setMenu(newMenu);
      return;
    }

    setMenu(await refreshMenuItem(menuData, commandId));
  };

  const listener = (e: MouseEvent) => {
    setMouseY(e.clientY);
  };

  onMount(() => {
    props.ipc.on('close-all-in-app-menu-panel', async () => {
      setIgnoreTransition(true);
      setMenu(null);
      await refetch();
      setMenu(data() ?? null);
      setIgnoreTransition(false);
    });
    props.ipc.on('refresh-in-app-menu', async () => {
      setIgnoreTransition(true);
      await refetch();
      setMenu(data() ?? null);
      setIgnoreTransition(false);
    });
    props.ipc.on('toggle-in-app-menu', () => {
      toggleMenu();
    });

    syncSqueezed = () => setSqueezed(narrow.matches);
    narrow.addEventListener('change', syncSqueezed);

    props.ipc.on('window-maximize', refetchMaximize);
    props.ipc.on('window-unmaximize', refetchMaximize);

    // close menu when the outside of the panel or sub-panel is clicked
    document.body.addEventListener('click', (e) => {
      if (
        e.target instanceof HTMLElement &&
        !(
          e.target.closest('nav[data-ytmd-main-panel]') ||
          e.target.closest('ul[data-ytmd-sub-panel]')
        )
      ) {
        setOpenTarget(null);
      }
    });

    // tracking mouse position
    window.addEventListener('mousemove', listener);
    ytmusicAppLayout = document.querySelector<HTMLElement>('#layout');

    let observedPlayer: HTMLElement | null = null;
    const syncFullscreenState = () => {
      const player = observedPlayer?.isConnected
        ? observedPlayer
        : document.querySelector<HTMLElement>('ytmusic-player');
      if (player && player !== observedPlayer && fullscreenObserver) {
        observedPlayer = player;
        fullscreenObserver.observe(player, {
          attributes: true,
          attributeFilter: ['player-ui-state'],
        });
      }
      const isFs =
        player?.getAttribute('player-ui-state') === 'FULLSCREEN' ||
        Boolean(ytmusicAppLayout?.hasAttribute('player-fullscreened'));
      setIsPlayerFullscreen(isFs);
    };

    fullscreenObserver = new MutationObserver(syncFullscreenState);
    if (ytmusicAppLayout) {
      fullscreenObserver.observe(ytmusicAppLayout, {
        attributes: true,
        attributeFilter: ['player-fullscreened'],
      });
    }
    syncFullscreenState();
    navigateFinishListener = syncFullscreenState;
    window.addEventListener('yt-navigate-finish', navigateFinishListener);

    // YouTube Music resets and restores scroll position on <html>, while
    // titlebar.css makes #layout scroll instead of the document.
    if (
      ytmusicAppLayout &&
      !ytmusicAppLayout.hasAttribute('is-contained-content-layout-enabled')
    ) {
      const layout = ytmusicAppLayout;
      Object.defineProperty(document.documentElement, 'scrollTop', {
        configurable: true,
        get: () => layout.scrollTop,
        set: (value: number) => {
          layout.scrollTop = value;
        },
      });
      proxiedScrollTop = true;
    }

    // rAF-throttled: raw 'scroll' events can fire far more often than
    // once per animation frame, and each tick here previously read
    // scrollTop (forcing a synchronous layout) and wrote a class
    // (invalidating style) unconditionally. On a long playlist, with
    // thousands of heavy native rows sharing this same scroll
    // container, that unthrottled read/write pair is layout-thrashing
    // on every scroll tick — this is the actual source of "laggy list
    // scrolling in large playlists" that backface-visibility: hidden
    // (see titlebar.css) only partially papered over.
    let wasScrolled = false;
    scrollListener = () => {
      if (scrollRafHandle !== null) return; // already scheduled this frame
      scrollRafHandle = requestAnimationFrame(() => {
        scrollRafHandle = null;
        if (!ytmusicAppLayout) return;
        const isScrolled = ytmusicAppLayout.scrollTop > 20;
        if (isScrolled === wasScrolled) return; // no class change needed
        wasScrolled = isScrolled;
        ytmusicAppLayout.classList.toggle('content-scrolled', isScrolled);
      });
    };
    ytmusicAppLayout?.addEventListener('scroll', scrollListener, {
      passive: true,
    });
  });

  createEffect(() => {
    if (!menu() && data()) {
      setMenu(data() ?? null);
    }
  });

  onCleanup(() => {
    window.removeEventListener('mousemove', listener);
    if (syncSqueezed) {
      narrow.removeEventListener('change', syncSqueezed);
    }
    if (navigateFinishListener) {
      window.removeEventListener('yt-navigate-finish', navigateFinishListener);
    }
    fullscreenObserver?.disconnect();
    fullscreenObserver = null;
    if (proxiedScrollTop) {
      Reflect.deleteProperty(document.documentElement, 'scrollTop');
      proxiedScrollTop = false;
    }
    if (scrollRafHandle !== null) cancelAnimationFrame(scrollRafHandle);
    if (scrollListener) {
      ytmusicAppLayout?.removeEventListener('scroll', scrollListener);
    }
  });

  return (
    <>
      <div class={topDragAreaStyle()} data-ytmd-drag-area={true} />
      <nav
        class={titleStyle()}
        data-fullscreen={isPlayerFullscreen()}
        data-macos={props.isMacOS}
        data-show={mouseY() < 32}
        data-ytmd-main-panel={true}
        id={'ytmd-title-bar-main-panel'}
      >
        <IconButton
          onClick={toggleMenu}
          style={{
            'border-top-left-radius': '4px',
          }}
        >
          <svg height={16} viewBox={'0 0 24 24'} width={16}>
            <path
              d="M3 17h12a1 1 0 0 1 .117 1.993L15 19H3a1 1 0 0 1-.117-1.993L3 17h12H3Zm0-6h18a1 1 0 0 1 .117 1.993L21 13H3a1 1 0 0 1-.117-1.993L3 11h18H3Zm0-6h15a1 1 0 0 1 .117 1.993L18 7H3a1 1 0 0 1-.117-1.993L3 5h15H3Z"
              fill="currentColor"
            />
          </svg>
        </IconButton>
        <TransitionGroup
          enterActiveClass={
            ignoreTransition()
              ? animationStyle().fake
              : animationStyle().enterActive
          }
          enterClass={
            ignoreTransition()
              ? animationStyle().fakeTarget
              : animationStyle().enter
          }
          exitActiveClass={
            ignoreTransition()
              ? animationStyle().fake
              : animationStyle().exitActive
          }
          exitToClass={
            ignoreTransition()
              ? animationStyle().fakeTarget
              : animationStyle().exitTo
          }
          onAfterEnter={(element) => {
            (element as HTMLElement).style.removeProperty('transition-delay');
          }}
          onBeforeEnter={(element) => {
            if (ignoreTransition()) return;
            const index = Number(element.getAttribute('data-index') ?? 0);

            (element as HTMLElement).style.setProperty(
              'transition-delay',
              `${index * 0.025}s`,
            );
          }}
          onBeforeExit={(element) => {
            if (ignoreTransition()) return;
            const index = Number(element.getAttribute('data-index') ?? 0);
            const length = Number(element.getAttribute('data-length') ?? 1);

            (element as HTMLElement).style.setProperty(
              'transition-delay',
              `${(length - index) * 0.025}s`,
            );
          }}
          onExit={(element, done) => {
            // Labels removed mid-enter never fire transitionend
            const { transitionDelay } = (element as HTMLElement).style;
            const seconds = parseFloat(transitionDelay || '0') + 0.15;
            setTimeout(done, seconds * 1000);
          }}
        >
          <Show when={!isMenuHidden()}>
            <Index each={menu()?.items}>
              {(item, index) => {
                const [anchor, setAnchor] = createSignal<HTMLElement | null>(
                  null,
                );

                const handleClick = () => {
                  if (openTarget() === anchor()) {
                    setOpenTarget(null);
                  } else {
                    setOpenTarget(anchor());
                  }
                };

                return (
                  <>
                    <MenuButton
                      data-index={index}
                      data-length={data()?.items.length}
                      onClick={handleClick}
                      ref={setAnchor}
                      selected={openTarget() === anchor()}
                      text={item().label}
                    />
                    <Panel
                      anchor={anchor()}
                      offset={{ mainAxis: 8 }}
                      open={openTarget() === anchor()}
                      placement={'bottom-start'}
                    >
                      <PanelRenderer
                        items={item().submenu?.items ?? []}
                        onClick={handleItemClick}
                      />
                    </Panel>
                  </>
                );
              }}
            </Index>
          </Show>
        </TransitionGroup>
      </nav>
      <Show when={props.enableController}>
        <div
          class={windowControlContainerStyle()}
          data-fullscreen={isPlayerFullscreen()}
          data-show={mouseY() < 32}
        >
          <WindowController
            isMaximize={isMaximized()}
            onClose={handleClose}
            onMinimize={handleMinimize}
            onToggleMaximize={handleToggleMaximize}
          />
        </div>
      </Show>
    </>
  );
};
