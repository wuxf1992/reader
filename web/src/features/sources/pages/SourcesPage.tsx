import { formatApiError, formatDateTime, useI18n } from '../../../shared/i18n/index.ts';
import { useSourceShelf } from '../hooks/useSourceShelf.ts';
import { Select } from '../../../ui/select.tsx';
import { describeError } from '../../../api/errors.ts';
import { Icon } from '../../../ui/icon.tsx';
import { Sheet } from '../../../ui/sheet.tsx';
import { ActionMenu } from '../../../ui/action-menu.tsx';
import { notify } from '../../../ui/notifications.ts';
import { LazyCover } from '../../../ui/lazy-cover.tsx';
import { SourceExplore } from '../components/SourceExplore.tsx';
import { sourceCoverUrl } from '../source-search-bridge.ts';
import { Button, Callout, IconTextButton } from '../../../ui/toolkit.tsx';
import { SourcesHeader } from '../components/SourcesHeader.tsx';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ExtensionField, SourceEntry, SourcePage } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { useSources } from '../hooks/sourceQueries.ts';
import { SearchableSelect } from '../../../ui/searchable-select.tsx';
import {
  mergePages,
  groupSourceResults,
  sourceChapterCount,
  sourceChapterLabel,
  withChapterCount,
} from '../../../ui/source-results.ts';
import { SourceBookDetailSheet } from '../components/SourceBookDetailSheet.tsx';
import { CatalogFeedback } from '../../../ui/catalog-feedback.tsx';
import { SourceManagement } from '../components/SourceManagement.tsx';
import { PluginManager } from '../components/PluginManager.tsx';
import { newId } from '../../../core/id.ts';

type SourceTab = 'search' | 'explore' | 'sources' | 'updates' | 'plugins';
const SOURCE_TABS: SourceTab[] = ['search', 'explore', 'sources', 'updates', 'plugins'];
type SearchState = 'idle' | 'searching' | 'stopped' | 'complete' | 'error' | 'limited';

