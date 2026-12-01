export interface EqualizerButtonProps {
  open: boolean;
  active: boolean;
  label: string;
  onToggle: () => void;
}

export const EqualizerButton = (props: EqualizerButtonProps) => (
  <button
    aria-expanded={props.open}
    aria-label={props.label}
    class="equalizer-player-btn"
    classList={{
      'equalizer-player-btn--open': props.open,
      'equalizer-player-btn--active': props.active,
    }}
    on:click={(event: MouseEvent) => {
      event.stopPropagation();
      props.onToggle();
    }}
    title={props.label}
    type="button"
  >
    <svg
      aria-hidden="true"
      class="equalizer-player-icon"
      fill="none"
      height="20"
      viewBox="0 0 24 24"
      width="20"
    >
      <path
        d="M5 4v16M12 4v16M19 4v16"
        stroke="currentColor"
        stroke-linecap="round"
        stroke-width="1.8"
      />
      <circle
        cx="5"
        cy="14"
        fill="var(--ytmusic-brand-background-solid, #121212)"
        r="2.4"
        stroke="currentColor"
        stroke-width="1.8"
      />
      <circle
        cx="12"
        cy="8.5"
        fill="var(--ytmusic-brand-background-solid, #121212)"
        r="2.4"
        stroke="currentColor"
        stroke-width="1.8"
      />
      <circle
        cx="19"
        cy="12"
        fill="var(--ytmusic-brand-background-solid, #121212)"
        r="2.4"
        stroke="currentColor"
        stroke-width="1.8"
      />
    </svg>
    <span class="equalizer-player-dot" />
  </button>
);
