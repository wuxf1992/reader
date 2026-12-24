import type { ListQuery } from '../../../api/client.ts';
import type { ShelfSort } from '../../../store/settings.ts';
import type { BookListPage } from '../../../api/types.ts';
import type { ShelfFilters } from './shelf.queries.ts';
import type { AppRuntime } from '../../../app/runtime.ts';
import { sortBooks } from '../../../ui/shelf-order.ts';
import { ApiError } from '../../../api/errors.ts';
import { withOfflineTimeout } from '../../../core/offline-timeout.ts';
import { combineAbortSignals } from '../../../core/abort.ts';

export function offlineShelf(
  runtime: AppRuntime,
  page: number,
  sort: ShelfSort,
  search: string,
  filters: ShelfFilters,
) {
  const baseUrl = runtime.api.baseUrl;
  const userId = runtime.api.currentSession()?.user.id;
  const current = () => runtime.api.baseUrl === baseUrl && runtime.api.currentSession()?.user.id === userId;
  const cachedShelf = () => {
    if (!current()) return;
    const all = runtime.offline.books();
    if (!all.length) return;
    const term = search.trim().toLocaleLowerCase();
    const books = all.filter(
      (book) =>
        `${book.title} ${book.author}`.toLocaleLowerCase().includes(term) &&
        (!filters.status || book.readingState === filters.status) &&
        (!filters.series || book.series === filters.series) &&
        (!filters.tag || book.tags?.includes(filters.tag)),
    );
    const times = new Map(books.map((book) => [book.id, runtime.offline.progressFor(book.id)?.updatedAt ?? 0]));
    for (const item of runtime.offline.current?.continueReading ?? [])
      times.set(item.id, Math.max(times.get(item.id) ?? 0, item.lastReadAt ?? 0));
    const sorted = sortBooks(books, sort, times);
    return { items: sorted.slice((page - 1) * 60, page * 60), total: books.length, page, pageSize: 60 };
  };
  return {
    async listBooks(query: ListQuery, { signal }: { signal: AbortSignal }) {
      const controller = new AbortController();
      const combined = combineAbortSignals([signal, controller.signal]);
      try {
        const response = await withOfflineTimeout(
          runtime.api.listBooks(query, { signal: combined.signal, fresh: true }),
          runtime.offline.books().length > 0,
        );
        // replaceBooks upserts by id, so filtered pages preserve other cached books.
        if (current()) {
          void runtime.offline.replaceBooks(response.items).catch(() => undefined);
        }
        return response;
      } catch (error) {
        if (!(error instanceof ApiError) || (!error.isConnectivity && error.kind !== 'server') || !current())
          throw error;
        const cached = cachedShelf();
        if (!cached) throw error;
        return cached;
      } finally {
        controller.abort();
        combined.dispose();
      }
    },
    placeholderData: (previousData: BookListPage | undefined, previousQuery?: { queryKey: readonly unknown[] }) => {
      if (!current()) return;
      if (previousQuery)
        return previousQuery.queryKey[1] === baseUrl &&
          previousQuery.queryKey[2] === userId &&
          previousQuery.queryKey[3] === page
          ? previousData
          : undefined;
      const cached = cachedShelf();
      return cached?.items.length ? cached : undefined;
    },
  };
}
