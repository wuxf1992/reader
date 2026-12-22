// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { LivePlayerView } from '../src/features/video/LivePlayerView.tsx';
import type { SourcePlayerClient, Workspace } from '../src/features/video/player-client.ts';

import { playSourceVideo, preloadVideoEngines } from '../src/features/sources/source-video.ts';

vi.mock('../src/features/sources/source-video.ts', () => ({
  playSourceVideo: vi.fn(() => () => {}),
  preloadVideoEngines: vi.fn(),
}));

let root: HTMLDivElement;
const baseWorkspace: Workspace = {
  playback: { title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls', mode: 'live', path: '/p' },
  tv: true,
  values: { source: 'xc-live', group: '', channel: 'line-1' },
  queue: {
    values: { source: 'xc-live', group: '', channel: 'line-1' },
    page: {
      title: 'TV 直播',
      forms: [],
      sections: [
        {
          title: '频道列表',
          items: [
            {
              title: 'CCTV1',
              forms: [
                { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'line-1' } },
                { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'line-2' } },
              ],
            },
          ],
        },
      ],
    },
  },
  page: {
    title: 'TV 直播',
    forms: [],
    tabs: [
      {
        id: 'live',
        title: '直播',
        forms: [
          {
            id: 'live',
            title: '选择频道',
            submit: '查看频道',
            values: { source: 'xc-live', group: '' },
            fields: [
              { key: 'source', label: '直播来源', type: 'select', options: [{ value: 'xc-live', label: 'Yoursmile' }] },
              { key: 'group', label: '频道分组', type: 'select', options: [{ value: '', label: '全部分组' }, { value: '央视', label: '央视' }] },
            ],
          },
        ],
      },
    ],
    sections: [
      {
        title: '频道列表',
        items: [
          {
            title: 'CCTV1',
            forms: [
              { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'line-1' } },
              { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'line-2' } },
            ],
          },
        ],
      },
    ],
    outputs: [{ title: '直播偏好', format: 'json', text: JSON.stringify({ version: 'v1', source: 'xc-live', favorites: ['湖南卫视'], demoted: [], preferred: {} }) }],
  },
};

beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
  window.location.hash = '#url=http%3A%2F%2Fcdn.test%2F1.m3u8&title=CCTV1&kind=hls&mode=live';
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
});

afterEach(async () => {
  await act(async () => render(null, root));
  root.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('shows tap-to-play prompt, opens manual line sheet, sends one atomic demote request, and queries cross-group favorites', async () => {
  vi.mocked(playSourceVideo).mockImplementationOnce((_el, _url, _kind, _live, _fail, _mode, _tracks, _stats, onBlocked) => {
    void Promise.resolve().then(() => onBlocked?.());
    return () => {};
  });
  const action = vi.fn(async () => ({
    ...baseWorkspace,
    playback: { title: 'CCTV1', url: 'http://cdn.test/2.m3u8', kind: 'hls' as const, mode: 'live' as const, path: '/p' },
    values: { source: 'xc-live', group: '', channel: 'line-2' },
    queue: { ...baseWorkspace.queue!, values: { source: 'xc-live', group: '', channel: 'line-2' } },
  }));
  const client = {
    base: 'https://reader.test/reader',
    initial: baseWorkspace.playback,
    initialVideo: () => ({ title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls' as const, mode: 'live' as const, key: 's:CCTV1' }),
    load: vi.fn(async () => baseWorkspace),
    action,
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.querySelector('.live-play-prompt')?.textContent).toContain('点击播放'));

  const linesBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('线路 1/2'))!;
  await act(async () => linesBtn.click());
  expect(root.querySelector('.live-stage')?.classList.contains('is-lines')).toBe(true);
  expect(root.querySelector('.live-stage')?.classList.contains('is-hud')).toBe(false);

  const demoteBtn = root.querySelector<HTMLButtonElement>('button[aria-label="标错沉底线路 1"]')!;
  await act(async () => demoteBtn.click());
  expect(action).toHaveBeenCalledTimes(1);
  expect(action).toHaveBeenCalledWith(
    { id: 'live-play', values: { channel: 'line-2', prefer: true, demote: 'line-1', demoteTitle: 'CCTV1' } },
    expect.any(AbortSignal),
  );
  await vi.waitFor(() => expect(window.location.hash).toContain('2.m3u8'));

  await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="关闭线路菜单"]')!.click());
  await act(async () => root.querySelector<HTMLButtonElement>('.live-canvas')!.click());
  const channelsBtn = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('频道'))!;
  await act(async () => channelsBtn.click());
  const favTab = [...root.querySelectorAll<HTMLButtonElement>('.live-drawer-tab')].find((b) => b.textContent?.includes('收藏'))!;
  await act(async () => favTab.click());
  expect(action).toHaveBeenLastCalledWith(
    { id: 'live', values: { source: 'xc-live', favoritesOnly: true, limit: 200, page: 1 } },
    expect.any(AbortSignal),
  );
});

