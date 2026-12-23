import { render } from '../src/shared/ui/render-root.ts';
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';

import { VideoControls } from '../src/features/media/components/video-controls.tsx';
import { PlaybackProblem } from '../src/features/media/components/playback-problem.tsx';
import { ApiError } from '../src/api/errors.ts';
import type { MediaApi, Detail } from '../src/features/media/api/media-api.ts';
import { MediaPlayer } from '../src/features/media/services/player.ts';
const root = document.createElement('div');
document.body.append(root);
afterEach(() => act(() => render(null, root)));
const player = () =>
  Object.assign(new EventTarget(), {
    currentItemId: 'film',
    currentPlaylist: [],
    mountVideoTimeline: () => () => {},
    play: vi.fn(),
  }) as unknown as MediaPlayer;
const film = (id = 'film'): Detail => ({
  id,
  libraryId: 'lib',
  title: '电影',
  kind: 'movie',
  parentId: null,
  metadata: { plot: '扫描的简介' },
  overrides: { plot: '人工简介' },
  children: [],
  editions: [],
});
it('keeps controls during metadata loading and retries denied reads without starting playback', async () => {
  let reject!: (reason: Error) => void;
  const detail = vi
      .fn()
      .mockImplementationOnce(() => new Promise((_resolve, no) => (reject = no)))
      .mockResolvedValue(film()),
    p = player();
  await act(async () => render(<VideoControls api={{ detail } as unknown as MediaApi} player={p} />, root));
  expect(root.querySelector('[aria-busy=true]')).not.toBeNull();
  expect([...root.querySelectorAll('button')].some((button) => button.textContent === '字幕' && !button.disabled)).toBe(
    true,
  );
  await act(async () => reject(new ApiError('forbidden', 'denied', 'MEDIA_FORBIDDEN', 403)));
  await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain('没有访问权限'));
  await act(async () => root.querySelector<HTMLButtonElement>('[role=alert] button')!.click());
  await vi.waitFor(() => expect(root.querySelector('.media-video-description p')?.textContent).toBe('人工简介'));
  expect(detail).toHaveBeenCalledTimes(2);
  expect(p.play).not.toHaveBeenCalled();
});
it('ignores old video metadata when the current item changes', async () => {
  let release!: (value: Detail) => void;
  const detail = vi
      .fn()
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockResolvedValue({ ...film('new'), overrides: { plot: '新的简介' } }),
    api = { detail } as unknown as MediaApi,
    p = player();
  await act(async () => render(<VideoControls api={api} player={p} />, root));
  Object.defineProperty(p, 'currentItemId', { value: 'new' });
  await act(async () => render(<VideoControls api={api} player={p} />, root));
  await vi.waitFor(() => expect(root.querySelector('.media-video-description p')?.textContent).toBe('新的简介'));
  await act(async () => release(film()));
  expect(root.querySelector('.media-video-description p')?.textContent).toBe('新的简介');
  expect(detail.mock.calls[0][1].aborted).toBe(true);
});
it('opens recovery choices without restarting an expired session automatically', () => {
  const versions = vi.fn(),
    back = vi.fn(),
    p = { ...player(), error: '请重新选择播放。', playbackUnavailable: true } as unknown as MediaPlayer;
  act(() => render(<PlaybackProblem player={p} onVersions={versions} onBack={back} />, root));
  expect(root.textContent).toContain('播放会话已失效');
  expect(p.play).not.toHaveBeenCalled();
  act(() => root.querySelector('button')!.click());
  expect(versions).toHaveBeenCalledOnce();
  expect(p.play).not.toHaveBeenCalled();
});
it('uses different icons for the episode list and the version switcher', async () => {
  const p = player();
  Object.defineProperty(p, 'currentPlaylist', {
    value: [
      { index: 0, title: '第 1 集', current: true },
      { index: 1, title: '第 2 集', current: false },
    ],
  });
  await act(async () =>
    render(
      <VideoControls api={{ detail: vi.fn().mockResolvedValue(film()) } as unknown as MediaApi} player={p} />,
      root,
    ),
  );
  const icon = (label: string) =>
    [...root.querySelectorAll('.media-video-toolbar button')]
      .find((button) => button.textContent === label)
      ?.querySelector('svg')
      ?.getAttribute('class') ?? '';
  expect(icon('选集')).toContain('lucide-list-video');
  expect(icon('版本')).toContain('lucide-layers');
});
it('keeps the speed summary and chips in sync with player and media rate changes', async () => {
  const api = { detail: vi.fn().mockResolvedValue(film()) } as unknown as MediaApi;
  let p!: MediaPlayer;
  await act(async () => {
    p = new MediaPlayer(api);
    render(<VideoControls api={api} player={p} />, root);
  });
  await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="更多播放选项"]')!.click());
  const summary = () => document.querySelector('.media-video-more-label')?.textContent;
  const chip = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('.media-video-speeds button')].find(
      (button) => button.textContent === label,
    )!;
  expect(summary()).toBe('倍速 · 1.0×');
  await act(async () => chip('1.5×').click());
  expect(p.audio.playbackRate).toBe(1.5);
  expect(chip('1.5×').getAttribute('aria-pressed')).toBe('true');
  expect(summary()).toBe('倍速 · 1.5×');
  await act(async () => {
    p.audio.playbackRate = 2;
    p.audio.dispatchEvent(new Event('ratechange'));
  });
  expect(p.playbackRate).toBe(2);
  expect(summary()).toBe('倍速 · 2.0×');
  expect(chip('2.0×').getAttribute('aria-pressed')).toBe('true');
  expect(chip('1.5×').getAttribute('aria-pressed')).toBe('false');
  await act(async () => p.speed(NaN));
  expect(summary()).toBe('倍速 · 2.0×');
  await act(async () => p.destroy());
});
it('renders casting controls in the more sheet with stream URL and selected server subtitle URL', async () => {
  const api = {
    detail: vi.fn().mockResolvedValue(film()),
    streamUrl: (session: { streamUrl: string }) => 'https://reader.test' + session.streamUrl,
    request: vi.fn().mockImplementation(async (path: string) => {
      if (path.endsWith('/subtitles')) {
        return { items: [{ id: 'sub-1', label: '中文', language: 'zh', format: 'srt', source: 'external' }] };
      }
      if (path.includes('/subtitles/sub-1')) {
        return { webvtt: 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n你好\n' };
      }
      return { probe: { info: null } };
    }),
  } as unknown as MediaApi;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn().mockReturnValue('blob:https://reader.test/local-sub');
  URL.revokeObjectURL = vi.fn();
  try {
    const p = new MediaPlayer(api);
    expect(p.video.getAttribute('x-webkit-airplay')).toBe('allow');
    // Put player in web-video mode with an active ticketed playback session.
    Object.assign(p as unknown as Record<string, unknown>, {
      media: p.video,
      active: true,
      title: '电影',
      session: {
        id: 'sess-9',
        itemId: 'film',
        partId: 'part-1',
        streamUrl: '/api/v1/media/streams/sess-9?ticket=tk9',
        contentType: 'video/mp4',
        expiresAt: Date.now() + 600_000,
        position: 0,
        start: 0,
        end: null,
        revision: 0,
      },
    });
    await p.subtitleControls.load('asset-1');
    p.subtitleControls.pick('sub-1');
    await vi.waitFor(() =>
      expect(p.castSubtitle?.url).toBe('https://reader.test/api/v1/media/streams/sess-9/subtitles/sub-1?ticket=tk9'),
    );

    await act(async () => render(<VideoControls api={api} player={p} />, root));
    await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="更多播放选项"]')!.click());
    const cast = document.querySelector('.media-video-sheet .source-cast-controls')!;
    expect(cast).not.toBeNull();
    const wvcHref = cast.querySelector<HTMLAnchorElement>('a.source-cast-link')!.getAttribute('href')!;
    expect(wvcHref).toBe(
      'wvc-x-callback://open?url=' +
        encodeURIComponent('https://reader.test/api/v1/media/streams/sess-9?ticket=tk9') +
        '&title=' +
        encodeURIComponent('电影') +
        '&subtitle=' +
        encodeURIComponent('https://reader.test/api/v1/media/streams/sess-9/subtitles/sub-1?ticket=tk9'),
    );
    expect([...cast.querySelectorAll('button')].some((b) => b.textContent === '复制直链')).toBe(true);
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    vi.restoreAllMocks();
  }
});
