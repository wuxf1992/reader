// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { SourcePlayerClient, type Workspace } from '../src/features/video/player-client.ts';
import { VodPlayerView } from '../src/features/video/VodPlayerView.tsx';

vi.mock('artplayer', () => ({
  default: class FakeArtplayer {
    static RECONNECT_TIME_MAX = 0;
    constructor(options: { container: HTMLElement; proxy?: () => HTMLVideoElement }) {
      const video = options.proxy?.();
      if (video) options.container.append(video);
    }
    destroy() {}
  },
}));

vi.mock('../src/features/sources/source-video.ts', () => ({
  playSourceVideo: vi.fn(() => () => {}),
  preloadVideoEngines: vi.fn(),
}));

describe('VodPlayerView', () => {
  let root: HTMLDivElement;

  beforeEach(() => {
    vi.useFakeTimers();
    root = document.createElement('div');
    document.body.append(root);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(async () => {
    await act(async () => render(null, root));
    root.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function makeSourceClient() {
    const ws: Workspace = {
      playback: { title: '测试电影 第1集', kind: 'hls', mode: 'vod', url: 'https://cdn.test/ep1.m3u8', path: '/unused' },
      page: { title: '测试电影', forms: [] },
      tv: false,
      values: {},
    };
    const client = Object.create(SourcePlayerClient.prototype) as SourcePlayerClient;
    Object.assign(client, {
      initial: ws.playback,
      base: 'https://reader.test',
      state: ws,
      initialVideo: () => ({
        title: ws.playback.title,
        url: ws.playback.url,
        kind: 'hls' as const,
        mode: 'vod' as const,
        key: 'source:测试电影 第1集',
      }),
      load: vi.fn().mockResolvedValue(ws),
      action: vi.fn().mockResolvedValue(ws),
      video: vi.fn().mockResolvedValue({
        title: ws.playback.title,
        url: ws.playback.url,
        kind: 'hls' as const,
        mode: 'vod' as const,
        key: 'source:测试电影 第1集',
      }),
    });
    return client;
  }

  it('does not trigger the 15s buffering timeout while paused', async () => {
    const client = makeSourceClient();
    await act(async () => {
      render(<VodPlayerView client={client} />, root);
    });
    // Flush dynamic import('artplayer')
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = root.querySelector('video')!;
    expect(video).toBeTruthy();

    // Simulate playing -> waiting -> user pauses
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    await act(async () => {
      video.dispatchEvent(new Event('playing'));
      video.dispatchEvent(new Event('waiting'));
    });

    Object.defineProperty(video, 'paused', { value: true, configurable: true });
    await act(async () => {
      video.dispatchEvent(new Event('pause'));
    });

    await act(async () => {
      vi.advanceTimersByTime(20_000);
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('triggers the 15s buffering timeout when actively playing and stalled', async () => {
    const client = makeSourceClient();
    await act(async () => {
      render(<VodPlayerView client={client} />, root);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = root.querySelector('video')!;
    Object.defineProperty(video, 'paused', { value: false, configurable: true });
    await act(async () => {
      video.dispatchEvent(new Event('waiting'));
    });

    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('缓冲超时');
  });

  it('triggers the 15s buffering timeout when initial load hangs while element is still paused', async () => {
    const client = makeSourceClient();
    await act(async () => {
      render(<VodPlayerView client={client} />, root);
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const video = root.querySelector('video')!;
    expect(video.paused).toBe(true);
    await act(async () => {
      vi.advanceTimersByTime(15_000);
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('缓冲超时');
  });
});
