import type { AppSettings } from '../../../store/settings.ts';
import { useI18n, type MessageKey } from '../../../shared/i18n/index.ts';
import { Select } from '../../../ui/select.tsx';
import { useMediaQuery } from '../../../shared/ui/use-media-query.ts';
import { describeError } from '../../../api/errors.ts';
import { useQueryClient } from '@tanstack/react-query';
import { useCover } from '../../../ui/use-cover.ts';
import { coverTint } from '../../../ui/cover-tint.ts';
import { BookGridSkeleton } from '../../../ui/book-grid-skeleton.tsx';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { LIBRARY_PATH } from '../../../shared/library-link.ts';
import { useScrollMemory } from '../../../shared/ui/use-scroll-memory.ts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Book, ContinueReadingItem, ReadingState } from '../../../api/types.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useSettingsStore } from '../../../shared/stores/settings.store.ts';
import { useSyncStore } from '../../../shared/stores/sync.store.ts';
import { useShelf, useShelfGroups, type ShelfFilters } from '../queries/shelf.queries.ts';
import { SHELF_SORTS, ShelfSettingsSheet } from '../../../ui/shelf-settings.tsx';
import { IconButton, Callout, Icon } from '../../../ui/toolkit.tsx';
import { DialogView, type Dialog } from '../../../ui/dialog.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { animateShelfPositions, captureShelfPositions, resetShelfMotion, type ShelfSnapshot } from '../shelf-motion.ts';
import { useSwipeTabs } from '../../../shared/ui/use-swipe-tabs.ts';
import { notify } from '../../../ui/notifications.ts';
import { Pager } from '../../../ui/pager.tsx';
import { ActionMenu, type MenuItems } from '../../../ui/action-menu.tsx';
import { ChangeCoverSheet } from '../../../ui/change-cover-sheet.tsx';
import { BookMetadataSheet } from '../../../ui/book-metadata-sheet.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { describeShelfAction } from '../../../ui/shelf-membership.ts';
import { ShelfDiscoverLink, ShelfSourceSearchStrip } from '../../sources/components/HomeSourceSearch.tsx';

export function BookCard({
  book,
  showAuthor,
  showProgress,
  menu,
}: {
  book: Book | ContinueReadingItem;
  showAuthor: boolean;
  showProgress: boolean;
  menu?: MenuItems;
}) {
  const runtime = useRuntime();
  const { t } = useI18n();
  const src = useCover(runtime.api, book.coverUrl);
  const progress = 'percentage' in book ? book.percentage : runtime.offline?.progressFor(book.id)?.percentage;
  const newChapters =
    book.format === 'chapters' && Number.isSafeInteger(book.newChapters) ? Math.max(0, book.newChapters ?? 0) : 0;
  return (
    <div className="book-card" data-shelf-book-id={book.id}>
      <Link
        className="book-open"
        aria-label={
          `${book.title} ${book.author ?? ''}`.trim() + (newChapters ? t('custom.badge', { count: newChapters }) : '')
        }
        to={`/book/${encodeURIComponent(book.id)}`}
      >
        <div className="cover">
          {src ? (
            <img src={src} alt="" loading="lazy" />
          ) : (
            <div className="placeholder" style={coverTint(book.title || '')}>
              {book.title || t('shelf.book.noCover')}
            </div>
          )}
          {newChapters > 0 && (
            <span className="chapter-update-badge" aria-hidden="true">
              {newChapters}
            </span>
          )}
          <span className="format-badge">
            {book.format?.toLowerCase() === 'chapters'
              ? t('shelf.book.serial')
              : book.format || t('common.search.books')}
          </span>
          {showProgress && progress !== undefined && progress > 0 && (
            <div className="cover-progress">
              <span style={{ width: `${Math.round(Math.max(0, Math.min(1, progress)) * 100)}%` }} />
            </div>
          )}
        </div>
        <div className="title">{book.title || t('common.untitled')}</div>
        {showAuthor && <div className="author">{book.author || t('shelf.book.unknownAuthor')}</div>}
      </Link>
      <div className="book-meta">
        {'readingState' in book && book.readingState && (
          <span className="book-state" data-state={book.readingState}>
            {t(readingLabels[book.readingState])}
          </span>
        )}
        {menu && (
          <ActionMenu
            className="book-more"
            label={t('shelf.book.actions', { title: book.title || t('common.untitled') })}
            title={t('shelf.book.quoted', { title: book.title || t('common.untitled') })}
            items={menu}
          />
        )}
      </div>
    </div>
  );
}

