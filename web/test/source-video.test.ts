// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { playSourceVideo, sourceVideoFormat } from '../src/features/sources/source-video.ts';

const loadSpy = vi.fn();
const destroySpy = vi.fn();
const pauseSpy = vi.fn(() => {
  throw new Error('pause boom');
});
const unloadSpy = vi.fn(() => {
  throw new Error('unload boom');
});
const detachSpy = vi.fn(() => {
  throw new Error('detach boom');
});

vi.mock('mpegts.js', () => ({
  default: {
    isSupported: () => true,
    Events: { ERROR: 'error', STATISTICS_INFO: 'statistics_info' },
    createPlayer: () => ({
      on: vi.fn(),
      attachMediaElement: vi.fn(),
      load: loadSpy,
      play: vi.fn(() => Promise.resolve()),
      pause: pauseSpy,
      unload: unloadSpy,
      detachMediaElement: detachSpy,
      destroy: destroySpy,
    }),
  },
}));

describe('source-video', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('does not misclassify text/html, text/plain, or application/json starting with 0x47 as mpegts', () => {
    const htmlHead = new TextEncoder().encode('Gateway Timeout <html>');
    expect(htmlHead[0]).toBe(0x47);
    expect(sourceVideoFormat(htmlHead, 'text/html; charset=utf-8')).toBeUndefined();
    expect(sourceVideoFormat(htmlHead, 'text/plain')).toBeUndefined();
    expect(sourceVideoFormat(htmlHead, 'application/json')).toBeUndefined();
    expect(sourceVideoFormat(htmlHead, 'application/octet-stream')).toBe('mpegts');
    expect(sourceVideoFormat(htmlHead, 'video/mp2t')).toBe('mpegts');
  });

  it('always invokes mpegts player.destroy() even when earlier teardown steps throw', async () => {
    const video = document.createElement('video');
    const stop = playSourceVideo(video, 'https://cdn.test/live/stream.ts', 'hls', true, vi.fn());
    await vi.waitFor(() => expect(loadSpy).toHaveBeenCalledOnce());

    expect(() => stop()).not.toThrow();
    expect(pauseSpy).toHaveBeenCalledOnce();
    expect(unloadSpy).toHaveBeenCalledOnce();
    expect(detachSpy).toHaveBeenCalledOnce();
    expect(destroySpy).toHaveBeenCalledOnce();
  });
});
