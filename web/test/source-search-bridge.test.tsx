// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '../src/shared/ui/render-root.ts';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { useAuthStore } from '../src/shared/stores/auth.store.ts';
import { dismissAllNotices } from '../src/ui/notifications.ts';
import type { ExtensionPage, SourceInstance, SourcePage } from '../src/api/sources.ts';
import {
  classifySources,
  entryOriginLinks,
  extractExtensionSearchView,
  safeHttpUrl,
  sourceExploreLink,
  sourceSearchLink,
  sourcesForBookShelf,
  sourcesForMediaScope,
} from '../src/features/sources/source-search-bridge.ts';
import { SearchPage } from '../src/features/search/pages/SearchPage.tsx';
import { MediaSearchPage } from '../src/features/media/pages/MediaSearchPage.tsx';
import { MediaCatalogPage } from '../src/features/media/pages/MediaCatalogPage.tsx';
import { ShelfPage } from '../src/features/shelf/pages/ShelfPage.tsx';
import { SourceManagement } from '../src/features/sources/components/SourceManagement.tsx';
import { SourceExtensionPage } from '../src/features/sources/pages/SourceExtensionPage.tsx';
import { SourceEditorPage } from '../src/features/sources/pages/SourceEditorPage.tsx';
import { SourcesPage } from '../src/features/sources/pages/SourcesPage.tsx';
import { navigateToVideo } from '../src/features/sources/device-playback.ts';
vi.mock('../src/features/sources/device-playback.ts', async (original) => ({
  ...(await original<object>()),
  navigateToVideo: vi.fn(),
}));
import { SourcePlaybackPlayer } from '../src/features/sources/components/SourcePlaybackPlayer.tsx';
import { SourceOriginLinks } from '../src/features/sources/components/SourceOriginLinks.tsx';

const root = document.createElement('div');
document.body.append(root);

const adminUser = {
  id: 'u-admin',
  username: 'admin',
  displayName: '管理员',
  role: 'admin' as const,
  createdAt: 0,
  mediaEnabled: true,
  features: { media: true },
};

const memberUser = {
  id: 'u-member',
  username: 'member',
  displayName: '普通成员',
  role: 'member' as const,
  createdAt: 0,
  mediaEnabled: true,
  features: { media: true },
};

const sampleSources: SourceInstance[] = [
  {
    id: 'local-lib',
    pluginId: 'reader.local',
    sourceType: 'local',
    name: '本地书库',
    enabled: true,
    descriptor: {
      id: 'local',
      pluginId: 'reader.local',
      label: '本地书库',
      version: '1.0.0',
      builtin: true,
      capabilities: ['browse', 'search'],
    },
  },
  {
    id: 'novel-1',
    pluginId: 'reader.source.novelweb',
    sourceType: 'novel-web',
    name: '网络小说',
    enabled: true,
    isDefault: true,
    descriptor: {
      id: 'novel-web',
      pluginId: 'reader.source.novelweb',
      label: '网络小说',
      version: '1.8.1',
      builtin: false,
      capabilities: ['browse', 'search', 'search.filters', 'detail', 'acquire.chapters'],
      extensions: { pages: [{ id: 'legacy-sources', title: '网站与书源管理' }] },
    },
  },
  {
    id: 'comic-1',
    pluginId: 'reader.source.novelweb',
    sourceType: 'comic-web',
    name: '在线漫画',
    enabled: true,
    descriptor: {
      id: 'comic-web',
      pluginId: 'reader.source.novelweb',
      label: '在线漫画',
      version: '1.8.1',
      builtin: false,
      capabilities: ['browse', 'search', 'search.filters', 'detail', 'acquire.chapters'],
      extensions: { pages: [{ id: 'media-sources', title: '漫画规则管理' }] },
    },
  },
  {
    id: 'video-1',
    pluginId: 'reader.source.novelweb',
    sourceType: 'video-web',
    name: '在线视频',
    enabled: true,
    descriptor: {
      id: 'video-web',
      pluginId: 'reader.source.novelweb',
      label: '在线视频',
      version: '1.8.1',
      builtin: false,
      capabilities: [],
      extensions: { pages: [{ id: 'media-sources', title: '在线视频' }] },
    },
  },
  {
    id: 'audio-1',
    pluginId: 'reader.source.novelweb',
    sourceType: 'audio-web',
    name: '在线有声书',
    enabled: true,
    descriptor: {
      id: 'audio-web',
      pluginId: 'reader.source.novelweb',
      label: '在线有声书',
      version: '1.8.1',
      builtin: false,
      capabilities: [],
      extensions: { pages: [{ id: 'media-sources', title: '在线有声书' }] },
    },
  },
  {
    id: 'music-1',
    pluginId: 'reader.source.novelweb',
    sourceType: 'music-web',
    name: '在线音乐',
    enabled: true,
    descriptor: {
      id: 'music-web',
      pluginId: 'reader.source.novelweb',
      label: '在线音乐',
      version: '1.8.3',
      builtin: false,
      capabilities: [],
      extensions: { pages: [{ id: 'media-sources', title: '在线音乐' }] },
    },
  },
  {
    id: 'video-disabled',
    pluginId: 'reader.source.novelweb',
    sourceType: 'video-web',
    name: '停用视频源',
    enabled: false,
    descriptor: {
      id: 'video-web',
      pluginId: 'reader.source.novelweb',
      label: '在线视频',
      version: '1.8.1',
      builtin: false,
      capabilities: [],
      extensions: { pages: [{ id: 'media-sources', title: '在线视频' }] },
    },
  },
];