const readingLabels: Record<ReadingState, Extract<MessageKey, `shelf.status.${ReadingState}`>> = {
  reading: 'shelf.status.reading',
  want: 'shelf.status.want',
  finished: 'shelf.status.finished',
};
/** The sort chips' names; SHELF_SORTS (shelf settings) owns which sorts exist. */
const SORT_LABELS: Record<AppSettings['shelfSort'], Extract<MessageKey, `shelf.sort.${string}`>> = {
  recent: 'shelf.sort.recent',
  added: 'shelf.sort.added',
  title: 'shelf.sort.title',
  author: 'shelf.sort.author',
};
const readingStates = ['reading', 'want', 'finished'] as const;
const isReadingState = (value: string | null): value is ReadingState => readingStates.includes(value as ReadingState);
type BookAction = ReadingState | 'clear' | 'remove';

export function ShelfPage() {
  const runtime = useRuntime();
  const { t } = useI18n();
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const queryClient = useQueryClient();
  const settings = useSettingsStore((state) => state.settings);
  const [params, setParams] = useSearchParams();
  const page = Math.max(1, Number(params.get('page')) || 1);
  // The URL is the source of truth (docs/ui.md §3.5): back/forward and the nav's plain
  // `#/shelf` link must change what is shown, so nothing here is read once at mount.
  const sortParam = params.get('sort');
  const sort: typeof settings.shelfSort = SHELF_SORTS.some((option) => option.value === sortParam)
    ? (sortParam as typeof settings.shelfSort)
    : settings.shelfSort;
  const queryText = params.get('q')?.trim() ?? '';
  const [search, setSearch] = useState(queryText);
  useEffect(() => {
    setSearch(queryText);
  }, [queryText]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const navigate = useNavigate();
  const [removeTarget, setRemoveTarget] = useState<Book | ContinueReadingItem | null>(null);
  const [groupsOpen, setGroupsOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const gridRef = useRef<HTMLDivElement>(null);
  const motionAnimations = useRef(new Map<string, Animation>());
  const pendingMotion = useRef<{ key: string; before: ShelfSnapshot } | null>(null);
  const [coverBook, setCoverBook] = useState<Book | null>(null);
  const [editBook, setEditBook] = useState<string | null>(null);
  // 在读 / 想读 / 已读 and one 分组 (a series or a tag), all in the URL like the page and sort.
  const status = isReadingState(params.get('status')) ? (params.get('status') as ReadingState) : undefined;
  const series = params.get('series') || undefined,
    tag = series ? undefined : params.get('tag') || undefined;
  const filters: ShelfFilters = {
    ...(status ? { status } : {}),
    ...(series ? { series } : {}),
    ...(tag ? { tag } : {}),
  };
  const filtered = !!(status || series || tag);
  const groups = useShelfGroups(groupsOpen);
  const query = useShelf(page, sort, queryText, filters);
  const identity = (view: {
    page: number;
    sort: string;
    search: string;
    status?: ReadingState | undefined;
    series?: string | undefined;
    tag?: string | undefined;
  }) =>
    JSON.stringify([
      runtime.api.baseUrl,
      runtime.api.currentSession()?.user.id,
      view.page,
      view.sort,
      view.search.trim(),
      view.status ?? '',
      view.series ?? '',
      view.tag ?? '',
    ]);
  const currentIdentity = identity({ page, sort, search: queryText, status, series, tag });
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const pending = pendingMotion.current;
    if (!grid) {
      if (
        pending &&
        (pending.key !== currentIdentity ||
          (query.error && !query.isFetching) ||
          (query.data && !query.isPlaceholderData))
      )
        pendingMotion.current = null;
      return;
    }
    if (pending && pending.key !== currentIdentity) {
      pendingMotion.current = null;
      resetShelfMotion(grid, motionAnimations.current);
    } else if (pending && query.error && !query.isFetching) {
      pendingMotion.current = null;
      resetShelfMotion(grid, motionAnimations.current);
    } else if (pending && pending.key === currentIdentity && query.data && !query.isPlaceholderData) {
      pendingMotion.current = null;
      animateShelfPositions(
        grid,
        pending.before,
        motionAnimations.current,
        matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
    }
  }, [currentIdentity, query.data, query.error, query.isPlaceholderData]);
  useEffect(
    () => () => {
      for (const animation of motionAnimations.current.values()) animation.cancel();
      motionAnimations.current.clear();
    },
    [],
  );
  useEffect(
    () =>
      useSyncStore.subscribe((state, previous) => {
        if (state.status.lastSyncAt !== previous.status.lastSyncAt)
          void queryClient.invalidateQueries({ queryKey: ['shelf', runtime.api.baseUrl] });
      }),
    [queryClient, runtime.api.baseUrl],
  );
  const pages = query.data ? Math.max(1, Math.ceil(query.data.total / query.data.pageSize)) : 1;
  const cards = useMemo(() => query.data?.items ?? [], [query.data]);
  useEffect(() => {
    void runtime.updateSettings({ shelfSort: sort });
  }, [runtime, sort]);
  // Every navigation keeps what it does not change; a new filter or query starts at page 1.
  // Back from a book returns to the cover it was opened from; a new page, sort or filter
  // chosen here is a new list and starts where the page puts it (ui.md §3.5).
  const location = useLocation();
  const head = useRef<HTMLElement>(null);
  const skipRestore = useScrollMemory(
    head,
    (runtime.api.currentSession()?.user.id ?? '') + '\0' + location.pathname + location.search,
    query.data !== undefined,
    '#shelf-scroll',
  );
  const go = (
    next: {
      q?: string;
      sort?: typeof sort;
      page?: number;
      status?: ReadingState | null;
      series?: string | null;
      tag?: string | null;
    },
    animate = false,
    replace = false,
  ) => {
    const q = next.q ?? queryText,
      nextStatus = next.status === undefined ? status : (next.status ?? undefined);
    const nextSeries = next.series === undefined ? series : (next.series ?? undefined),
      nextTag = next.tag === undefined ? tag : (next.tag ?? undefined);
    const nextPage = next.page ?? 1,
      nextSort = next.sort ?? sort;
    const targetIdentity = identity({
      page: nextPage,
      sort: nextSort,
      search: q,
      status: nextStatus,
      series: nextSeries,
      tag: nextSeries ? undefined : nextTag,
    });
    if (targetIdentity !== currentIdentity) {
      const grid = gridRef.current;
      if (animate) {
        const scroller = grid?.closest<HTMLElement>('.shelf') ?? document.querySelector<HTMLElement>('.shelf-screen');
        const before = grid
          ? captureShelfPositions(grid, motionAnimations.current)
          : {
              positions: new Map<string, { left: number; top: number; opacity: number }>(),
              scrollLeft: scroller?.scrollLeft ?? 0,
              scrollTop: scroller?.scrollTop ?? 0,
            };
        pendingMotion.current = { key: targetIdentity, before };
      } else {
        pendingMotion.current = null;
        if (grid) {
          resetShelfMotion(grid, motionAnimations.current);
        }
      }
    }
    skipRestore();
    setParams(
      {
        ...(q ? { q } : {}),
        sort: nextSort,
        page: String(nextPage),
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextSeries ? { series: nextSeries } : nextTag ? { tag: nextTag } : {}),
      },
      { replace },
    );
  };
  const onSort = (value: string) => {
    const next = value as typeof sort;
    go({ sort: next }, true);
  };
  const onSearch = (event: FormEvent) => {
    event.preventDefault();
    go({ q: search.trim() });
  };
  const clearSearch = () => {
    setSearch('');
    go({ q: '' });
  };
  const clearFilters = () => go({ status: null, series: null, tag: null }, true);
  useEffect(() => {
    if (query.data && page > pages) go({ page: pages }, false, true);
  });
  // On a phone the status chips are also a swipe apart: 全部 · 在读 · 想读 · 已读.
  const swipe = useSwipeTabs<HTMLDivElement>((direction) => {
    const order = [null, ...readingStates] as const;
    const next = order[order.indexOf(status ?? null) + (direction === 'next' ? 1 : -1)];
    if (next === undefined) return false;
    go({ status: next }, true);
    return true;
  });
  const act = async (book: Book, action: BookAction) => {
    if (action === 'remove') {
      setRemoveTarget(book);
      return;
    }
    setActionError('');
    try {
      const readingState = action === 'clear' ? null : action;
      await runtime.api.setReadingStatus(book.id, readingState);
      await queryClient.invalidateQueries({ queryKey: ['shelf'] });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('shelf.action.markFailed'));
    }
  };
  // ⋯ is an action menu (ui.md §3.7), the same control as every other ⋯ in the app.
  const menuItems = (book: Book): MenuItems => [
    ...readingStates
      .filter((state) => state !== book.readingState)
      .map((state) => ({
        label: t('shelf.action.markAs', { status: t(readingLabels[state]) }),
        onSelect: () => void act(book, state),
      })),
    book.readingState && { label: t('shelf.action.clearMark'), onSelect: () => void act(book, 'clear') },
    // A local book's metadata and cover are shared by every reader, so only an
    // administrator changes them; a book from a book source stays its reader's.
    ...(admin || book.format === 'chapters'
      ? [
          { label: t('shelf.action.editInfo'), onSelect: () => setEditBook(book.id) },
          { label: t('shelf.action.changeCover'), onSelect: () => setCoverBook(book) },
        ]
      : []),
    { label: t('shelf.action.remove'), danger: true, onSelect: () => void act(book, 'remove') },
  ];
  const groupOptions = [
    { value: '', label: t('shelf.allBooks') },
    ...(groups.data?.series ?? []).map((value) => ({
      value: 'series:' + value,
      label: t('shelf.group.series', { name: value }),
    })),
    ...(groups.data?.tags ?? []).map((value) => ({
      value: 'tag:' + value,
      label: t('shelf.group.tag', { name: value }),
    })),
  ];
  const groupLabel = series
    ? t('shelf.group.series', { name: series })
    : tag
      ? t('shelf.group.tag', { name: tag })
      : '';
  const remove = async (book: Book | ContinueReadingItem) => {
    setActionError('');
    try {
      const result = await runtime.api.browseBatchShelf({ bookIds: [book.id] }, 'remove');
      if (result.applied) await runtime.offline.removeBooks([book.id]);
      await queryClient.invalidateQueries({ queryKey: ['shelf'] });
      void queryClient.invalidateQueries({ queryKey: ['source-acquired'] });
      void queryClient.invalidateQueries({ queryKey: ['source-detail'] });
      notify(describeShelfAction('remove', result), { kind: result.applied ? 'success' : 'error' });
    } catch (error) {
      setActionError(error instanceof Error ? error.message : t('shelf.remove.failed'));
    }
  };
  const subtitle = queryText
    ? query.data?.total
      ? t('shelf.subtitle.matches', { query: queryText, count: query.data.total })
      : t('shelf.subtitle.noMatch', { query: queryText })
    : t('shelf.subtitle.default'); // count and sort live in the sticky toolbar below; saying them twice is noise
  const densityLabel = t(
    settings.shelfDensity === 'compact'
      ? 'shelf.density.compact'
      : settings.shelfDensity === 'comfortable'
        ? 'shelf.density.comfortable'
        : 'shelf.density.standard',
  );
  // On a phone the two ways out to more books sit in the title row: as a row of their
  // own they pushed the first cover a third of the way down the screen (ui.md §3.4).
  const phone = useMediaQuery('(max-width: 700px)');
  const discover = (
    <nav className="collection-links shelf-links" aria-label={t('shelf.discover')}>
      <Link className="button collection-link" to={LIBRARY_PATH}>
        <Icon name="library" size={18} />
        <span>{t('nav.title.library')}</span>
        <Icon name="chevron-right" />
      </Link>
      <Link className="button collection-link" to="/sources">
        <Icon name="search" size={18} />
        <span>{t('nav.title.sources')}</span>
        <Icon name="chevron-right" />
      </Link>
      <ShelfDiscoverLink />
    </nav>
  );
  return (
    <div ref={swipe} id="shelf-scroll" className="shelf shelf-screen">
      <header className="shelf-head" ref={head}>
        <div className="shelf-head-text">
          <h1 className="shelf-title">{queryText ? t('shelf.filterResults') : t('shelf.title')}</h1>
          <p className="shelf-subtitle muted">{subtitle}</p>
        </div>
        <div className="shelf-head-actions">
          {phone && discover}
          <IconButton
            icon="tune"
            label={t('shelf.settingsLabel', { density: densityLabel })}
            onClick={() => setSettingsOpen(true)}
          />
        </div>
      </header>
      <div className="shelf-discovery">
        {!phone && discover}
        <form className="shelf-search" role="search" onSubmit={onSearch}>
          <Icon name="search" size={18} className="search-glyph" />
          <input
            type="search"
            aria-label={t('shelf.search.label')}
            placeholder={t('shelf.search.placeholder')}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {search && (
            <button type="button" className="search-clear" aria-label={t('shelf.search.clear')} onClick={clearSearch}>
              <Icon name="close" />
            </button>
          )}
        </form>
      </div>
      <section className="shelf-section" aria-label={queryText ? t('shelf.filterResults') : t('shelf.allBooks')}>
        <div className="shelf-filters">
          <div className="shelf-state-filter" role="group" aria-label={t('shelf.status.label')}>
            <button type="button" className="chip" aria-pressed={!status} onClick={() => go({ status: null }, true)}>
              {t('common.action.viewAll')}
            </button>
            {readingStates.map((state) => (
              <button
                key={state}
                type="button"
                className="chip"
                aria-pressed={status === state}
                onClick={() => go({ status: state }, true)}
              >
                {t(readingLabels[state])}
              </button>
            ))}
          </div>
          {groupLabel ? (
            <button
              type="button"
              className="chip shelf-group-active"
              aria-pressed="true"
              aria-label={t('shelf.group.activeLabel', { group: groupLabel })}
              onClick={() => go({ series: null, tag: null }, true)}
            >
              {groupLabel}
              <Icon name="close" />
            </button>
          ) : (
            <button
              type="button"
              className="chip shelf-group"
              aria-haspopup="dialog"
              onClick={() => setGroupsOpen(true)}
            >
              {t('shelf.group.title')}
            </button>
          )}
        </div>
        <FloatingNotice message={actionError} error />
        <ShelfSourceSearchStrip query={queryText} />
        {!query.isPending && (cards.length > 0 || queryText || filtered) && (
          <div className="shelf-toolbar">
            <span className="shelf-count muted" role="status" aria-live="polite" aria-atomic="true">
              {query.isPlaceholderData
                ? t('custom.refreshing')
                : queryText
                  ? t('custom.found', { query: queryText, count: query.data?.total ?? 0 })
                  : t('shelf.count.total', { count: query.data?.total ?? 0 })}
            </span>
            <Select
              variant="plain"
              className="shelf-sort"
              aria-label={t('shelf.sort.label')}
              value={sort}
              onChange={(event) => onSort(event.currentTarget.value)}
            >
              {SHELF_SORTS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(SORT_LABELS[option.value])}
                </option>
              ))}
            </Select>
          </div>
        )}
        {query.isPending && (
          <>
            <FloatingNotice message={t('shelf.loading')} busy />
            <BookGridSkeleton density={settings.shelfDensity} />
          </>
        )}
        {query.error && (
          <Callout
            tone="error"
            title={t('shelf.loadFailed')}
            action={{ label: t('common.action.retry'), onClick: () => void query.refetch() }}
          >
            {describeError(query.error)}
          </Callout>
        )}
        {query.data && !query.isPlaceholderData && cards.length === 0 && filtered && !queryText && (
          <div className="empty-state collection-empty">
            <Icon name="book" className="empty-glyph" />
            <p>{status ? t('shelf.empty.status', { status: t(readingLabels[status]) }) : t('shelf.empty.group')}</p>
            <p className="muted">{status === 'want' ? t('shelf.empty.wantHint') : t('shelf.empty.groupHint')}</p>
            <div className="empty-actions">
              <button type="button" className="button" onClick={clearFilters}>
                {t('shelf.empty.viewAll')}
              </button>
            </div>
          </div>
        )}
        {query.data && !query.isPlaceholderData && cards.length === 0 && !(filtered && !queryText) && (
          <div className="empty-state collection-empty">
            <Icon name="book" className="empty-glyph" />
            <p>{queryText ? t('shelf.empty.noMatch') : t('shelf.empty.title')}</p>
            <p className="muted">{queryText ? t('shelf.empty.noMatchHint') : t('shelf.empty.hint')}</p>
            <div className="empty-actions">
              {queryText ? (
                <button type="button" className="button" onClick={clearSearch}>
                  {t('shelf.search.clear')}
                </button>
              ) : (
                <>
                  <Link className="button primary" to="/sources">
                    <Icon name="search" size={16} />
                    {t('shelf.empty.findBooks')}
                  </Link>
                  <Link className="button" to={LIBRARY_PATH}>
                    <Icon name="library" size={16} />
                    {t('shelf.empty.openLibrary')}
                  </Link>
                </>
              )}
            </div>
          </div>
        )}
        {cards.length > 0 && (
          <div
            ref={gridRef}
            aria-busy={query.isFetching || undefined}
            className="book-grid"
            data-density={settings.shelfDensity}
            data-show-author={String(settings.shelfShowAuthor)}
            data-show-progress={String(settings.shelfShowProgress)}
          >
            {cards.map((book) => (
              <BookCard
                key={book.id}
                book={book}
                showAuthor={settings.shelfShowAuthor}
                showProgress={settings.shelfShowProgress}
                menu={menuItems(book)}
              />
            ))}
          </div>
        )}
        {query.data && pages > 1 && (
          <Pager
            className="shelf-pager"
            page={Math.min(page, pages)}
            pageCount={pages}
            busy={query.isFetching}
            onGo={(next) => go({ page: next })}
          />
        )}
      </section>
      {settingsOpen && (
        <ShelfSettingsSheet
          settings={settings}
          onPatch={(patch) => {
            void runtime.updateSettings(patch);
          }}
          onClose={() => setSettingsOpen(false)}
          onOpenExternalReader={() => {
            setSettingsOpen(false);
            navigate('/me/opds', { state: { returnTo: '/shelf' } });
          }}
        />
      )}
      {editBook && (
        <BookMetadataSheet
          bookId={editBook}
          onClose={() => setEditBook(null)}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: ['shelf'] })}
        />
      )}
      {coverBook && (
        <ChangeCoverSheet book={coverBook} onClose={() => setCoverBook(null)} onChanged={() => void query.refetch()} />
      )}
      {groupsOpen && (
        <DialogView
          dialog={
            {
              kind: 'pick',
              title: groups.isPending
                ? t('shelf.group.loading')
                : groups.error
                  ? t('shelf.group.failed')
                  : t('shelf.group.title'),
              options: groupOptions,
              resolve: (_value: string | null) => undefined,
            } satisfies Dialog
          }
          destructive=""
          onClose={(answer) => {
            setGroupsOpen(false);
            if (typeof answer !== 'string') return;
            if (answer === '') go({ series: null, tag: null }, true);
            else if (answer.startsWith('series:')) go({ series: answer.slice(7), tag: null }, true);
            else if (answer.startsWith('tag:')) go({ tag: answer.slice(4), series: null }, true);
          }}
        />
      )}
      {removeTarget && (
        <DialogView
          dialog={
            {
              kind: 'confirm',
              title: t('shelf.action.remove'),
              body: t('shelf.remove.body', { title: removeTarget.title || t('common.untitled') }),
              resolve: (_answer: boolean) => undefined,
            } satisfies Dialog
          }
          destructive={t('shelf.action.remove')}
          onClose={(answer) => {
            const target = removeTarget;
            setRemoveTarget(null);
            if (answer === true) void remove(target);
          }}
        />
      )}
    </div>
  );
}
