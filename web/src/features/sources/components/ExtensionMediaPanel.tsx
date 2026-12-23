import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { describeError } from '../../../api/errors.ts';
import type { ExtensionForm, ExtensionPage } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { Icon } from '../../../ui/icon.tsx';
import {
  defaultPoolOptions,
  extractExtensionSearchView,
  sourceExploreLink,
  sourceSearchLink,
  type BridgeSource,
  type SourceSearchRequest,
} from '../source-search-bridge.ts';
import { SourcePlaybackPlayer } from './SourcePlaybackPlayer.tsx';

export function ExtensionMediaPanel({
  item,
  query,
  autoSearch,
  request,
  returnState,
}: {
  item: BridgeSource;
  query: string;
  autoSearch: boolean;
  request: SourceSearchRequest | null;
  returnState: { returnTo: string };
}) {
  useI18n();
  const runtime = useRuntime();
  const [pool, setPool] = useState('');
  const [searchPage, setSearchPage] = useState<ExtensionPage | null>(null);
  const [episodesPage, setEpisodesPage] = useState<ExtensionPage | null>(null);
  const [playback, setPlayback] = useState<ExtensionPage['playback']>();
  const [activeEpisodeKey, setActiveEpisodeKey] = useState('');
  const [busy, setBusy] = useState<'idle' | 'search' | 'episodes' | 'play'>('idle');
  const [error, setError] = useState('');
  const seqRef = useRef(0);
  const lastQueryRef = useRef('');

  const pageId = item.pageId!;

  const runSearch = useCallback(
    async (targetQuery: string, targetPool: string) => {
      const trimmed = targetQuery.trim();
      if (!trimmed || typeof runtime.api?.sourcePage !== 'function') return;
      const seq = ++seqRef.current;
      lastQueryRef.current = trimmed;
      setBusy('search');
      setError('');
      setSearchPage(null);
      setEpisodesPage(null);
      setPlayback(undefined);
      setActiveEpisodeKey('');
      try {
        const next = await runtime.api.sourcePage(item.source.id, pageId, 'search', {
          query: trimmed,
          site: targetPool,
        });
        if (seqRef.current !== seq) return;
        setSearchPage(next);
      } catch (reason) {
        if (seqRef.current !== seq) return;
        setError(describeError(reason));
      } finally {
        if (seqRef.current === seq) setBusy('idle');
      }
    },
    [item.source.id, pageId, runtime.api],
  );

  const runFormAction = useCallback(
    async (form: ExtensionForm, mode: 'episodes' | 'play', episodeKey?: string) => {
      if (typeof runtime.api?.sourcePage !== 'function') return;
      const seq = ++seqRef.current;
      setBusy(mode);
      setError('');
      try {
        const next = await runtime.api.sourcePage(item.source.id, pageId, form.id, form.values ?? {});
        if (seqRef.current !== seq) return;
        setEpisodesPage(next);
        if (next.playback) {
          setPlayback(next.playback);
          if (episodeKey) setActiveEpisodeKey(episodeKey);
        }
      } catch (reason) {
        if (seqRef.current !== seq) return;
        setError(describeError(reason));
      } finally {
        if (seqRef.current === seq) setBusy('idle');
      }
    },
    [item.source.id, pageId, runtime.api],
  );

  useEffect(() => {
    if (request) void runSearch(request.query, pool);
    return () => {
      seqRef.current += 1;
    };
  }, [request, pool, runSearch]);

  const activePage = episodesPage ?? searchPage;
  const view = activePage ? extractExtensionSearchView(activePage, pool) : null;
  const poolOptions = view?.poolOptions ?? defaultPoolOptions();
  const queryChanged = !autoSearch && searchPage !== null && lastQueryRef.current !== query.trim();

  return (
    <div className="source-bridge-panel" aria-busy={busy !== 'idle'}>
      <div className="source-bridge-bar">
        <div className="source-bridge-bar-left">
          <div
            className="source-bridge-pools"
            role="group"
            aria-label={t('customSources.search.poolLabel', { source: item.label })}
          >
            {poolOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                className="source-bridge-pool"
                aria-pressed={pool === option.value}
                disabled={busy !== 'idle'}
                onClick={() => setPool(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="source-bridge-action is-primary"
            disabled={busy !== 'idle' || !query.trim()}
            onClick={() => void runSearch(query, pool)}
          >
            <Icon name="search" size={14} />
            {busy === 'search'
              ? t('sources.catalog.searching')
              : queryChanged
                ? t('customSources.search.queryAction', { query: query })
                : searchPage
                  ? t('sources.search.restart')
                  : t('customSources.search.sourceAction', { source: item.label })}
          </button>
        </div>
        <div className="source-bridge-bar-right">
          <Link className="source-bridge-link" to={sourceExploreLink(item)} state={returnState}>
            {t('customSources.browse.action')}
            <Icon name="chevron-right" size={16} />
          </Link>
          <Link className="source-bridge-link" to={sourceSearchLink(item, query, pool)} state={returnState}>
            {t('customSources.playback.fullPlayer')}
            <Icon name="chevron-right" size={16} />
          </Link>
        </div>
      </div>

      {playback && (
        <SourcePlaybackPlayer
          key={playback.path}
          playback={playback}
          baseUrl={runtime.api.baseUrl}
          compactAudio={
            playback.kind === 'audio' ||
            ((item.channel === 'audiobook' || item.channel === 'music') && playback.kind !== 'hls')
          }
        />
      )}

      {busy !== 'idle' && (
        <p className="source-bridge-status" role="status">
          {busy === 'search'
            ? t('customSources.search.searchingSourcePending', { source: item.label })
            : busy === 'episodes'
              ? t('customSources.playback.loadingEpisodes')
              : t('customSources.playback.resolvingAddress')}
        </p>
      )}

      {error && (
        <p className="source-bridge-status is-error" role="alert">
          {error}
        </p>
      )}

      {view?.notice && !error && (
        <p
          className={view.noticeKind === 'error' ? 'source-bridge-status is-error' : 'source-bridge-status'}
          role="status"
        >
          {view.notice}
        </p>
      )}

      {view?.isEpisodesView ? (
        <>
          <div className="source-bridge-episodes-head">
            <h3>{view.sectionTitle || t('customSources.playback.episodeList')}</h3>
            {searchPage && (
              <button
                type="button"
                className="source-bridge-action"
                disabled={busy !== 'idle'}
                onClick={() => setEpisodesPage(null)}
              >
                {t('customSources.search.backToResults')}
              </button>
            )}
          </div>
          {view.items.length === 0 ? (
            <p className="source-bridge-status">{view.emptyText || t('customSources.playback.noEpisodes')}</p>
          ) : (
            <div className="source-bridge-episodes">
              {view.items.map((episode, index) => {
                const episodeKey = `${episode.title}:${String(episode.primaryForm?.values?.episode ?? index)}`;
                return (
                  <button
                    key={episodeKey}
                    type="button"
                    className="source-bridge-episode"
                    aria-current={activeEpisodeKey === episodeKey ? 'true' : undefined}
                    disabled={busy !== 'idle' || !episode.primaryForm}
                    title={episode.title}
                    onClick={() => {
                      if (episode.primaryForm) void runFormAction(episode.primaryForm, 'play', episodeKey);
                    }}
                  >
                    {episode.title}
                  </button>
                );
              })}
            </div>
          )}
          {view.paginationForms.length > 0 && (
            <div className="source-bridge-pager">
              {view.paginationForms.map((form) => (
                <button
                  key={`${form.id}:${form.submit}:${String(form.values?.page ?? '')}`}
                  type="button"
                  className="source-bridge-action"
                  disabled={busy !== 'idle'}
                  onClick={() => void runFormAction(form, 'episodes')}
                >
                  {form.submit}
                </button>
              ))}
              {view.paginationLabel && <span className="source-bridge-status">{view.paginationLabel}</span>}
            </div>
          )}
        </>
      ) : view ? (
        view.items.length === 0 ? (
          <div className="source-bridge-bar">
            <p className="source-bridge-status">
              {view.emptyText ||
                t('customSources.search.emptyMedia', { source: item.label, query: lastQueryRef.current })}
            </p>
            {view.suggestBackupPool && (
              <button
                type="button"
                className="source-bridge-action"
                disabled={busy !== 'idle'}
                onClick={() => setPool('backup')}
              >
                {t('customSources.search.tryBackup')}
              </button>
            )}
          </div>
        ) : (
          <div className="source-bridge-list">
            {view.items.map((entry, index) => (
              <article
                className="source-bridge-row"
                key={`${entry.title}:${String(entry.primaryForm?.values?.ref ?? index)}`}
              >
                <div className="source-bridge-row-copy">
                  <strong title={entry.title}>{entry.title}</strong>
                  {entry.description && <small title={entry.description}>{entry.description}</small>}
                </div>
                {entry.primaryForm && (
                  <button
                    type="button"
                    className="source-bridge-action"
                    disabled={busy !== 'idle'}
                    onClick={() => void runFormAction(entry.primaryForm!, 'episodes')}
                  >
                    {entry.primaryForm.submit || t('customSources.playback.viewEpisodes')}
                  </button>
                )}
              </article>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}
