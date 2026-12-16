import { describe, expect, it, vi } from 'vitest';
import { ReaderApi } from '../src/api/client.ts';
import { ApiError } from '../src/api/errors.ts';
import { affectedNavigationQuery } from '../src/api/query.ts';
import type { Session } from '../src/api/types.ts';
import { FakeTransport, makePlatform } from './helpers/env.ts';

const session: Session = {
  user: { id: 'reader', username: 'reader', displayName: 'Reader', role: 'member', createdAt: 0 },
  accessToken: 'access',
  refreshToken: 'refresh',
  accessTokenExpiresAt: 9e15,
  refreshTokenExpiresAt: 9e15,
};

async function apiWith(transport: FakeTransport): Promise<ReaderApi> {
  const api = new ReaderApi(makePlatform(transport), {
    load: async () => session,
    save: async () => {},
    clear: async () => {},
  });
  await api.restore();
  return api;
}

describe('ReaderApi navigation query cache', () => {
  it('reloads subscriptions after toggles, interval changes and manual checks', async () => {
    const transport = new FakeTransport();
    let subscription = { bookId: 'book/id', enabled: false, intervalMinutes: 60, newChapters: 0 };
    transport.respondWith((request) => {
      if (request.method === 'PATCH') subscription = { ...subscription, ...JSON.parse(String(request.body)) };
      if (request.method === 'POST') subscription = { ...subscription, newChapters: 3 };
      return { status: 200, headers: {}, json: { subscriptions: [{ ...subscription }] } };
    });
    const api = await apiWith(transport);
    await api.subscriptions();
    await api.subscriptions();
    expect(transport.requests).toHaveLength(1);
    for (const enabled of [true, false]) {
      await api.configureSubscription('book/id', { enabled });
      expect((await api.subscriptions())[0]?.enabled).toBe(enabled);
    }
    await api.configureSubscription('book/id', { intervalMinutes: 15 });
    expect((await api.subscriptions())[0]?.intervalMinutes).toBe(15);
    await api.refreshPublication('book/id');
    expect((await api.subscriptions())[0]?.newChapters).toBe(3);
    expect(transport.countMatching((request) => request.method === 'GET')).toBe(5);
  });

  it('refreshes explicitly, separates pages, and leaves polling uncached', async () => {
    const transport = new FakeTransport();
    transport.json({ items: [], total: 0 });
    const api = await apiWith(transport);
    await api.listBooks({ page: 1 });
    await api.listBooks({ page: 2 });
    api.refreshQueries();
    await api.listBooks({ page: 1 });
    expect(transport.requests).toHaveLength(3);
    await api.mediaRequest('/api/v1/media/scan-jobs');
    await api.mediaRequest('/api/v1/media/scan-jobs');
    expect(transport.requests).toHaveLength(5);
  });

  it('keeps media catalog cached across playback heartbeats', async () => {
    const transport = new FakeTransport();
    transport.json({ items: [] });
    const api = await apiWith(transport);
    await api.mediaRequest('/api/v1/media/browse?channel=music');
    await api.mediaRequest('/api/v1/media/playback/session/progress', 'PUT', { position: 10 });
    await api.mediaRequest('/api/v1/media/browse?channel=music');
    expect(transport.requests).toHaveLength(2);
  });

  it('deduplicates concurrent shelf reads and reuses them on return', async () => {
    const transport = new FakeTransport();
    transport.json({ items: [{ id: 'book-1' }], total: 1 });
    const api = await apiWith(transport);
    await Promise.all([api.listBooks(), api.listBooks()]);
    await api.listBooks();
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/books'))).toBe(1);
  });

  it('invalidates navigation data after a write', async () => {
    const transport = new FakeTransport();
    transport.respondWith((request) =>
      request.method === 'GET'
        ? { status: 200, headers: {}, json: { items: [{ id: 'book-1' }], total: 1 } }
        : { status: 200, headers: {}, json: {} },
    );
    const api = await apiWith(transport);
    await api.listBooks();
    await api.browseBatchShelf({ bookIds: ['book-1'] }, 'remove');
    await api.listBooks();
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/books'))).toBe(2);
  });

  it('invalidates cached shelf and source catalog after acquireSource and shelf removal', async () => {
    const transport = new FakeTransport();
    transport.respondWith((request) => {
      if (request.method === 'GET' && request.url.startsWith('/api/v1/books')) {
        return { status: 200, headers: {}, json: { items: [{ id: 'book-1' }], total: 1 } };
      }
      if (request.method === 'GET' && request.url.includes('/sources/')) {
        return { status: 200, headers: {}, json: { items: [], total: 0 } };
      }
      return { status: 200, headers: {}, json: { kind: 'ready', publicationId: 'book-1' } };
    });
    const api = await apiWith(transport);
    await api.listBooks();
    await api.sourceCatalog('ext-1');
    await api.sourceAcquired('ext-1');
    // Acquiring from an external source must invalidate /api/v1/books as well as /api/v1/sources/*.
    await api.acquireSource('ext-1', 'entry-1');
    await api.listBooks();
    await api.sourceCatalog('ext-1');
    await api.sourceAcquired('ext-1');
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/books'))).toBe(2);
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/sources/ext-1/browse'))).toBe(2);
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/sources/ext-1/acquired'))).toBe(2);

    // Removing from shelf must invalidate source browse/entries/acquired caches too.
    await api.browseBatchShelf({ bookIds: ['book-1'] }, 'remove');
    await api.sourceCatalog('ext-1');
    await api.sourceAcquired('ext-1');
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/sources/ext-1/browse'))).toBe(3);
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/sources/ext-1/acquired'))).toBe(3);

    // Deleting an acquired copy must invalidate /api/v1/books and /api/v1/sources/*.
    await api.deleteSourceAcquired('ext-1', 'book-1');
    await api.listBooks();
    await api.sourceAcquired('ext-1');
    expect(
      transport.countMatching((request) => request.method === 'GET' && request.url.startsWith('/api/v1/books')),
    ).toBe(3);
    expect(
      transport.countMatching(
        (request) => request.method === 'GET' && request.url.startsWith('/api/v1/sources/ext-1/acquired'),
      ),
    ).toBe(4);
  });

  it('refreshes every shelf sort and only the matching book detail after changing reading status', async () => {
    const transport = new FakeTransport();
    transport.respondWith((request) => {
      if (request.method === 'PUT') return { status: 200, headers: {}, json: {} };
      if (request.url.startsWith('/api/v1/subscriptions'))
        return { status: 200, headers: {}, json: { subscriptions: [] } };
      if (request.url === '/api/v1/books/book-1')
        return { status: 200, headers: {}, json: { book: { id: 'book-1' }, progress: null } };
      if (request.url === '/api/v1/books/book-2')
        return { status: 200, headers: {}, json: { book: { id: 'book-2' }, progress: null } };
      return { status: 200, headers: {}, json: { items: [], total: 0 } };
    });
    const api = await apiWith(transport);
    const shelfSorts = [{ sort: 'title' as const }, { sort: 'author' as const }, { sort: 'added' as const, page: 2 }];
    for (const sort of shelfSorts) await api.listBooks(sort);
    await api.getBook('book-1');
    await api.getBook('book-2');
    await api.subscriptions();

    await api.setReadingStatus('book-1', 'finished');

    for (const sort of shelfSorts) await api.listBooks(sort);
    await api.getBook('book-1');
    await api.getBook('book-2');
    await api.subscriptions();
    expect(
      transport.countMatching((request) => request.method === 'GET' && request.url.startsWith('/api/v1/books?')),
    ).toBe(6);
    expect(
      transport.countMatching((request) => request.method === 'GET' && request.url === '/api/v1/books/book-1'),
    ).toBe(2);
    expect(
      transport.countMatching((request) => request.method === 'GET' && request.url === '/api/v1/books/book-2'),
    ).toBe(1);
    expect(
      transport.countMatching((request) => request.method === 'GET' && request.url === '/api/v1/subscriptions'),
    ).toBe(1);
  });

  it('shows a newly acquired novel in previously visited shelf sorts without waiting for cache expiry', async () => {
    const transport = new FakeTransport();
    let acquired = false;
    transport.respondWith((request) => {
      if (request.method === 'POST' && request.url.endsWith('/acquire')) {
        acquired = true;
        return { status: 200, headers: {}, json: { kind: 'ready', publicationId: 'new-book' } };
      }
      if (request.url.startsWith('/api/v1/library/continue')) {
        return { status: 200, headers: {}, json: { items: [] } };
      }
      const items = acquired
        ? [{ id: 'new-book', title: '药师门徒修仙笔记' }, { id: 'old-book' }]
        : [{ id: 'old-book' }];
      return { status: 200, headers: {}, json: { items, total: items.length } };
    });
    const api = await apiWith(transport);
    const queries = [
      { sort: 'added' as const, order: 'desc' as const, page: 1, pageSize: 60 },
      { sort: 'added' as const, order: 'desc' as const, page: 2, pageSize: 60 },
      { sort: 'title' as const, page: 1 },
      { sort: 'author' as const, page: 1 },
    ];
    for (const query of queries) await api.listBooks(query);
    await api.continueReading(100);
    await api.acquireSource('novel-web', 'selected-novel');
    for (const query of queries) {
      expect((await api.listBooks(query)).items.map((book) => book.id)).toContain('new-book');
    }
    await api.continueReading(100);
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/books?'))).toBe(8);
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/library/continue'))).toBe(2);
  });
});

