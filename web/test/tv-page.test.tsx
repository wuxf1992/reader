// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { render } from '../src/shared/ui/render-root.ts';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { useAuthStore } from '../src/shared/stores/auth.store.ts';
import { TvPage } from '../src/features/tv/pages/TvPage.tsx';
vi.mock('../src/features/sources/components/SourcePlaybackPlayer.tsx', () => ({
  SourcePlaybackPlayer: ({ playback }: { playback: { title: string } }) => <div data-player>{playback.title}</div>,
}));
let root: HTMLDivElement, client: QueryClient;
const source = {
  id: 'tv-video',
  pluginId: 'reader.tv',
  sourceType: 'video-tv',
  name: 'TV',
  enabled: true,
  config: {},
  descriptor: null,
};
const base = {
  title: 'TV',
  forms: [],
  tabs: [
    {
      id: 'search',
      title: '搜索',
      forms: [
        {
          id: 'search',
          title: 'search',
          submit: '搜索',
          fields: [{ key: 'site', type: 'select', label: '来源', options: [{ value: 'bttwoo', label: '比特' }] }],
        },
      ],
    },
    { id: 'live', title: '直播', forms: [] },
  ],
};
const form = (id: string, values: unknown) => ({ id, title: 'sample', submit: '播放', fields: [], values });
function mount(path = '/tv', broken = false) {
  const sourcePage = vi.fn(async (_id: string, _page: string, action?: string, values?: Record<string, unknown>) => {
    if (!action) return base;
    if (broken)
      return {
        ...base,
        notice: '来源访问失败，请换源。',
        noticeKind: 'error',
        sections: [{ title: '结果', items: [] }],
      };
    if (action === 'play' || action === 'live-play')
      return {
        ...base,
        playback: { title: '正在播放', kind: 'hls', path: 'ticket', url: 'https://cdn.test/live.m3u8' },
      };
    const [title, id, v] =
      action === 'live'
        ? ['CCTV1', 'live-play', { source: 'iptv', channel: 'one' }]
        : action === 'episodes'
          ? ['第一集', 'play', { ref: '17', episode: 0 }]
          : [action === 'search' ? String(values?.query) : '推荐电影', 'episodes', { ref: '17', site: 'bttwoo' }];
    return { ...base, title, sections: [{ title: '结果', items: [{ title, forms: [form(String(id), v)] }] }] };
  });
  const api = {
    baseUrl: 'https://reader.test',
    sources: vi.fn().mockResolvedValue([source]),
    sourcePage,
    saveSource: vi.fn().mockResolvedValue(source),
  };
  act(() =>
    render(
      <RuntimeContext.Provider value={{ api } as any}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[path]}>
            <TvPage />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
  return api;
}
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  useAuthStore.setState({
    verifiedUser: { id: 'member', username: 'test', role: 'member', mediaEnabled: true } as any,
  });
});
afterEach(async () => {
  await act(async () => render(null, root));
  client.clear();
  root.remove();
  useAuthStore.setState({ verifiedUser: null });
});
it('shows search results, episodes and playback without the source workbench', async () => {
  const api = mount();
  await vi.waitFor(() => expect(root.textContent).toContain('推荐电影'));
  await act(async () => {
    const field = root.querySelector<HTMLInputElement>('input[placeholder="输入片名搜索"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, '三体');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => [...root.querySelectorAll('button')].find((b) => b.textContent === '搜索')!.click());
  await vi.waitFor(() =>
    expect(api.sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'search', { site: 'bttwoo', query: '三体' }),
  );
  await vi.waitFor(() => expect(root.querySelector('.tv-results')?.textContent).toContain('三体'));
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-results button')!.click());
  await vi.waitFor(() => expect(root.textContent).toContain('第一集'));
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-episodes button')!.click());
  await vi.waitFor(() => expect(root.querySelector('[data-player]')?.textContent).toBe('正在播放'));
  expect(root.textContent).not.toContain('完整插件页');
});
it('loads live channels and resolves the channel id through the server', async () => {
  const api = mount('/tv?tab=live');
  await vi.waitFor(() => expect(root.textContent).toContain('CCTV1'));
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-results button')!.click());
  await vi.waitFor(() =>
    expect(api.sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'live-play', { source: 'iptv', channel: 'one' }),
  );
  await vi.waitFor(() => expect(root.querySelector('[data-player]')?.textContent).toBe('正在播放'));
});
it('distinguishes a source failure from a legitimate empty result', async () => {
  mount('/tv', true);
  await vi.waitFor(() => expect(root.querySelector('[role="alert"]')?.textContent).toContain('来源访问失败'));
  expect(root.textContent).not.toContain('没有匹配结果');
});
it('imports pasted configuration URLs once and skips player checksum addresses', async () => {
  useAuthStore.setState({ verifiedUser: { id: 'admin', username: 'test', role: 'admin', mediaEnabled: true } as any });
  const api = mount('/tv?tab=sources');
  await vi.waitFor(() => expect(api.sourcePage).toHaveBeenCalledWith('tv-video', 'tv'));
  await act(async () => {
    const field = root.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      '安卓接口： https\\://config.example.test/tv.json\nhttps://config.example.test/tv.json\n播放器：https://config.example.test/index.js.md5',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-source-settings button[type="submit"]')!.click());
  await vi.waitFor(() =>
    expect(api.saveSource).toHaveBeenCalledWith('tv-video', {
      config: { configUrls: ['https://config.example.test/tv.json'] },
    }),
  );
  await vi.waitFor(() => expect(root.textContent).toContain('已跳过 1 个 MD5 校验地址'));
});
it('shows HTTP/HTTPS badges, filters HTTPS-only live channels, and switches lines', async () => {
  const sourcePage = vi.fn(async (_id: string, _page: string, action?: string, values?: Record<string, unknown>) => {
    if (!action) return base;
    if (action === 'live-play')
      return {
        ...base,
        playback: {
          title: String(values?.channel),
          kind: 'hls',
          path: 'ticket-' + String(values?.channel),
          url: values?.channel === 'c1-https' ? 'https://cdn.test/1.m3u8' : 'http://cdn.test/2.m3u8',
        },
      };
    return {
      ...base,
      sections: [
        {
          title: '频道列表（2）',
          items: [
            {
              title: 'CCTV1',
              description: '央视 · HTTPS / HTTP · 2 条线路',
              forms: [
                { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTPS)', fields: [], values: { channel: 'c1-https' } },
                { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP)', fields: [], values: { channel: 'c1-http' } },
              ],
            },
            {
              title: 'CCTV3',
              description: '央视 · HTTP',
              forms: [{ id: 'live-play', title: 'CCTV3', submit: '播放 (HTTP)', fields: [], values: { channel: 'c3-http' } }],
            },
          ],
        },
      ],
    };
  });
  const api = {
    baseUrl: 'https://reader.test',
    sources: vi.fn().mockResolvedValue([source]),
    sourcePage,
    saveSource: vi.fn().mockResolvedValue(source),
  };
  act(() =>
    render(
      <RuntimeContext.Provider value={{ api } as any}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/tv?tab=live']}>
            <TvPage />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
  await vi.waitFor(() => expect(root.querySelectorAll('.tv-live-item')).toHaveLength(2));
  expect(root.querySelector('.tv-live-list')?.textContent).toContain('HTTPS/HTTP');
  expect(root.querySelector('.tv-live-list')?.textContent).toContain('HTTP');
  const httpsFilter = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('仅看 HTTPS 直连'))!;
  await act(async () => httpsFilter.click());
  expect(root.querySelectorAll('.tv-live-item')).toHaveLength(1);
  expect(root.querySelector('.tv-live-list')?.textContent).toContain('CCTV1');
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-results button')!.click());
  await vi.waitFor(() => expect(root.querySelector('[data-player]')?.textContent).toBe('c1-https'));
  const line2 = [...root.querySelectorAll('button')].find((b) => b.textContent === '线路 2 (HTTP)')!;
  await act(async () => line2.click());
  await vi.waitFor(() => expect(root.querySelector('[data-player]')?.textContent).toBe('c1-http'));
});
