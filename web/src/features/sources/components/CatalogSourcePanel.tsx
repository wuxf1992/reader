import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';
import { describeError } from '../../../api/errors.ts';
import type { SourceEntry, SourcePage } from '../../../api/sources.ts';
import { newId } from '../../../core/id.ts';
import { LazyCover } from '../../../ui/lazy-cover.tsx';
import { notify } from '../../../ui/notifications.ts';
import { groupSourceResults, mergePages, sourceChapterLabel } from '../../../ui/source-results.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { Icon } from '../../../ui/icon.tsx';
import {
  defaultPoolOptions,
  sourceExploreLink,
  sourceSearchLink,
  type BridgeSource,
  type SourceSearchRequest,
} from '../source-search-bridge.ts';

const COMPACT_LIMIT = 8;

const sourceCoverUrl = (sourceId: string, entry: SourceEntry) =>
  entry.coverRef
    ? `/api/v1/sources/${encodeURIComponent(sourceId)}/cover?entryRef=${encodeURIComponent(entry.ref)}&coverRef=${encodeURIComponent(entry.coverRef)}`
    : null;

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
  const runtime = useRuntime();
  const queryClient = useQueryClient();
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
  const [acquiredMap, setAcquiredMap] = useState<Record<string, string>>({});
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

  type AcquisitionRequest = { ref: string; title: string };
  const acquisitionKey = ['source-bridge-acquire', runtime.api.baseUrl, item.source.id];
  const acquiringRefs = useMutationState({
    filters: { mutationKey: acquisitionKey, exact: true, status: 'pending' },
    select: (mutation) => (mutation.state.variables as AcquisitionRequest).ref,
  });
  const acquire = useMutation({
    mutationKey: acquisitionKey,
    mutationFn: ({ ref }: AcquisitionRequest) => runtime.api.acquireSource(item.source.id, ref),
    onSuccess: (result, { ref, title }) => {
      if (result.kind === 'action-required') {
        notify(result.action?.label ?? '请先完成授权', { kind: 'error' });
      } else if (result.publicationId) {
        const publicationId = result.publicationId;
        setAcquiredMap((previous) => ({ ...previous, [ref]: publicationId }));
        void queryClient.invalidateQueries({ queryKey: ['shelf'] });
        void queryClient.invalidateQueries({ queryKey: ['search', 'books'] });
        notify(`《${title}》已加入书架`, { kind: 'success' });
      }
    },
    onError: (reason) => notify(describeError(reason), { kind: 'error' }),
  });

  const groups = useMemo(() => groupSourceResults(page?.items ?? [], true), [page?.items]);
  const visibleGroups = expanded ? groups : groups.slice(0, COMPACT_LIMIT);
  const queryChanged = status !== 'idle' && lastSearchedRef.current !== query.trim();

  return (
    <div className="source-bridge-panel" aria-busy={status === 'searching'}>
      <div className="source-bridge-bar">
        <div className="source-bridge-bar-left">
          {poolOptions.length > 1 && (
            <div className="source-bridge-pools" role="group" aria-label={`${item.label}搜索范围`}>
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
              停止搜索
            </button>
          ) : (
            <button
              type="button"
              className="source-bridge-action is-primary"
              onClick={() => void runSearch(query, pool)}
            >
              <Icon name="search" size={14} />
              {queryChanged ? `搜索「${query}」` : status === 'idle' ? `搜索${item.label}` : '重新搜索'}
            </button>
          )}
        </div>
        <div className="source-bridge-bar-right">
          {item.browsable && (
            <Link className="source-bridge-link" to={sourceExploreLink(item)} state={returnState}>
              浏览
              <Icon name="chevron-right" size={16} />
            </Link>
          )}
          <Link className="source-bridge-link" to={sourceSearchLink(item, query)} state={returnState}>
            在书源页查看全部
            <Icon name="chevron-right" size={16} />
          </Link>
        </div>
      </div>

      {status !== 'idle' && (
        <p className={status === 'error' ? 'source-bridge-status is-error' : 'source-bridge-status'} role="status">
          {status === 'searching'
            ? `正在搜索${item.label}`
            : status === 'stopped'
              ? '已停止搜索'
              : status === 'error'
                ? `搜索失败：${error}`
                : '搜索完成'}
          {page?.batch ? ` · 已检查 ${page.batch.completed} / ${page.batch.total} 个来源` : ''}
          {groups.length > 0 ? ` · 已找到 ${groups.length} 项` : ''}
        </p>
      )}

      {status === 'complete' && groups.length === 0 && (
        <p className="source-bridge-status">
          在{item.label}的当前来源里没有找到「{lastSearchedRef.current}」，可切换备用源或前往书源页尝试。
        </p>
      )}

      {visibleGroups.length > 0 && (
        <div className="source-bridge-list">
          {visibleGroups.map((group) => {
            const entry = group.entry;
            const acquiring = acquiringRefs.includes(entry.ref);
            const shelfId = acquiredMap[entry.ref] ?? entry.shelfBookId ?? entry.metadata?.publicationId;
            const chapterLabel = sourceChapterLabel(entry);
            const metaParts = [
              entry.authors?.join(' / ') || (item.channel === 'comic' ? '' : '作者未知'),
              chapterLabel,
              group.entries.length > 1 ? `${group.entries.length} 个来源` : entry.sourceName,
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
                    开始阅读
                  </Link>
                ) : (
                  <button
                    type="button"
                    className="source-bridge-action"
                    disabled={acquiring}
                    aria-busy={acquiring}
                    onClick={() => acquire.mutate({ ref: entry.ref, title: entry.title })}
                  >
                    {acquiring ? '加入中…' : '加入书架'}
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
            展开更多（共 {groups.length} 项）
          </button>
        </div>
      )}
    </div>
  );
}