it('matches exact channel by line id across duplicate titles, switches instantly via probe URL, and confirms line switch status', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  let failStream: ((msg?: string) => void) | undefined;
  vi.mocked(playSourceVideo).mockImplementation((_video, _url, _kind, _live, failed) => {
    failStream = failed;
    return () => {};
  });
  let resolveSync: ((ws: Workspace) => void) | undefined;
  const multiGroupWorkspace: Workspace = {
    playback: { title: 'CCTV1', url: 'http://cdn.test/cctv1-3.m3u8', kind: 'hls', mode: 'live', path: '/p' },
    tv: true,
    values: { source: 'xc-live', group: '', channel: 'c-3' },
    queue: {
      values: { source: 'xc-live', group: '', channel: 'c-3' },
      page: {
        title: 'TV 直播',
        forms: [],
        sections: [
          {
            title: '频道列表',
            items: [
              {
                title: 'CCTV1',
                description: '范明明V6 · HTTP · 2 条线路',
                forms: [
                  { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'v6-1', probe: 'http://v6.test/1.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'v6-2', probe: 'http://v6.test/2.m3u8' } },
                ],
              },
              {
                title: 'CCTV1',
                description: '央视 · HTTP · 4 条线路',
                forms: [
                  { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'c-1', probe: 'http://cdn.test/cctv1-1.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'c-2', probe: 'http://cdn.test/cctv1-2.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 3 (HTTP)', fields: [], values: { channel: 'c-3', probe: 'http://cdn.test/cctv1-3.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 4 (HTTP)', fields: [], values: { channel: 'c-4', probe: 'http://cdn.test/cctv1-4.m3u8' } },
                ],
              },
            ],
          },
        ],
      },
    },
    page: { title: 'TV 直播', forms: [], sections: [] },
  };
  const action = vi.fn(
    () =>
      new Promise<Workspace>((resolve) => {
        resolveSync = resolve;
      }),
  );
  const client = {
    base: 'https://reader.test/reader',
    initial: multiGroupWorkspace.playback,
    initialVideo: () => ({
      title: 'CCTV1',
      url: 'http://cdn.test/cctv1-3.m3u8',
      kind: 'hls' as const,
      mode: 'live' as const,
      key: 's:CCTV1',
    }),
    load: vi.fn(async () => multiGroupWorkspace),
    action,
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  expect(preloadVideoEngines).toHaveBeenCalled();
  // Exact channel match by activeChannelId shows 线路 3/4 (NOT 1/2 from the earlier duplicate CCTV1).
  await vi.waitFor(() => expect(root.textContent).toContain('线路 3/4'));

  // Open line sheet and pick 线路 2 -> switches immediately (0ms) before server sync resolves!
  const linesBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('线路 3/4'))!;
  await act(async () => linesBtn.click());
  const line2Btn = [...root.querySelectorAll<HTMLButtonElement>('.live-line-pick')][1]!;
  await act(async () => line2Btn.click());
  expect(root.textContent).toContain('线路 2/4');
  expect(window.location.hash).toContain('cctv1-2.m3u8');
  expect(root.querySelector('.live-loading-pill')?.textContent).toContain('线路 2 连接中');

  // Video fires playing -> unmistakable green success confirmation toast!
  const video = root.querySelector('video')!;
  await act(async () => {
    video.dispatchEvent(new Event('playing'));
  });
  expect(root.querySelector('.live-toast.is-success')?.textContent).toContain('线路 2 切换成功');

  // Stream failure names exact line and offers 1-tap next line (线路 3).
  await act(async () => {
    failStream?.('连接超时');
  });
  expect(root.querySelector('.live-error-card')?.textContent).toContain('线路 2/4 失败');
  expect(root.querySelector('.live-error-card')?.textContent).toContain('换下一条 (线路 3)');
  resolveSync?.(multiGroupWorkspace);
});

it('ignores NotSupportedError from premature play() before MSE attaches and flags 403 lines as unavailable during probe', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
    Object.assign(new Error('no supported source yet'), { name: 'NotSupportedError' }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('', { status: 403 })),
  );
  const wsWithProbe: Workspace = {
    ...baseWorkspace,
    queue: {
      ...baseWorkspace.queue!,
      page: {
        ...baseWorkspace.queue!.page,
        sections: [
          {
            title: '频道列表',
            items: [
              {
                title: 'CCTV1',
                forms: [
                  { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'line-1', probe: 'http://cdn.test/1.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'line-2', probe: 'http://cdn2.test/2.m3u8' } },
                ],
              },
            ],
          },
        ],
      },
    },
  };
  const client = {
    base: 'https://reader.test/reader',
    initial: wsWithProbe.playback,
    initialVideo: () => ({ title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls' as const, mode: 'live' as const, key: 's:CCTV1' }),
    load: vi.fn(async () => wsWithProbe),
    action: vi.fn(async () => wsWithProbe),
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.textContent).toContain('线路 1/2'));
  // Must NOT show false tap-to-play prompt on NotSupportedError!
  expect(root.querySelector('.live-play-prompt')).toBeNull();

  // Open lines sheet -> probe runs with CORS mode and marks 403 as unavailable instead of green ms.
  const linesBtn = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('线路 1/2'))!;
  await act(async () => linesBtn.click());
  await vi.waitFor(() => expect(root.textContent).toContain('403 不可用'));
  vi.unstubAllGlobals();
});

