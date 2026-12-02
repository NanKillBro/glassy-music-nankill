import { type BrowserWindow, ipcMain } from 'electron';

import { native } from '@/native';

// Protocol callers may supply the argument as a one-element array.
type ArgsType<T> = T | string[] | undefined;

export const getSongControls = (win: BrowserWindow) => {
  const dispatch = (command: string, ...args: unknown[]) => {
    const effect = native.planPlaybackControl(command, args);
    if (!effect) return;

    if (effect.fullscreen !== undefined) {
      win.setFullScreen(effect.fullscreen);
    }
    if (effect.openSearchBox) {
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: '/' });
    }
    if (effect.channel) {
      win.webContents.send(effect.channel, ...effect.args);
    }
  };

  return {
    previous: () => dispatch('previous'),
    next: () => dispatch('next'),
    play: () => dispatch('play'),
    pause: () => dispatch('pause'),
    playPause: () => dispatch('playPause'),
    like: () => dispatch('like'),
    dislike: () => dispatch('dislike'),
    seekTo: (seconds: ArgsType<number>) => dispatch('seekTo', seconds),
    goBack: (seconds: ArgsType<number>) => dispatch('goBack', seconds),
    goForward: (seconds: ArgsType<number>) => dispatch('goForward', seconds),
    requestShuffleInformation: () => dispatch('requestShuffleInformation'),
    shuffle: (enableShuffle?: boolean) => dispatch('shuffle', enableShuffle),
    switchRepeat: (...[n]: [n?: ArgsType<number>]) =>
      dispatch('switchRepeat', n),
    setVolume: (volume: ArgsType<number>) => dispatch('setVolume', volume),
    setFullscreen: (isFullscreen: ArgsType<boolean>) =>
      dispatch('setFullscreen', isFullscreen),
    requestFullscreenInformation: () =>
      dispatch('requestFullscreenInformation'),
    requestQueueInformation: () => dispatch('requestQueueInformation'),
    muteUnmute: () => dispatch('muteUnmute'),
    openSearchBox: () => dispatch('openSearchBox'),
    addSongToQueue: (videoId: string, queueInsertPosition: string) =>
      dispatch('addSongToQueue', videoId, queueInsertPosition),
    moveSongInQueue: (fromIndex: ArgsType<number>, toIndex: ArgsType<number>) =>
      dispatch('moveSongInQueue', fromIndex, toIndex),
    removeSongFromQueue: (index: ArgsType<number>) =>
      dispatch('removeSongFromQueue', index),
    setQueueIndex: (index: ArgsType<number>) =>
      dispatch('setQueueIndex', index),
    clearQueue: () => dispatch('clearQueue'),
    search: (query: string, params?: string, continuation?: string) =>
      new Promise((resolve) => {
        const effect = native.planPlaybackControl('search', [
          query,
          params,
          continuation,
        ]);
        if (!effect?.channel || !effect.replyChannel) {
          throw new Error('Missing search dispatch plan');
        }

        ipcMain.once(effect.replyChannel, (_, result) => {
          resolve(result as string);
        });
        win.webContents.send(effect.channel, ...effect.args);
      }),
  };
};
