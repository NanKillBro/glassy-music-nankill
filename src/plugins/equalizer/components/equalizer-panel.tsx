import {
  For,
  Show,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from 'solid-js';

import { t } from '@/i18n';

import {
  computeAutoPreampGainFromSpecs,
  evaluateCombinedResponse,
} from '../audio-graph';
import {
  BAND_GAIN_STEP,
  GRAPHIC_BAND_FREQUENCIES,
  GRAPHIC_BAND_LABELS,
  MAX_BAND_GAIN,
  MIN_BAND_GAIN,
  type EqualizerPresetSelection,
} from '../constants';
import {
  bandsToFilterConfigs,
  graphicPresetIds,
  isFlatBands,
  type FilterConfig,
  type GraphicPresetId,
} from '../presets';

export interface EqualizerPanelProps {
  bands: number[];
  customFilters: FilterConfig[];
  activePreset: EqualizerPresetSelection;
  autoPreamp: boolean;
  sampleRate: number;
  onBandChange: (index: number, gainDb: number) => void;
  onPresetSelect: (preset: GraphicPresetId) => void;
  onAutoPreampToggle: () => void;
  onReset: () => void;
  onClose: () => void;
}

const VIEW_W = 540;
const VIEW_H = 160;
const PAD_L = 34;
const PAD_R = 14;
const PAD_T = 16;
const PAD_B = 22;
const PLOT_W = VIEW_W - PAD_L - PAD_R;
const PLOT_H = VIEW_H - PAD_T - PAD_B;
const HALF_PLOT_H = PLOT_H / 2;
const ZERO_Y = PAD_T + HALF_PLOT_H;

const GRAPH_MIN_HZ = 20;
const GRAPH_MAX_HZ = 20_000;
const LOG_MIN_HZ = Math.log(GRAPH_MIN_HZ);
const LOG_SPAN_HZ = Math.log(GRAPH_MAX_HZ) - LOG_MIN_HZ;
const CURVE_POINTS = 160;
const DB_GRID_TICKS = [12, 6, 0, -6, -12] as const;

const freqToX = (hz: number): number => {
  const ratio = (Math.log(hz) - LOG_MIN_HZ) / LOG_SPAN_HZ;
  const offset = ratio * PLOT_W;
  return PAD_L + offset;
};

const dbToY = (db: number): number => {
  const clamped = Math.min(Math.max(db, -13), 13);
  const ratio = (MAX_BAND_GAIN - clamped) / (MAX_BAND_GAIN - MIN_BAND_GAIN);
  const offset = ratio * PLOT_H;
  return PAD_T + offset;
};

const yToDb = (svgY: number, fine: boolean): number => {
  const ratio = (svgY - PAD_T) / PLOT_H;
  const span = MAX_BAND_GAIN - MIN_BAND_GAIN;
  const delta = ratio * span;
  const raw = MAX_BAND_GAIN - delta;
  const clamped = Math.min(Math.max(raw, MIN_BAND_GAIN), MAX_BAND_GAIN);
  const step = fine ? 0.1 : BAND_GAIN_STEP;
  return Math.round(clamped / step) * step;
};

const CURVE_FREQS = (() => {
  const freqs = new Float32Array(CURVE_POINTS);
  for (let i = 0; i < CURVE_POINTS; i++) {
    const ratio = i / (CURVE_POINTS - 1);
    const offset = ratio * LOG_SPAN_HZ;
    freqs[i] = Math.exp(LOG_MIN_HZ + offset);
  }
  return freqs;
})();

const CURVE_XS = Array.from(CURVE_FREQS, (freq) => freqToX(freq));
const BAND_SPECS = GRAPHIC_BAND_FREQUENCIES.map((freq, index) => ({
  index,
  freq,
  label: GRAPHIC_BAND_LABELS[index],
  x: freqToX(freq),
}));

const formatDb = (db: number): string => {
  const rounded = Math.abs(db) < 0.05 ? 0 : db;
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toFixed(1)}`;
};

const formatHzLabel = (hz: number): string =>
  hz >= 1000 ? `${hz / 1000} kHz` : `${hz} Hz`;

export const EqualizerPanel = (props: EqualizerPanelProps) => {
  let panelRef: HTMLDivElement | undefined;
  let svgRef: SVGSVGElement | undefined;

  const [hoveredBand, setHoveredBand] = createSignal<number | null>(null);
  const [draggingBand, setDraggingBand] = createSignal<number | null>(null);
  let cachedSvgRect: DOMRect | null = null;

  const activeHandle = () => draggingBand() ?? hoveredBand();

  const isFlat = createMemo(
    () => isFlatBands(props.bands) && props.customFilters.length === 0,
  );

  const curveInfo = createMemo(() => {
    const filters = bandsToFilterConfigs(props.bands).concat(
      props.customFilters,
    );
    const sampleRate = props.sampleRate || 48_000;
    const mags = evaluateCombinedResponse(filters, CURVE_FREQS, sampleRate);
    const preampGain = props.autoPreamp
      ? computeAutoPreampGainFromSpecs(filters, sampleRate)
      : 1;
    const preampDb = 20 * Math.log10(Math.max(preampGain, 1e-6));

    const lineParts: string[] = [];
    const shiftedParts: string[] = [];

    for (let i = 0; i < CURVE_POINTS; i++) {
      const db = 20 * Math.log10(Math.max(mags[i], 1e-6));
      const x = CURVE_XS[i].toFixed(1);
      const y = dbToY(db).toFixed(1);
      const cmd = i === 0 ? 'M' : 'L';
      lineParts.push(`${cmd}${x} ${y}`);

      const sy = dbToY(db + preampDb).toFixed(1);
      shiftedParts.push(`${cmd}${x} ${sy}`);
    }

    const linePath = lineParts.join(' ');
    const firstX = CURVE_XS[0].toFixed(1);
    const lastX = CURVE_XS[CURVE_POINTS - 1].toFixed(1);
    const zeroStr = ZERO_Y.toFixed(1);
    const areaPath = `M${firstX} ${zeroStr} ${linePath.replace(/^M/, 'L')} L${lastX} ${zeroStr} Z`;

    return {
      linePath,
      areaPath,
      shiftedPath: shiftedParts.join(' '),
      preampDb,
      showShifted: props.autoPreamp && preampDb < -0.05,
    };
  });

  const headroomBadge = createMemo(() => {
    if (isFlat()) return t('plugins.equalizer.ui.bypass');
    if (!props.autoPreamp) return t('plugins.equalizer.ui.preamp-off');
    return t('plugins.equalizer.ui.preamp-value', {
      value: formatDb(curveInfo().preampDb),
    });
  });

  const updateBandFromClientY = (
    index: number,
    clientY: number,
    fine: boolean,
  ) => {
    const rect = cachedSvgRect ?? svgRef?.getBoundingClientRect();
    if (!rect || rect.height <= 0) return;
    const relY = (clientY - rect.top) / rect.height;
    const svgY = relY * VIEW_H;
    props.onBandChange(index, yToDb(svgY, fine));
  };

  const nudgeBand = (index: number, delta: number) => {
    const current = props.bands[index] ?? 0;
    const next = Math.min(
      Math.max(current + delta, MIN_BAND_GAIN),
      MAX_BAND_GAIN,
    );
    props.onBandChange(index, Math.round(next * 10) / 10);
  };

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        props.onClose();
      }
    };

    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (panelRef?.contains(target)) return;
      if (
        target instanceof Element &&
        (target.closest('.equalizer-player-btn') ||
          target.closest('nav[data-ytmd-main-panel]') ||
          target.closest('ul[data-ytmd-sub-panel]'))
      ) {
        return;
      }
      props.onClose();
    };

    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDownOutside, true);

    onCleanup(() => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDownOutside, true);
    });
  });

  return (
    <div
      aria-label={t('plugins.equalizer.name')}
      class="equalizer-panel"
      on:pointerdown={(event: PointerEvent) => event.stopPropagation()}
      ref={(el) => {
        panelRef = el;
      }}
      role="dialog"
    >
      <div class="equalizer-panel-header">
        <div class="equalizer-panel-title-group">
          <span class="equalizer-panel-title">
            {t('plugins.equalizer.name')}
          </span>
          <span
            class="equalizer-badge"
            classList={{
              'equalizer-badge--active': !isFlat() && props.autoPreamp,
              'equalizer-badge--warn': !isFlat() && !props.autoPreamp,
            }}
          >
            {headroomBadge()}
          </span>
        </div>

        <div class="equalizer-panel-actions">
          <select
            aria-label={t('plugins.equalizer.menu.presets.label')}
            class="equalizer-preset-select"
            on:change={(event: Event) => {
              const target = event.currentTarget as HTMLSelectElement;
              const value = target.value as EqualizerPresetSelection;
              if (value !== 'custom') {
                props.onPresetSelect(value);
              }
            }}
            value={props.activePreset}
          >
            <For each={graphicPresetIds}>
              {(presetId) => (
                <option value={presetId}>
                  {t(`plugins.equalizer.menu.presets.list.${presetId}`)}
                </option>
              )}
            </For>
            <Show when={props.activePreset === 'custom'}>
              <option value="custom">{t('plugins.equalizer.ui.custom')}</option>
            </Show>
          </select>

          <button
            aria-pressed={props.autoPreamp}
            class="equalizer-pill-btn"
            classList={{ 'equalizer-pill-btn--on': props.autoPreamp }}
            on:click={() => props.onAutoPreampToggle()}
            title={t('plugins.equalizer.ui.auto-preamp-tooltip')}
            type="button"
          >
            {t('plugins.equalizer.ui.auto-preamp')}
          </button>

          <button
            class="equalizer-pill-btn"
            disabled={isFlatBands(props.bands)}
            on:click={() => props.onReset()}
            type="button"
          >
            {t('plugins.equalizer.ui.reset')}
          </button>

          <button
            aria-label={t('plugins.equalizer.ui.close')}
            class="equalizer-close-btn"
            on:click={() => props.onClose()}
            type="button"
          >
            ×
          </button>
        </div>
      </div>

      <div class="equalizer-graph-wrap">
        <svg
          class="equalizer-graph-svg"
          ref={(el) => {
            svgRef = el;
          }}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
        >
          <defs>
            <linearGradient
              id="equalizer-curve-gradient"
              x1="0"
              x2="0"
              y1="0"
              y2="1"
            >
              <stop
                offset="0%"
                stop-color="var(--equalizer-accent, #7dd3fc)"
                stop-opacity="0.34"
              />
              <stop
                offset="50%"
                stop-color="var(--equalizer-accent, #7dd3fc)"
                stop-opacity="0.08"
              />
              <stop
                offset="100%"
                stop-color="var(--equalizer-accent, #7dd3fc)"
                stop-opacity="0.28"
              />
            </linearGradient>
          </defs>

          <For each={DB_GRID_TICKS}>
            {(db) => {
              const y = dbToY(db);
              return (
                <>
                  <line
                    class={
                      db === 0
                        ? 'equalizer-grid-line equalizer-grid-line--zero'
                        : 'equalizer-grid-line'
                    }
                    x1={PAD_L}
                    x2={VIEW_W - PAD_R}
                    y1={y}
                    y2={y}
                  />
                  <text
                    class="equalizer-axis-label equalizer-axis-label--y"
                    x={PAD_L - 6}
                    y={y + 3}
                  >
                    {db > 0 ? `+${db}` : db < 0 ? `−${Math.abs(db)}` : '0'}
                  </text>
                </>
              );
            }}
          </For>

          <For each={BAND_SPECS}>
            {(band) => (
              <>
                <line
                  class="equalizer-grid-line equalizer-grid-line--v"
                  x1={band.x}
                  x2={band.x}
                  y1={PAD_T}
                  y2={PAD_T + PLOT_H}
                />
                <text
                  class="equalizer-axis-label equalizer-axis-label--x"
                  x={band.x}
                  y={VIEW_H - 5}
                >
                  {band.label}
                </text>
              </>
            )}
          </For>

          <path
            class="equalizer-curve-area"
            d={curveInfo().areaPath}
            fill="url(#equalizer-curve-gradient)"
          />

          <Show when={curveInfo().showShifted}>
            <path class="equalizer-curve-shifted" d={curveInfo().shiftedPath} />
          </Show>

          <path class="equalizer-curve-line" d={curveInfo().linePath} />

          <For each={BAND_SPECS}>
            {(band) => {
              const i = band.index;
              const x = band.x;
              const y = () => dbToY(props.bands[i] ?? 0);
              const isSelected = () => activeHandle() === i;
              const isNonZero = () => Math.abs(props.bands[i] ?? 0) >= 0.05;

              return (
                <g
                  class="equalizer-handle-group"
                  on:dblclick={() => props.onBandChange(i, 0)}
                  on:pointercancel={(event: PointerEvent) => {
                    if (draggingBand() === i) {
                      (event.currentTarget as Element).releasePointerCapture(
                        event.pointerId,
                      );
                      setDraggingBand(null);
                      cachedSvgRect = null;
                    }
                  }}
                  on:pointerdown={(event: PointerEvent) => {
                    event.preventDefault();
                    cachedSvgRect = svgRef?.getBoundingClientRect() ?? null;
                    setDraggingBand(i);
                    (event.currentTarget as Element).setPointerCapture(
                      event.pointerId,
                    );
                    updateBandFromClientY(i, event.clientY, event.shiftKey);
                  }}
                  on:pointerenter={() => setHoveredBand(i)}
                  on:pointerleave={() => {
                    if (hoveredBand() === i) setHoveredBand(null);
                  }}
                  on:pointermove={(event: PointerEvent) => {
                    if (draggingBand() !== i) return;
                    updateBandFromClientY(i, event.clientY, event.shiftKey);
                  }}
                  on:pointerup={(event: PointerEvent) => {
                    if (draggingBand() === i) {
                      (event.currentTarget as Element).releasePointerCapture(
                        event.pointerId,
                      );
                      setDraggingBand(null);
                      cachedSvgRect = null;
                    }
                  }}
                  on:wheel={(event: WheelEvent) => {
                    event.preventDefault();
                    const step = event.shiftKey ? 0.1 : BAND_GAIN_STEP;
                    nudgeBand(i, event.deltaY < 0 ? step : -step);
                  }}
                >
                  <line
                    class="equalizer-handle-stem"
                    classList={{
                      'equalizer-handle-stem--active': isSelected(),
                    }}
                    x1={x}
                    x2={x}
                    y1={ZERO_Y}
                    y2={y()}
                  />
                  <circle class="equalizer-handle-hit" cx={x} cy={y()} r="13" />
                  <circle
                    class="equalizer-handle-dot"
                    classList={{
                      'equalizer-handle-dot--active': isSelected(),
                      'equalizer-handle-dot--boosted': isNonZero(),
                    }}
                    cx={x}
                    cy={y()}
                    r={isSelected() ? 6 : 4.5}
                  />
                </g>
              );
            }}
          </For>

          <Show when={activeHandle() !== null}>
            {(() => {
              const i = () => activeHandle()!;
              const gain = () => props.bands[i()] ?? 0;
              const rawX = () => BAND_SPECS[i()].x;
              const boxW = 92;
              const halfBoxW = boxW / 2;
              const boxH = 20;
              const boxX = () =>
                Math.min(
                  Math.max(rawX() - halfBoxW, PAD_L),
                  VIEW_W - PAD_R - boxW,
                );
              const dotY = () => dbToY(gain());
              const boxY = () =>
                dotY() > PAD_T + 28 ? dotY() - 28 : dotY() + 10;

              return (
                <g class="equalizer-tooltip" pointer-events="none">
                  <rect
                    height={boxH}
                    rx="6"
                    width={boxW}
                    x={boxX()}
                    y={boxY()}
                  />
                  <text x={boxX() + halfBoxW} y={boxY() + 13.5}>
                    {`${formatHzLabel(BAND_SPECS[i()].freq)}  ${formatDb(gain())} dB`}
                  </text>
                </g>
              );
            })()}
          </Show>
        </svg>
      </div>

      <div class="equalizer-sliders">
        <For each={BAND_SPECS}>
          {(band) => {
            const i = band.index;
            const gain = () => props.bands[i] ?? 0;
            const fillTopPct = () => {
              const g = gain();
              if (g >= 0) {
                const ratio =
                  (MAX_BAND_GAIN - g) / (MAX_BAND_GAIN - MIN_BAND_GAIN);
                return ratio * 100;
              }
              return 50;
            };
            const fillHeightPct = () => {
              const span = MAX_BAND_GAIN - MIN_BAND_GAIN;
              return (Math.abs(gain()) / span) * 100;
            };

            return (
              <div
                class="equalizer-band-col"
                classList={{
                  'equalizer-band-col--active': activeHandle() === i,
                }}
                on:pointerenter={() => setHoveredBand(i)}
                on:pointerleave={() => {
                  if (hoveredBand() === i) setHoveredBand(null);
                }}
              >
                <button
                  class="equalizer-band-value"
                  classList={{
                    'equalizer-band-value--nonzero': Math.abs(gain()) >= 0.05,
                  }}
                  on:click={() => props.onBandChange(i, 0)}
                  title={t('plugins.equalizer.ui.reset-band')}
                  type="button"
                >
                  {formatDb(gain())}
                </button>

                <div
                  class="equalizer-slider-track-wrap"
                  on:dblclick={() => props.onBandChange(i, 0)}
                  on:wheel={(event: WheelEvent) => {
                    event.preventDefault();
                    const step = event.shiftKey ? 0.1 : BAND_GAIN_STEP;
                    nudgeBand(i, event.deltaY < 0 ? step : -step);
                  }}
                >
                  <div class="equalizer-slider-rail">
                    <div class="equalizer-slider-zero" />
                    <div
                      class="equalizer-slider-fill"
                      style={{
                        top: `${fillTopPct()}%`,
                        height: `${fillHeightPct()}%`,
                      }}
                    />
                  </div>
                  <input
                    aria-label={`${formatHzLabel(band.freq)} (${formatDb(gain())} dB)`}
                    class="equalizer-slider-input"
                    max={MAX_BAND_GAIN}
                    min={MIN_BAND_GAIN}
                    on:input={(event: InputEvent) => {
                      const target = event.currentTarget as HTMLInputElement;
                      props.onBandChange(i, Number(target.value));
                    }}
                    step={BAND_GAIN_STEP}
                    type="range"
                    value={gain()}
                  />
                </div>

                <span class="equalizer-band-freq">{band.label}</span>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
};