it('uses the existing authenticated manifest endpoint and keeps only chapters in reading order', async () => {
  const transport = new FakeTransport();
  transport.json({
    items: [
      { id: 'b', seq: 2, title: '第二章', kind: 'chapter' },
      { id: 'page', seq: 0, title: '页面', kind: 'page' },
      { id: 'a', seq: 1, title: '第一章', kind: 'chapter' },
    ],
  });
  const api = await apiWith(transport);
  const chapters = await api.sourceChapters('source/id', 'legado:ref');
  expect(chapters.map((item) => item.id)).toEqual(['a', 'b']);
  expect(transport.requests.at(-1)?.url).toBe('/api/v1/sources/source%2Fid/publications/legado%3Aref/manifest');
  expect(transport.requests).toHaveLength(1);
});

it('refreshes shelf navigation after sync while retaining the library index', async () => {
  const transport = new FakeTransport();
  let read = false;
  transport.respondWith((request) => {
    if (request.method === 'PUT') {
      read = true;
      return { status: 200, headers: {}, json: { progress: null } };
    }
    return {
      status: 200,
      headers: {},
      json: { items: read ? [{ id: 'b' }, { id: 'a' }] : [{ id: 'a' }, { id: 'b' }], total: 2 },
    };
  });
  const api = await apiWith(transport);
  await api.listBooks({ sort: 'updated' });
  await api.listBooks({ sort: 'added' });
  await api.listBooks({ scope: 'library', sort: 'added' });
  await api.putProgress({
    bookId: 'b',
    locator: 'r1:0:c0',
    percentage: 0.4,
    chapterTitle: '第一章',
    device: 'test',
    updatedAt: 300,
  });
  expect((await api.listBooks({ sort: 'updated' })).items.map((book) => book.id)).toEqual(['b', 'a']);
  await api.listBooks({ sort: 'added' });
  await api.listBooks({ scope: 'library', sort: 'added' });
  expect(transport.countMatching((request) => request.method === 'GET' && request.url.includes('sort=updated'))).toBe(
    2,
  );
  expect(transport.countMatching((request) => request.method === 'GET' && request.url.endsWith('?sort=added'))).toBe(2);
  expect(transport.countMatching((request) => request.method === 'GET' && request.url.includes('scope=library'))).toBe(
    1,
  );
});

