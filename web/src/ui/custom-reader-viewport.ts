const height = () => Math.round(window.visualViewport?.height ?? window.innerHeight ?? 0);

/** Safari resizes the visual viewport while its toolbar moves. Wait for it to settle. */
export function watchReaderViewport(canReanchor: () => boolean, reanchor: () => void) {
  const viewport = window.visualViewport;
  let lastHeight = height();
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stabilize(force = false) {
    if (!canReanchor() || document.visibilityState === 'hidden' || (window.visualViewport?.scale ?? 1) > 1.01) return;
    const next = height();
    if (!force && next > 0 && Math.abs(next - lastHeight) < 2) return;
    if (next > 0) lastHeight = next;
    reanchor();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(stabilize, 120);
  }

  viewport?.addEventListener('resize', schedule);
  window.addEventListener('orientationchange', schedule);
  return {
    stabilize,
    reset() {
      lastHeight = height();
    },
    dispose() {
      clearTimeout(timer);
      viewport?.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
    },
  };
}