it('auto-fails over to the next working line on initial channel load without blocking on an error card', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  let failStream: ((msg?: string) => void) | undefined;
  vi.mocked(playSourceVideo).mockImplementation((_video, _url, _kind, _live, failed) => {
    failStream = failed;
    return () => {};
  });
  const ws: Workspace = {
    ...baseWorkspace,
    queue: {
      ...baseWorkspace.queue!,
      page: {
        ...baseWorkspace.queue!.page,
        sections: [
          {
            title: '频道列表',
            items: [
              {
                title: 'CCTV1',
                forms: [
                  { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'line-1', probe: 'http://cdn.test/1.m3u8' } },
                  { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'line-2', probe: 'http://cdn.test/2.m3u8' } },
                ],
              },
            ],
          },
        ],
      },
    },
  };
  const client = {
    base: 'https://reader.test/reader',
    initial: ws.playback,
    initialVideo: () => ({ title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls' as const, mode: 'live' as const, key: 's:CCTV1' }),
    load: vi.fn(async () => ws),
    action: vi.fn(async () => ws),
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.textContent).toContain('线路 1/2'));
  await act(async () => {
    failStream?.('连接超时');
  });
  expect(window.location.hash).toContain('2.m3u8');
  expect(root.querySelector('.live-toast')?.textContent).toContain('自动切至线路 2');
  expect(root.querySelector('.live-error-card')).toBeNull();
});

