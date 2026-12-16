// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ReaderApi } from '../src/api/client.ts';
import type { Book, BookContent, Manifest, Session } from '../src/api/types.ts';
import { OfflineDownloads } from '../src/core/offline-downloads.ts';
import type { SyncEngine } from '../src/core/sync.ts';
import { OfflineStore } from '../src/store/offline.ts';
import { PublicationCache, publicationScope } from '../src/store/publications.ts';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '../src/store/settings.ts';
import { findCachedNovelManifest } from '../src/ui/custom-reader-offline.ts';
import type { GestureHandlers } from '../src/ui/gestures.ts';
import { ReaderScreen } from '../src/ui/reader-screen.tsx';

let capturedGestures: GestureHandlers | null = null;
vi.mock('../src/ui/gestures.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/ui/gestures.ts')>();
  return {
    ...actual,
    attachGestures(element: HTMLElement, handlers: GestureHandlers) {
      capturedGestures = handlers;
      return actual.attachGestures(element, handlers);
    },
  };
});
import { FakeTransport, MemoryBlobs, MemoryKv, makePlatform } from './helpers/env.ts';

const novel: Book = {
  id: 'novel-1',
  title: '连载小说',
  author: '作者',
  publisher: '',
  language: 'zh',
  isbn: '',
  description: '',
  series: '',
  seriesIndex: null,
  tags: [],
  pubdate: '',
  format: 'chapters',
  coverUrl: null,
  fileSize: 0,
  pageCount: null,
  source: '',
  manualFields: [],
  updatedAt: 1,
};

const txtBook: Book = {
  ...novel,
  id: 'txt-1',
  title: '本地 TXT',
  format: 'txt',
};

const session: Session = {
  user: { id: 'u1', username: 'one', displayName: '一', role: 'member', createdAt: 0 },
  accessToken: 'access',
  accessTokenExpiresAt: 9e15,
  refreshToken: 'refresh',
  refreshTokenExpiresAt: 9e15,
};

function makeContent(ids: string[], group = 0, offset = 0, total = ids.length, revision = 'r1'): BookContent {
  return {
    kind: 'text',
    total,
    revision,
    group,
    groups:
      total > ids.length
        ? [
            { id: 'g0', seq: 0, offset: 0, count: 2, title: '一' },
            { id: 'g1', seq: 1, offset: 2, count: total - 2, title: '二' },
          ]
        : [{ id: 'all', seq: 0, offset: 0, count: ids.length, title: '全部章节' }],
    items: ids.map((id, i) => ({
      id,
      seq: offset + i,
      title: `章节 ${id}`,
      href: `chapter:${id}`,
      resourceRef: `resource:${revision}:${id}`,
      kind: 'chapter',
      format: 'html',
      mediaType: 'text/plain; charset=utf-8',
    })),
  };
}

function makeManifest(book: Book, content: BookContent): Manifest {
  return { book, contentUrl: '', coverUrl: null, files: [], ...content, content };
}

beforeAll(() => {
  window.matchMedia ??= () =>
    ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  window.scrollTo = () => {};
  HTMLDialogElement.prototype.showModal ??= function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close ??= function () {
    this.removeAttribute('open');
  };
  vi.stubGlobal('Blob', NodeBlob);
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  URL.createObjectURL ??= () => 'blob:test';
  URL.revokeObjectURL ??= () => undefined;
});

const screens: ReaderScreen[] = [];

