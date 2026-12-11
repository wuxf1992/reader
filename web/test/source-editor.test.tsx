// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { SourceEditorPage } from '../src/features/sources/pages/SourceEditorPage.tsx';
import { render } from '../src/shared/ui/render-root.ts';
import { notify } from '../src/ui/notifications.ts';

vi.mock('../src/ui/notifications.ts', () => ({ notify: vi.fn(), dismissNotice: vi.fn(), placeNotifications: vi.fn() }));

it('reports a save failure, preserves the draft and lets the user retry successfully', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const api = {
    baseUrl: 'http://fixture.test',
    sources: async () => [],
    sourceTypes: async () => [{ id: 'text', pluginId: 'test', label: '测试来源', capabilities: [] }],
    saveSource: vi.fn().mockRejectedValueOnce(new Error('保存失败，请重试')).mockResolvedValueOnce({}),
  };
  try {
    await act(async () =>
      render(
        <RuntimeContext value={{ api } as any}>
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/sources/manage/new']}>
              <Routes>
                <Route path="/sources/manage/new" element={<SourceEditorPage />} />
                <Route path="/sources" element={<p>保存完成</p>} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        </RuntimeContext>,
        root,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      const select = root.querySelector('select')!;
      select.value = 'test/text';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const input = root.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '保留的草稿');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('保存失败，请重试');
    expect(root.querySelector('input')!.value).toBe('保留的草稿');
    await act(async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(api.saveSource).toHaveBeenLastCalledWith(null, {
      name: '保留的草稿',
      config: {},
      pluginId: 'test',
      sourceType: 'text',
    });
    expect(root.textContent).toContain('保存完成');
  } finally {
    act(() => render(null, root));
    client.clear();
    root.remove();
    vi.clearAllMocks();
  }
});

it('preserves an edited draft across source refetches and clears it when creating another source', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let version = 1;
  const api = {
    baseUrl: 'http://fixture.test',
    sources: async () => [{ id: 'one', pluginId: 'test', sourceType: 'text', name: '原名称', config: { version } }],
    sourceTypes: async () => [{ id: 'text', pluginId: 'test', label: '测试来源', capabilities: [] }],
  };
  try {
    await act(async () =>
      render(
        <RuntimeContext value={{ api } as any}>
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/sources/manage/one']}>
              <Link to="/sources/manage/new">添加另一来源</Link>
              <Routes>
                <Route path="/sources/manage/new" element={<SourceEditorPage />} />
                <Route path="/sources/manage/:sourceId" element={<SourceEditorPage />} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        </RuntimeContext>,
        root,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      const input = root.querySelector('input')!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '未保存的名称');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const raw = root.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(raw, '{"draft":true}');
      raw.dispatchEvent(new Event('input', { bubbles: true }));
    });
    version = 2;
    await act(async () => {
      await client.invalidateQueries({ queryKey: ['sources'] });
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(root.querySelector('input')!.value).toBe('未保存的名称');
    expect(root.querySelector('textarea')!.value).toBe('{"draft":true}');
    await act(async () => root.querySelector('a')!.click());
    expect(root.querySelector('input')!.value).toBe('');
    expect(root.querySelector('textarea')!.value).toBe('{}');
  } finally {
    act(() => render(null, root));
    client.clear();
    root.remove();
  }
});

it('keeps failed removal recoverable and prevents duplicate confirmations while removing', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  let finish!: () => void;
  const api = {
    baseUrl: 'http://fixture.test',
    sources: async () => [{ id: 'one', pluginId: 'test', sourceType: 'text', name: '原名称', config: {} }],
    sourceTypes: async () => [{ id: 'text', pluginId: 'test', label: '测试来源', capabilities: [] }],
    removeSource: vi
      .fn()
      .mockRejectedValueOnce(new Error('删除失败，请重试'))
      .mockImplementationOnce(
        () =>
          new Promise<void>((done) => {
            finish = done;
          }),
      ),
  };
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!;
  try {
    await act(async () =>
      render(
        <RuntimeContext value={{ api } as any}>
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/sources/manage/one']}>
              <Routes>
                <Route path="/sources/manage/:sourceId" element={<SourceEditorPage />} />
                <Route path="/sources" element={<p>删除完成</p>} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        </RuntimeContext>,
        root,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => button('删除来源').click());
    await act(async () => button('删除').click());
    expect(notify).toHaveBeenCalledWith('删除失败，请重试', { kind: 'error' });
    expect(document.querySelector('[role=alertdialog]')).not.toBeNull();
    await act(async () => button('删除').click());
    await vi.waitFor(() => expect(button('删除').disabled).toBe(true));
    button('删除').click();
    expect(api.removeSource).toHaveBeenCalledTimes(2);
    await act(async () => {
      finish();
    });
    expect(root.textContent).toContain('删除完成');
  } finally {
    act(() => render(null, root));
    client.clear();
    root.remove();
    vi.clearAllMocks();
  }
});

it('uses source wording and edits array config fields line-by-line for TV sources', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const api = {
    baseUrl: 'http://fixture.test',
    sources: async () => [
      {
        id: 'tv-1',
        pluginId: 'reader.tv',
        sourceType: 'video-tv',
        name: '客厅电视',
        config: {
          configUrls: ['https://a.example/tv.json', 'https://b.example/tv.json'],
          liveUrl: 'https://live.example/playlist.m3u',
        },
      },
    ],
    sourceTypes: async () => [
      {
        id: 'video-tv',
        pluginId: 'reader.tv',
        label: 'TV 影视',
        capabilities: [],
        configSchema: {
          properties: {
            configUrls: { type: 'array', title: '配置源地址' },
            liveUrl: { type: 'string', title: '直播源地址' },
          },
        },
      },
    ],
    saveSource: vi.fn().mockResolvedValue({}),
  };
  const button = (text: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent === text)!;
  try {
    await act(async () =>
      render(
        <RuntimeContext value={{ api } as any}>
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={['/sources/manage/tv-1']}>
              <Routes>
                <Route path="/sources/manage/:sourceId" element={<SourceEditorPage />} />
                <Route path="/sources" element={<p>保存完成</p>} />
              </Routes>
            </MemoryRouter>
          </QueryClientProvider>
        </RuntimeContext>,
        root,
      ),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(root.textContent).toContain('编辑来源');
    expect(root.textContent).not.toContain('编辑书源');

    await act(async () => button('删除来源').click());
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('确定删除来源「客厅电视」？');
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find((b) => b.textContent === '取消')!.click());

    const textarea = root.querySelector('textarea')!;
    expect(textarea.value).toBe('https://a.example/tv.json\nhttps://b.example/tv.json');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        textarea,
        ' https://a.example/tv.json \n\nhttps://c.example/tv.json\n',
      );
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      root.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(api.saveSource).toHaveBeenCalledWith('tv-1', {
      name: '客厅电视',
      config: {
        configUrls: ['https://a.example/tv.json', 'https://c.example/tv.json'],
        liveUrl: 'https://live.example/playlist.m3u',
      },
    });
    expect(notify).toHaveBeenCalledWith('来源已保存', { kind: 'success' });
    expect(root.textContent).toContain('保存完成');
  } finally {
    act(() => render(null, root));
    client.clear();
    root.remove();
    vi.clearAllMocks();
  }
});