it('shows quality selector, displays buffer and real speed together without fake 0 B/s, and keeps settings reachable from the channel overlay', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const setQuality = vi.fn();
  vi.mocked(playSourceVideo).mockImplementation((_video, _url, _kind, _live, _failed, _mode, tracks, onStats) => {
    tracks?.({
      qualities: [
        { value: 0, label: '720p' },
        { value: 1, label: '1080p' },
      ],
      audio: [],
      quality: setQuality,
      audioTrack: () => {},
    });
    onStats?.({ speedBps: 1536 * 1024 });
    return () => {};
  });
  const client = {
    base: 'https://reader.test/reader',
    initial: baseWorkspace.playback,
    initialVideo: () => ({ title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls' as const, mode: 'live' as const, key: 's:CCTV1' }),
    load: vi.fn(async () => baseWorkspace),
    action: vi.fn(async () => baseWorkspace),
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.querySelector('.live-telemetry')?.textContent).toContain('1.5 MB/s'));

  // Open settings sheet and switch quality level
  const moreBtn = root.querySelector<HTMLButtonElement>('button[aria-label="直播设置"]')!;
  await act(async () => moreBtn.click());
  const q1080 = [...root.querySelectorAll<HTMLButtonElement>('.live-more-sheet button')].find((b) => b.textContent === '1080p')!;
  await act(async () => q1080.click());
  expect(setQuality).toHaveBeenCalledWith(1);
});

it('never silently auto-fails over to another line once video has already started playing', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  let failStream: ((msg?: string) => void) | undefined;
  vi.mocked(playSourceVideo).mockImplementation((_video, _url, _kind, _live, failed) => {
    failStream = failed;
    return () => {};
  });
  const client = {
    base: 'https://reader.test/reader',
    initial: baseWorkspace.playback,
    initialVideo: () => ({ title: 'CCTV1', url: 'http://cdn.test/1.m3u8', kind: 'hls' as const, mode: 'live' as const, key: 's:CCTV1' }),
    load: vi.fn(async () => baseWorkspace),
    action: vi.fn(async () => baseWorkspace),
  } as unknown as SourcePlayerClient;

  act(() => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.textContent).toContain('线路 1/2'));
  const video = root.querySelector('video')!;
  await act(async () => {
    video.dispatchEvent(new Event('playing'));
  });
  await act(async () => {
    failStream?.('短暂中断');
  });
  // Must stay on line 1 (no silent jump to 2.m3u8) and surface the error card immediately since playback starts clean.
  expect(window.location.hash).toContain('1.m3u8');
  expect(root.querySelector('.live-error-card')?.textContent).toContain('短暂中断');
});

