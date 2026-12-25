// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '../src/shared/ui/render-root.ts';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { useAuthStore } from '../src/shared/stores/auth.store.ts';

/** 书架 (prototypes 2/19): 在读 / 想读 / 已读 and 分组 drive the query and the URL; ⋯ marks a book. */
const shelfCalls: unknown[][] = [];
const book = { id: 'b1', title: '夜航船', author: '示例作者', coverUrl: null, format: 'epub', readingState: 'reading' };
const shelfResult: any = {
  data: { items: [book], total: 1, pageSize: 60 },
  isPending: false,
  isPlaceholderData: false,
  error: null,
};
vi.mock('../src/features/shelf/queries/shelf.queries.ts', () => ({
  useShelf: (...args: unknown[]) => {
    shelfCalls.push(args);
    return shelfResult;
  },
  useShelfGroups: (enabled: boolean) => ({
    data: enabled ? { authors: [], series: ['三体'], tags: ['科幻'], formats: [] } : undefined,
    isPending: false,
    error: null,
  }),
}));
const { ShelfPage } = await import('../src/features/shelf/pages/ShelfPage.tsx');

const root = document.createElement('div');
document.body.append(root);
window.matchMedia ??= () =>
  ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
if (typeof ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}
const setReadingStatus = vi.fn(async () => undefined);
const runtime = {
  api: {
    baseUrl: 'https://reader.example.com',
    currentSession: () => null,
    setReadingStatus,
    coverBytes: async () => new Uint8Array(),
  },
  offline: { progressFor: () => undefined },
  updateSettings: async () => undefined,
} as any;
let location = '';
let navigateTo: (path: string) => void = () => undefined;
function Where() {
  location = useLocation().search;
  navigateTo = useNavigate();
  return null;
}
const paint = (path: string) =>
  act(() =>
    render(
      <RuntimeContext.Provider value={runtime}>
        <QueryClientProvider client={new QueryClient()}>
          <>
            <MemoryRouter initialEntries={[path]}>
              <Routes>
                <Route
                  path="/shelf"
                  element={
                    <>
                      <ShelfPage />
                      <Where />
                    </>
                  }
                />
              </Routes>
            </MemoryRouter>
          </>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
const click = (text: string) =>
  act(() =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === text)!.click(),
  );
afterEach(() => {
  act(() => render(null, root));
  shelfCalls.length = 0;
  setReadingStatus.mockClear();
  useAuthStore.setState({ session: null, verifiedUser: null });
  book.format = 'epub';
  Object.assign(shelfResult, {
    data: { items: [book], total: 1, pageSize: 60 },
    isPending: false,
    isPlaceholderData: false,
    error: null,
  });
});

it('skips an unchanged shelf and can clear the applied query after erasing the draft', async () => {
  paint('/shelf?q=night');
  await act(async () => root.querySelector<HTMLButtonElement>('.shelf-state-filter button')!.click());
  expect(location).toBe('?q=night');
  const input = root.querySelector<HTMLInputElement>('.shelf-search input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(input.value).toBe('');
  await act(async () => root.querySelector<HTMLButtonElement>('.search-clear')!.click());
  expect(new URLSearchParams(location).has('q')).toBe(false);
});

it('filters by reading state and by one 分组, keeping both in the URL', async () => {
  paint('/shelf?status=want');
  expect(shelfCalls.at(-1)?.[3]).toEqual({ status: 'want' });
  expect(
    [...root.querySelectorAll('[aria-label="阅读状态"] button')].map((button) => [
      button.textContent,
      button.getAttribute('aria-pressed'),
    ]),
  ).toEqual([
    ['全部', 'false'],
    ['在读', 'false'],
    ['想读', 'true'],
    ['已读', 'false'],
  ]);
  await click('在读');
  expect(new URLSearchParams(location).get('status')).toBe('reading');
  await click('分组');
  await click('系列 · 三体');
  expect(Object.fromEntries(new URLSearchParams(location))).toMatchObject({
    status: 'reading',
    series: '三体',
    page: '1',
  });
  expect(shelfCalls.at(-1)?.[3]).toEqual({ status: 'reading', series: '三体' });
  // The active group is its own chip; pressing it removes the group and keeps the state.
  await act(() => root.querySelector<HTMLButtonElement>('.shelf-group-active')!.click());
  expect(Object.fromEntries(new URLSearchParams(location))).toEqual({ sort: 'recent', page: '1', status: 'reading' });
});

it("shows a card's state and marks it from the ⋯ menu", async () => {
  useAuthStore.setState({
    verifiedUser: { id: 'a', username: 'a', displayName: 'A', role: 'admin', createdAt: 0 } as any,
  });
  paint('/shelf');
  expect(root.querySelector('.book-state')?.textContent).toBe('在读');
  expect(root.querySelector('.format-badge')?.textContent).toBe('epub');
  await act(() => root.querySelector<HTMLButtonElement>('.book-more')!.click());
  const options = [...document.querySelectorAll('[role^=menuitem]')].map((button) => button.textContent);
  expect(options).toEqual(['标记为想读', '标记为已读', '清除标记', '编辑信息', '更换封面', '从书架拿掉']);
  await click('标记为已读');
  expect(setReadingStatus).toHaveBeenCalledWith('b1', 'finished');
  await act(() => root.querySelector<HTMLButtonElement>('.book-more')!.click());
  await click('清除标记');
  expect(setReadingStatus).toHaveBeenLastCalledWith('b1', null);
});

it('offers every shelf sort in a native select and keeps filters in the URL', async () => {
  paint('/shelf?status=want&series=%E4%B8%89%E4%BD%93');
  const select = root.querySelector<HTMLSelectElement>('select[aria-label="排序方式"]')!;
  expect([...select.options].map((option) => option.value)).toEqual(['recent', 'added', 'title', 'author']);
  await act(() => {
    select.value = 'title';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(Object.fromEntries(new URLSearchParams(location))).toEqual({
    sort: 'title',
    page: '1',
    status: 'want',
    series: '三体',
  });
  expect(shelfCalls.at(-1)?.[3]).toEqual({ status: 'want', series: '三体' });
});

it('does not show an empty result while an empty placeholder is being replaced', () => {
  Object.assign(shelfResult, {
    data: { items: [], total: 0, pageSize: 60 },
    isPending: false,
    isPlaceholderData: true,
  });
  paint('/shelf?q=新关键词');
  expect(root.textContent).not.toContain('没有匹配的书');
  expect(root.querySelector('.shelf-count')?.textContent).toBe('正在更新');
});

it('labels chapter collections consistently on shelf and shared cards', async () => {
  paint('/shelf');
  const chapterBook = { ...book, id: 'chapters', format: 'chapters' };
  const { BookCard } = await import('../src/features/shelf/pages/ShelfPage.tsx');
  await act(() =>
    render(
      <RuntimeContext.Provider value={runtime}>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <BookCard
              book={chapterBook as any}
              showAuthor={false}
              showProgress={false}
              menu={[{ label: '测试', onSelect: () => undefined }]}
            />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
  expect(root.querySelector('.format-badge')?.textContent).toBe('连载');
  await act(() =>
    render(
      <RuntimeContext.Provider value={runtime}>
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter>
            <BookCard book={chapterBook as any} showAuthor={false} showProgress={false} />
          </MemoryRouter>
        </QueryClientProvider>
      </RuntimeContext.Provider>,
      root,
    ),
  );
  expect(root.querySelector('.format-badge')?.textContent).toBe('连载');
});

it("keeps a local book's 编辑信息 and 更换封面 to administrators; a reader's source book is theirs", async () => {
  useAuthStore.setState({
    verifiedUser: { id: 'm', username: 'm', displayName: 'M', role: 'member', createdAt: 0 } as any,
  });
  const menu = async () => {
    await act(() => root.querySelector<HTMLButtonElement>('.book-more')!.click());
    return [...document.querySelectorAll('[role^=menuitem]')].map((button) => button.textContent);
  };
  paint('/shelf');
  expect(await menu()).toEqual(['标记为想读', '标记为已读', '清除标记', '从书架拿掉']);
  act(() => render(null, root));
  book.format = 'chapters';
  paint('/shelf');
  expect(await menu()).toEqual(['标记为想读', '标记为已读', '清除标记', '编辑信息', '更换封面', '从书架拿掉']);
});

it('reads the filter and sort from the URL on every navigation, not once at mount', async () => {
  paint('/shelf?q=夜航&sort=bogus');
  expect(shelfCalls.at(-1)?.slice(1, 3)).toEqual(['recent', '夜航']);
  expect(root.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('夜航');
  // The nav's plain 书架 link lands on the same route: the filter must go with the URL.
  await act(() => navigateTo('/shelf'));
  expect(shelfCalls.at(-1)?.slice(1, 3)).toEqual(['recent', '']);
  expect(root.querySelector<HTMLInputElement>('input[type=search]')!.value).toBe('');
  expect(root.querySelector('.shelf-title')?.textContent).toBe('书架');
});

it('shows only the unread new chapter number and names it for screen readers', () => {
  shelfResult.data.items = [{ ...book, format: 'chapters', newChapters: 12 }];
  paint('/shelf');
  expect(root.querySelector('.chapter-update-badge')?.textContent).toBe('12');
  expect(root.querySelector('.book-open')?.getAttribute('aria-label')).toContain('12 章新章节未读');
  expect(root.querySelector('.format-badge')?.textContent).toBe('连载');
});
it.each([undefined, 0, -1, 1.5, Infinity, NaN])('hides absent or invalid new chapter counts: %s', (newChapters) => {
  shelfResult.data.items = [{ ...book, format: 'chapters', newChapters }];
  paint('/shelf');
  expect(root.querySelector('.chapter-update-badge')).toBeNull();
  expect(root.querySelector('.book-open')?.getAttribute('aria-label')).not.toContain('新章节');
});
it('does not show a chapter update badge on file books', () => {
  shelfResult.data.items = [{ ...book, newChapters: 3 }];
  paint('/shelf');
  expect(root.querySelector('.chapter-update-badge')).toBeNull();
});
