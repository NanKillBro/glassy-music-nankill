import { createSignal, onCleanup, onMount } from 'solid-js';

import { t } from '@/i18n';

export interface TransparencyPanelProps {
  opacity: number;
  shaderOpacity: number;
  homepageBlurOpacity: number;
  transparentFullscreen: boolean;
  onOpacityChange: (value: number) => void;
  onShaderOpacityChange: (value: number) => void;
  onHomepageBlurOpacityChange: (value: number) => void;
  onTransparentFullscreenChange: (value: boolean) => void;
  onReset: () => void;
  onClose: () => void;
}

interface SliderRowProps {
  id: string;
  label: string;
  hint: string;
  value: number;
  onChange: (value: number) => void;
}

const SliderRow = (props: SliderRowProps) => {
  const percent = () => Math.round(props.value * 100);

  return (
    <div class="transparent-panel-row">
      <div class="transparent-panel-row-head">
        <label class="transparent-panel-label" for={props.id}>
          {props.label}
        </label>
        <span class="transparent-panel-value">{percent()}%</span>
      </div>
      <div class="transparent-panel-slider-wrap">
        <div
          class="transparent-panel-slider-fill"
          style={{ width: `${percent()}%` }}
        />
        <input
          aria-label={props.label}
          class="transparent-panel-slider"
          id={props.id}
          max={100}
          min={0}
          onInput={(e) => {
            const raw = Number(e.currentTarget.value);
            if (Number.isFinite(raw)) {
              props.onChange(Math.min(100, Math.max(0, raw)) / 100);
            }
          }}
          step={1}
          type="range"
          value={percent()}
        />
      </div>
      <span class="transparent-panel-hint">{props.hint}</span>
    </div>
  );
};

export const TransparencyPanel = (props: TransparencyPanelProps) => {
  const [offset, setOffset] = createSignal({ x: 0, y: 0 });
  let dragOrigin: {
    startX: number;
    startY: number;
    baseX: number;
    baseY: number;
  } | null = null;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      props.onClose();
    }
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!dragOrigin) return;
    setOffset({
      x: dragOrigin.baseX + (event.clientX - dragOrigin.startX),
      y: dragOrigin.baseY + (event.clientY - dragOrigin.startY),
    });
  };

  const onPointerUp = () => {
    dragOrigin = null;
  };

  onMount(() => {
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
  });

  onCleanup(() => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
  });

  const startDrag = (event: PointerEvent) => {
    if ((event.target as HTMLElement | null)?.closest('button')) return;
    const current = offset();
    dragOrigin = {
      startX: event.clientX,
      startY: event.clientY,
      baseX: current.x,
      baseY: current.y,
    };
  };

  return (
    <div
      aria-label={t('plugins.transparent-player.name')}
      class="transparent-panel"
      role="dialog"
      style={{
        transform: `translate3d(${offset().x}px, ${offset().y}px, 0)`,
      }}
    >
      <div class="transparent-panel-header" onPointerDown={startDrag}>
        <div class="transparent-panel-title-group">
          <span class="transparent-panel-title">
            {t('plugins.transparent-player.panel.title')}
          </span>
        </div>
        <div class="transparent-panel-actions">
          <button
            class="transparent-panel-btn"
            onClick={() => props.onReset()}
            type="button"
          >
            {t('plugins.transparent-player.panel.reset')}
          </button>
          <button
            aria-label={t('plugins.transparent-player.panel.close')}
            class="transparent-panel-btn transparent-panel-btn--icon"
            onClick={() => props.onClose()}
            type="button"
          >
            ✕
          </button>
        </div>
      </div>

      <div class="transparent-panel-body">
        <SliderRow
          hint={t('plugins.transparent-player.panel.window-opacity-hint')}
          id="glassy-tp-window-opacity"
          label={t('plugins.transparent-player.panel.window-opacity')}
          onChange={props.onOpacityChange}
          value={props.opacity}
        />
        <SliderRow
          hint={t('plugins.transparent-player.panel.shader-opacity-hint')}
          id="glassy-tp-shader-opacity"
          label={t('plugins.transparent-player.panel.shader-opacity')}
          onChange={props.onShaderOpacityChange}
          value={props.shaderOpacity}
        />
        <SliderRow
          hint={t(
            'plugins.transparent-player.panel.homepage-blur-opacity-hint',
          )}
          id="glassy-tp-homepage-blur-opacity"
          label={t('plugins.transparent-player.panel.homepage-blur-opacity')}
          onChange={props.onHomepageBlurOpacityChange}
          value={props.homepageBlurOpacity}
        />

        <label class="transparent-panel-toggle-row" for="glassy-tp-fullscreen">
          <span class="transparent-panel-toggle-text">
            <span class="transparent-panel-label">
              {t('plugins.transparent-player.panel.transparent-fullscreen')}
            </span>
            <span class="transparent-panel-hint">
              {t(
                'plugins.transparent-player.panel.transparent-fullscreen-hint',
              )}
            </span>
          </span>
          <span class="transparent-panel-switch">
            <input
              checked={props.transparentFullscreen}
              id="glassy-tp-fullscreen"
              onChange={(e) =>
                props.onTransparentFullscreenChange(e.currentTarget.checked)
              }
              type="checkbox"
            />
            <span class="transparent-panel-switch-track" />
          </span>
        </label>
      </div>
    </div>
  );
};