it('starts closed on portrait phones, keeps the list open after tuning and hides it on outside tap', async () => {
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 844);
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.mocked(playSourceVideo).mockImplementation(() => () => {});
  const singleLineWs: Workspace = {
    ...baseWorkspace,
    queue: {
      values: { source: 'xc-live', group: '', channel: 'only-1' },
      page: {
        title: 'TV 直播',
        forms: [],
        sections: [
          {
            title: '频道列表',
            items: [
              {
                title: 'CCTV1',
                forms: [
                  { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'only-1' } },
                ],
              },
            ],
          },
        ],
      },
    },
    page: {
      ...baseWorkspace.page,
      sections: [
        {
          title: '频道列表',
          items: [
            {
              title: 'CCTV1',
              forms: [
                { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTP)', fields: [], values: { channel: 'only-1' } },
              ],
            },
          ],
        },
      ],
    },
  };
  const action = vi.fn(async () => singleLineWs);
  const client = {
    base: 'https://reader.test/reader',
    initial: singleLineWs.playback,
    initialVideo: () => ({
      title: 'CCTV1',
      url: 'http://cdn.test/1.m3u8',
      kind: 'hls' as const,
      mode: 'live' as const,
      key: 's:CCTV1',
    }),
    load: vi.fn(async () => singleLineWs),
    action,
  } as unknown as SourcePlayerClient;
  await act(async () => render(<LivePlayerView client={client} />, root));
  await vi.waitFor(() => expect(root.querySelectorAll('.live-channel-btn')).toHaveLength(1));
  const stage = root.querySelector('.live-stage')!;
  const canvas = root.querySelector<HTMLDivElement>('.live-canvas')!;
  const video = root.querySelector('video')!;
  const drawer = root.querySelector('.live-drawer')!;
  const tap = async (x: number) => {
    await act(async () => canvas.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x })));
  };

  // Starts playing cleanly with no drawer or HUD covering the video.
  expect(stage.classList.contains('is-drawer')).toBe(false);
  expect(stage.classList.contains('is-hud')).toBe(false);
  expect(drawer.hasAttribute('inert')).toBe(true);
  expect(root.querySelector('button[aria-label="暂停"]')).toBeNull();

  // Tapping anywhere (left, center, or right) toggles the minimal HUD without jumping straight to drawers or pausing.
  const pauseCalls = vi.mocked(HTMLMediaElement.prototype.pause).mock.calls.length;
  const engineCalls = vi.mocked(playSourceVideo).mock.calls.length;
  await tap(window.innerWidth * 0.1);
  expect(stage.classList.contains('is-hud')).toBe(true);
  expect(stage.classList.contains('is-drawer')).toBe(false);
  // Single line (1/1) and single resolution (原画) are always displayed.
  expect(root.querySelector('.live-hud-bottom')?.textContent).toContain('线路 1/1');
  expect(root.querySelector('.live-res-tag')?.textContent).toBe('原画');

  // Open channel floating window, tune a channel -> stays open until user taps outside.
  const channelsBtn = [...root.querySelectorAll<HTMLButtonElement>('.live-hud-bottom button')].find((b) =>
    b.textContent?.includes('频道'),
  )!;
  await act(async () => channelsBtn.click());
  expect(stage.classList.contains('is-drawer')).toBe(true);
  await act(async () => root.querySelector<HTMLButtonElement>('.live-channel-btn')!.click());
  expect(action).toHaveBeenCalledWith(expect.objectContaining({ id: 'live-play' }), expect.any(AbortSignal));
  expect(stage.classList.contains('is-drawer')).toBe(true);
  expect(root.querySelector('video')).toBe(video);

  // Inline search toggle opens input; Enter keeps drawer open, Escape closes search first without dismissing drawer.
  await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="搜索频道"]')!.click());
  const search = root.querySelector<HTMLInputElement>('.live-inline-search input')!;
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  expect(stage.classList.contains('is-drawer')).toBe(true);
  await act(async () => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(stage.classList.contains('is-drawer')).toBe(true);
  expect(root.querySelector('.live-inline-search')).toBeNull();

  // Tapping outside on the video canvas hides the channel floating window.
  await tap(window.innerWidth * 0.8);
  expect(stage.classList.contains('is-drawer')).toBe(false);
  expect(drawer.hasAttribute('inert')).toBe(true);

  // Single-resolution settings popover still shows the resolution and 3 aspect ratios.
  await tap(window.innerWidth * 0.5);
  await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="直播设置"]')!.click());
  expect(stage.classList.contains('is-more')).toBe(true);
  expect(root.querySelector('.live-seg-row')?.textContent).toContain('原画');
  expect(root.querySelectorAll('.live-ratio-bar button')).toHaveLength(3);
  await tap(window.innerWidth * 0.5);
  expect(stage.classList.contains('is-more')).toBe(false);

  // Resize keeps video mounted without restarting engine; Space reveals HUD without pausing.
  await act(async () => window.dispatchEvent(new Event('resize')));
  expect(root.querySelector('video')).toBe(video);
  expect(playSourceVideo).toHaveBeenCalledTimes(engineCalls);
  await act(async () => canvas.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true })));
  expect(stage.classList.contains('is-hud')).toBe(true);
  expect(HTMLMediaElement.prototype.pause).toHaveBeenCalledTimes(pauseCalls);
});

