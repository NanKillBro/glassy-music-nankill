export const VIDEO_SURFACE_DETACHED_ATTR = 'data-video-surface-detached';

export const VIDEO_SURFACE_AUXILIARY_STATE = 'video-surface:auxiliary-state';
export const VIDEO_SURFACE_HOST_HIDDEN = 'video-surface:host-hidden';
export const VIDEO_SURFACE_PROBE_RESTORE = 'video-surface:probe-restore';
export const VIDEO_SURFACE_COMMIT_KICK = 'video-surface:commit-kick';
export const VIDEO_SURFACE_QUERY_STATE = 'video-surface:query-state';

export interface VideoSurfaceState {
  hasAuxiliaryWindow: boolean;
  hostHidden: boolean;
}
