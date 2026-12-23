import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useSourceShelf } from '../hooks/useSourceShelf.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { describeError } from '../../../api/errors.ts';
import type { SourcePage } from '../../../api/sources.ts';
import { newId } from '../../../core/id.ts';
import { LazyCover } from '../../../ui/lazy-cover.tsx';
import { groupSourceResults, mergePages, sourceChapterLabel } from '../../../ui/source-results.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { Icon } from '../../../ui/icon.tsx';
import {
  defaultPoolOptions,
  sourceCoverUrl,
  sourceExploreLink,
  sourceSearchLink,
  type BridgeSource,
  type SourceSearchRequest,
} from '../source-search-bridge.ts';

const COMPACT_LIMIT = 8;

export function CatalogSourcePanel({
  item,
  query,
  request,
  returnState,
}: {
  item: BridgeSource;
  query: string;
  request: SourceSearchRequest | null;
  returnState: { returnTo: string };
}) {
  useI18n();
  const runtime = useRuntime();
  const { acquiringRefs, bookIdFor, acquireEntry } = useSourceShelf(item.source.id);
  const hasFilters = Boolean(item.source.descriptor?.capabilities.includes('search.filters'));
  const canLoadFilters = hasFilters && typeof runtime.api.sourceFilters === 'function';
  const filtersQuery = useQuery({
    queryKey: ['source-filters', runtime.api.baseUrl, item.source.id],
    queryFn: () => runtime.api.sourceFilters(item.source.id),
    enabled: canLoadFilters,
    staleTime: 300_000,
    retry: false,
  });
  const siteField = filtersQuery.data?.find((field) => field.key === 'site' && field.type === 'select');
  const poolOptions = siteField?.options?.length
    ? siteField.options
    : hasFilters
      ? defaultPoolOptions(item.channel === 'comic' ? '' : 'all')
      : [];
  const defaultPool = siteField?.value !== undefined ? String(siteField.value) : (poolOptions[0]?.value ?? '');
  const [selectedPool, setSelectedPool] = useState<string | null>(null);
  const pool = selectedPool ?? defaultPool;

  const [page, setPage] = useState<SourcePage>();
  const [status, setStatus] = useState<'idle' | 'searching' | 'stopped' | 'complete' | 'error'>('idle');
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const runRef = useRef<AbortController | null>(null);
  const lastSearchedRef = useRef('');

  const stop = useCallback(() => {
    runRef.current?.abort();
    runRef.current = null;
    setStatus((current) => (current === 'searching' ? 'stopped' : current));
  }, []);

  const runSearch = useCallback(
    async (targetQuery: string, targetPool: string) => {
      const trimmed = targetQuery.trim();
      if (!trimmed || typeof runtime.api?.searchSource !== 'function') return;
      runRef.current?.abort();
      const controller = new AbortController();
      runRef.current = controller;
      lastSearchedRef.current = trimmed;
      setPage(undefined);
      setError('');
      setExpanded(false);
      setStatus('searching');
      const filters = hasFilters && targetPool ? { site: targetPool } : {};
      try {
        for await (const next of runtime.api.searchSource(
          item.source.id,
          { query: trimmed, filters, sessionId: newId(), resultLimit: 120 },
          { signal: controller.signal },
        )) {
          if (runRef.current !== controller) return;
          setPage((previous) => mergePages(previous, next));
          if (next.limitReached) break;
        }
        if (runRef.current === controller) {
          setStatus('complete');
        }
      } catch (reason) {
        if (runRef.current === controller) {
          setError(describeError(reason));
          setStatus('error');
        }
      } finally {
        if (runRef.current === controller) runRef.current = null;
      }
    },
    [hasFilters, item.source.id, runtime.api],
  );

  const filtersReady = !canLoadFilters || !filtersQuery.isPending || selectedPool !== null;
  useEffect(() => {
    if (request && filtersReady) void runSearch(request.query, pool);
    return () => {
      runRef.current?.abort();
      runRef.current = null;
    };
  }, [request, pool, filtersReady, runSearch]);

  const groups = useMemo(() => groupSourceResults(page?.items ?? [], true), [page?.items]);
  const visibleGroups = expanded ? groups : groups.slice(0, COMPACT_LIMIT);
  const queryChanged = status !== 'idle' && lastSearchedRef.current !== query.trim();

  return (
    <div className="source-bridge-panel" aria-busy={status === 'searching'}>
      <div className="source-bridge-bar">
        <div className="source-bridge-bar-left">
          {poolOptions.length > 1 && (
            <div
              className="source-bridge-pools"
              role="group"
              aria-label={t('customSources.search.scopeLabel', { source: item.label })}
            >
              {poolOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="source-bridge-pool"
                  aria-pressed={pool === option.value}
                  disabled={status === 'searching'}
                  onClick={() => setSelectedPool(option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {status === 'searching' ? (
            <button type="button" className="source-bridge-action" onClick={stop}>
              {t('sources.search.stop')}
            </button>
          ) : (
            <button
              type="button"
              className="source-bridge-action is-primary"
              onClick={() => void runSearch(query, pool)}
            >
              <Icon name="search" size={14} />
              {queryChanged
                ? t('customSources.search.queryAction', { query: query })
                : status === 'idle'
                  ? t('customSources.search.sourceAction', { source: item.label })
                  : t('sources.search.restart')}
            </button>
          )}
        </div>
        <div className="source-bridge-bar-right">
          {item.browsable && (
            <Link className="source-bridge-link" to={sourceExploreLink(item)} state={returnState}>
              {t('customSources.browse.action')}
              <Icon name="chevron-right" size={16} />
            </Link>
          )}
          <Link className="source-bridge-link" to={sourceSearchLink(item, query)} state={returnState}>
            {t('customSources.search.viewAll')}
            <Icon name="chevron-right" size={16} />
          </Link>
        </div>
      </div>

      {status !== 'idle' && (
        <p className={status === 'error' ? 'source-bridge-status is-error' : 'source-bridge-status'} role="status">
          {status === 'searching'
            ? t('customSources.search.searchingSource', { source: item.label })
            : status === 'stopped'
              ? t('sources.search.state.stopped')
              : status === 'error'
                ? t('customSources.search.failed', { error: error })
                : t('sources.search.state.complete')}
          {page?.batch
            ? t('customSources.search.checkedCount', { completed: page.batch.completed, total: page.batch.total })
            : ''}
          {groups.length > 0 ? t('customSources.search.resultCount', { count: groups.length }) : ''}
        </p>
      )}

      {status === 'complete' && groups.length === 0 && (
        <p className="source-bridge-status">
          {t('customSources.emptyCatalogSearch', { source: item.label, query: lastSearchedRef.current })}
        </p>
      )}

      {visibleGroups.length > 0 && (
        <div className="source-bridge-list">
          {visibleGroups.map((group) => {
            const entry = group.entry;
            const acquiring = acquiringRefs.includes(entry.ref);
            const shelfId = bookIdFor(entry);
            const chapterLabel = sourceChapterLabel(entry);
            const metaParts = [
              entry.authors?.join(' / ') || (item.channel === 'comic' ? '' : t('sources.author.unknown')),
              chapterLabel,
              group.entries.length > 1
                ? t('customSources.search.matchingSourceCount', { count: group.entries.length })
                : entry.sourceName,
            ].filter(Boolean);
            return (
              <article className="source-bridge-row" key={group.key}>
                <div className="source-bridge-row-main">
                  <LazyCover
                    url={sourceCoverUrl(item.source.id, group.entries.find((candidate) => candidate.coverRef) ?? entry)}
                    title={entry.title}
                  />
                  <div className="source-bridge-row-copy">
                    <strong title={entry.title}>{entry.title}</strong>
                    {metaParts.length > 0 && <small title={metaParts.join(' · ')}>{metaParts.join(' · ')}</small>}
                  </div>
                </div>
                {shelfId ? (
                  <Link className="source-bridge-action is-primary" to={`/book/${encodeURIComponent(shelfId)}`}>
                    {t('customSources.shelf.startReading')}
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="source-bridge-action"
                    disabled={acquiring}
                    aria-busy={acquiring}
                    onClick={() => acquireEntry(entry)}
                  >
                    {acquiring ? t('customSources.shelf.adding') : t('sources.action.addToShelf')}
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      {groups.length > COMPACT_LIMIT && !expanded && (
        <div className="source-bridge-pager">
          <button type="button" className="source-bridge-action" onClick={() => setExpanded(true)}>
            {t('customSources.expandResults', { count: groups.length })}
          </button>
        </div>
      )}
    </div>
  );
}