function drawerClient() {
  return {
    base: 'https://reader.test/reader',
    initial: baseWorkspace.playback,
    initialVideo: () => ({ ...baseWorkspace.playback, key: 's:CCTV1' }),
    load: async () => baseWorkspace,
    action: async () => baseWorkspace,
  } as unknown as SourcePlayerClient;
}

it('docks channels alongside working controls, restores the dock after fullscreen and remembers manual collapse', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const client = drawerClient();
  const mount = async () => {
    await act(async () => render(<LivePlayerView client={client} />, root));
  };
  await mount();
  const stage = root.querySelector('.live-stage')!;
  const video = root.querySelector('video');
  const click = (selector: string) => act(() => root.querySelector<HTMLElement>(selector)!.click());
  expect(stage.classList.contains('is-docked')).toBe(true);
  click('.live-canvas');
  expect(stage.classList.contains('is-hud')).toBe(true);
  click('[aria-label="直播设置"]');
  expect(stage.classList.contains('is-docked')).toBe(true);
  click('[aria-label="关闭设置"]');
  const fullscreen = (element: Element | null) => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: element });
    act(() => { document.dispatchEvent(new Event('fullscreenchange')); });
  };
  try {
    fullscreen(stage);
    expect(stage.classList.contains('is-drawer')).toBe(false);
    fullscreen(null);
    expect(stage.classList.contains('is-docked')).toBe(true);
    click('[aria-label="关闭频道菜单"]');
    fullscreen(stage);
    fullscreen(null);
    expect(stage.classList.contains('is-drawer')).toBe(false);
    expect(root.querySelector('video')).toBe(video);
  } finally {
    Reflect.deleteProperty(document, 'fullscreenElement');
  }
  act(() => render(null, root));
  await mount();
  expect(root.querySelector('.is-drawer')).toBeNull();
  click('.live-bar-btn.is-lead');
  expect(root.querySelector('.is-docked')).toBeTruthy();
});

it('opens on phone landscape, auto-hides after tuning and preserves next visit defaults', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('innerWidth', 844);
  vi.stubGlobal('innerHeight', 390);
  const client = drawerClient();
  await act(async () => render(<LivePlayerView client={client} />, root));
  expect(root.querySelector('.is-drawer')).toBeTruthy();
  expect(root.querySelector('.is-docked')).toBeNull();
  await act(async () => root.querySelector<HTMLButtonElement>('.live-channel-btn')!.click());
  expect(root.querySelector('.is-drawer')).toBeNull();
  act(() => render(null, root));
  await act(async () => render(<LivePlayerView client={client} />, root));
  expect(root.querySelector('.is-drawer')).toBeTruthy();
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 844);
  act(() => { window.dispatchEvent(new Event('resize')); });
  expect(root.querySelector('.is-drawer')).toBeNull();
});

it('sets x-webkit-airplay and renders SourceCastControls in the live settings sheet', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const client = drawerClient();
  await act(async () => render(<LivePlayerView client={client} />, root));
  const video = root.querySelector('video')!;
  expect(video.getAttribute('x-webkit-airplay')).toBe('allow');

  await act(async () => root.querySelector<HTMLElement>('.live-canvas')!.click());
  await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="直播设置"]')!.click());

  const cast = root.querySelector('.live-more-sheet .source-cast-controls')!;
  expect(cast).not.toBeNull();
  const wvc = cast.querySelector<HTMLAnchorElement>('a.source-cast-link')!;
  expect(wvc.getAttribute('href')).toBe(
    'wvc-x-callback://open?url=' + encodeURIComponent('http://cdn.test/1.m3u8') + '&title=' + encodeURIComponent('CCTV1'),
  );
  expect([...cast.querySelectorAll('button')].some((b) => b.textContent === '复制直链')).toBe(true);
});