describe('a shared in-flight navigation query', () => {
  it('does not hand the first caller’s abort to a caller that is still live', async () => {
    let calls = 0;
    const transport = {
      async send(request: { signal?: AbortSignal }) {
        calls += 1;
        if (calls === 1) {
          // The first request hangs until its caller aborts it.
          await new Promise((_, reject) =>
            request.signal?.addEventListener('abort', () => reject(new ApiError('aborted', 'request aborted'))),
          );
        }
        return { status: 200, headers: { 'content-type': 'application/json' }, json: { items: ['ok'] } };
      },
    } as any;
    const api = new ReaderApi(makePlatform(transport), {
      load: async () => session,
      save: async () => {},
      clear: async () => {},
    });
    await api.restore();
    const first = new AbortController();
    const gone = api.listBooks({ page: 1 }, { signal: first.signal } as any).catch((error) => error);
    const live = api.listBooks({ page: 1 });
    await vi.waitFor(() => expect(calls).toBe(1));
    first.abort();
    expect((await gone)?.kind).toBe('aborted');
    expect((await live).items).toEqual(['ok']);
  });
});

describe('media writes invalidate the navigation they change', () => {
  const detail = '/api/v1/media/items/album-1';
  const lists = [
    '/api/v1/media/browse?channel=music&kind=album',
    '/api/v1/media/search?query=a',
    '/api/v1/media/libraries/lib-1/items?kind=track',
    '/api/v1/media/favorites?offset=0',
    detail,
    detail + '/children',
  ];
  it.each([
    '/api/v1/media/editions/ed-1',
    '/api/v1/media/editions/ed-1/item',
    '/api/v1/media/editions/ed-1/new-item',
    '/api/v1/media/editions/ed-1/split',
    '/api/v1/media/editions/ed-1/merge',
    '/api/v1/media/editions/ed-1/order',
    '/api/v1/media/items/track-1/metadata',
    '/api/v1/media/items/track-1/match',
    '/api/v1/media/items/track-1/auto-match',
    '/api/v1/media/items/track-1/hierarchy',
    '/api/v1/media/items/track-1/parent',
    '/api/v1/media/libraries/lib-1/missing-resources/cleanup',
    '/api/v1/media/libraries/lib-1/recognition-apply',
    '/api/v1/media/libraries/lib-1/recognition-rule',
    '/api/v1/media/libraries/lib-1/scan',
    '/api/v1/media/libraries/lib-1/access',
    '/api/v1/media/scan-jobs',
    '/api/v1/media/scrape-jobs',
  ])('%s refreshes item details and every catalog list', (mutation) => {
    for (const query of lists) expect(affectedNavigationQuery(mutation, query)).toBe(true);
    expect(affectedNavigationQuery(mutation, '/api/v1/books')).toBe(false);
  });

  it.each([
    '/api/v1/media/playback',
    '/api/v1/media/playback/s-1/progress',
    '/api/v1/media/background/playback/s-1/progress',
    '/api/v1/media/background-grants',
    '/api/v1/media/items/track-1/matches',
    '/api/v1/media/libraries/lib-1/recognition-preview',
    '/api/v1/media/queue/preview',
    '/api/v1/media/jobs/j-1/cancel',
    '/api/v1/media/scan-jobs/j-1',
    '/api/v1/media/scrape-jobs/j-1/cancel',
    '/api/v1/media/ai-scan-jobs',
    '/api/v1/media/ai-scan-jobs/j-1',
  ])('%s keeps the catalog cache', (mutation) => {
    for (const query of lists) expect(affectedNavigationQuery(mutation, query)).toBe(false);
  });

  it('a sync push stales what is made of reading progress: 继续阅读 and the shelf list', () => {
    const sync = '/api/v1/sync';
    expect(affectedNavigationQuery(sync, '/api/v1/library/continue?limit=12')).toBe(true);
    // The shelf's 最近阅读 order and its 在读/已读 filter are read off the progress row.
    expect(affectedNavigationQuery(sync, '/api/v1/books?scope=shelf&page=1&pageSize=60&sort=updated&order=desc')).toBe(
      true,
    );
    expect(affectedNavigationQuery(sync, '/api/v1/books?sort=title&status=reading')).toBe(true);
    expect(affectedNavigationQuery(sync, '/api/v1/books')).toBe(true);
    // One book, and the library index, carry no progress.
    expect(affectedNavigationQuery(sync, '/api/v1/books/b-1')).toBe(false);
    expect(affectedNavigationQuery(sync, '/api/v1/books?scope=library&path=a')).toBe(false);
    expect(affectedNavigationQuery(sync, '/api/v1/books?path=a&scope=library')).toBe(false);
    expect(affectedNavigationQuery(sync, '/api/v1/library/browse?path=a')).toBe(false);
    expect(affectedNavigationQuery(sync, '/api/v1/media/browse?channel=video')).toBe(false);
  });

  it.each(['/api/v1/library/upload', '/api/v1/library/scan'])(
    '%s stales the shelf, the library and 书库 in 发现',
    (mutation) => {
      expect(affectedNavigationQuery(mutation, '/api/v1/books?scope=shelf')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/library/browse?path=a')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/sources/lib-7/browse?ref=a')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/sources/lib-7/browse')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/sources')).toBe(false);
      expect(affectedNavigationQuery(mutation, '/api/v1/media/browse?channel=music')).toBe(false);
    },
  );

  it('a metadata or cover edit stales every list the book is drawn in', () => {
    for (const mutation of [
      '/api/v1/books/b-1/metadata',
      '/api/v1/books/b-1/metadata/title',
      '/api/v1/books/b-1/cover-source',
    ]) {
      expect(affectedNavigationQuery(mutation, '/api/v1/books?scope=shelf&page=1')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/books?scope=library')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/library/browse?path=a')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/library/facets')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/sources/lib-7/browse?ref=a')).toBe(true);
      expect(affectedNavigationQuery(mutation, '/api/v1/media/browse?channel=music')).toBe(false);
    }
  });

  it('a member’s 书库 refresh drops the cached library pages without asking for a scan', async () => {
    const transport = new FakeTransport();
    transport.json({ title: '书库', items: [] });
    const api = await apiWith(transport);
    await api.sourceCatalog('lib-7');
    await api.sourceCatalog('lib-7');
    expect(transport.requests).toHaveLength(1);
    expect(await api.refreshLibrary(false)).toBeNull();
    await api.sourceCatalog('lib-7');
    expect(transport.requests.map((request) => request.method)).toEqual(['GET', 'GET']);
  });

  it('keeps playback, queue and favorite invalidation narrow', () => {
    expect(affectedNavigationQuery('/api/v1/media/playback/s-1/progress', '/api/v1/media/history?channel=music')).toBe(
      true,
    );
    expect(affectedNavigationQuery('/api/v1/media/queue/q-1/move', '/api/v1/media/queue')).toBe(true);
    expect(affectedNavigationQuery('/api/v1/media/queue/q-1/move', '/api/v1/media/browse?channel=music')).toBe(false);
    expect(affectedNavigationQuery('/api/v1/media/items/track-1/favorite', '/api/v1/media/favorites?offset=0')).toBe(
      true,
    );
    expect(
      affectedNavigationQuery('/api/v1/media/items/track-1/favorite', '/api/v1/media/items/track-1/favorite'),
    ).toBe(true);
    expect(affectedNavigationQuery('/api/v1/media/items/track-1/favorite', '/api/v1/media/browse?channel=music')).toBe(
      false,
    );
    expect(affectedNavigationQuery('/api/v1/media/libraries', '/api/v1/media/libraries')).toBe(true);
    expect(affectedNavigationQuery('/api/v1/media/libraries', '/api/v1/media/browse?channel=music')).toBe(false);
  });

  it('serves the edited catalog after an edition merge', async () => {
    const transport = new FakeTransport();
    let version = 1;
    transport.respondWith((request) =>
      request.method === 'GET'
        ? { status: 200, headers: {}, json: { items: [{ id: 'album-1', version }], total: 1 } }
        : ((version += 1), { status: 200, headers: {}, json: { id: 'album-1' } }),
    );
    const api = await apiWith(transport);
    const browse = '/api/v1/media/browse?channel=music&kind=album';
    await api.mediaRequest(browse);
    await api.mediaRequest('/api/v1/media/editions/ed-1/merge', 'POST', {
      expectedRevision: 'a',
      targetEditionId: 'ed-2',
      targetRevision: 'b',
    });
    expect((await api.mediaRequest<{ items: Array<{ version: number }> }>(browse)).items[0]!.version).toBe(2);
  });

  it('revalidates item details on every read so 刷新资源状态 sees a rescan', async () => {
    const transport = new FakeTransport();
    let available = false;
    transport.respondWith(() => ({
      status: 200,
      headers: {},
      json: { id: 'album-1', editions: [{ parts: [{ available }] }] },
    }));
    const api = await apiWith(transport);
    type D = { editions: Array<{ parts: Array<{ available: boolean }> }> };
    expect((await api.mediaRequest<D>(detail)).editions[0]!.parts[0]!.available).toBe(false);
    available = true; // restored on disk and rescanned; no write from this client
    expect((await api.mediaRequest<D>(detail)).editions[0]!.parts[0]!.available).toBe(true);
    // Concurrent readers still share one request.
    const before = transport.requests.length;
    await Promise.all([api.mediaRequest(detail), api.mediaRequest(detail)]);
    expect(transport.requests.length - before).toBe(1);
    // The catalog lists stay cached.
    await api.mediaRequest('/api/v1/media/browse?channel=music');
    await api.mediaRequest('/api/v1/media/browse?channel=music');
    expect(transport.countMatching((request) => request.url.startsWith('/api/v1/media/browse'))).toBe(1);
  });
});

