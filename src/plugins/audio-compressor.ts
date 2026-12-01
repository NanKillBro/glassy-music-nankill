import { t } from '@/i18n';
import { type MusicPlayer } from '@/types/music-player';
import { createPlugin } from '@/utils';
import {
  AUDIO_LINE_PRIORITY,
  insertLineNode,
  registerMediaSource,
  removeLineNode,
} from '@/utils/audio-line';

const LINE_NODE_ID = 'audio-compressor';

const createCompressorNode = (
  audioContext: AudioContext,
): DynamicsCompressorNode => {
  const compressor = audioContext.createDynamicsCompressor();

  compressor.threshold.value = -50;
  compressor.ratio.value = 12;
  compressor.knee.value = 40;
  compressor.attack.value = 0;
  compressor.release.value = 0.25;

  return compressor;
};

class Storage {
  lastSource: MediaElementAudioSourceNode | null = null;
  lastContext: AudioContext | null = null;
  lastCompressor: DynamicsCompressorNode | null = null;

  connected: WeakMap<MediaElementAudioSourceNode, DynamicsCompressorNode> =
    new WeakMap();

  connectToCompressor = (
    source: MediaElementAudioSourceNode | null = null,
    audioContext: AudioContext | null = null,
    compressor: DynamicsCompressorNode | null = null,
  ): boolean => {
    if (!(source && audioContext && compressor)) return false;

    const current = this.connected.get(source);
    if (current === compressor) return false;

    if (
      !insertLineNode(
        audioContext,
        source,
        LINE_NODE_ID,
        compressor,
        AUDIO_LINE_PRIORITY.audioCompressor,
      )
    ) {
      console.error('connectToCompressor failed');
      return false;
    }

    this.lastSource = source;
    this.lastContext = audioContext;
    this.lastCompressor = compressor;
    this.connected.set(source, compressor);
    return true;
  };

  disconnectCompressor = (): boolean => {
    const source = this.lastSource;
    const audioContext = this.lastContext;
    if (!(source && audioContext)) return false;
    if (!this.connected.get(source)) return false;

    if (!removeLineNode(audioContext, source, LINE_NODE_ID)) return false;
    this.connected.delete(source);
    return true;
  };
}

const storage = new Storage();

const attachFromBus = (): boolean => {
  const bus = window.__blyricsAudio;
  if (!bus) return false;
  registerMediaSource(bus.element, bus.source);
  const compressor =
    storage.lastContext === bus.context && storage.lastCompressor
      ? storage.lastCompressor
      : createCompressorNode(bus.context);
  return storage.connectToCompressor(bus.source, bus.context, compressor);
};

const audioCanPlayHandler = ({
  detail: { audioSource, audioContext, video },
}: CustomEvent<Compressor>) => {
  if (video) registerMediaSource(video, audioSource);
  storage.connectToCompressor(
    audioSource,
    audioContext,
    createCompressorNode(audioContext),
  );
};

const ensureAudioContextLoad = (playerApi: MusicPlayer) => {
  const videoDetails = playerApi.getPlayerResponse()?.videoDetails;
  if (
    !videoDetails ||
    playerApi.getPlayerState() !== 1 ||
    storage.lastContext
  ) {
    return;
  }

  playerApi.loadVideoById(
    videoDetails.videoId,
    playerApi.getCurrentTime(),
    playerApi.getUserPlaybackQualityPreference(),
  );
};

export default createPlugin({
  name: () => t('plugins.audio-compressor.name'),
  description: () => t('plugins.audio-compressor.description'),

  renderer: {
    onPlayerApiReady(playerApi) {
      if (!storage.lastContext) {
        attachFromBus();
      }
      ensureAudioContextLoad(playerApi);
    },

    start() {
      document.addEventListener('peard:audio-can-play', audioCanPlayHandler, {
        passive: true,
      });
      if (storage.lastSource) {
        storage.connectToCompressor(
          storage.lastSource,
          storage.lastContext,
          storage.lastCompressor,
        );
      } else {
        attachFromBus();
      }
    },

    stop() {
      document.removeEventListener('peard:audio-can-play', audioCanPlayHandler);
      storage.disconnectCompressor();
    },
  },
});
