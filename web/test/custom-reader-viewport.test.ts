// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { watchReaderViewport } from '../src/ui/custom-reader-viewport.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('coalesces rotation and resize, respects navigation and cancels pending work on close', () => {
  vi.useFakeTimers();
  const viewport = Object.assign(new EventTarget(), { height: 800, scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  const reanchor = vi.fn();
  let ready = true;
  const watcher = watchReaderViewport(() => ready, reanchor);
  try {
    viewport.height = 600;
    window.dispatchEvent(new Event('orientationchange'));
    vi.advanceTimersByTime(80);
    viewport.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(80);
    expect(reanchor).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40);
    expect(reanchor).toHaveBeenCalledOnce();

    viewport.height = 601;
    watcher.stabilize();
    ready = false;
    watcher.stabilize(true);
    expect(reanchor).toHaveBeenCalledOnce();
    ready = true;
    watcher.stabilize(true);
    expect(reanchor).toHaveBeenCalledTimes(2);

    viewport.height = 700;
    watcher.reset();
    watcher.stabilize();
    viewport.height = 900;
    window.dispatchEvent(new Event('orientationchange'));
  } finally {
    watcher.dispose();
  }
  vi.advanceTimersByTime(150);
  viewport.dispatchEvent(new Event('resize'));
  window.dispatchEvent(new Event('orientationchange'));
  vi.advanceTimersByTime(150);
  expect(reanchor).toHaveBeenCalledTimes(2);
});
