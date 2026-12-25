// @vitest-environment jsdom
import { topBackLayer } from '../src/ui/back-layers.ts';
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { render } from '../src/shared/ui/render-root.ts';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { useAuthStore } from '../src/shared/stores/auth.store.ts';
import { rememberLivePage } from '../src/features/video/live-page-cache.ts';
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
it('filters HTTPS-only live channels from the overflow menu and hands off cleanly to playback', async () => {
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
                { id: 'live-play', title: 'CCTV1', submit: '线路 1 (HTTPS · cdn.test)', fields: [], values: { channel: 'c1-https' } },
                { id: 'live-play', title: 'CCTV1', submit: '线路 2 (HTTP · cdn.test)', fields: [], values: { channel: 'c1-http' } },
              ],
            },
            {
              title: 'CCTV3',
              description: '央视 · HTTP',
              forms: [{ id: 'live-play', title: 'CCTV3', submit: '播放 (HTTP · cdn.test)', fields: [], values: { channel: 'c3-http' } }],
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
  const moreBtn = root.querySelector<HTMLButtonElement>('button[aria-label="直播更多选项"]')!;
  await act(async () => moreBtn.click());
  const httpsFilter = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes('仅看 HTTPS'))!;
  await act(async () => httpsFilter.click());
  expect(root.querySelectorAll('.tv-live-item')).toHaveLength(1);
  expect(root.querySelector('.tv-live-list')?.textContent).toContain('CCTV1');
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-live-main')!.click());
  await vi.waitFor(() => expect(root.querySelector('[data-player]')?.textContent).toBe('c1-https'));
});

it('renders layered source status defaulting to supported, probes availability, and jumps to vod on click', async () => {
  const statusPayload = {
    summary: { total: 4, supported: 2, nonVod: 1, unsupported: 1 },
    truncated: true,
    rules: [
      { id: 'cms_1', name: '量子资源', type: 'cms-json', category: 'supported' },
      { id: 'xbpq_1', name: '极速影视', type: 'xbpq' },
      { id: 'pan_1', name: '玩偶网盘', type: 'unsupported', category: 'non-vod' },
      { id: 'jar_1', name: '安卓爬虫源', type: 'unsupported', reason: '安卓 DEX/JAR 爬虫尚未移植' },
    ],
    errors: [],
  };
  const pageWithStatus = {
    ...base,
    tabs: [
      {
        id: 'search',
        title: '搜索',
        forms: [
          {
            id: 'search',
            title: 'search',
            submit: '搜索',
            fields: [
              {
                key: 'site',
                type: 'select',
                label: '来源',
                options: [
                  { value: 'cms_1', label: '量子资源' },
                  { value: 'xbpq_1', label: '极速影视' },
                ],
              },
            ],
          },
        ],
      },
      { id: 'live', title: '直播', forms: [] },
    ],
    outputs: [{ title: '来源状态', kind: 'json', text: JSON.stringify(statusPayload) }],
  };
  const sourcePage = vi.fn(async (_id: string, _page: string, action?: string, values?: Record<string, unknown>) => {
    if (!action || action === 'refresh-config') return pageWithStatus;
    if (action === 'probe') {
      return {
        ...base,
        outputs: [
          {
            title: '测活结果',
            kind: 'json',
            text: JSON.stringify({
              checkedAt: Date.now(),
              total: 4,
              okCount: 2,
              results: [
                { id: 'bttwoo', name: '比特', type: 'builtin', ok: true, count: 12, latencyMs: 180 },
                { id: 'wencai', name: '文采', type: 'builtin', ok: false, count: 0, latencyMs: 900, error: '超时' },
                { id: 'cms_1', name: '量子资源', type: 'cms-json', ok: true, count: 20, latencyMs: 320 },
                { id: 'xbpq_1', name: '极速影视', type: 'xbpq', ok: false, count: 0, latencyMs: 1500, error: '超时' },
              ],
            }),
          },
        ],
      };
    }
    return {
      ...pageWithStatus,
      sections: [{ title: '点播', items: [{ title: `来自 ${String(values?.site)}`, forms: [] }] }],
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
          <MemoryRouter initialEntries={['/tv?tab=sources']}>
            <TvPage />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );

  // Default filter is 可用: shows CMS JSON & XBPQ, hides unsupported/non-vod
  await vi.waitFor(() => expect(root.textContent).toContain('可用 2 · 未移植 1 · 网盘/工具 1'));
  expect(root.querySelector('.tv-rule-status')?.textContent).toContain('量子资源');
  expect(root.querySelector('.tv-rule-status')?.textContent).toContain('CMS JSON');
  expect(root.querySelector('.tv-rule-status')?.textContent).toContain('XBPQ');
  expect(root.querySelector('.tv-rule-status')?.textContent).not.toContain('安卓爬虫源');

  // Top-right refresh in sources mode calls refresh-config, not discover
  await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="刷新"]')!.click());
  await vi.waitFor(() => expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'refresh-config', {}));
  expect(sourcePage).not.toHaveBeenCalledWith('tv-video', 'tv', 'discover', expect.anything());

  // Switch to 未移植 shows explanation and unsupported rule
  const unsupportedTab = [...root.querySelectorAll('.tv-chip')].find((b) => b.textContent?.includes('未移植')) as HTMLButtonElement;
  await act(async () => unsupportedTab.click());
  expect(root.textContent).toContain('网页端不运行安卓 DEX/JAR 字节码');
  expect(root.querySelector('.tv-rule-status')?.textContent).toContain('安卓爬虫源');

  // Switch to 网盘/工具 shows fallback reason and truncated hint
  const nonVodTab = [...root.querySelectorAll('.tv-chip')].find((b) => b.textContent?.includes('网盘/工具')) as HTMLButtonElement;
  await act(async () => nonVodTab.click());
  expect(root.querySelector('.tv-rule-status')?.textContent).toContain('网盘、配置、推送或专用直播规则，不参与网页点播');
  expect(root.textContent).toContain('规则较多，已优先展示可用来源');

  // Switch back to 可用, run probe, then click supported source to jump to VOD
  const supportedTab = [...root.querySelectorAll('.tv-chip')].find((b) => b.textContent?.includes('可用')) as HTMLButtonElement;
  await act(async () => supportedTab.click());
  const probeBtn = [...root.querySelectorAll('button')].find((b) => b.textContent === '测试可用性') as HTMLButtonElement;
  await act(async () => probeBtn.click());
  await vi.waitFor(() => expect(root.textContent).toContain('可用 · 20 条 · 320ms'));
  expect(root.textContent).toContain('不可用 · 超时');
  expect(root.textContent).toContain('内置源：比特 可用 · 文采 不可用');

  const sourceRow = [...root.querySelectorAll<HTMLButtonElement>('.tv-rule-status button')].find((b) =>
    b.textContent?.includes('量子资源'),
  )!;
  await act(async () => sourceRow.click());
  await vi.waitFor(() =>
    expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'discover', { site: 'cms_1', category: '1' }),
  );
  await vi.waitFor(() => expect(root.textContent).toContain('来自 cms_1'));
});