afterEach(() => {
  capturedGestures = null;
  for (const screen of screens.splice(0)) screen.dispose();
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function setup(
  kv = new MemoryKv(),
  blobs = new MemoryBlobs(),
  settings: Partial<AppSettings> = {},
) {
  const server = 'http://one.test';
  const transport = new FakeTransport();
  const platform = makePlatform(transport, kv, blobs);
  const api = new ReaderApi(platform, {
    async load() {
      return session;
    },
    async save() {},
    async clear() {},
  });
  api.setBaseUrl(server);
  await api.restore();
  const offline = new OfflineStore(kv);
  await offline.setScope(publicationScope(server, 'u1'));
  const sync = {
    status: () => ({ state: 'idle', pending: false, message: '', lastSyncAt: null }),
    onStatus: vi.fn(() => () => undefined),
    schedule: vi.fn(),
  } as unknown as SyncEngine;
  const screen = new ReaderScreen({
    api,
    offline,
    sync,
    platform,
    downloads: new OfflineDownloads(api, platform),
    settings: { ...DEFAULT_APP_SETTINGS, autoCache: false, ...settings },
    onBack() {},
    onSettingsChange: vi.fn(),
    onSignedOut: vi.fn(),
  });
  document.body.append(screen.element);
  screens.push(screen);
  const cache = new PublicationCache(kv, blobs, publicationScope(server, 'u1'));
  return { screen, transport, platform, api, offline, sync, cache };
}

describe('zero-lag chapter preloading and PWA instant restore', () => {
  it('resolves cached novel manifest from a non-initial cached window for instant reopen', async () => {
    const env = await setup();
    const win0 = makeContent(['a', 'b'], 0, 0, 4);
    const win1 = makeContent(['c', 'd'], 1, 2, 4);
    await env.cache.putManifest(novel.id, makeManifest(novel, win0));
    await env.cache.putWindow(novel.id, 1, win1);
    await env.cache.putResource(novel.id, 'resource:r1:c', new TextEncoder().encode('第三章正文'));
    await env.offline.setProgress({
      bookId: novel.id,
      locator: 'r1:0.25:chapter:c',
      percentage: 0.5,
      chapterTitle: '章节 c',
      device: 'phone',
      updatedAt: 100,
    });

    const reads = vi.spyOn(env.cache, 'window');
    const found = await findCachedNovelManifest(novel, env.cache, env.offline);
    expect(await env.cache.resumeGroup(novel.id)).toBe(1);
    const large = makeContent(['a', 'b'], 0, 0, 1000);
    large.groups = Array.from({ length: 500 }, (_, seq) => ({
      id: String(seq), seq, offset: seq * 2, count: 2, title: String(seq),
    }));
    await env.cache.putManifest(novel.id, makeManifest(novel, large));
    reads.mockClear();
    expect((await findCachedNovelManifest(novel, env.cache, env.offline))?.content?.group).toBe(1);
    expect(reads).toHaveBeenCalledTimes(1);
    await env.cache.rememberGroup(novel.id, 9);
    await env.cache.putWindow(novel.id, 9, makeContent(['c', 'd'], 9, 18, 1000, 'old'));
    reads.mockClear();
    expect((await findCachedNovelManifest(novel, env.cache, env.offline))?.content?.group).toBe(1);
    expect(reads.mock.calls.length).toBeLessThanOrEqual(5);
    expect(found?.content?.group).toBe(1);
    expect(found?.content?.items.map((item) => item.href)).toEqual(['chapter:c', 'chapter:d']);
  });

  it('warms cached adjacent chapters into memory without extra network requests', async () => {
    const env = await setup();
    const win = makeContent(['a', 'b', 'c']);
    await env.cache.putResource(novel.id, 'resource:r1:b', new TextEncoder().encode('第二章已缓存'));
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?')) {
        const ref = new URL(req.url, 'http://one.test').searchParams.get('ref') ?? '';
        return { status: 200, headers: {}, bytes: new TextEncoder().encode(`body:${ref}`) };
      }
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const doc = (env.screen as unknown as { doc: { sections: Array<{ html?: string }> } }).doc;
    await vi.waitFor(() => expect(doc.sections[1]?.html).toBe('第二章已缓存'));
    expect(env.transport.countMatching((req) => req.url.includes('/assets?'))).toBe(1);
  });

  it('prewarms the next chapter over network once when nearing the end of the current chapter', async () => {
    const env = await setup();
    const win = makeContent(['a', 'b', 'c']);
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?')) {
        const ref = new URL(req.url, 'http://one.test').searchParams.get('ref') ?? '';
        return { status: 200, headers: {}, bytes: new TextEncoder().encode(`body:${ref}`) };
      }
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    // At opening (page 1/1, within 0) with autoCache=false, chapter b is not fetched yet.
    expect(env.transport.countMatching((req) => req.url.includes('/assets?'))).toBe(1);

    const screenAny = env.screen as unknown as {
      warmAdjacentChapters(pos: {
        sectionId: string;
        chapterPosition: number;
        chapterPages: number;
        pageInChapter: number;
        within: number;
        percentage: number;
        locator: string;
        chapterTitle: string;
        chapterStart: number;
        chapterEnd: number;
      }): void;
      doc: { sections: Array<{ html?: string }> };
    };
    const nearEndPos = {
      sectionId: 'chapter:a',
      chapterPosition: 0,
      chapterPages: 5,
      pageInChapter: 4,
      within: 0.8,
      percentage: 0.25,
      locator: 'r1:0.8:chapter:a',
      chapterTitle: '章节 a',
      chapterStart: 0,
      chapterEnd: 0,
    };
    screenAny.warmAdjacentChapters(nearEndPos);
    // Repeated calls at the same near-end state are deduplicated.
    screenAny.warmAdjacentChapters(nearEndPos);

    await vi.waitFor(() => expect(screenAny.doc.sections[1]?.html).toBe('body:resource:r1:b'));
    expect(env.transport.countMatching((req) => req.url.includes('/assets?'))).toBe(2);
  });

  it('uses cached TOC immediately for staged books and refreshes it in the background', async () => {
    const env = await setup();
    const win = makeContent(['a', 'b']);
    await env.cache.putToc(txtBook.id, [
      { href: 'chapter:a', title: '旧目录 第一章', level: 0, spine: 0 },
      { href: 'chapter:b', title: '旧目录 第二章', level: 0, spine: 1 },
    ]);
    let resolveToc!: (value: Array<{ href: string; title: string; level: number; spine: number }>) => void;
    vi.spyOn(env.api, 'toc').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveToc = resolve;
        }),
    );
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(txtBook, win) };
      if (req.url.includes('/assets?')) {
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('TXT 正文') };
      }
      return { status: 200, headers: {}, json: { progress: null } };
    });

    // open() must not block on the pending api.toc() call.
    await env.screen.open(txtBook);
    const chrome = () => (env.screen as unknown as { chrome: { toc: Array<{ label: string }> } }).chrome;
    expect(chrome().toc[0]?.label).toBe('旧目录 第一章');

    resolveToc([
      { href: 'chapter:a', title: '新目录 第一章', level: 0, spine: 0 },
      { href: 'chapter:b', title: '新目录 第二章', level: 0, spine: 1 },
    ]);
    await vi.waitFor(() => expect(chrome().toc[0]?.label).toBe('新目录 第一章'));
  });

  it('flushes progress on background hide and re-anchors on visualViewport height changes while ignoring pinch zoom', async () => {
    const listeners = new Map<string, Set<() => void>>();
    const vv = {
      height: 800,
      scale: 1,
      addEventListener(type: string, fn: () => void) {
        let set = listeners.get(type);
        if (!set) listeners.set(type, (set = new Set()));
        set.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        listeners.get(type)?.delete(fn);
      },
    };
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv });

    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b']);
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?')) {
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      }
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      view: { reanchor: () => void; animatePage: (dir: string) => void };
      pendingPosition: unknown;
    };
    const reanchorSpy = vi.spyOn(screenAny.view, 'reanchor');

    // Pinch zoom (scale > 1.01) must not trigger relayout.
    vv.scale = 1.5;
    vv.height = 600;
    for (const fn of listeners.get('resize') ?? []) fn();
    await new Promise((r) => setTimeout(r, 150));
    expect(reanchorSpy).not.toHaveBeenCalled();

    // Real viewport height change (e.g. Safari address bar hide) triggers a single clean re-anchor.
    vv.scale = 1;
    vv.height = 860;
    for (const fn of listeners.get('resize') ?? []) fn();
    await vi.waitFor(() => expect(reanchorSpy).toHaveBeenCalledTimes(1));

    // Going to background flushes pending progress immediately.
    const setProgressSpy = vi.spyOn(env.offline, 'setProgress');
    screenAny.pendingPosition = {
      sectionId: 'chapter:a',
      chapterPosition: 0,
      chapterPages: 3,
      pageInChapter: 2,
      within: 0.5,
      percentage: 0.2,
      locator: 'r1:0.5:chapter:a',
      chapterTitle: '章节 a',
      chapterStart: 0,
      chapterEnd: 0,
    };
    window.dispatchEvent(new Event('pagehide'));
    await vi.waitFor(() => expect(setProgressSpy).toHaveBeenCalledOnce());
    expect(setProgressSpy.mock.calls[0]?.[0]?.locator).toBe('r1:0.5:chapter:a');
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: undefined });
  });

  it('uses instantaneous release velocity for flicks and hesitation cancels, forwarding velocityX', async () => {
    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b']);
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      stage: HTMLElement;
      view: {
        beginDrag(): boolean;
        dragTo(dx: number): void;
        endDrag(dir: string | null, velocityX?: number): Promise<boolean>;
      };
      turnPage(direction: 'next' | 'previous', dragged?: boolean, velocityX?: number): Promise<void>;
    };
    Object.defineProperty(screenAny.stage, 'clientWidth', { configurable: true, value: 390 });
    vi.spyOn(screenAny.view, 'beginDrag').mockReturnValue(true);
    vi.spyOn(screenAny.view, 'dragTo').mockImplementation(() => {});
    const endDrag = vi.spyOn(screenAny.view, 'endDrag').mockResolvedValue(true);
    const turnPage = vi.spyOn(screenAny, 'turnPage').mockResolvedValue();
    const release = capturedGestures!.onRelease!;

    // 1. Hold then light flick (long duration, high instantaneous velocity) -> turns page with velocityX.
    capturedGestures!.onDragDelta(-32, 0, 'touch');
    release(-32, 0, 650, false, -0.6);
    expect(turnPage).toHaveBeenLastCalledWith('next', true, -0.6);

    // 2. Fast drag then hesitate/stop before release (short duration, zero velocity, < 30% width) -> snaps back.
    turnPage.mockClear();
    endDrag.mockClear();
    capturedGestures!.onDragDelta(-60, 0, 'touch');
    release(-60, 0, 220, false, 0);
    expect(turnPage).not.toHaveBeenCalled();
    expect(endDrag).toHaveBeenCalledWith(null, 0);

    // 3. Drag past 30% then flick back in opposite direction -> cancels turn with velocityX.
    endDrag.mockClear();
    capturedGestures!.onDragDelta(-150, 0, 'touch');
    release(-150, 0, 400, false, 0.6);
    expect(turnPage).not.toHaveBeenCalled();
    expect(endDrag).toHaveBeenCalledWith(null, 0.6);
  });

  it('coalesces progress writes and skips intra-chapter note repaints during rapid page turns', async () => {
    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b']);
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      view: {
        next(): Promise<boolean>;
        position(): Record<string, unknown>;
        paintAnnotations(anchors: unknown[]): void;
      };
      onPosition(pos: Record<string, unknown>): void;
      turnPage(direction: 'next' | 'previous'): Promise<void>;
    };
    const paintSpy = vi.spyOn(screenAny.view, 'paintAnnotations');
    const setProgressSpy = vi.spyOn(env.offline, 'setProgress');
    let page = 1;
    vi.spyOn(screenAny.view, 'next').mockImplementation(async () => {
      page += 1;
      screenAny.onPosition({
        ...screenAny.view.position(),
        pageInChapter: page,
        chapterPages: 5,
        within: page / 5,
        percentage: page / 10,
        locator: `r1:${page / 5}:chapter:a`,
      });
      return true;
    });

    await Promise.all([screenAny.turnPage('next'), screenAny.turnPage('next'), screenAny.turnPage('next')]);
    expect(setProgressSpy).toHaveBeenCalledTimes(1);
    expect(setProgressSpy.mock.calls[0]?.[0]?.locator).toBe('r1:0.8:chapter:a');
    expect(paintSpy).not.toHaveBeenCalled();
  });

  it('switches directly to a prewarmed chapter without flashing loading status', async () => {
    const env = await setup();
    const win = makeContent(['a', 'b']);
    await env.cache.putResource(novel.id, 'resource:r1:b', new TextEncoder().encode('第二章已预热'));
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      doc: { sections: Array<{ html?: string }> };
      setStatus(state: string, text: string): void;
      goToChapterRef(ref: string): Promise<void>;
    };
    await vi.waitFor(() => expect(screenAny.doc.sections[1]?.html).toBe('第二章已预热'));
    const statusSpy = vi.spyOn(screenAny, 'setStatus');

    await screenAny.goToChapterRef('chapter:b');
    expect(statusSpy).not.toHaveBeenCalled();
  });

  it('flushes on chapter boundary and trailing boundary hit, and repaints notes when synced notes change', async () => {
    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b']);
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      view: {
        next(): Promise<boolean>;
        position(): Record<string, unknown>;
        paintAnnotations(anchors: unknown[]): void;
      };
      onPosition(pos: Record<string, unknown>): void;
      turnPage(direction: 'next' | 'previous'): Promise<void>;
    };
    const paintSpy = vi.spyOn(screenAny.view, 'paintAnnotations');
    const setProgressSpy = vi.spyOn(env.offline, 'setProgress');

    // Burst: turn 1 hits chapterComplete (last page of chapter a), turn 2 crosses to chapter b, turn 3 hits end (!moved).
    let step = 0;
    vi.spyOn(screenAny.view, 'next').mockImplementation(async () => {
      step += 1;
      if (step === 1) {
        screenAny.onPosition({
          ...screenAny.view.position(),
          sectionId: 'chapter:a',
          pageInChapter: 2,
          chapterPages: 2,
          within: 1,
          percentage: 0.5,
          locator: 'r1:1:chapter:a',
        });
        return true;
      }
      if (step === 2) {
        screenAny.onPosition({
          ...screenAny.view.position(),
          sectionId: 'chapter:b',
          pageInChapter: 1,
          chapterPages: 2,
          within: 0.5,
          percentage: 0.75,
          locator: 'r1:0.5:chapter:b',
        });
        return true;
      }
      return false;
    });

    await Promise.all([screenAny.turnPage('next'), screenAny.turnPage('next'), screenAny.turnPage('next')]);
    expect(setProgressSpy).toHaveBeenCalledTimes(2);
    expect(setProgressSpy.mock.calls[0]?.[0]?.chapterComplete).toBe(true);
    expect(setProgressSpy.mock.calls[1]?.[0]?.locator).toBe('r1:0.5:chapter:b');

    // Same-chapter synced note update triggers paintAnnotations on next onPosition.
    paintSpy.mockClear();
    await env.offline.applyPulled({
      serverTime: 1000,
      progress: [],
      notes: [
        {
          id: 'n1',
          bookId: novel.id,
          type: 'highlight',
          locator: 'anchor:chapter:b:0:2',
          text: '正文',
          comment: '',
          color: '#ffd54f',
          updatedAt: 1000,
        },
      ],
    });
    screenAny.onPosition({ ...screenAny.view.position(), sectionId: 'chapter:b' });
    expect(paintSpy).toHaveBeenCalledTimes(1);
  });

  it('shows chapter loading status during uncached cross-chapter turn and drops duplicate taps', async () => {
    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b', 'c']);
    let releaseB!: () => void;
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('resource%3Ar1%3Ab') || req.url.includes('resource:r1:b')) {
        return new Promise((resolve) => {
          releaseB = () => resolve({ status: 200, headers: {}, bytes: new TextEncoder().encode('第二章正文') });
        });
      }
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      chrome: { statusState: string; statusText: string };
      view: { position(): { sectionId: string } };
      turnPage(direction: 'next' | 'previous'): Promise<void>;
    };

    const first = screenAny.turnPage('next');
    await vi.waitFor(() => expect(releaseB).toBeDefined());
    expect(screenAny.chrome.statusState).toBe('loading');
    expect(screenAny.chrome.statusText).toBe('正在加载：章节 b');

    // Duplicate same-direction taps while loading must not pile up and overshoot into chapter c.
    const dup1 = screenAny.turnPage('next');
    const dup2 = screenAny.turnPage('next');

    releaseB();
    await Promise.all([first, dup1, dup2]);
    expect(screenAny.view.position().sectionId).toBe('chapter:b');
    expect(screenAny.chrome.statusState).toBe('idle');
    expect(env.transport.countMatching((req) => req.url.includes('/assets?'))).toBe(2);
  });

  it('shows loading status and navigating lock on uncached same-window goToSection', async () => {
    const env = await setup();
    const win = makeContent(['a', 'b']);
    let releaseB!: () => void;
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('resource%3Ar1%3Ab') || req.url.includes('resource:r1:b')) {
        return new Promise((resolve) => {
          releaseB = () => resolve({ status: 200, headers: {}, bytes: new TextEncoder().encode('第二章正文') });
        });
      }
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      chrome: { statusState: string; statusText: string; navigating: boolean };
      view: { position(): { sectionId: string } };
      goToSection(spine: number): Promise<void>;
    };

    const jump = screenAny.goToSection(1);
    await vi.waitFor(() => expect(releaseB).toBeDefined());
    expect(screenAny.chrome.navigating).toBe(true);
    expect(screenAny.chrome.statusState).toBe('loading');
    expect(screenAny.chrome.statusText).toBe('正在加载：章节 b');

    releaseB();
    await jump;
    expect(screenAny.chrome.navigating).toBe(false);
    expect(screenAny.chrome.statusState).toBe('idle');
    expect(screenAny.view.position().sectionId).toBe('chapter:b');
  });

  it('resets loading guard on failed cross-chapter fetch so a retry turn succeeds', async () => {
    const env = await setup(undefined, undefined, { mode: 'paged' });
    const win = makeContent(['a', 'b']);
    let attempts = 0;
    env.transport.respondWith((req) => {
      if (req.url.endsWith('/manifest')) return { status: 200, headers: {}, json: makeManifest(novel, win) };
      if (req.url.includes('resource%3Ar1%3Ab') || req.url.includes('resource:r1:b')) {
        attempts += 1;
        if (attempts === 1)
          return { status: 502, headers: {}, json: { error: { code: 'UPSTREAM', message: '源站超时' } } };
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第二章重试成功') };
      }
      if (req.url.includes('/assets?'))
        return { status: 200, headers: {}, bytes: new TextEncoder().encode('第一章正文') };
      return { status: 200, headers: {}, json: { progress: null } };
    });

    await env.screen.open(novel);
    const screenAny = env.screen as unknown as {
      chrome: { statusState: string };
      view: { position(): { sectionId: string } };
      turnPage(direction: 'next' | 'previous'): Promise<void>;
    };

    await screenAny.turnPage('next');
    expect(screenAny.view.position().sectionId).toBe('chapter:a');
    expect(screenAny.chrome.statusState).toBe('error');

    await screenAny.turnPage('next');
    expect(screenAny.view.position().sectionId).toBe('chapter:b');
    expect(screenAny.chrome.statusState).toBe('idle');
  });
});
