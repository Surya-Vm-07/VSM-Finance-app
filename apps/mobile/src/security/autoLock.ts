import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

/** Lock after this long in the background (spec: 2 minutes). */
export const BACKGROUND_LOCK_MS = 2 * 60_000;

/**
 * Calls `lock()` when the app returns to the foreground after spending at
 * least BACKGROUND_LOCK_MS in the background. Android WebView timers are
 * frozen in the background, so the decision is made on resume from elapsed
 * wall time, which also covers the process being kept alive for hours.
 */
export function watchBackgroundLock(lock: () => void, now: () => number = Date.now): () => void {
  let hiddenAt: number | null = null;
  const onHide = () => {
    hiddenAt ??= now();
  };
  const onShow = () => {
    if (hiddenAt !== null && now() - hiddenAt >= BACKGROUND_LOCK_MS) lock();
    hiddenAt = null;
  };

  if (Capacitor.isNativePlatform()) {
    const handle = App.addListener('appStateChange', ({ isActive }) => (isActive ? onShow() : onHide()));
    return () => {
      void handle.then((h) => h.remove());
    };
  }
  const onVis = () => (document.hidden ? onHide() : onShow());
  document.addEventListener('visibilitychange', onVis);
  return () => document.removeEventListener('visibilitychange', onVis);
}
