// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { LibraryPlayerClient, SourcePlayerClient, type Workspace } from '../src/features/video/player-client.ts';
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

  it('removes duplicate standalone AirPlay button, keeps cast fallback when remoteDisabled, and wires server subtitle URL', async () => {
    const library = Object.create(LibraryPlayerClient.prototype) as LibraryPlayerClient;
    const session = {
      id: 'sess-1',
      partId: 'part-1',
      streamUrl: '/api/v1/media/streams/sess-1?ticket=tok123',
      contentType: 'video/mp4',
      expiresAt: Date.now() + 600_000,
      position: 0,
      start: 0,
      end: null,
      revision: 0,
    };
    Object.assign(library, {
      base: 'https://reader.test',
      grant: 'a'.repeat(43),
      selected: 'part-1',
      back: 'https://reader.test/#/media/video',
      session,
      playlist: vi.fn().mockResolvedValue({
        items: [{ id: 'part-1', title: '演示电影' }],
        total: 1,
        offset: 0,
      }),
      select: vi.fn().mockResolvedValue({
        title: '演示电影',
        url: 'https://reader.test/api/v1/media/streams/sess-1?ticket=tok123',
        kind: 'file' as const,
        mode: 'vod' as const,
        key: 'part-1',
      }),
      subtitles: vi.fn().mockResolvedValue({
        items: [{ id: 'sub-zh', label: '简体中文', language: 'zh' }],
      }),
      subtitle: vi.fn().mockResolvedValue({ webvtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:02.000\n你好\n' }),
      save: vi.fn().mockResolvedValue(undefined),
      renew: vi.fn().mockResolvedValue(undefined),
    });
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue('blob:https://reader.test/sub-blob');
    URL.revokeObjectURL = vi.fn();
    try {
      await act(async () => {
        render(<VodPlayerView client={library} />, root);
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const video = root.querySelector('video')! as HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void };
      expect(video.getAttribute('x-webkit-airplay')).toBe('allow');
      video.webkitShowPlaybackTargetPicker = vi.fn();

      await act(async () => {
        root.querySelector<HTMLButtonElement>('.vod-settings-btn')!.click();
      });
      // Only SourceCastControls renders AirPlay ("AirPlay 投屏"), never a duplicate standalone "AirPlay" button.
      const airplayButtons = [...root.querySelectorAll('.vod-settings-sheet button')].filter((b) =>
        b.textContent?.includes('AirPlay'),
      );
      expect(airplayButtons).toHaveLength(1);
      expect(airplayButtons[0]!.textContent).toBe('AirPlay 投屏');

      // Selecting a subtitle wires the ticket-authenticated server WebVTT URL (never blob:) to Web Video Caster.
      const subSelect = root.querySelector<HTMLSelectElement>('select[aria-label="字幕"]')!;
      await act(async () => {
        subSelect.value = 'sub-zh';
        subSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const wvcHref = root.querySelector<HTMLAnchorElement>('.vod-settings-sheet a.source-cast-link')!.getAttribute('href')!;
      expect(wvcHref).toContain(
        '&subtitle=' + encodeURIComponent('https://reader.test/api/v1/media/streams/sess-1/subtitles/sub-zh?ticket=tok123'),
      );
      expect(wvcHref).not.toContain('blob:');

      // Even when disableRemotePlayback is true (e.g. mpegts/flv), SourceCastControls stays mounted with fallback actions.
      video.disableRemotePlayback = true;
      await act(async () => {
        root.querySelector<HTMLButtonElement>('[aria-label="关闭设置"]')!.click();
      });
      await act(async () => {
        root.querySelector<HTMLButtonElement>('.vod-settings-btn')!.click();
      });
      expect(root.querySelector('.vod-settings-sheet .source-cast-controls')).not.toBeNull();
      expect(root.querySelector('.vod-settings-sheet a.source-cast-link')).not.toBeNull();
      expect([...root.querySelectorAll('.vod-settings-sheet button')].some((b) => b.textContent === '复制直链')).toBe(true);
    } finally {
      await act(async () => render(null, root));
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
    }
  });
});
