import { useRef, type RefObject } from 'react';
import { topBackLayer } from './back-layers.ts';
import type { SheetCloseRequest, SheetProps } from './sheet.tsx';

export function useSheetDismissal(
  ref: RefObject<HTMLDialogElement | null>,
  state: RefObject<Pick<SheetProps, 'busy' | 'onBack' | 'onClose'>>,
  wide: string,
) {
  const closing = useRef(false);
  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const exitAnimation = useRef<Animation | null>(null);

  const cancelExit = () => {
    if (exitTimer.current !== null) clearTimeout(exitTimer.current);
    exitTimer.current = null;
    exitAnimation.current?.cancel();
    exitAnimation.current = null;
    const dialog = ref.current;
    if (dialog) {
      dialog.removeAttribute('data-closing');
      dialog.getAnimations?.().forEach((animation) => animation.cancel());
    }
    closing.current = false;
  };

  const canDismiss = () => {
    if (state.current.busy || closing.current) return false;
    const dialog = ref.current;
    const top = topBackLayer();
    if (dialog?.isConnected && top && top.element !== dialog) {
      if (dialog.contains(top.element)) top.back();
      return false;
    }
    return !!dialog;
  };
  const back = () => {
    if (!state.current.onBack) requestClose();
    else if (canDismiss()) state.current.onBack();
  };
  const requestClose: SheetCloseRequest = (afterClose) => {
    if (!canDismiss()) return;
    const dialog = ref.current!;
    if (typeof dialog.animate !== 'function') {
      (afterClose ?? (() => state.current.onClose()))();
      return;
    }

    closing.current = true;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced ? 80 : 150;
    const style = getComputedStyle(dialog);
    const rect = dialog.getBoundingClientRect();
    const desktop = matchMedia(wide).matches;
    const exitTransform = reduced
      ? style.transform
      : !desktop
        ? `translateY(${Math.ceil(rect.height)}px)`
        : dialog.dataset.size === 'compact' && dialog.hasAttribute('data-anchored')
          ? 'scale(.96)'
          : 'translateX(1rem)';
    dialog.setAttribute('data-closing', '');
    exitAnimation.current = dialog.animate(
      [
        { opacity: style.opacity, transform: style.transform },
        { opacity: 0, transform: exitTransform },
      ],
      { duration, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'forwards' },
    );
    exitTimer.current = setTimeout(() => {
      exitTimer.current = null;
      exitAnimation.current = null;
      (afterClose ?? (() => state.current.onClose()))();
      queueMicrotask(() => {
        if (ref.current !== dialog || !dialog.isConnected || !dialog.open) return;
        dialog.removeAttribute('data-closing');
        dialog.getAnimations?.().forEach((animation) => animation.cancel());
        closing.current = false;
      });
    }, duration);
  };
  return { closing, cancelExit, back, requestClose };
}

// A short sheet has no scroll boundary for CSS overscroll containment to catch.
export function containSheetScroll(dialog: HTMLDialogElement): () => void {
  let point: { x: number; y: number } | null = null,
    vertical: boolean | null = null;
  const owns = (target: EventTarget | null) => target instanceof Element && target.closest('dialog[open]') === dialog;
  const canScroll = (target: EventTarget | null, delta: number) => {
    for (let node = target instanceof Element ? target : null; node && node !== dialog; node = node.parentElement) {
      if (!(node instanceof HTMLElement) || !/^(auto|scroll)$/.test(getComputedStyle(node).overflowY)) continue;
      if (delta < 0 ? node.scrollTop > 0 : node.scrollTop + node.clientHeight < node.scrollHeight - 1) return true;
    }
    return false;
  };
  const start = (event: TouchEvent) => {
    vertical = null;
    const touch = event.touches[0];
    point = owns(event.target) && event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : null;
  };
  const move = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!point || event.touches.length !== 1 || !touch || event.defaultPrevented) return;
    const dx = point.x - touch.clientX,
      dy = point.y - touch.clientY;
    // Ignore tap jitter; cancelling its first touchmove would swallow button clicks.
    if (vertical === null) {
      if (Math.hypot(dx, dy) < 6) return;
      vertical = Math.abs(dy) >= Math.abs(dx);
    }
    point = { x: touch.clientX, y: touch.clientY };
    // Horizontal controls and pinch zoom keep their native handling.
    if (vertical && dy && !canScroll(event.target, dy)) event.preventDefault();
  };
  const wheel = (event: WheelEvent) => {
    if (
      !event.ctrlKey &&
      !event.defaultPrevented &&
      owns(event.target) &&
      event.deltaY &&
      !canScroll(event.target, event.deltaY)
    )
      event.preventDefault();
  };
  dialog.addEventListener('touchstart', start, { passive: true });
  dialog.addEventListener('touchmove', move, { passive: false });
  dialog.addEventListener('wheel', wheel, { passive: false });
  return () => {
    dialog.removeEventListener('touchstart', start);
    dialog.removeEventListener('touchmove', move);
    dialog.removeEventListener('wheel', wheel);
  };
}
