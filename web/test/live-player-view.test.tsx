// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { LivePlayerView } from '../src/features/video/LivePlayerView.tsx';
import type { SourcePlayerClient, Workspace } from '../src/features/video/player-client.ts';

vi.mock('../src/features/sources/source-video.ts', () => ({
  playSourceVideo: vi.fn(() => () => {}),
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
});

it('shows tap-to-play prompt, opens manual line sheet, sends one atomic demote request, and queries cross-group favorites', async () => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValue(
    Object.assign(new Error('blocked'), { name: 'NotAllowedError' }),
  );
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

  const favTab = [...root.querySelectorAll<HTMLButtonElement>('.live-drawer-tab')].find((b) => b.textContent?.includes('收藏'))!;
  await act(async () => favTab.click());
  expect(action).toHaveBeenLastCalledWith(
    { id: 'live', values: { source: 'xc-live', favoritesOnly: true, limit: 200, page: 1 } },
    expect.any(AbortSignal),
  );
});
