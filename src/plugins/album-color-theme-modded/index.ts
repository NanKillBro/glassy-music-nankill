import Color, { type ColorInstance } from 'color';
import { FastAverageColor } from 'fast-average-color';

import { t } from '@/i18n';
import { createPlugin } from '@/utils';

import style from './style.css?inline';

const COLOR_KEY = '--ytmusic-album-color';
const DARK_COLOR_KEY = '--ytmusic-album-color-dark';
const RATIO_KEY = '--ytmusic-album-color-ratio';

type Config = {
  enabled: boolean;
  ratio: number;
  enableSeekbar: boolean;
};

type Renderer = {
  getMixedColor(
    color: string,
    key: string,
    alpha?: number,
    ratioMultiply?: number,
  ): string;
  updateColor(alpha: number): void;
  onConfigChange(newConfig: Config): void;
};

export default createPlugin({
  name: () => t('plugins.album-color-theme.name'),
  description: () => t('plugins.album-color-theme.description'),
  restartNeeded: false,
  config: {
    enabled: true,
    ratio: 0.8,
    enableSeekbar: true,
  } satisfies Config as Config,
  stylesheets: [style],
  menu: async ({ getConfig, setConfig }) => {
    const ratioList = [0.5, 0.6, 0.7, 0.8, 0.9, 1];

    const config = await getConfig();

    return [
      {
        label: t('plugins.album-color-theme.menu.color-mix-ratio.label'),
        submenu: ratioList.map((ratio) => ({
          label: t(
            'plugins.album-color-theme.menu.color-mix-ratio.submenu.percent',
            {
              ratio: ratio * 100,
            },
          ),
          type: 'radio',
          checked: config.ratio === ratio,
          click() {
            setConfig({ ratio });
          },
        })),
      },
      {
        label: t('plugins.album-color-theme.menu.enable-seekbar'),
        type: 'checkbox',
        checked: config.enableSeekbar,
        click(item) {
          setConfig({ enableSeekbar: item.checked });
        },
      },
    ];
  },
  renderer: {
    playerPage: null as HTMLElement | null,
    navBarBackground: null as HTMLElement | null,
    ytmusicPlayerBar: null as HTMLElement | null,
    playerBarBackground: null as HTMLElement | null,
    sidebarBig: null as HTMLElement | null,
    sidebarSmall: null as HTMLElement | null,
    ytmusicAppLayout: null as HTMLElement | null,
    color: null as ColorInstance | null,
    darkColor: null as ColorInstance | null,

    start() {
      this.playerPage = document.querySelector<HTMLElement>('#player-page');
      this.navBarBackground = document.querySelector<HTMLElement>(
        '#nav-bar-background',
      );
      this.ytmusicPlayerBar =
        document.querySelector<HTMLElement>('ytmusic-player-bar');
      this.playerBarBackground = document.querySelector<HTMLElement>(
        '#player-bar-background',
      );
      this.sidebarBig = document.querySelector<HTMLElement>('#guide-wrapper');
      this.sidebarSmall = document.querySelector<HTMLElement>(
        '#mini-guide-background',
      );
      this.ytmusicAppLayout = document.querySelector<HTMLElement>('#layout');
    },
    async onPlayerApiReady(playerApi, { getConfig }) {
      const config = await getConfig();
      (this as Renderer).onConfigChange(config);

      const fastAverageColor = new FastAverageColor();

      document.addEventListener('videodatachange', async (event) => {
        if (event.detail.name !== 'dataloaded') return;

        const playerResponse = playerApi.getPlayerResponse();
        const thumbnail =
          playerResponse?.videoDetails?.thumbnail?.thumbnails?.at(0);
        if (!thumbnail) return;

        let albumColor = await fastAverageColor
          .getColorAsync(thumbnail.url)
          .catch(() => null);

        // Offline fallback: read CORS-clean blob from YTM's yt-player-local-img cache first,
        // then fall back to a same-origin blob: DOM <img> (never a cross-origin no-cors <img>).
        if (!albumColor && 'caches' in window) {
          const basePrefix = (u: string) => {
            const idx = u.indexOf('=w');
            return idx > 0 ? u.slice(0, idx) : u;
          };
          const targetBase = basePrefix(thumbnail.url);
          let cachedBlobUrl: string | null = null;
          try {
            const cacheNames = (await window.caches.keys()).filter((n) =>
              n.startsWith('yt-player-local-img'),
            );
            for (const name of cacheNames) {
              const cache = await window.caches.open(name);
              const exact = await cache.match(thumbnail.url);
              if (exact?.ok) {
                cachedBlobUrl = URL.createObjectURL(await exact.blob());
                break;
              }
              const keys = await cache.keys();
              const match = keys.find((k) => basePrefix(k.url) === targetBase);
              if (match) {
                const res = await cache.match(match);
                if (res?.ok) {
                  cachedBlobUrl = URL.createObjectURL(await res.blob());
                  break;
                }
              }
            }
            if (cachedBlobUrl) {
              albumColor = await fastAverageColor
                .getColorAsync(cachedBlobUrl)
                .catch(() => null);
            }
          } catch {
          } finally {
            if (cachedBlobUrl) URL.revokeObjectURL(cachedBlobUrl);
          }
        }

        if (!albumColor) {
          const findLoadedBlobImg = () =>
            Array.from(
              document.querySelectorAll<HTMLImageElement>(
                '#song-image img#img, #song-image img, ytmusic-player-bar img.image',
              ),
            ).find(
              (img) =>
                img.complete &&
                img.naturalWidth > 1 &&
                img.naturalHeight > 1 &&
                img.src.startsWith('blob:'),
            );

          let domImg = findLoadedBlobImg();
          for (let i = 0; !domImg && i < 10; i++) {
            await new Promise((r) => window.setTimeout(r, 200));
            domImg = findLoadedBlobImg();
          }

          if (domImg) {
            albumColor = await fastAverageColor
              .getColorAsync(domImg)
              .catch(() => null);
          }
        }

        if (albumColor) {
          const target = Color(albumColor.hex);

          this.darkColor = target.darken(0.6).rgb();
          this.color = target.darken(0.3).rgb();

          while (this.color.luminosity() > 0.5) {
            this.color = this.color?.darken(0.05);
            this.darkColor = this.darkColor?.darken(0.05);
          }

          document.documentElement.style.setProperty(
            COLOR_KEY,
            `${~~this.color.red()}, ${~~this.color.green()}, ${~~this.color.blue()}`,
          );
          document.documentElement.style.setProperty(
            DARK_COLOR_KEY,
            `${~~this.darkColor.red()}, ${~~this.darkColor.green()}, ${~~this.darkColor.blue()}`,
          );
        } else {
          document.documentElement.style.setProperty(COLOR_KEY, '0, 0, 0');
          document.documentElement.style.setProperty(DARK_COLOR_KEY, '0, 0, 0');
        }

        let alpha: number | null = null;
        if (await window.mainConfig.plugins.isEnabled('transparent-player')) {
          const value: unknown = window.mainConfig.get(
            'plugins.transparent-player.opacity',
          );
          if (typeof value === 'number' && value >= 0 && value <= 1) {
            alpha = value;
          }
        }
        (this as Renderer).updateColor(alpha ?? 1);
      });
    },
    onConfigChange(config) {
      document.documentElement.style.setProperty(
        RATIO_KEY,
        `${~~(config.ratio * 100)}%`,
      );
      if (config.enableSeekbar) document.body.classList.add('seekbar-theme');
      else document.body.classList.remove('seekbar-theme');
    },
    getMixedColor(
      color: string,
      key: string,
      alpha = 1,
      ratioMultiply?: number,
    ) {
      const keyColor = `rgba(var(${key}), ${alpha})`;

      let colorRatio = `var(${RATIO_KEY}, 50%)`;
      let originalRatio = `calc(100% - var(${RATIO_KEY}, 50%))`;
      if (ratioMultiply) {
        colorRatio = `calc(var(${RATIO_KEY}, 50%) * ${ratioMultiply})`;
        originalRatio = `calc(100% - calc(var(${RATIO_KEY}, 50%) * ${ratioMultiply}))`;
      }
      return `color-mix(in srgb, ${color} ${originalRatio}, ${keyColor} ${colorRatio})`;
    },
    updateColor(alpha: number) {
      // Trong hàm updateColor(alpha: number) { ...

      const variableMap = {
        // --- [BẬT LẠI] CÁC BIẾN CHO THANH CÔNG CỤ & UI ---
        // Các biến này thường được Electron App dùng để tô màu Title Bar/Menu Bar
        '--ytmusic-color-black1': '#212121',
        '--ytmusic-color-black2': '#181818',
        '--ytmusic-color-black3': '#030303',
        '--ytmusic-color-black4': '#030303',
        '--ytmusic-color-blackpure': '#000',

        // --- [TẮT] CÁC BIẾN NỀN TỔNG THỂ (QUAN TRỌNG) ---
        // Phủ màu đặc lên body sẽ che mất hình nền Glass Theme.
        // 'background': 'rgba(3, 3, 3)',
        // '--ytmusic-background': 'rgba(3, 3, 3)',
        // '--ytmusic-detail-header': 'rgba(3, 3, 3)',

        // --- CÁC PHẦN CÒN LẠI GIỮ NGUYÊN NHƯ CŨ ---
        '--dark-theme-background-color': '#212121',
        '--ytmusic-general-background-c': '#030303',
        '--ytmusic-brand-background-solid': '#212121',
        '--ytmusic-nav-bar': '#030303',
        '--ytmusic-player-bar-background': '#212121',
        '--ytmusic-menu-popup-background': '#212121',
        '--ytmusic-footer-background': '#181818',
        '--ytmusic-multiselect-form-footer-background': '#181818',
        '--ytmusic-horizontal-action-card-background': '#000',
        '--ytmusic-static-brand-black': '#212121',
        '--ytmusic-text-primary-inverse': '#030303',
        '--yt-sys-color-baseline--base-background': '#0f0f0f',
        '--yt-sys-color-baseline--raised-background': '#212121',
        '--yt-sys-color-baseline--menu-background': '#282828',
        '--yt-sys-color-baseline--static-brand-black': '#212121',
        '--yt-sys-color-baseline--overlay-background-solid': '#000',
        '--yt-sys-color-baseline--overlay-background-heavy': 'rgba(0,0,0,0.8)',
        '--yt-sys-color-baseline--overlay-background-medium': 'rgba(0,0,0,0.6)',
        '--yt-sys-color-baseline--overlay-background-medium-light':
          'rgba(0,0,0,0.3)',
        '--yt-sys-color-baseline--overlay-background-light': 'rgba(0,0,0,0.1)',
        '--yt-deprecated-general-background-a': '#181818',
        '--yt-deprecated-general-background-b': '#0f0f0f',
        '--yt-deprecated-general-background-c': '#030303',
        '--yt-spec-snackbar-background': '#030303',
        '--yt-spec-filled-button-text': '#030303',
        '--yt-deprecated-black-1': '#282828',
        '--yt-deprecated-black-2': '#1f1f1f',
        '--yt-deprecated-black-3': '#161616',
        '--yt-deprecated-black-4': '#0d0d0d',
        '--yt-deprecated-black-pure': '#000',
        '--yt-deprecated-black-pure-alpha-5': 'rgba(0,0,0,0.05)',
        '--yt-deprecated-black-pure-alpha-10': 'rgba(0,0,0,0.1)',
        '--yt-deprecated-black-pure-alpha-15': 'rgba(0,0,0,0.15)',
        '--yt-deprecated-black-pure-alpha-30': 'rgba(0,0,0,0.3)',
        '--yt-deprecated-black-pure-alpha-60': 'rgba(0,0,0,0.6)',
        '--yt-deprecated-black-pure-alpha-80': 'rgba(0,0,0,0.8)',
        '--yt-deprecated-black-1-alpha-98': 'rgba(40,40,40,0.98)',
        '--yt-deprecated-black-1-alpha-95': 'rgba(40,40,40,0.95)',
        '--paper-toast-background-color': '#323232',
        '--ytmusic-search-background': '#030303',
        '--paper-slider-knob-color': '#f03',
        '--paper-dialog-background-color': '#212121',
        '--paper-progress-active-color-1': '#f03',
        '--paper-progress-active-color-2': '#ff2791',
        '--yt-sys-color-baseline--inverted-background': '#f3f3f3',
      };

      // Vẫn giữ nguyên việc tắt mapping background ở đây
      const colorKeyMap: Record<string, string> = {
        // 'background': DARK_COLOR_KEY,
        // '--ytmusic-background': DARK_COLOR_KEY,
        // '--ytmusic-detail-header': DARK_COLOR_KEY,
      };

      const ratioMap: Record<string, number> = {
        '--paper-progress-active-color-1': 1.75,
        '--paper-progress-active-color-2': 1.75,
        '--yt-sys-color-baseline--inverted-background': 1.75,
      };

      const getMixedColor = (this as Renderer).getMixedColor.bind(this);
      Object.entries(variableMap).map(([variable, color]) => {
        const key = colorKeyMap[variable] ?? COLOR_KEY;
        const ratio = ratioMap[variable] ?? undefined;

        document.documentElement.style.setProperty(
          variable,
          getMixedColor(color, key, alpha, ratio),
          'important',
        );
      });
    },
  },
});
