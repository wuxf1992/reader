import { t } from '../shared/i18n/index.ts';
import type { ReaderApi } from '../api/client.ts';
import { ApiError } from '../api/errors.ts';
import type { Book, BookContent, Manifest, Progress } from '../api/types.ts';
import { withOfflineTimeout } from '../core/offline-timeout.ts';
import type { Platform } from '../core/platform.ts';
import { isStagedKind, windowIndexOf } from '../formats/windowed.ts';
import { shouldPrefetch } from '../render/prefetch.ts';
import type { OfflineStore } from '../store/offline.ts';
import { OFFLINE_FILE, type PublicationCache } from '../store/publications.ts';
import type { ChromeTocEntry } from './reader-chrome.tsx';
import type { ReadingOverrides } from './reading-overrides.ts';
import { offlineRenditionRef, renditionRef } from './rendition.ts';

export async function cachedStagedSection(cache: PublicationCache, book: Book, ref: string): Promise<Uint8Array | null> {
  const offline = offlineRenditionRef(book.format, ref);
  if (offline !== ref) {
    const saved = await cache.resource(book.id, offline);
    if (saved) return saved;
  }
  return cache.resource(book.id, ref);
}

export async function readBookWindow(
  params: {
    api: ReaderApi;
    publicationCache: PublicationCache;
    expectedRevision: string | undefined;
  },
  bookId: string,
  group: number,
  signal?: AbortSignal,
): Promise<BookContent> {
  const cached = await params.publicationCache.window(bookId, group);
  signal?.throwIfAborted();
  const compatible = !!cached && cached.revision === params.expectedRevision;
  if (compatible && cached.revision) return cached;
  try {
    const content = await withOfflineTimeout(params.api.items(bookId, group, signal ? { signal } : {}), compatible);
    signal?.throwIfAborted();
    await params.publicationCache.putWindow(bookId, group, content).catch(() => undefined);
    return content;
  } catch (error) {
    if (error instanceof ApiError && !error.isConnectivity && error.kind !== 'server') throw error;
    if (compatible) return cached;
    throw error;
  }
}

interface ChapterRequest {
  book: Book;
  content: BookContent;
  chapterPosition: number;
  count: number;
  autoCache: boolean;
  manualDownloadRunning: boolean;
  api: ReaderApi;
  platform: Platform;
  publicationCache: PublicationCache;
  onMessage: (value: string) => void;
  onChapterCached: (href: string) => void;
}

/** Deduplicate the current chapter until a move or explicit cancellation. */
export class ChapterPrefetch {
  private run: AbortController | null = null;
  private chapter: number | null = null;

  private running = false;

  get active() {
    return this.running;
  }

  stop() {
    this.run?.abort();
    this.run = null;
    this.running = false;
    this.chapter = null;
  }

  start(params: ChapterRequest) {
    if (this.chapter === params.chapterPosition) return;
    this.stop();
    this.chapter = params.chapterPosition;
    if (!params.autoCache || params.manualDownloadRunning) {
      params.onMessage(
        params.autoCache
          ? t('custom.reader.preloadingPausedDuringAManual')
          : t('custom.reader.automaticPreloadingIsOff'),
      );
      return;
    }
    const run = (this.run = new AbortController());
    this.running = true;
    void prefetchFollowingChapters(params, run.signal).finally(() => {
      // Keep the signal until stop() so leaving the chapter cancels every subscriber.
      if (this.run === run) this.running = false;
    });
  }
}