describe('aborts never escape as raw DOMExceptions', () => {
  it('retries for a live caller when the shared request failed with a raw AbortError', async () => {
    let calls = 0;
    const transport = {
      async send(request: { signal?: AbortSignal }) {
        calls += 1;
        if (calls === 1) {
          // A transport that rejects with the signal's own reason ("signal is aborted without reason").
          await new Promise((_, reject) =>
            request.signal?.addEventListener('abort', () => reject(request.signal!.reason)),
          );
        }
        return { status: 200, headers: {}, json: { items: ['ok'] } };
      },
    } as any;
    const api = new ReaderApi(makePlatform(transport), {
      load: async () => session,
      save: async () => {},
      clear: async () => {},
    });
    await api.restore();
    const first = new AbortController();
    const gone = api
      .mediaRequest('/api/v1/media/browse?channel=music', 'GET', undefined, { signal: first.signal })
      .catch((error) => error);
    const live = api.mediaRequest<{ items: string[] }>('/api/v1/media/browse?channel=music');
    await vi.waitFor(() => expect(calls).toBe(1));
    first.abort();
    const error = (await gone) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe('aborted');
    expect((await live).items).toEqual(['ok']);
  });

  it('reports a non-navigation request aborted by its caller as ApiError(aborted)', async () => {
    const transport = {
      async send(request: { signal?: AbortSignal }) {
        await new Promise((_, reject) =>
          request.signal?.addEventListener('abort', () => reject(request.signal!.reason)),
        );
        return { status: 200, headers: {} };
      },
    } as any;
    const api = new ReaderApi(makePlatform(transport), {
      load: async () => session,
      save: async () => {},
      clear: async () => {},
    });
    await api.restore();
    const controller = new AbortController();
    const pending = api
      .mediaRequest('/api/v1/media/scan-jobs', 'GET', undefined, { signal: controller.signal })
      .catch((error) => error);
    await Promise.resolve();
    controller.abort();
    const error = (await pending) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.kind).toBe('aborted');
  });
});