it('syncs configUrls after saveSource invalidation, defaults VOD site to first choice, and re-searches on site switch', async () => {
  useAuthStore.setState({ verifiedUser: { id: 'admin', username: 'test', role: 'admin', mediaEnabled: true } as any });
  let savedUrls = ['https://old.example.test/tv.json'];
  const multiChoiceBase = {
    ...base,
    tabs: [
      {
        id: 'search',
        title: '搜索',
        forms: [
          {
            id: 'search',
            title: 'search',
            submit: '搜索',
            fields: [
              {
                key: 'site',
                type: 'select',
                label: '来源',
                options: [
                  { value: 'cms_first', label: '首选源' },
                  { value: 'cms_second', label: '备用源' },
                ],
              },
            ],
          },
        ],
      },
      { id: 'live', title: '直播', forms: [] },
    ],
  };
  const sourcePage = vi.fn(async (_id: string, _page: string, action?: string, values?: Record<string, unknown>) => {
    if (!action) return multiChoiceBase;
    return {
      ...multiChoiceBase,
      sections: [{ title: '结果', items: [{ title: `${String(values?.site)}:${String(values?.query ?? 'discover')}`, forms: [] }] }],
    };
  });
  const api = {
    baseUrl: 'https://reader.test',
    sources: vi.fn(async () => [{ ...source, config: { configUrls: savedUrls } }]),
    sourcePage,
    saveSource: vi.fn(async (_id: string, body: { config: { configUrls: string[] } }) => {
      savedUrls = body.config.configUrls;
      return { ...source, config: { configUrls: savedUrls } };
    }),
  };
  act(() =>
    render(
      <RuntimeContext.Provider value={{ api } as any}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/tv?tab=sources']}>
            <TvPage />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );

  // Verify textarea reflects saved configUrls and updates after save + invalidation
  await vi.waitFor(() => expect(root.querySelector('textarea')?.value).toBe('https://old.example.test/tv.json'));
  await act(async () => {
    const field = root.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      field,
      'https://new.example.test/tv.json\nhttps://new.example.test/tv.json',
    );
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-source-settings button[type="submit"]')!.click());
  await vi.waitFor(() => expect(api.sources).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(root.querySelector('textarea')?.value).toBe('https://new.example.test/tv.json'));

  // Switch to VOD tab: should default to choices[0].value ('cms_first')
  const vodTab = [...root.querySelectorAll('.tv-tab-btn')].find((b) => b.textContent === '点播') as HTMLButtonElement;
  await act(async () => vodTab.click());
  await vi.waitFor(() =>
    expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'discover', { site: 'cms_first', category: '1' }),
  );

  // Type a search query, then switch source dropdown -> should auto re-search with new site
  await act(async () => {
    const input = root.querySelector<HTMLInputElement>('input[placeholder="输入片名搜索"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '流浪地球');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    const select = root.querySelector<HTMLSelectElement>('select')!;
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, 'cms_second');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'search', { site: 'cms_second', query: '流浪地球' }),
  );
});

it('allows selecting all-sources (value="") in VOD dropdown and searches across all sites', async () => {
  const allChoicesBase = {
    ...base,
    tabs: [
      {
        id: 'search',
        title: '搜索',
        forms: [
          {
            id: 'search',
            title: 'search',
            submit: '搜索',
            fields: [
              {
                key: 'site',
                type: 'select',
                label: '来源',
                options: [
                  { value: '', label: '全部来源' },
                  { value: 'cms_first', label: '首选源' },
                  { value: 'cms_second', label: '备用源' },
                ],
              },
            ],
          },
        ],
      },
      { id: 'live', title: '直播', forms: [] },
    ],
  };
  const sourcePage = vi.fn(async (_id: string, _page: string, action?: string, values?: Record<string, unknown>) => {
    if (!action) return allChoicesBase;
    return {
      ...allChoicesBase,
      sections: [{ title: '结果', items: [{ title: `${String(values?.site)}:${String(values?.query ?? 'discover')}`, forms: [] }] }],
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
          <MemoryRouter initialEntries={['/tv']}>
            <TvPage />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );

  // Initial discover skips empty option and uses first non-empty site
  await vi.waitFor(() =>
    expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'discover', { site: 'cms_first', category: '1' }),
  );

  // Type query and switch to 全部来源 (value="") -> stays selected and triggers multi-source search
  await act(async () => {
    const input = root.querySelector<HTMLInputElement>('input[placeholder="输入片名搜索"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '三体');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const select = root.querySelector<HTMLSelectElement>('select')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(select, '');
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(select.value).toBe('');
  await vi.waitFor(() =>
    expect(sourcePage).toHaveBeenCalledWith('tv-video', 'tv', 'search', { site: '', query: '三体' }),
  );
});

it('keeps recent live searches bounded and promotes reused pages', () => {
  const cache = new Map();
  const page = { version: '1', page: { title: 'test', forms: [] } };
  for (let i = 0; i < 12; i++) rememberLivePage(cache, String(i), page);
  rememberLivePage(cache, '0', page);
  rememberLivePage(cache, '12', page);
  expect(cache.size).toBe(12);
  expect(cache.has('1')).toBe(false);
  expect(cache.has('0')).toBe(true);
});

it('switches local TV history with the account and ignores unscoped history', async () => {
  const key = 'reader.tv.v3:' + JSON.stringify(['https://reader.test', 'member', source.id]) + ':history';
  const entry = { title: '仅当前用户', site: 'bttwoo', ref: 'test', episodeTitle: '第一集' };
  localStorage.setItem(key, JSON.stringify([entry]));
  localStorage.setItem('reader.tv.vodHistory', JSON.stringify([{ ...entry, title: '未归属记录' }]));
  try {
    mount();
    await vi.waitFor(() => expect(root.textContent).toContain(entry.title));
    const user = useAuthStore.getState().verifiedUser!;
    await act(async () => useAuthStore.setState({ verifiedUser: { ...user, id: 'other' } }));
    await vi.waitFor(() => expect(root.textContent).toContain('推荐电影'));
    expect(root.textContent).not.toContain(entry.title);
    expect(root.textContent).not.toContain('未归属记录');
    await act(async () => useAuthStore.setState({ verifiedUser: user }));
    await vi.waitFor(() => expect(root.textContent).toContain(entry.title));
  } finally {
    localStorage.removeItem(key);
    localStorage.removeItem('reader.tv.vodHistory');
  }
});

it.each(['button', 'browser'])('ignores a late playback ticket after returning via %s', async (method) => {
  const api = mount();
  await vi.waitFor(() => expect(root.querySelector('.tv-results button')).toBeTruthy());
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-results button')!.click());
  let release!: () => void;
  const play = api.sourcePage.getMockImplementation()!;
  api.sourcePage.mockImplementationOnce(async (...args) => {
    await new Promise<void>((resolve) => { release = resolve; });
    return play(...args);
  });
  await act(async () => root.querySelector<HTMLButtonElement>('.tv-episodes button')!.click());
  await act(async () => {
    if (method === 'browser') topBackLayer()!.back();
    else root.querySelector<HTMLButtonElement>('.tv-list-section > header button')!.click();
  });
  expect(root.querySelector('.tv-results')).toBeTruthy();
  await act(async () => release());
  expect(root.querySelector('[data-player]')).toBeNull();
  expect(root.querySelector<HTMLButtonElement>('.tv-results button')?.disabled).toBe(false);
});
