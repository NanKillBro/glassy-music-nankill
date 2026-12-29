import { t } from '@/i18n';
import { IconType } from '@/types/datahost-get-state';
import { createPlugin } from '@/utils';

import style from './style.css?inline';

import type { MenuNavigationItemElement } from '@/types/menu-navigation-item-element';

const isPlayerPageOpen = () =>
  document.querySelector('ytmusic-app-layout[player-page-open]') !== null;

const handlePlay = (e: MouseEvent) => {
  if (!(e.target instanceof Element)) return;

  // Player bar handler
  if (
    e.target.closest('ytmusic-player-bar, ytmusic-miniplayer') &&
    !document.body.classList.contains('unobtrusive-player--auto-closing')
  ) {
    document.body.classList.remove('unobtrusive-player--did-play');
    return;
  }

  // Already open: changing the song must not close it
  if (isPlayerPageOpen()) return;

  // Song play button handler
  if (
    e.target.closest('ytmusic-play-button-renderer') &&
    !e.target.closest('ytmusic-player-page')
  ) {
    document.body.classList.add('unobtrusive-player--did-play');
    return;
  }

  // Shuffle play menu item handler
  if (
    e.target.closest<MenuNavigationItemElement>(
      'ytmusic-menu-navigation-item-renderer',
    )?.data?.icon?.iconType === IconType.MusicShuffle
  ) {
    document.body.classList.add('unobtrusive-player--did-play');
    return;
  }
};

const handleVideoDataChange = () => {
  if (
    document.body.classList.contains('unobtrusive-player--did-play') &&
    isPlayerPageOpen()
  ) {
    document.body.classList.add('unobtrusive-player--auto-closing');

    document
      .querySelector<HTMLElement>(
        'ytmusic-app-layout > ytmusic-player-bar .toggle-player-page-button, ytmusic-app-layout > ytmusic-miniplayer',
      )
      ?.click();

    // prevent animation flickering
    setTimeout(() => {
      document.body.classList.remove('unobtrusive-player--auto-closing');
    }, 500);
  }
};

export default createPlugin({
  name: () => t('plugins.unobtrusive-player.name'),
  description: () => t('plugins.unobtrusive-player.description'),
  addedVersion: '3.8.x',
  restartNeeded: false,
  config: {
    enabled: false,
  },
  stylesheets: [style],
  renderer: {
    start: () => {
      document.body.classList.add('unobtrusive-player');
      // Capture: see the page state before YouTube Music reacts to the click
      document.addEventListener('click', handlePlay, true);
    },
    onPlayerApiReady: () => {
      // Close player page when video changes while
      // `unobtrusive-player--did-play` className is present.
      document.addEventListener('videodatachange', handleVideoDataChange);
    },
    stop: () => {
      document.removeEventListener('click', handlePlay, true);
      document.removeEventListener('videodatachange', handleVideoDataChange);

      [
        'unobtrusive-player',
        'unobtrusive-player--did-play',
        'unobtrusive-player--auto-closing',
      ].forEach((className) => document.body.classList.remove(className));
    },
  },
});