async function prefetchFollowingChapters(params: ChapterRequest, signal: AbortSignal): Promise<void> {
  const { book, content, chapterPosition, api, platform, publicationCache } = params;
  const count = Math.min(params.count, content.total - chapterPosition - 1);
  const message = (value: string) => {
    if (!signal.aborted) params.onMessage(value);
  };
  try {
    if (!shouldPrefetch() || (await platform.connectivity()) === 'offline') {
      message(t('custom.reader.preloadingPausedOnThisNetwork'));
      return;
    }
    signal.throwIfAborted();
    let window = content;
    for (let step = 1; step <= count; step++) {
      signal.throwIfAborted();
      const spine = chapterPosition + step;
      let item = window.items.find((item) => item.seq === spine);
      if (!item) {
        const group = windowIndexOf(content, spine);
        const saved = await publicationCache.window(book.id, group);
        window =
          saved && saved.revision === content.revision
            ? saved
            : await readBookWindow(
                { api, publicationCache, expectedRevision: content.revision },
                book.id,
                group,
                signal,
              );
        signal.throwIfAborted();
        if (window.revision !== content.revision) throw new Error(t('custom.reader.theContentsHaveChangedRefresh'));
        item = window.items.find((item) => item.seq === spine);
      }
      if (!item) throw new Error(t('custom.reader.subsequentChaptersAreTemporarilyUnavailable'));
      message(t('custom.reader.preloadingChapterPP', { p0: step, p1: count }));
      const ref = renditionRef(item);
      if (!(await publicationCache.resource(book.id, ref))) {
        signal.throwIfAborted();
        const blob = await api.asset(book.id, ref, { signal });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        signal.throwIfAborted();
        await publicationCache.putResource(book.id, ref, bytes);
        if (!signal.aborted) params.onChapterCached(item.href);
      }
    }
    message(count ? t('custom.reader.nextPChaptersCached', { p0: count }) : t('custom.reader.youHaveReachedTheFinal'));
  } catch (error) {
    if (!signal.aborted)
      message(
        t('custom.reader.preloadingPausedP', {
          p0: error instanceof Error ? error.message : t('custom.reader.cacheFailed'),
        }),
      );
  }
}

export async function findCachedNovelManifest(
  book: Book,
  publicationCache: PublicationCache,
  offline: OfflineStore,
): Promise<Manifest | null> {
  if (book.format !== 'chapters') return null;
  const cached = await publicationCache.manifest(book.id);
  if (!cached?.content || !isStagedKind(cached.content.kind)) return null;
  const locator = offline.progressFor(book.id)?.locator;
  const ref = locator?.replace(/^r1:[^:]+:/, '');
  const item = ref ? cached.content.items.find((item) => item.href === ref) : cached.content.items[0];
  if (item) {
    return (await publicationCache.resource(book.id, renditionRef(item)))?.byteLength ? cached : null;
  }
  if (!ref || cached.content.groups.length <= 1) return null;
  const initialGroup = cached.content.group ?? 0;
  const total = cached.content.groups.length;
  const hint = await publicationCache.resumeGroup(book.id).catch(() => -1);
  const check = async (group: number): Promise<Manifest | null> => {
    const win = await publicationCache.window(book.id, group);
    if (!win || win.revision !== cached.content?.revision) return null;
    const match = win.items.find((candidate) => candidate.href === ref);
    if (!match || !(await publicationCache.resource(book.id, renditionRef(match)))?.byteLength) return null;
    if (group !== hint) void publicationCache.rememberGroup(book.id, group).catch(() => undefined);
    return { ...cached, content: win };
  };
  if (Number.isInteger(hint) && hint >= 0 && hint < total && hint !== initialGroup) {
    const hit = await check(hint);
    if (hit) return hit;
  }
  // Bound outstanding reads on devices with old or stale metadata.
  for (let start = 0; start < total; start += 4) {
    const batch: Promise<Manifest | null>[] = [];
    for (let group = start; group < Math.min(total, start + 4); group++) {
      if (group !== initialGroup && group !== hint) batch.push(check(group));
    }
    const hit = (await Promise.all(batch)).find(Boolean);
    if (hit) return hit;
  }
  return null;
}