export function SourcesPage() {
  const runtime = useRuntime();
  const navigate = useNavigate();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  // /sources/plugins opens the hub on its 插件管理 tab.
  // The tab is part of the URL (?tab=), so back from a source's editor or a reload
  // returns to it; /sources/plugins stays the plugins tab's own address.
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const pluginsPath = location.pathname === '/sources/plugins';
  const requested = params.get('tab') as SourceTab | null;
  const tab: SourceTab = requested && SOURCE_TABS.includes(requested) ? requested : pluginsPath ? 'plugins' : 'search';
  const setTab = (next: SourceTab) =>
    setParams(
      (previous) => {
        const merged = new URLSearchParams(previous);
        if (next === 'search' && !pluginsPath) merged.delete('tab');
        else merged.set('tab', next);
        return merged;
      },
      { replace: true, state: location.state },
    );
  // A link may name the source and the keyword (?source=&q=): 书库's search arrives this way.
  const [sourceId, setSourceId] = useState(() => params.get('source') ?? '');
  const linkedQuery = useRef(params.get('q')?.trim() ?? '');
  const [keyword, setKeyword] = useState('');
  const [catalogPage, setCatalogPage] = useState<SourcePage>();
  const [catalogError, setCatalogError] = useState('');
  const [catalogBusy, setCatalogBusy] = useState(false);
  const [catalogFilters, setCatalogFilters] = useState<Record<string, string>>({});
  const [detail, setDetail] = useState<SourceEntry | null>(null);
  const updateChapterCount = useCallback(
    (ref: string, count: number) => setCatalogPage((previous) => withChapterCount(previous, ref, count)),
    [],
  );
  const [searchState, setSearchState] = useState<SearchState>('idle');
  const [resultGroupKey, setResultGroupKey] = useState<string | null>(null);
  const [resultGroupQuery, setResultGroupQuery] = useState('');
  const [acquired, setAcquired] = useState<{ id: string; ref: string; title: string } | null>(null);
  const searchSession = useRef<string | null>(null);
  const searchRequest = useRef<{ query: string; filters: Record<string, string> } | null>(null);
  const searchRun = useRef<AbortController | null>(null);
  const catalogEpoch = useRef(0);
  const sources = useSources();
  const subscriptions = useQuery({
    queryKey: ['subscriptions', runtime.api.baseUrl],
    queryFn: () => runtime.api.subscriptions(),
    enabled: tab === 'updates',
  });
  const [busy, setBusy] = useState<string | null>(null);
  const enabledSources = (sources.data ?? []).filter(
    (source) => source.enabled && source.descriptor?.capabilities.length,
  );
  // `local` names the built-in library whatever id an old database gave it; an id that is not an enabled source falls back to the default.
  const selectedSourceId =
    (
      enabledSources.find((source) => source.id === sourceId) ??
      (sourceId === 'local' ? enabledSources.find((source) => source.pluginId === 'reader.local') : undefined) ??
      enabledSources.find((source) => source.isDefault) ??
      enabledSources[0]
    )?.id ?? '';
  const selectedSource = enabledSources.find((source) => source.id === selectedSourceId);
  const sourceFilters = useQuery({
    queryKey: ['source-filters', runtime.api.baseUrl, selectedSourceId],
    queryFn: () => runtime.api.sourceFilters(selectedSourceId),
    enabled: !!selectedSourceId && !!selectedSource?.descriptor?.capabilities.includes('search.filters'),
  });
  const detailQuery = useQuery({
    queryKey: ['source-detail', runtime.api.baseUrl, selectedSourceId, detail?.ref],
    queryFn: () => runtime.api.sourceDetail(selectedSourceId, detail!.ref),
    enabled: !!detail,
  });
  const {
    bookIdFor,
    acquireEntry,
    acquiring,
    busyId: removingBookId,
    changeShelf,
  } = useSourceShelf(selectedSourceId, (entry, id) => {
    notify(t('customSources.shelf.added', { title: entry.title }), { kind: 'success' });
    setAcquired({ id, ref: entry.ref, title: entry.title });
  });
  const hasChapters = !!selectedSource?.descriptor?.capabilities.includes('content.manifest');
  const grouped =
    searchState !== 'idle' && !(selectedSource?.descriptor?.builtin && selectedSource.sourceType === 'local');
  const results = groupSourceResults(catalogPage?.items ?? [], grouped);
  const activeGroup = results.find((group) => group.key === resultGroupKey);
  const canResume =
    !!searchSession.current &&
    !!searchRequest.current &&
    searchState !== 'limited' &&
    !!(catalogPage?.nextCursor || searchState === 'stopped' || searchState === 'error') &&
    keyword.trim() === searchRequest.current.query &&
    JSON.stringify(catalogFilters) === JSON.stringify(searchRequest.current.filters);
  const resume = canResume && (searchState === 'stopped' || searchState === 'error');
  const filterOptions = (field: ExtensionField) => {
    const parent = catalogFilters[field.changeAction ?? field.dependsOn ?? ''];
    return (field.options ?? []).filter(
      (option) => !parent || !option.parentValues || option.parentValues.includes(parent),
    );
  };
  useEffect(() => {
    if (selectedSourceId && sourceId !== selectedSourceId) setSourceId(selectedSourceId);
  }, [selectedSourceId, sourceId]);
  const stopSearch = () => {
    searchRun.current?.abort();
    searchRun.current = null;
    setCatalogBusy(false);
    setSearchState('stopped');
  };
  const searchSources = async (append = false, linked?: string) => {
    const request = append
      ? searchRequest.current
      : { query: linked ?? keyword.trim(), filters: linked ? {} : { ...catalogFilters } };
    if (!request?.query || !selectedSource || catalogBusy || (append && !canResume)) return;
    let run: AbortController | null = null;
    const current = () => searchRun.current === run;
    setCatalogBusy(true);
    setCatalogError('');
    setSearchState('searching');
    try {
      run = new AbortController();
      searchRun.current = run;
      ++catalogEpoch.current;
      if (!append) {
        setCatalogPage(undefined);
        searchSession.current = newId();
        setAcquired(null);
        setResultGroupKey(null);
      }
      searchRequest.current = request;
      for await (const page of runtime.api.searchSource(
        selectedSource.id,
        {
          ...request,
          sessionId: searchSession.current!,
          ...(append && catalogPage?.nextCursor ? { cursor: catalogPage.nextCursor } : {}),
          resultLimit: 10000,
        },
        { signal: run.signal },
      )) {
        if (!current()) return;
        setCatalogPage((previous) => mergePages(previous, page));
        if (page.limitReached) {
          setSearchState('limited');
          break;
        }
      }
      if (current()) setSearchState((previous) => (previous === 'limited' ? previous : 'complete'));
    } catch (reason) {
      if (current()) {
        setCatalogError(reason instanceof Error ? formatApiError(reason) : t('sources.search.failedKept'));
        setSearchState('error');
      }
    } finally {
      if (current()) {
        searchRun.current = null;
        setCatalogBusy(false);
      }
    }
  };
  const mutateSubscription = async (id: string, patch?: { enabled?: boolean; intervalMinutes?: number }) => {
    setBusy(id);
    try {
      if (patch) await runtime.api.configureSubscription(id, patch);
      else await runtime.api.refreshPublication(id);
      await queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      notify(
        patch
          ? patch.enabled === undefined
            ? t('customSources.updates.intervalUpdated')
            : patch.enabled
              ? t('customSources.updates.enabled')
              : t('customSources.updates.disabled')
          : t('customSources.updates.checked'),
        { kind: 'success' },
      );
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('customSources.updates.actionFailed'), {
        kind: 'error',
      });
    } finally {
      setBusy(null);
    }
  };
  const updateSource = async (id: string, patch: { enabled?: boolean; isDefault?: boolean }) => {
    setBusy(id);
    try {
      await runtime.api.saveSource(id, patch);
      await sources.refetch();
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('customSources.editor.updateFailed'), {
        kind: 'error',
      });
    } finally {
      setBusy(null);
    }
  };
  useEffect(() => {
    ++catalogEpoch.current;
    searchRun.current?.abort();
    searchRun.current = null;
    setAcquired(null);
    setCatalogBusy(false);
    setCatalogPage(undefined);
    setCatalogError('');
    setCatalogFilters({});
    setDetail(null);
    searchSession.current = null;
    setSearchState('idle');
    setKeyword('');
    setResultGroupKey(null);
    setResultGroupQuery('');
    searchRequest.current = null;
    return () => {
      ++catalogEpoch.current;
      searchRun.current?.abort();
      searchRun.current = null;
    };
  }, [selectedSourceId]);
  useEffect(() => {
    if (detail && detailQuery.data) setDetail({ ...detail, ...detailQuery.data });
  }, [detailQuery.data]);
  // After the reset above: a linked keyword is searched once, on the source it arrived for.
  useEffect(() => {
    const query = linkedQuery.current;
    if (!query || !selectedSource || tab !== 'search') return;
    linkedQuery.current = '';
    setKeyword(query);
    void searchSources(false, query);
  }, [selectedSourceId]);

  const exploreSources = enabledSources.filter(
    (source) =>
      source.descriptor?.capabilities.includes('browse') ||
      source.descriptor?.capabilities.includes('acquire.file') ||
      source.descriptor?.capabilities.includes('acquire.chapters'),
  );
  const tabList = [
    ['search', t('sources.tab.search')],
    ...(exploreSources.length || tab === 'explore' ? [['explore', t('customSources.browse.action')]] : []),
    ['sources', t('customSources.management.title')],
    ['updates', t('sources.tab.updates')],
    ...(admin ? [['plugins', t('sources.tab.plugins')]] : []),
  ] as Array<[SourceTab, string]>;
  return (
    <div className="sources-screen sources-hub">
      <SourcesHeader title={t('sources.hub.title')} backTo="/shelf" />
      <nav className="sources-tabs" role="tablist" aria-label={t('sources.hub.tabsLabel')}>
        {tabList.map(([id, label], index) => (
          <button
            key={id}
            id={`sources-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls="sources-panel"
            tabIndex={tab === id ? 0 : -1}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              // Arrow keys move between tabs, one tab stop for the whole row (WAI-ARIA tabs).
              const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
              const target =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabList.length - 1
                    : step
                      ? (index + step + tabList.length) % tabList.length
                      : -1;
              if (target < 0) return;
              event.preventDefault();
              const next = tabList[target]![0];
              setTab(next);
              document.getElementById(`sources-tab-${next}`)?.focus();
            }}
          >
            {label}
            {id === 'updates' && (subscriptions.data ?? []).some((item) => item.newChapters > 0) && (
              <span className="sources-tab-dot" aria-label={t('sources.hub.hasUpdates')} />
            )}
          </button>
        ))}
      </nav>
      <main className="sources-body" role="tabpanel" id="sources-panel" aria-labelledby={`sources-tab-${tab}`}>
        {tab === 'search' && (
          <>
            <section className="sources-card source-picker">
              {/* The tab already says 搜书; with no source there is nothing to pick, so no disabled picker either. */}
              {enabledSources.length > 0 && (
                <SearchableSelect
                  label={t('sources.pickSource')}
                  value={selectedSourceId}
                  options={enabledSources.map((source) => ({
                    value: source.id,
                    label: source.name + (source.isDefault ? t('sources.defaultSuffix') : ''),
                  }))}
                  onChange={setSourceId}
                />
              )}
              {!selectedSourceId && (
                <p className="muted">
                  {enabledSources.length
                    ? t('sources.search.pickFirst')
                    : sources.isPending
                      ? t('sources.search.readingSources')
                      : t('sources.search.noSources')}
                </p>
              )}
              {/* An empty state names its way out: the fix for "no source" lives on the next tab. */}
              {!selectedSourceId && !enabledSources.length && !sources.isPending && (
                <IconTextButton
                  className="primary source-picker-cta"
                  icon="plus"
                  label={t('customSources.management.open')}
                  onClick={() => setTab('sources')}
                />
              )}
            </section>
            {selectedSource && (
              <section className="sources-card source-catalog">
                <h2>{t('sources.search.label')}</h2>
                {catalogError && (
                  <Callout tone="error" onDismiss={() => setCatalogError('')}>
                    {catalogError}
                  </Callout>
                )}
                {selectedSource.descriptor?.capabilities.includes('search') && (
                  <form
                    className="sources-search"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void searchSources(resume);
                    }}
                  >
                    {sourceFilters.data
                      ?.filter((field) => field.type === 'select')
                      .map((field) => (
                        <SearchableSelect
                          key={field.key}
                          label={field.label}
                          value={catalogFilters[field.key] ?? ''}
                          disabled={catalogBusy}
                          options={filterOptions(field)}
                          onChange={(value) =>
                            setCatalogFilters((previous) => {
                              const next = { ...previous, [field.key]: value };
                              for (const dependent of sourceFilters.data ?? []) {
                                if (
                                  (dependent.changeAction ?? dependent.dependsOn) === field.key &&
                                  !dependent.options?.some(
                                    (option) =>
                                      option.value === next[dependent.key] &&
                                      (!option.parentValues || !value || option.parentValues.includes(value)),
                                  )
                                )
                                  next[dependent.key] = '';
                              }
                              return next;
                            })
                          }
                        />
                      ))}
                    <label className="source-keyword">
                      {t('sources.search.label')}
                      <input
                        type="search"
                        placeholder={t('sources.search.placeholder')}
                        required
                        disabled={catalogBusy}
                        value={keyword}
                        onChange={(event) => setKeyword(event.currentTarget.value)}
                      />
                    </label>
                    {searchState === 'searching' ? (
                      <button className="button search-stop" type="button" onClick={stopSearch}>
                        {t('sources.search.stop')}
                      </button>
                    ) : (
                      <div className="search-split">
                        <button className="button primary" type="submit" disabled={catalogBusy}>
                          <Icon name="search" size={16} />
                          {resume ? t('sources.search.resume') : t('sources.search.submit')}
                        </button>
                        {searchRequest.current && (
                          <ActionMenu
                            className="button primary search-menu-toggle"
                            label={t('sources.search.options')}
                            items={[
                              {
                                label: t('sources.search.resume'),
                                description: t('sources.search.resumeHint'),
                                disabled: !canResume,
                                onSelect: () => void searchSources(true),
                              },
                              {
                                label: t('sources.search.restart'),
                                description: t('sources.search.restartHint'),
                                onSelect: () => void searchSources(false),
                              },
                            ]}
                          />
                        )}
                      </div>
                    )}
                  </form>
                )}
                {searchState !== 'idle' && (
                  <div className="search-progress" role="status">
                    <span>
                      {t(`sources.search.state.${searchState}`)}
                      {catalogPage?.batch
                        ? ' · ' +
                          t('sources.search.checked', {
                            completed: catalogPage.batch.completed,
                            total: catalogPage.batch.total,
                          })
                        : ''}{' '}
                      {t('sources.search.found', { count: results.length })}
                    </span>
                    {catalogPage?.batch && (
                      <progress
                        aria-label={t('sources.search.progress')}
                        max={Math.max(1, catalogPage.batch.total)}
                        value={catalogPage.batch.completed}
                      />
                    )}
                  </div>
                )}
                {catalogPage && grouped && (
                  <label className="catalog-group-filter">
                    {t('sources.search.groupFilter')}
                    <input
                      type="search"
                      placeholder={t('sources.search.groupFilterPlaceholder')}
                      value={resultGroupQuery}
                      onChange={(event) => setResultGroupQuery(event.currentTarget.value)}
                    />
                  </label>
                )}
                {catalogPage && (
                  <CatalogFeedback
                    page={catalogPage}
                    count={results.length}
                    merged={searchState !== 'idle'}
                    searching={searchState === 'searching'}
                  />
                )}
                {catalogBusy && !catalogPage && (
                  <FloatingNotice
                    message={
                      searchState === 'searching'
                        ? t('common.search.searchingBooks')
                        : t('sources.search.loadingCatalog')
                    }
                    busy
                  />
                )}
                {catalogPage && (
                  <div className="source-results">
                    {results
                      .filter((group) => {
                        const q = resultGroupQuery.trim().toLocaleLowerCase();
                        return (
                          !q ||
                          group.entry.title.toLocaleLowerCase().includes(q) ||
                          group.entry.authors?.some((author) => author.toLocaleLowerCase().includes(q))
                        );
                      })
                      .map((group) => (
                        <article className="sources-row catalog-book" key={group.key}>
                          <div className="catalog-book-main">
                            <LazyCover
                              url={sourceCoverUrl(
                                selectedSourceId,
                                group.entries.find((entry) => entry.coverRef) ?? group.entry,
                              )}
                              title={group.entry.title}
                            />
                            <div>
                              <strong>{group.entry.title}</strong>
                              <small>{group.entry.authors?.join(' / ') || t('sources.author.unknown')}</small>
                              {hasChapters && (
                                <small>
                                  {sourceChapterLabel(
                                    group.entries.find((entry) => sourceChapterCount(entry) !== undefined) ??
                                      group.entry,
                                  )}
                                </small>
                              )}
                              {!grouped && group.entry.description && (
                                <p className="source-description">{group.entry.description}</p>
                              )}
                            </div>
                          </div>
                          {grouped ? (
                            <button
                              className="button catalog-source-count"
                              type="button"
                              onClick={() => setResultGroupKey(group.key)}
                            >
                              <span>{t('sources.search.sourceCount', { count: group.entries.length })}</span>
                              <Icon name="chevron-right" size={16} />
                            </button>
                          ) : (
                            <div className="sources-actions">
                              <button className="button" type="button" onClick={() => setDetail(group.entry)}>
                                {t('sources.action.details')}
                              </button>
                              {(() => {
                                const shelfBookId = bookIdFor(group.entry);
                                if (shelfBookId) {
                                  return (
                                    <button
                                      className="button primary"
                                      type="button"
                                      onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}
                                    >
                                      {t('sources.action.read')}
                                    </button>
                                  );
                                }
                                return (
                                  group.entry.options?.length
                                    ? group.entry.options
                                    : [{ id: '', label: t('sources.action.addToShelf') }]
                                ).map((option) => (
                                  <button
                                    className="button primary"
                                    type="button"
                                    key={option.id}
                                    disabled={option.available === false || acquiring}
                                    onClick={() => acquireEntry(group.entry, option.id)}
                                  >
                                    {option.label}
                                  </button>
                                ));
                              })()}
                            </div>
                          )}
                        </article>
                      ))}
                  </div>
                )}
                {catalogPage && !catalogBusy && !catalogPage.items.length && (
                  <div className="catalog-empty">
                    <strong>{t('sources.search.noResults')}</strong>
                    <p>{t('sources.search.noResultsHint')}</p>
                  </div>
                )}
                {searchState === 'complete' && catalogPage?.nextCursor && (
                  <div className="catalog-pagination">
                    <button
                      className="button"
                      type="button"
                      disabled={!canResume}
                      onClick={() => void searchSources(true)}
                    >
                      {t('sources.search.loadMore')}
                    </button>
                  </div>
                )}
                {acquired && (
                  <button
                    className="button"
                    type="button"
                    onClick={() => navigate(`/book/${encodeURIComponent(acquired.id)}`)}
                  >
                    {t('sources.search.readTitle', { title: acquired.title })}
                  </button>
                )}
              </section>
            )}
          </>
        )}
        {tab === 'explore' && <SourceExplore sources={exploreSources} />}
        {tab === 'sources' && (
          <>
            {sources.isPending && <FloatingNotice message={t('customSources.management.loadingSources')} busy />}
            {sources.error && <p className="notice error">{describeError(sources.error)}</p>}
            {sources.isSuccess && (
              <SourceManagement
                sources={sources.data}
                admin={admin}
                busy={busy}
                onUpdate={(id, patch) => void updateSource(id, patch)}
              />
            )}
          </>
        )}
        {tab === 'updates' && (
          <section className="sources-card">
            <h2>{t('sources.tab.updates')}</h2>
            <p className="notice">{t('sources.updates.notice')}</p>
            {subscriptions.isPending && <FloatingNotice message={t('sources.updates.loading')} busy />}
            {subscriptions.error && (
              <Callout tone="error">
                {describeError(subscriptions.error)}
                <button className="button" type="button" onClick={() => void subscriptions.refetch()}>
                  {t('mediaAdmin.folders.reload')}
                </button>
              </Callout>
            )}
            {subscriptions.isSuccess && !subscriptions.data.length && <p>{t('sources.updates.empty')}</p>}
            {(subscriptions.data ?? []).map((item) => (
              <article className="sources-row" key={item.bookId}>
                <div>
                  <strong>{item.title}</strong>
                  <small>
                    {item.newChapters ? t('sources.updates.newChapters', { count: item.newChapters }) : ''}
                    {t('sources.updates.lastSuccess', {
                      time: item.lastSuccessAt ? formatDateTime(item.lastSuccessAt) : t('sources.updates.neverChecked'),
                    })}
                  </small>
                  <small>
                    {item.enabled
                      ? t('sources.updates.nextCheck', { time: formatDateTime(item.nextCheckAt) })
                      : t('sources.updates.off')}
                    {item.lastError ? t('sources.updates.lastError', { error: item.lastError }) : ''}
                  </small>
                </div>
                <div className="sources-actions">
                  <label className="source-interval">
                    {t('sources.updates.interval')}
                    <Select
                      aria-label={t('sources.updates.intervalLabel', { title: item.title })}
                      value={item.intervalMinutes}
                      disabled={!!busy}
                      onChange={(event) =>
                        void mutateSubscription(item.bookId, { intervalMinutes: Number(event.currentTarget.value) })
                      }
                    >
                      <option value="15">{t('sources.updates.interval.15m')}</option>
                      <option value="60">{t('sources.updates.interval.1h')}</option>
                      <option value="360">{t('sources.updates.interval.6h')}</option>
                      <option value="1440">{t('sources.updates.interval.1d')}</option>
                    </Select>
                  </label>
                  <button
                    className="button"
                    type="button"
                    disabled={!!busy}
                    onClick={() => void mutateSubscription(item.bookId, { enabled: !item.enabled })}
                  >
                    {item.enabled ? t('sources.updates.turnOff') : t('sources.updates.turnOn')}
                  </button>
                  <button
                    className="button"
                    type="button"
                    disabled={!!busy}
                    onClick={() => void mutateSubscription(item.bookId)}
                  >
                    {t('sources.updates.checkNow')}
                  </button>
                  <Link className="button" to={'/book/' + encodeURIComponent(item.bookId)}>
                    {t('sources.action.read')}
                  </Link>
                </div>
              </article>
            ))}
          </section>
        )}
        {tab === 'plugins' &&
          (admin ? <PluginManager /> : <Callout tone="warning">{t('sources.plugins.adminOnly')}</Callout>)}
      </main>
      {activeGroup && (
        <Sheet onClose={() => setResultGroupKey(null)} title={t('sources.search.groupSheetTitle')}>
          <div className="sheet-form">
            <p>
              {t('customSources.groupSummary', { title: activeGroup.entry.title, count: activeGroup.entries.length })}
            </p>
            {activeGroup.entries.map((entry) => {
              const option = entry.options?.[0];
              const shelfBookId = bookIdFor(entry);
              return (
                <article className="catalog-source-item" key={entry.ref}>
                  <div>
                    <strong>{entry.sourceName ?? selectedSource?.name}</strong>
                    <p className="source-description">
                      {hasChapters && <>{sourceChapterLabel(entry)} · </>}
                      {t('customSources.latestChapter', { chapter: entry.latestChapter || t('sources.search.noInfo') })}
                    </p>
                  </div>
                  <div className="sources-actions">
                    <Button className="button" onClick={() => setDetail(entry)}>
                      {t('sources.action.details')}
                    </Button>
                    {shelfBookId ? (
                      <Button className="primary" onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}>
                        {t('stats.kind.reading')}
                      </Button>
                    ) : (
                      <Button
                        className="primary"
                        disabled={option?.available === false || acquiring}
                        onClick={() => acquireEntry(entry, option?.id)}
                      >
                        {option?.label ?? t('sources.action.addToShelf')}
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </Sheet>
      )}
      {detail && (
        <SourceBookDetailSheet
          detail={detail}
          sourceId={selectedSourceId}
          sourceName={selectedSource?.name}
          publicationId={bookIdFor(detail)}
          removing={removingBookId !== null}
          onRead={(id) => navigate('/book/' + encodeURIComponent(id))}
          onGoToShelf={() => navigate('/shelf')}
          onRemoveFromShelf={async (entry, id) => {
            if (await changeShelf(id, 'remove', entry))
              setAcquired((previous) => (previous?.id === id ? null : previous));
          }}
          canPreview={hasChapters && !detailQuery.isFetching}
          onChapterCount={updateChapterCount}
          pending={detailQuery.isPending}
          error={detailQuery.error}
          acquiring={acquiring}
          onAcquire={acquireEntry}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}
