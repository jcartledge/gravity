/** Fullscreen, with Safari's prefixed API (iPad). iPhone has none at all: see canFullscreen. */
type D = Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void; webkitFullscreenEnabled?: boolean };

/** False on iPhone, and in a frame that doesn't allow it: show no button rather than a dead one. */
export function canFullscreen() {
  const d = document as D;
  return !!(document.fullscreenEnabled || d.webkitFullscreenEnabled);
}

export function toggleFullscreen() {
  const d = document as D;
  const el = document.documentElement as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (document.fullscreenElement || d.webkitFullscreenElement) {
    if (document.exitFullscreen) void document.exitFullscreen();
    else d.webkitExitFullscreen?.();
  } else if (el.requestFullscreen) void el.requestFullscreen().catch(() => {});
  else el.webkitRequestFullscreen?.();
}