export async function revalidateCachedNovelBook(params: {
  book: Book;
  run: AbortController;
  openingProgress: Progress | undefined;
  initialManifest: Manifest | null;
  initialOverrides: ReadingOverrides;
  api: ReaderApi;
  platform: Platform;
  publicationCache: PublicationCache;
  isStillOpen: (expectedManifest: Manifest | null) => boolean;
  isOverridesUnchanged: (expected: ReadingOverrides) => boolean;
  currentSectionId: () => string | undefined;
  onFatalError: (error: ApiError) => void;
  onManifestUpdated: (fresh: Manifest, content: BookContent, toc: ChromeTocEntry[]) => Promise<boolean>;
  onRemoteProgress: (progress: Progress, openingProgress: Progress | undefined) => Promise<void>;
}): Promise<void> {
  const { book, run, openingProgress, initialOverrides, api, platform, publicationCache } = params;
  let manifest = params.initialManifest;
  const baseUrl = api.baseUrl;
  const userId = api.currentSession()?.user.id;
  const stillOpen = () => !run.signal.aborted && params.isStillOpen(manifest) && api.baseUrl === baseUrl;
  const current = () => stillOpen() && api.currentSession()?.user.id === userId;
  const failed = (error: unknown) => {
    if (
      !stillOpen() ||
      !(error instanceof ApiError) ||
      !['bad_request', 'unauthorized', 'forbidden', 'not_found'].includes(error.kind)
    )
      return;
    if (!current() && !(error.isAuthFailure && !api.currentSession())) return;
    run.abort();
    params.onFatalError(error);
  };
  if ((await platform.connectivity()) === 'offline' || !current()) return;
  await Promise.all([
    api
      .manifest(book.id, { signal: run.signal })
      .catch((error) => {
        failed(error);
        return null;
      })
      .then(async (fresh) => {
        if (!fresh || !current()) return;
        const item = fresh.content?.items.find((item) => item.href === params.currentSectionId());
        if (item) {
          const ref = renditionRef(item);
          const cached = await publicationCache.resource(book.id, ref);
          if (!current()) return;
          if (!cached?.byteLength) {
            // Commit the new directory only after its landing chapter is usable offline.
            const bytes = new Uint8Array(await (await api.asset(book.id, ref, { signal: run.signal })).arrayBuffer());
            if (!current()) return;
            await publicationCache.putResource(book.id, ref, bytes);
          }
        }
        if (!current()) return;
        await publicationCache.putManifest(book.id, fresh);
        if (!current() || !fresh.content || !isStagedKind(fresh.content.kind)) return;
        // Publish the checked directory while keeping the current chapter and position intact.
        const toc: ChromeTocEntry[] = fresh.content.items.map((item) => ({
          id: item.href,
          label: item.title,
          depth: 0,
          spine: item.seq,
        }));
        if (await params.onManifestUpdated(fresh, fresh.content, toc)) manifest = fresh;
      })
      .catch((error) => {
        if (error instanceof ApiError && error.kind !== 'not_found') failed(error);
      }),
    api
      .readingOverrides(book.id, { signal: run.signal })
      .then(async (fresh) => {
        if (
          current() &&
          params.isOverridesUnchanged(initialOverrides) &&
          Number.isSafeInteger(fresh?.version) &&
          Array.isArray(fresh.corrections)
        ) {
          await publicationCache.putOverrides(book.id, fresh);
        }
      })
      .catch(failed),
    api
      .getProgress(book.id, { signal: run.signal })
      .then(async (progress) => {
        if (current() && progress?.locator) await params.onRemoteProgress(progress, openingProgress);
      })
      .catch(failed),
  ]);
}

/** Snapshot the directory once, then merge any writes completed while it was loading. */
export async function cachedTocEntries(
  cache: PublicationCache,
  book: Book,
  content: BookContent | null | undefined,
  current: () => boolean,
) {
  const cached = new Set((await cache.entries()).filter((entry) => entry.bookId === book.id).map((entry) => entry.ref));
  const refs = new Map((content?.items ?? []).map((item) => [item.href, renditionRef(item)]));
  if (content && cached.size && !cached.has(OFFLINE_FILE)) {
    for (let start = 0; current() && start < content.groups.length; start += 8) {
      const batch = content.groups.slice(start, start + 8).map((_, i) => cache.window(book.id, start + i));
      for (const win of await Promise.all(batch)) {
        if (!win || win.revision !== content.revision) continue;
        for (const item of win.items) if (!refs.has(item.href)) refs.set(item.href, renditionRef(item));
      }
    }
  }
  return (toc: ChromeTocEntry[], recent: ReadonlySet<string>) =>
    toc.map((entry) => {
      const href = entry.id.split('#')[0]!;
      const ref = refs.get(href) ?? href;
      return {
        ...entry,
        cached:
          recent.has(href) ||
          cached.has(OFFLINE_FILE) ||
          cached.has(ref) ||
          cached.has(offlineRenditionRef(book.format, ref)),
      };
    });
}