function makeVideoPage(overrides: Partial<ExtensionPage> = {}): ExtensionPage {
  return {
    title: '在线视频',
    forms: [],
    activeTab: 'search',
    tabs: [
      {
        id: 'search',
        title: '搜片与播放',
        forms: [
          {
            id: 'search',
            title: '',
            submit: '搜索',
            fields: [
              { key: 'query', label: '片名', type: 'text', required: true, value: '三体' },
              {
                key: 'site',
                label: '书源',
                type: 'select',
                value: '',
                options: [
                  { value: '', label: '主力源' },
                  { value: 'backup', label: '备用源' },
                ],
              },
            ],
          },
        ],
        sections: [
          {
            title: '搜索结果',
            emptyText: '没有找到影片',
            items: [
              {
                title: '三体（剧版）',
                description: '测试影视站',
                forms: [
                  {
                    id: 'episodes',
                    title: '',
                    submit: '查看剧集',
                    layout: 'inline',
                    fields: [],
                    values: { ref: 'vid-1' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makeEpisodesPage(withPlayback = false): ExtensionPage {
  return {
    title: '在线视频',
    forms: [],
    activeTab: 'search',
    ...(withPlayback
      ? {
          playback: {
            title: '三体（剧版） · 第01集',
            kind: 'file' as const,
            path: '/api/v1/sources/playback/aaaaaaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbb',
            url: 'https://media.example/episode.mp4',
          },
        }
      : {}),
    tabs: [
      {
        id: 'search',
        title: '搜片与播放',
        forms: [],
        sections: [
          {
            title: '三体（剧版）',
            emptyText: '无剧集',
            items: [
              {
                title: '第01集',
                forms: [
                  {
                    id: 'play',
                    title: '',
                    submit: '播放',
                    layout: 'inline',
                    fields: [],
                    values: { ref: 'vid-1', episode: 'ep-1', page: 1 },
                  },
                ],
              },
              {
                title: '第02集',
                forms: [
                  {
                    id: 'play',
                    title: '',
                    submit: '播放',
                    layout: 'inline',
                    fields: [],
                    values: { ref: 'vid-1', episode: 'ep-2', page: 1 },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  };
}

let client: QueryClient;

function setUser(user: typeof adminUser | typeof memberUser) {
  useAuthStore.setState({
    session: {
      user,
      accessToken: 'token',
      refreshToken: 'refresh',
      accessTokenExpiresAt: 9e15,
      refreshTokenExpiresAt: 9e15,
    },
    verifiedUser: user,
  });
}

function createRuntime(overrides: Record<string, unknown> = {}) {
  const api = {
    baseUrl: 'https://reader.example',
    currentSession: () => useAuthStore.getState().session,
    sources: vi.fn(async () => sampleSources),
    sourceFilters: vi.fn(async () => [
      {
        key: 'site',
        label: '书源',
        type: 'select',
        value: 'all',
        options: [
          { value: 'all', label: '主力源' },
          { value: 'backup', label: '备用源' },
        ],
      },
    ]),
    searchSource: vi.fn(async function* (): AsyncGenerator<SourcePage> {
      yield {
        items: [
          {
            ref: 'novel-ref-1',
            title: '三体',
            authors: ['刘慈欣'],
            latestChapter: '第38章',
            sourceName: '测试书站',
            metadata: { originUrl: 'https://site.example/', bookUrl: 'https://site.example/book/1' },
          },
        ],
        batch: { completed: 2, total: 2 },
      };
    }),
    acquireSource: vi.fn(async () => ({ kind: 'ready' as const, publicationId: 'book-acquired-1' })),
    sourcePage: vi.fn(async (_id: string, _pageId: string, action?: string, values?: Record<string, unknown>) => {
      if (action === 'search') {
        if (values?.site === '') {
          return makeVideoPage({
            tabs: [
              {
                id: 'search',
                title: '搜片与播放',
                forms: [],
                sections: [{ title: '搜索结果', emptyText: '没有找到影片', items: [] }],
              },
            ],
          });
        }
        return makeVideoPage();
      }
      if (action === 'episodes') return makeEpisodesPage(false);
      if (action === 'play') return makeEpisodesPage(true);
      return makeVideoPage({
        tabs: [
          {
            id: 'search',
            title: '搜片与播放',
            forms: [{ id: 'search', title: '', submit: '搜索', fields: [] }],
            sections: [],
          },
        ],
      });
    }),
    listBooks: vi.fn(async () => ({ items: [], total: 0, page: 1, pageSize: 24 })),
    shelfGroups: vi.fn(async () => ({ series: [], tags: [] })),
    coverBytes: vi.fn().mockRejectedValue(new Error('none')),
    ...(overrides.api as Record<string, unknown> | undefined),
  };
  const mediaApi = {
    preferenceScope: () => 'bridge-test',
    search: vi.fn(async () => ({ items: [], total: 0 })),
    browse: vi.fn(async () => ({ items: [], total: 0 })),
    items: vi.fn(async () => ({ items: [], total: 0 })),
    request: vi.fn(async () => ({ items: [], total: 0 })),
    libraries: vi.fn(async () => ({ items: [] })),
    cover: vi.fn().mockRejectedValue(new Error('none')),
    ...(overrides.mediaApi as Record<string, unknown> | undefined),
  };
  return {
    api,
    mediaApi,
    offline: {
      current: {},
      books: () => [],
      progressFor: () => undefined,
      replaceBooks: async () => undefined,
      removeBooks: async () => undefined,
    },
    player: { play: vi.fn() },
    updateSettings: vi.fn(async () => undefined),
  } as any;
}

function mount(element: React.ReactNode, runtime: any, initialPath = '/') {
  act(() =>
    render(
      <RuntimeContext.Provider value={runtime}>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[initialPath]}>{element}</MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  setUser(adminUser);
});

afterEach(() => {
  act(() => render(null, root));
  client.clear();
  vi.clearAllMocks();
  localStorage.clear();
  useAuthStore.setState({ session: null, verifiedUser: null });
  dismissAllNotices();
});

describe('source-search-bridge helpers', () => {
  it('classifies enabled plugin sources while respecting admin and mediaEnabled boundaries', () => {
    const adminAll = classifySources(sampleSources, { admin: true, mediaEnabled: true });
    expect(adminAll.map((item) => [item.source.id, item.channel, item.mode])).toEqual([
      ['novel-1', 'novel', 'catalog'],
      ['comic-1', 'comic', 'catalog'],
      ['video-1', 'video', 'extension'],
      ['audio-1', 'audiobook', 'extension'],
      ['music-1', 'music', 'extension'],
    ]);

    const tvSource = {
      ...sampleSources.find((s) => s.sourceType === 'video-web')!,
      id: 'tv',
      pluginId: 'reader.tv',
      sourceType: 'video-tv',
    };
    expect(classifySources([tvSource], { admin: false, mediaEnabled: true })).toEqual([]);
    expect(classifySources([tvSource], { admin: false, mediaEnabled: false })).toEqual([]);

    const memberAll = classifySources(sampleSources, { admin: false, mediaEnabled: true });
    expect(memberAll.map((item) => item.source.id)).toEqual(['novel-1', 'comic-1']);

    const pureReading = classifySources(sampleSources, { admin: true, mediaEnabled: false });
    expect(pureReading.map((item) => item.source.id)).toEqual(['novel-1', 'comic-1']);

    expect(sourcesForMediaScope(adminAll, 'video').map((item) => item.source.id)).toEqual(['video-1']);
    expect(sourcesForMediaScope(adminAll, 'audiobook').map((item) => item.source.id)).toEqual(['audio-1']);
    expect(sourcesForMediaScope(adminAll, 'music').map((item) => item.source.id)).toEqual(['music-1']);
    expect(sourcesForMediaScope(adminAll, 'all').map((item) => item.source.id)).toEqual([
      'video-1',
      'audio-1',
      'music-1',
    ]);
    expect(adminAll.map((item) => [item.source.id, item.browsable])).toEqual([
      ['novel-1', true],
      ['comic-1', true],
      ['video-1', true],
      ['audio-1', true],
      ['music-1', true],
    ]);
    expect(sourcesForBookShelf(adminAll).map((item) => item.source.id)).toEqual(['novel-1', 'comic-1']);

    expect(sourceSearchLink(adminAll[0]!, '三体')).toBe('/sources?source=novel-1&q=%E4%B8%89%E4%BD%93');
    expect(sourceSearchLink(adminAll[2]!, '三体', 'backup')).toBe(
      '/sources/video-1/media-sources?q=%E4%B8%89%E4%BD%93&site=backup',
    );
  });

  it('extracts extension search results, backup suggestion, and episode pagination', () => {
    const emptyMain = extractExtensionSearchView(
      makeVideoPage({
        tabs: [
          {
            id: 'search',
            title: '搜片与播放',
            forms: [],
            sections: [{ title: '搜索结果', emptyText: '没有找到影片', items: [] }],
          },
        ],
      }),
      '',
    );
    expect(emptyMain.suggestBackupPool).toBe(true);
    expect(emptyMain.isEpisodesView).toBe(false);

    const episodes = extractExtensionSearchView(makeEpisodesPage(true), 'backup');
    expect(episodes.isEpisodesView).toBe(true);
    expect(episodes.items.map((item) => item.title)).toEqual(['第01集', '第02集']);
    expect(episodes.playback?.title).toBe('三体（剧版） · 第01集');
  });
});

describe('cross-homepage source search UI', () => {
  it('shows click-to-search online sources on /search without auto-scraping on render, and acquires books in place', async () => {
    const runtime = createRuntime();
    mount(<SearchPage />, runtime, '/search?q=三体');

    await vi.waitFor(() => expect(root.querySelector('[aria-label="在线书源搜索"]')).not.toBeNull());
    // Must not fire external scraper requests until the user explicitly picks a source.
    expect(runtime.api.searchSource).not.toHaveBeenCalled();
    expect(runtime.api.sourcePage).not.toHaveBeenCalled();

    const novelTab = [...root.querySelectorAll<HTMLButtonElement>('.source-bridge-tab')].find((button) =>
      button.textContent?.includes('网络小说'),
    )!;
    await act(async () => novelTab.click());

    await vi.waitFor(() => expect(runtime.api.searchSource).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(root.textContent).toContain('刘慈欣'));

    expect(root.querySelector('.source-origin-links')).toBeNull();
    const addButton = [...root.querySelectorAll<HTMLButtonElement>('.source-bridge-action')].find(
      (button) => button.textContent === '加入书架',
    )!;
    await act(async () => addButton.click());

    await vi.waitFor(() => expect(runtime.api.acquireSource).toHaveBeenCalledWith('novel-1', 'novel-ref-1', undefined));
    await vi.waitFor(() => expect(root.querySelector('a[href="/book/book-acquired-1"]')?.textContent).toBe('开始阅读'));
  });

  it('keeps other results available while adding a book and handles both completions', async () => {
    type Acquisition = { kind: 'ready'; publicationId: string };
    let firstAdded!: (result: Acquisition) => void;
    const first = new Promise<Acquisition>((resolve) => {
      firstAdded = resolve;
    });
    const acquireSource = vi.fn(async (_id: string, ref: string): Promise<Acquisition> =>
      ref === 'first' ? first : { kind: 'ready', publicationId: 'second-book' },
    );
    const runtime = createRuntime({
      api: {
        searchSource: vi.fn(async function* () {
          yield {
            items: [
              { ref: 'first', title: '三体' },
              { ref: 'second', title: '球状闪电' },
            ],
          };
        }),
        acquireSource,
      },
    });
    mount(<SearchPage />, runtime, '/search?q=三体');
    await vi.waitFor(() => expect(root.querySelector('.source-bridge-tab')).not.toBeNull());
    await act(async () => root.querySelector<HTMLButtonElement>('.source-bridge-tab')!.click());
    await vi.waitFor(() => expect(root.querySelectorAll('.source-bridge-row')).toHaveLength(2));
    const findButton = (title: string) =>
      [...root.querySelectorAll('.source-bridge-row')]
        .find((row) => row.querySelector('strong')?.textContent === title)!
        .querySelector<HTMLButtonElement>('button')!;
    await act(async () => findButton('三体').click());
    await vi.waitFor(() => expect(findButton('三体').textContent).toBe('加入中…'));
    expect(findButton('三体').disabled).toBe(true);
    expect(findButton('球状闪电').disabled).toBe(false);
    await act(async () => findButton('球状闪电').click());
    await vi.waitFor(() => expect(root.querySelector('a[href="/book/second-book"]')).not.toBeNull());
    await act(async () => firstAdded({ kind: 'ready', publicationId: 'first-book' }));
    await vi.waitFor(() => expect(root.querySelector('a[href="/book/first-book"]')).not.toBeNull());
  });

  it('waits for Chinese composition and clears the search without losing focus', async () => {
    const runtime = createRuntime();
    mount(<SearchPage />, runtime, '/search');
    const input = root.querySelector<HTMLInputElement>('.search-page-form input')!;
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      input.value = 'san';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 400)));
    expect(runtime.api.listBooks).not.toHaveBeenCalled();
    await act(async () => {
      input.value = '三体';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    await vi.waitFor(() => expect(runtime.api.listBooks).toHaveBeenCalledTimes(1));
    await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="清除搜索"]')!.click());
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(runtime.api.searchSource).not.toHaveBeenCalled();
  });

  it('keeps global source search manual after a source was selected', async () => {
    const runtime = createRuntime();
    mount(<SearchPage />, runtime, '/search?q=三体');
    await vi.waitFor(() => expect(root.querySelector('.source-bridge-tab')).not.toBeNull());
    await act(async () => root.querySelector<HTMLButtonElement>('.source-bridge-tab')!.click());
    await vi.waitFor(() => expect(runtime.api.searchSource).toHaveBeenCalledTimes(1));

    const input = root.querySelector<HTMLInputElement>('[aria-label="搜索全部内容"]')!;
    await act(async () => {
      input.value = '球状闪电';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await vi.waitFor(() => expect(root.textContent).toContain('搜索「球状闪电」'));
    expect(runtime.api.searchSource).toHaveBeenCalledTimes(1);

    await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await vi.waitFor(() => expect(runtime.api.searchSource).toHaveBeenCalledTimes(2));
    expect(runtime.api.searchSource.mock.lastCall?.[1].query).toBe('球状闪电');
  });

  it('restarts catalog media searches on keyword changes and discards the aborted result', async () => {
    const video = sampleSources.find((source) => source.id === 'video-1')!;
    const searchSource = vi.fn(async function* (
      _source: string,
      { query }: { query: string },
      { signal }: { signal: AbortSignal },
    ): AsyncGenerator<SourcePage> {
      if (query === '三体') {
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      }
      yield { items: [{ ref: query, title: query === '三体' ? '迟到的旧结果' : '第二个搜索结果' }] };
    });
    const runtime = createRuntime({
      api: {
        sources: vi.fn(async () => [{ ...video, descriptor: { ...video.descriptor!, capabilities: ['search'] } }]),
        searchSource,
      },
    });
    mount(<MediaSearchPage />, runtime, '/media/search?q=三体&scope=video');
    await vi.waitFor(() => expect(searchSource).toHaveBeenCalledTimes(1));

    const input = root.querySelector<HTMLInputElement>('form.media-search input')!;
    await act(async () => {
      input.value = '流浪地球';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));

    await vi.waitFor(() => expect(root.textContent).toContain('第二个搜索结果'));
    expect(searchSource.mock.calls[0]![2].signal.aborted).toBe(true);
    expect(searchSource.mock.lastCall?.[1].query).toBe('流浪地球');
    expect(root.textContent).not.toContain('迟到的旧结果');
  });

  it('auto-searches online video sources on /media/search?scope=video, switches to backup pool, lists episodes, and opens the unified player', async () => {
    const runtime = createRuntime();
    mount(
      <Routes>
        <Route path="/media/search" element={<MediaSearchPage />} />
      </Routes>,
      runtime,
      '/media/search?q=三体&scope=video',
    );

    await vi.waitFor(() =>
      expect(runtime.api.sourcePage).toHaveBeenCalledWith('video-1', 'media-sources', 'search', {
        query: '三体',
        site: '',
      }),
    );
    await vi.waitFor(() => expect(root.textContent).toContain('改用备用源搜索'));

    const backupButton = [...root.querySelectorAll<HTMLButtonElement>('.source-bridge-action')].find(
      (button) => button.textContent === '改用备用源搜索',
    )!;
    await act(async () => backupButton.click());

    await vi.waitFor(() =>
      expect(runtime.api.sourcePage).toHaveBeenCalledWith('video-1', 'media-sources', 'search', {
        query: '三体',
        site: 'backup',
      }),
    );
    await vi.waitFor(() => expect(root.textContent).toContain('三体（剧版）'));

    const episodesButton = [...root.querySelectorAll<HTMLButtonElement>('.source-bridge-action')].find(
      (button) => button.textContent === '查看剧集',
    )!;
    await act(async () => episodesButton.click());

    await vi.waitFor(() => expect(root.querySelectorAll('.source-bridge-episode').length).toBe(2));

    const playButton = root.querySelector<HTMLButtonElement>('.source-bridge-episode')!;
    await act(async () => playButton.click());

    await vi.waitFor(() => expect(navigateToVideo).toHaveBeenCalled());
    expect(root.querySelector('video')).toBeNull();
    expect(playButton.getAttribute('aria-current')).toBe('true');

    // Back to search results preserves previous results without another search network request.
    const callCountBeforeBack = runtime.api.sourcePage.mock.calls.length;
    const backButton = [...root.querySelectorAll<HTMLButtonElement>('.source-bridge-action')].find(
      (button) => button.textContent === '返回搜索结果',
    )!;
    await act(async () => backButton.click());
    expect(root.textContent).toContain('三体（剧版）');
    expect(runtime.api.sourcePage.mock.calls.length).toBe(callCountBeforeBack);
  });

  it('passes channel scope from MediaCatalogPage search button and shows online shortcut when empty', async () => {
    const runtime = createRuntime();
    mount(
      <Routes>
        <Route path="/media/:channel/:category?" element={<MediaCatalogPage />} />
      </Routes>,
      runtime,
      '/media/video',
    );

    await vi.waitFor(() => expect(root.querySelector('[aria-label="在线视频源入口"]')).not.toBeNull());
    const topSearch = root.querySelector<HTMLAnchorElement>('a[aria-label="搜索"]');
    expect(topSearch?.getAttribute('href')).toBe('/media/search?scope=video');
  });

  it('shows quick novel and comic source links on /shelf when filtering by keyword', async () => {
    const runtime = createRuntime();
    mount(
      <Routes>
        <Route path="/shelf" element={<ShelfPage />} />
      </Routes>,
      runtime,
      '/shelf?q=海贼王',
    );

    await vi.waitFor(() => expect(root.querySelector('[aria-label="在在线书源中搜索"]')).not.toBeNull());
    const links = [...root.querySelectorAll<HTMLAnchorElement>('[aria-label="在在线书源中搜索"] a')];
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/sources?source=novel-1&q=%E6%B5%B7%E8%B4%BC%E7%8E%8B',
      '/sources?source=comic-1&q=%E6%B5%B7%E8%B4%BC%E7%8E%8B',
    ]);
  });

  it('submits the edited row’s own values when forms share an action ID', async () => {
    const page: ExtensionPage = {
      title: '规则列表',
      forms: [],
      sections: [
        {
          title: '来源',
          items: ['第一条', '第二条'].map((title, index) => ({
            title,
            forms: [
              {
                id: 'source-check',
                title: '',
                submit: '检测',
                values: { ids: ['source-' + index] },
                fields: [{ key: 'query', label: '检测书名', type: 'text', value: '剑来' }],
              },
            ],
          })),
        },
      ],
    };
    const sourcePage = vi.fn(async () => page);
    mount(
      <SourceExtensionPage embedded={{ sourceId: 'novel-1', pageId: 'legacy-sources' }} />,
      createRuntime({ api: { sourcePage } }),
    );
    await vi.waitFor(() => expect(root.querySelectorAll('form[data-form-id="source-check"]')).toHaveLength(2));

    const input = root.querySelectorAll<HTMLInputElement>('input[aria-label="检测书名"]')[1]!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '诡秘之主');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => input.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    await vi.waitFor(() =>
      expect(sourcePage).toHaveBeenCalledWith('novel-1', 'legacy-sources', 'source-check', {
        ids: ['source-1'],
        query: '诡秘之主',
      }),
    );
  });

  it('selects only visible rules and exposes the selection retained from another page', async () => {
    const makePage = (key: string): ExtensionPage => ({
      title: '规则列表',
      forms: [
        { id: 'page-next', title: '', submit: '下一页', fields: [] },
        { id: 'apply-selection', title: '批量操作', submit: '执行', fields: [], selectionOnly: true },
      ],
      sections: [{ title: '来源', items: [{ title: key, key, selectable: true }] }],
    });
    const sourcePage = vi.fn(async (_id: string, _page: string, action?: string) =>
      makePage(action ? 'source-2' : 'source-1'),
    );
    mount(
      <SourceExtensionPage embedded={{ sourceId: 'novel-1', pageId: 'legacy-sources' }} />,
      createRuntime({ api: { sourcePage } }),
    );
    await vi.waitFor(() => expect(root.querySelector('[aria-label="选择 source-1"]')).not.toBeNull());
    const toolbarButton = (label: string) =>
      [...root.querySelectorAll<HTMLButtonElement>('[aria-label="批量选择"] button')].find(
        (button) => button.textContent === label,
      )!;

    await act(async () => toolbarButton('全选当前页').click());
    expect(root.querySelector<HTMLInputElement>('[aria-label="选择 source-1"]')?.checked).toBe(true);
    await act(async () =>
      root.querySelector<HTMLButtonElement>('[data-form-id="page-next"] button[type="submit"]')!.click(),
    );
    await vi.waitFor(() => expect(root.textContent).toContain('有 1 个已选项不在当前页'));
    expect(root.querySelector<HTMLInputElement>('[aria-label="选择 source-2"]')?.checked).toBe(false);
    await act(async () => toolbarButton('清空已选').click());
    expect(root.querySelector('[data-form-id="apply-selection"]')).toBeNull();
    await act(async () => toolbarButton('全选当前页').click());
    await act(async () =>
      root.querySelector<HTMLButtonElement>('[data-form-id="apply-selection"] button[type="submit"]')!.click(),
    );
    await vi.waitFor(() =>
      expect(sourcePage).toHaveBeenCalledWith('novel-1', 'legacy-sources', 'apply-selection', { ids: ['source-2'] }),
    );
  });

  it('plays compact audio directly and clears errors when changing media URLs', async () => {
    const firstPath = 'https://media.example/first.mp3';
    const nextPath = 'https://media.example/next.mp3';
    const player = (path: string) => (
      <SourcePlaybackPlayer
        playback={{ kind: 'file', path: '/unused', url: path, title: '原声' }}
        baseUrl="https://reader.example"
        compactAudio
      />
    );
    await act(async () => render(player(firstPath), root));
    const audio = root.querySelector<HTMLAudioElement>('audio.source-bridge-audio')!;
    expect(audio.src).toBe(firstPath);
    await act(async () => audio.dispatchEvent(new Event('error')));
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法直连音频源');
    await act(async () => render(player(nextPath), root));
    expect(root.querySelector('[role="alert"]')).toBeNull();
    expect(audio.src).toBe(nextPath);
  });

  it('loads a lazy extension tab and keeps focus there when using the arrow keys', async () => {
    const page: ExtensionPage = {
      title: '规则列表',
      forms: [],
      tabs: [
        { id: 'main', title: '来源', forms: [] },
        { id: 'lazy', title: '延迟加载', forms: [], loadAction: 'load-lazy' },
      ],
    };
    const sourcePage = vi.fn(async () => page);
    mount(
      <SourceExtensionPage embedded={{ sourceId: 'novel-1', pageId: 'legacy-sources' }} />,
      createRuntime({ api: { sourcePage } }),
    );
    await vi.waitFor(() =>
      expect(root.querySelector('#extension-tab-main')?.getAttribute('aria-selected')).toBe('true'),
    );
    const initial = root.querySelector<HTMLButtonElement>('#extension-tab-main')!;
    await act(async () => {
      initial.focus();
      initial.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await vi.waitFor(() =>
      expect(sourcePage).toHaveBeenCalledWith('novel-1', 'legacy-sources', 'load-lazy', undefined),
    );
    expect(document.activeElement?.id).toBe('extension-tab-lazy');
    expect(document.activeElement?.getAttribute('aria-selected')).toBe('true');
  });

  it('blocks file submission until the latest read finishes and ignores a superseded read', async () => {
    const page: ExtensionPage = {
      title: '导入规则',
      forms: [
        {
          id: 'import',
          title: '',
          submit: '导入',
          fields: [{ key: 'file', label: '书源文件', type: 'file' }],
        },
      ],
    };
    const sourcePage = vi.fn(async () => page);
    mount(
      <SourceExtensionPage embedded={{ sourceId: 'novel-1', pageId: 'legacy-sources' }} />,
      createRuntime({ api: { sourcePage } }),
    );
    await vi.waitFor(() => expect(root.querySelector('input[type="file"]')).not.toBeNull());
    const input = root.querySelector<HTMLInputElement>('input[type="file"]')!;
    const form = input.form!;
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const deferredRead = () => {
      let resolve!: (buffer: ArrayBuffer) => void;
      let reject!: (error: Error) => void;
      const promise = new Promise<ArrayBuffer>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      return { promise, resolve, reject };
    };
    const oldRead = deferredRead();
    const newRead = deferredRead();
    const choose = async (name: string, response: Promise<ArrayBuffer>) => {
      const file = new File([], name, { type: 'application/json' });
      Object.defineProperty(file, 'arrayBuffer', { value: () => response });
      await act(async () => {
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    await choose('旧规则.json', oldRead.promise);
    expect(root.textContent).toContain('正在读取「旧规则.json」');
    expect(submit.disabled).toBe(true);
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(sourcePage).toHaveBeenCalledTimes(1);

    await choose('新规则.json', newRead.promise);
    await act(async () => newRead.reject(new Error('read failed')));
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法读取「新规则.json」');
    expect(submit.disabled).toBe(true);

    await choose('替换规则.json', Promise.resolve(new Uint8Array([91, 93]).buffer));
    await act(async () => oldRead.resolve(new Uint8Array([123, 125]).buffer));
    expect(root.textContent).toContain('已选择「替换规则.json」');
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    await vi.waitFor(() =>
      expect(sourcePage).toHaveBeenCalledWith('novel-1', 'legacy-sources', 'import', {
        file: { name: '替换规则.json', type: 'application/json', data: 'W10=' },
      }),
    );
  });

  it('auto-runs search on SourceExtensionPage when opened with ?q= deep link', async () => {
    const runtime = createRuntime();
    mount(
      <Routes>
        <Route path="/sources/:sourceId/:pageId" element={<SourceExtensionPage />} />
      </Routes>,
      runtime,
      '/sources/video-1/media-sources?q=流浪地球&site=backup',
    );

    await vi.waitFor(() =>
      expect(runtime.api.sourcePage).toHaveBeenCalledWith('video-1', 'media-sources', 'search', {
        query: '流浪地球',
        site: 'backup',
      }),
    );
  });
});

describe('music, browsing and original-site entries', () => {
  it('builds explore links per mode and only accepts plain http(s) addresses from plugins', () => {
    const [novel, , video] = classifySources(sampleSources, { admin: true, mediaEnabled: true });
    expect(sourceExploreLink(novel!)).toBe('/sources?tab=explore&source=novel-1');
    expect(sourceExploreLink(video!)).toBe('/sources/video-1/media-sources?tab=discover');
    expect(safeHttpUrl('https://a.example/x?y=1')).toBe('https://a.example/x?y=1');
    for (const unsafe of [
      'javascript:alert(1)',
      'data:text/html,x',
      'https://u:p@a.example/',
      '/relative',
      7,
      undefined,
    ])
      expect(safeHttpUrl(unsafe)).toBeUndefined();
    expect(entryOriginLinks({ metadata: { originUrl: 'https://a.example/', bookUrl: 'javascript:1' } })).toEqual({
      site: 'https://a.example/',
    });
  });

  it('renders no link for an entry without safe addresses and opens the rest in a new tab', async () => {
    act(() => render(<SourceOriginLinks entry={{ metadata: { bookUrl: 'javascript:alert(1)' } }} />, root));
    expect(root.querySelector('a')).toBeNull();
    act(() =>
      render(
        <SourceOriginLinks entry={{ metadata: { originUrl: 'https://a.example/', bookUrl: 'https://a.example/b' } }} />,
        root,
      ),
    );
    expect([...root.querySelectorAll('a')].map((link) => [link.textContent, link.target])).toEqual([
      ['原页 ↗', '_blank'],
      ['原站 ↗', '_blank'],
    ]);
  });

  it('searches online music from /media/search?scope=music without dumping site-link strips', async () => {
    const runtime = createRuntime({
      api: {
        sourcePage: vi.fn(async (_id: string, _pageId: string, action?: string) => ({
          ...makeVideoPage(),
          title: '在线音乐',
          ...(action === 'search' ? {} : { tabs: undefined }),
        })),
      },
    });
    mount(
      <Routes>
        <Route path="/media/search" element={<MediaSearchPage />} />
      </Routes>,
      runtime,
      '/media/search?q=晴天&scope=music',
    );
    await vi.waitFor(() =>
      expect(runtime.api.sourcePage).toHaveBeenCalledWith('music-1', 'media-sources', 'search', {
        query: '晴天',
        site: '',
      }),
    );
    expect(runtime.api.sourcePage).toHaveBeenCalledTimes(1);
    expect(runtime.api.sourcePage).not.toHaveBeenCalledWith('video-1', expect.anything(), 'search', expect.anything());
    expect(root.querySelector('.source-bridge-site')).toBeNull();
    expect(root.querySelector('a[href="/sources/music-1/media-sources?tab=discover"]')?.textContent).toContain('浏览');
    expect(root.textContent).toContain('在线音乐源');
  });

  it('offers browsing next to search on a populated channel page', async () => {
    const runtime = createRuntime({
      mediaApi: {
        browse: vi.fn(async () => ({
          total: 1,
          items: [
            {
              id: 'v1',
              libraryId: 'lib',
              kind: 'video',
              title: '本地影片',
              parentId: null,
              metadata: {},
              overrides: {},
            },
          ],
        })),
      },
    });
    mount(
      <Routes>
        <Route path="/media/:channel/:category?" element={<MediaCatalogPage />} />
      </Routes>,
      runtime,
      '/media/video',
    );
    await vi.waitFor(() => expect(root.querySelector('[aria-label="在线视频源"]')).not.toBeNull());
    expect(root.querySelector('[aria-label="在线视频源入口"]')).toBeNull();
    const bar = root.querySelector('[aria-label="在线视频源"]')!;
    expect([...bar.querySelectorAll('a')].map((link) => link.getAttribute('href'))).toEqual([
      '/media/search?scope=video',
      '/sources/video-1/media-sources?tab=discover',
      '/sources?tab=sources&manageSource=video-1',
    ]);
  });

  it('adds a category entry to the shelf row only when a book source can be browsed', async () => {
    const runtime = createRuntime();
    mount(
      <Routes>
        <Route path="/shelf" element={<ShelfPage />} />
      </Routes>,
      runtime,
      '/shelf',
    );
    await vi.waitFor(() => expect(root.querySelector('a[href="/sources?tab=explore&source=novel-1"]')).not.toBeNull());
    expect(root.querySelector('a[href="/sources?tab=explore&source=novel-1"]')?.textContent).toContain('在线发现');
  });

  it('opens the 发现浏览 tab of a plugin page from a ?tab=discover link', async () => {
    const runtime = createRuntime({
      api: {
        sourcePage: vi.fn(async () => ({
          title: '在线视频',
          forms: [],
          activeTab: 'search',
          tabs: [
            { id: 'search', title: '搜片与播放', forms: [], sections: [] },
            { id: 'discover', title: '发现浏览', forms: [], sections: [] },
          ],
        })),
      },
    });
    mount(
      <Routes>
        <Route path="/sources/:sourceId/:pageId" element={<SourceExtensionPage />} />
      </Routes>,
      runtime,
      '/sources/video-1/media-sources?tab=discover',
    );
    await vi.waitFor(() => expect(root.querySelector('[role=tab][aria-selected=true]')?.textContent).toBe('发现浏览'));
  });

  it('offers a one-click add link on music/audiobook homepages when the plugin type exists but no instance is added yet', async () => {
    const runtime = createRuntime({
      api: {
        sources: vi.fn(async () => sampleSources.filter((s) => s.sourceType !== 'music-web')),
        sourceTypes: vi.fn(async () => [
          {
            id: 'music-web',
            pluginId: 'reader.source.novelweb',
            label: '在线音乐',
            version: '1.8.3',
            builtin: false,
            capabilities: [],
          },
        ]),
      },
    });
    mount(
      <Routes>
        <Route path="/media/:channel/:category?" element={<MediaCatalogPage />} />
      </Routes>,
      runtime,
      '/media/music/albums',
    );
    await vi.waitFor(() => expect(root.querySelector('[aria-label="添加在线音乐源入口"]')).not.toBeNull());
    const link = root.querySelector<HTMLAnchorElement>('[aria-label="添加在线音乐源入口"] a');
    expect(link?.getAttribute('href')).toBe(
      '/sources/manage/new?type=reader.source.novelweb%2Fmusic-web&name=%E5%9C%A8%E7%BA%BF%E9%9F%B3%E4%B9%90',
    );
  });

  it('turns safe http(s) URLs inside rule descriptions on SourceExtensionPage into clean inline links', async () => {
    const runtime = createRuntime({
      api: {
        sourcePage: vi.fn(async () => ({
          title: '在线视频',
          forms: [],
          activeTab: 'sources',
          tabs: [
            {
              id: 'sources',
              title: '主力管理（1）',
              forms: [],
              sections: [
                {
                  title: '主力规则（1）',
                  items: [
                    {
                      title: '主力影视',
                      description: 'https://video.example/ · 主力源，备用忽略 javascript:alert(1)',
                      collapsible: true,
                      forms: [],
                    },
                  ],
                },
              ],
            },
          ],
        })),
      },
    });
    mount(
      <Routes>
        <Route path="/sources/:sourceId/:pageId" element={<SourceExtensionPage />} />
      </Routes>,
      runtime,
      '/sources/video-1/media-sources',
    );
    await vi.waitFor(() => expect(root.querySelector('a.extension-inline-link')).not.toBeNull());
    const links = [...root.querySelectorAll<HTMLAnchorElement>('a.extension-inline-link')];
    expect(links.map((a) => [a.href, a.target, a.rel])).toEqual([
      ['https://video.example/', '_blank', 'noopener noreferrer'],
    ]);
    expect(root.textContent).toContain('javascript:alert(1)');
    expect(root.querySelector('a[aria-label="返回"]')?.getAttribute('href')).toBe('/sources?tab=sources');
  });

  it('returns to the exact originating route from SourceExtensionPage and SourceEditorPage', async () => {
    function LocationProbe() {
      const loc = useLocation();
      return <div data-testid="loc">{loc.pathname + loc.search}</div>;
    }
    const runtime = createRuntime({
      api: {
        sourceTypes: vi.fn(async () => [
          {
            id: 'music-web',
            pluginId: 'reader.source.novelweb',
            label: '在线音乐',
            version: '1.8.4',
            builtin: false,
            capabilities: [],
          },
        ]),
        sourcePage: vi.fn(async () => makeVideoPage()),
      },
    });

    // 1. From /media/video -> 管理规则 -> 返回 -> /media/video
    mount(
      <>
        <LocationProbe />
        <Routes>
          <Route path="/media/:channel/:category?" element={<MediaCatalogPage />} />
          <Route path="/sources" element={<SourcesPage />} />
        </Routes>
      </>,
      runtime,
      '/media/video',
    );
    await vi.waitFor(() =>
      expect(root.querySelector('a[href="/sources?tab=sources&manageSource=video-1"]')).not.toBeNull(),
    );
    await act(async () =>
      root.querySelector<HTMLAnchorElement>('a[href="/sources?tab=sources&manageSource=video-1"]')!.click(),
    );
    await vi.waitFor(() => expect(root.querySelector('a[aria-label="返回"]')).not.toBeNull());
    await act(async () => root.querySelector<HTMLAnchorElement>('a[aria-label="返回"]')!.click());
    await vi.waitFor(() => expect(root.querySelector('[data-testid="loc"]')?.textContent).toBe('/media/video'));

    // Type changes stay inside management; basic settings return to the selected type.
    act(() => render(null, root));
    mount(
      <>
        <LocationProbe />
        <Routes>
          <Route path="/sources" element={<SourcesPage />} />
          <Route path="/sources/manage/:sourceId" element={<SourceEditorPage />} />
        </Routes>
      </>,
      runtime,
      '/sources?tab=sources',
    );
    await vi.waitFor(() => expect(root.querySelector('select[aria-label="管理类型"]')).not.toBeNull());
    const manageType = root.querySelector<HTMLSelectElement>('select[aria-label="管理类型"]')!;
    await act(async () => {
      manageType.value = 'video-1';
      manageType.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await vi.waitFor(() => expect(runtime.api.sourcePage).toHaveBeenCalledWith('video-1', 'media-sources'));
    expect(root.querySelector('#sources-tab-sources')?.getAttribute('aria-selected')).toBe('true');
    await act(async () => root.querySelector<HTMLButtonElement>('button[aria-label="管理"]')!.click());
    const settings = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((button) =>
      button.textContent?.includes('基本设置'),
    )!;
    await act(async () => settings.click());
    await vi.waitFor(() => expect(root.querySelector('a[aria-label="返回"]')).not.toBeNull());
    await act(async () => root.querySelector<HTMLAnchorElement>('a[aria-label="返回"]')!.click());
    await vi.waitFor(() =>
      expect(root.querySelector('[data-testid="loc"]')?.textContent).toBe('/sources?tab=sources&manageSource=video-1'),
    );

    // 3. From /media/music/albums (no music source) -> 添加在线音乐源 -> 取消 -> /media/music/albums
    act(() => render(null, root));
    client.clear();
    const noMusicRuntime = createRuntime({
      api: {
        sources: vi.fn(async () => sampleSources.filter((s) => s.sourceType !== 'music-web')),
        sourceTypes: vi.fn(async () => [
          {
            id: 'music-web',
            pluginId: 'reader.source.novelweb',
            label: '在线音乐',
            version: '1.8.4',
            builtin: false,
            capabilities: [],
          },
        ]),
      },
    });
    mount(
      <>
        <LocationProbe />
        <Routes>
          <Route path="/media/:channel/:category?" element={<MediaCatalogPage />} />
          <Route path="/sources/manage/new" element={<SourceEditorPage />} />
        </Routes>
      </>,
      noMusicRuntime,
      '/media/music/albums',
    );
    await vi.waitFor(() => expect(root.querySelector('[aria-label="添加在线音乐源入口"] a')).not.toBeNull());
    await act(async () => root.querySelector<HTMLAnchorElement>('[aria-label="添加在线音乐源入口"] a')!.click());
    await vi.waitFor(() => expect(root.textContent).toContain('添加书源'));
    const cancelBtn = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '取消')!;
    await act(async () => cancelBtn.click());
    await vi.waitFor(() => expect(root.querySelector('[data-testid="loc"]')?.textContent).toBe('/media/music/albums'));
  });
});

describe('unified source management', () => {
  it('switches source types in place, shows the list first, and keeps tools in a menu', async () => {
    const managementPage = (sourceId: string) => ({
      title: sourceId,
      forms: [],
      activeTab: 'search',
      tabs: [
        { id: 'search', title: '搜索内容', forms: [] },
        {
          id: 'manage',
          title: '来源列表',
          purpose: 'manage',
          forms: [{ id: 'batch', title: '批量操作', submit: '执行', selectionOnly: true, fields: [] }],
          sections: [{ title: '已配置来源', items: [{ title: sourceId + '测试站', key: 'one', selectable: true }] }],
        },
        {
          id: 'import',
          title: '添加来源',
          purpose: 'add',
          forms: [{ id: 'import', title: '', submit: '导入', fields: [] }],
        },
        {
          id: 'diagnostics',
          title: '检测调试',
          purpose: 'tool',
          forms: [],
          outputs: [{ title: '检测结果', text: '尚未检测', format: 'text' }],
        },
      ],
    });
    const sourcePage = vi.fn(async (id: string, _page: string, action?: string) => ({
      ...managementPage(id),
      ...(action === 'import' ? { activeTab: 'manage' } : {}),
    }));
    const runtime = createRuntime({ api: { sourcePage } });
    mount(
      <SourceManagement
        sources={sampleSources.filter((source) => ['novel-1', 'video-1'].includes(source.id))}
        admin
        busy={null}
        onUpdate={vi.fn()}
      />,
      runtime,
      '/sources?tab=sources',
    );
    await vi.waitFor(() => expect(root.textContent).toContain('novel-1测试站'));
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('来源列表');
    expect(root.textContent).not.toContain('搜索内容');
    expect(root.textContent).not.toContain('批量操作');
    expect(root.querySelector('.sources-header')).toBeNull();
    await act(async () => root.querySelector<HTMLInputElement>('input[aria-label="选择 novel-1测试站"]')!.click());
    expect(root.textContent).toContain('批量操作 · 已选 1 个');
    await act(async () => root.querySelector<HTMLButtonElement>('[aria-label="来源工具"]')!.click());
    const tool = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], [role="menuitem"]')].find(
      (button) => button.textContent?.includes('检测调试'),
    )!;
    await act(async () => tool.click());
    expect(root.querySelector('[role="region"][aria-label="检测调试"]')?.textContent).toContain('尚未检测');
    const type = root.querySelector<HTMLSelectElement>('select[aria-label="管理类型"]')!;
    await act(async () => {
      type.value = 'video-1';
      type.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await vi.waitFor(() => expect(root.textContent).toContain('video-1测试站'));
    expect(root.textContent).not.toContain('已选 1 个');
    expect(sourcePage).toHaveBeenCalledWith('video-1', 'media-sources');
    await act(async () =>
      [...root.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((button) => button.textContent === '添加来源')!
        .click(),
    );
    await act(async () =>
      [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === '导入')!.click(),
    );
    await vi.waitFor(() =>
      expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('来源列表'),
    );
  });
});
