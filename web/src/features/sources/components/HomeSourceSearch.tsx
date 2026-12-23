import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { SourceInstance, SourceType } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { useMediaEnabled } from '../../../shared/stores/features.ts';
import { Icon } from '../../../ui/icon.tsx';
import type { MediaChannel } from '../../media/api/media-api.ts';
import {
  BRIDGE_CHANNEL_LABELS,
  classifySources,
  inferChannel,
  sourceExploreLink,
  sourceManageLink,
  sourceSearchLink,
  sourcesForBookShelf,
  sourcesForMediaScope,
  type BridgeSource,
  type SourceSearchRequest,
} from '../source-search-bridge.ts';
import { CatalogSourcePanel } from './CatalogSourcePanel.tsx';
import { ExtensionMediaPanel } from './ExtensionMediaPanel.tsx';
import '../styles/source-search-bridge.css';

export function useBridgeSources(): BridgeSource[] {
  const { locale } = useI18n();
  const runtime = useRuntime();
  const api = runtime?.api;
  const canQuery = typeof api?.sources === 'function';
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const mediaEnabled = useMediaEnabled();
  const query = useQuery<SourceInstance[]>({
    queryKey: ['sources', api?.baseUrl ?? ''],
    queryFn: () => api.sources(),
    enabled: canQuery,
    staleTime: 60_000,
    retry: false,
  });
  return useMemo(() => classifySources(query.data, { admin, mediaEnabled }), [query.data, admin, mediaEnabled, locale]);
}

function useAvailableMediaSourceType(channel: MediaChannel | 'all'): SourceType | null {
  const runtime = useRuntime();
  const api = runtime?.api;
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const mediaEnabled = useMediaEnabled();
  const canQuery = admin && mediaEnabled && channel !== 'all' && typeof api?.sourceTypes === 'function';
  const query = useQuery<SourceType[]>({
    queryKey: ['source-types', api?.baseUrl ?? ''],
    queryFn: () => api.sourceTypes(),
    enabled: canQuery,
    staleTime: 300_000,
    retry: false,
  });
  return useMemo(() => {
    if (!canQuery || !query.data?.length) return null;
    return query.data.find((type) => !type.builtin && inferChannel(type.id) === channel) ?? null;
  }, [canQuery, channel, query.data]);
}

function addSourceLink(type: SourceType, channel: MediaChannel): string {
  const defaultName = t('customSources.sources.defaultChannelName', { channel: BRIDGE_CHANNEL_LABELS[channel] });
  const params = new URLSearchParams({
    type: `${type.pluginId}/${type.id}`,
    name: defaultName,
  });
  return `/sources/manage/new?${params.toString()}`;
}

function useReturnState(): { returnTo: string } {
  const { pathname, search } = useLocation();
  return { returnTo: pathname + search };
}

/**
 * Mounted on `/search`: offers click-to-search across all enabled novel, comic, video, and
 * audiobook plugin sources without triggering external scrapers on live-typing debounce.
 */
export function GlobalSourceSearchSection({
  query,
  submittedSearch,
}: {
  query: string;
  submittedSearch: SourceSearchRequest | null;
}) {
  useI18n();
  const sources = useBridgeSources();
  const returnState = useReturnState();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [request, setRequest] = useState<SourceSearchRequest | null>(null);
  const lastSubmit = useRef(submittedSearch);

  useEffect(() => {
    if (submittedSearch !== lastSubmit.current) {
      lastSubmit.current = submittedSearch;
      if (activeId) setRequest(submittedSearch);
    }
  }, [activeId, submittedSearch]);

  if (!query.trim() || sources.length === 0) return null;

  const active = sources.find((item) => item.source.id === activeId) ?? null;

  return (
    <section
      className="search-page-section source-bridge-section"
      aria-label={t('customSources.search.onlineSearchLabel')}
    >
      <header>
        <h2>
          {t('customSources.sources.onlineHeading')}
          <small>{t('customSources.sourceCountAvailable', { count: sources.length })}</small>
        </h2>
        <Link to={`/sources?q=${encodeURIComponent(query)}`} state={returnState}>
          {t('customSources.sources.openCenter')}
          <Icon name="chevron-right" size={16} />
        </Link>
      </header>
      <div className="source-bridge-tabs" role="group" aria-label={t('customSources.sources.selectOnline')}>
        {sources.map((item) => {
          const selected = active?.source.id === item.source.id;
          return (
            <button
              key={item.source.id}
              type="button"
              className="source-bridge-tab"
              aria-pressed={selected}
              onClick={() => {
                setActiveId(item.source.id);
                setRequest({ query });
              }}
            >
              <Icon name="search" size={14} />
              <span>{item.label}</span>
              <span className="source-bridge-kind">{BRIDGE_CHANNEL_LABELS[item.channel]}</span>
            </button>
          );
        })}
      </div>
      {active ? (
        active.mode === 'extension' ? (
          <ExtensionMediaPanel
            key={active.source.id}
            item={active}
            query={query}
            autoSearch={false}
            request={request}
            returnState={returnState}
          />
        ) : (
          <CatalogSourcePanel
            key={active.source.id}
            item={active}
            query={query}
            request={request}
            returnState={returnState}
          />
        )
      ) : (
        <p className="source-bridge-status">{t('customSources.chooseSearchSource', { query: query })}</p>
      )}
    </section>
  );
}

/**
 * Mounted on `/media/search`: automatically searches enabled online video/audiobook sources
 * matching the active scope when a query is submitted, with in-place episodes and playback.
 */
export function MediaSourceSearchSection({ scope, query }: { scope: MediaChannel | 'all'; query: string }) {
  useI18n();
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const trimmed = query.trim();
  const request = useMemo(() => ({ query: trimmed }), [trimmed]);
  const sources = useMemo(() => sourcesForMediaScope(allSources, scope), [allSources, scope]);
  const availableType = useAvailableMediaSourceType(sources.length === 0 ? scope : 'all');
  const [selectedId, setSelectedId] = useState('');

  useEffect(() => {
    if (sources.length && !sources.some((item) => item.source.id === selectedId)) {
      setSelectedId(sources[0]!.source.id);
    }
  }, [selectedId, sources]);

  if (sources.length === 0) {
    if (!availableType || scope === 'all') return null;
    const label = BRIDGE_CHANNEL_LABELS[scope];
    return (
      <div
        className="source-bridge-hint"
        aria-label={t('customSources.sources.enableChannelLabel', { channel: label })}
      >
        <span>{t('customSources.pluginAvailable', { channel: label })}</span>
        <Link className="source-bridge-link" to={addSourceLink(availableType, scope)} state={returnState}>
          {t('customSources.addChannel', { channel: label })}
          <Icon name="chevron-right" size={16} />
        </Link>
      </div>
    );
  }

  const active = sources.find((item) => item.source.id === selectedId) ?? sources[0]!;

  if (!trimmed) {
    return (
      <div className="source-bridge-hint" aria-label={t('customSources.sources.mediaHintLabel')}>
        <span>
          {t('customSources.sourcesReady', {
            channel:
              scope === 'audiobook'
                ? t('stats.kind.audiobook')
                : scope === 'video'
                  ? t('mediaAdmin.resource.video')
                  : t('nav.title.media'),
            sources: sources.map((item) => item.label).join(t('sources.author.separator')),
          })}
        </span>
        <Link className="source-bridge-link" to={sourceManageLink(active)} state={returnState}>
          {t('customSources.sources.manageRules')}
          <Icon name="chevron-right" size={16} />
        </Link>
      </div>
    );
  }

  return (
    <section
      className="search-page-section source-bridge-section"
      aria-label={t('customSources.search.mediaResultsLabel')}
    >
      <header>
        <h2>
          {t('customSources.channelSources', { channel: BRIDGE_CHANNEL_LABELS[active.channel] })}
          {sources.length > 1 ? (
            <small>{t('customSources.channelSourceCount', { count: sources.length })}</small>
          ) : null}
        </h2>
        <Link className="source-bridge-link" to={sourceManageLink(active)} state={returnState}>
          {t('customSources.sources.manageRules')}
          <Icon name="chevron-right" size={16} />
        </Link>
      </header>
      {sources.length > 1 && (
        <div className="source-bridge-tabs" role="group" aria-label={t('customSources.sources.switchMedia')}>
          {sources.map((item) => (
            <button
              key={item.source.id}
              type="button"
              className="source-bridge-tab"
              aria-pressed={active.source.id === item.source.id}
              onClick={() => setSelectedId(item.source.id)}
            >
              <span>{item.label}</span>
              <span className="source-bridge-kind">{BRIDGE_CHANNEL_LABELS[item.channel]}</span>
            </button>
          ))}
        </div>
      )}
      {active.mode === 'extension' ? (
        <ExtensionMediaPanel
          key={active.source.id}
          item={active}
          query={trimmed}
          autoSearch
          request={request}
          returnState={returnState}
        />
      ) : (
        <CatalogSourcePanel
          key={active.source.id}
          item={active}
          query={trimmed}
          request={request}
          returnState={returnState}
        />
      )}
    </section>
  );
}

/**
 * Mounted on `/media/:channel`: a slim bar (or, when the local library is empty, a card) that
 * searches, browses and manages the online sources of this channel in one tap.
 */
export function ChannelSourceEntry({ channel, compact = false }: { channel: MediaChannel; compact?: boolean }) {
  useI18n();
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const sources = useMemo(() => sourcesForMediaScope(allSources, channel), [allSources, channel]);
  const availableType = useAvailableMediaSourceType(sources.length === 0 ? channel : 'all');
  const label = BRIDGE_CHANNEL_LABELS[channel];

  if (sources.length === 0) {
    if (!availableType) return null;
    const addPath = addSourceLink(availableType, channel);
    if (compact)
      return (
        <div className="source-bridge-hint" aria-label={t('customSources.sources.addChannelHint', { channel: label })}>
          <span>{t('customSources.pluginBrowseAvailable', { channel: label })}</span>
          <Link className="source-bridge-link" to={addPath} state={returnState}>
            {t('customSources.sources.quickAdd')}
          </Link>
        </div>
      );
    return (
      <section
        className="source-bridge-shortcut"
        aria-label={t('customSources.sources.addChannelEntry', { channel: label })}
      >
        <h3>{t('customSources.enableChannel', { channel: label })}</h3>
        <p>{t('customSources.importChannel', { channel: label })}</p>
        <div className="source-bridge-shortcut-actions">
          <Link className="source-bridge-action is-primary" to={addPath} state={returnState}>
            {t('customSources.addChannel', { channel: label })}
          </Link>
        </div>
      </section>
    );
  }

  const primary = sources[0]!;
  const browsable = sources.find((item) => item.browsable);
  const search = `/media/search?scope=${encodeURIComponent(channel)}`;

  if (compact)
    return (
      <div
        className="source-bridge-hint"
        aria-label={t('customSources.sources.compactChannelEntry', { channel: label })}
      >
        <span>
          {t('customSources.readyChannel', {
            channel: label,
            sources: sources.map((item) => item.label).join(t('sources.author.separator')),
          })}
        </span>
        <span className="source-bridge-hint-actions">
          <Link className="source-bridge-link" to={search}>
            {t('sources.search.submit')}
          </Link>
          {browsable && (
            <Link className="source-bridge-link" to={sourceExploreLink(browsable)} state={returnState}>
              {t('customSources.browse.action')}
            </Link>
          )}
          <Link className="source-bridge-link" to={sourceManageLink(primary)} state={returnState}>
            {t('customSources.sources.manageRules')}
          </Link>
        </span>
      </div>
    );

  return (
    <section
      className="source-bridge-shortcut"
      aria-label={t('customSources.sources.channelEntry', { channel: label })}
    >
      <h3>{t('customSources.searchChannelAlso', { channel: label })}</h3>
      <p>
        {t('customSources.enabledSources', {
          sources: sources.map((item) => item.label).join(t('sources.author.separator')),
        })}
      </p>
      <div className="source-bridge-shortcut-actions">
        <Link className="source-bridge-action is-primary" to={search}>
          <Icon name="search" size={14} />
          {t('customSources.searchChannel', { channel: label })}
        </Link>
        {browsable && (
          <Link className="source-bridge-action" to={sourceExploreLink(browsable)} state={returnState}>
            {t('customSources.browse.action')}
          </Link>
        )}
        <Link className="source-bridge-action" to={sourceManageLink(primary)} state={returnState}>
          {t('customSources.sources.manageRules')}
        </Link>
      </div>
    </section>
  );
}

/** Mounted in `/shelf`'s 发现 row: the way into browsing a novel or comic source by category. */
export function ShelfDiscoverLink() {
  useI18n();
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const source = useMemo(() => sourcesForBookShelf(allSources).find((item) => item.browsable), [allSources]);
  if (!source) return null;
  return (
    <Link className="button collection-link" to={sourceExploreLink(source)} state={returnState}>
      <Icon name="search" size={18} />
      <span>{t('customSources.sources.onlineDiscovery')}</span>
      <Icon name="chevron-right" />
    </Link>
  );
}

/**
 * Mounted on `/shelf`: whenever a user filters the shelf by keyword, offers one-click links to
 * search enabled novel/comic sources directly with the same keyword.
 */
export function ShelfSourceSearchStrip({ query }: { query: string }) {
  useI18n();
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const sources = useMemo(() => sourcesForBookShelf(allSources), [allSources]);
  const trimmed = query.trim();
  if (!trimmed || sources.length === 0) return null;

  return (
    <div className="source-bridge-shelf-strip" aria-label={t('customSources.search.shelfSearchLabel')}>
      <span>{t('customSources.searchFallback', { query: trimmed })}</span>
      {sources.map((item) => (
        <Link
          key={item.source.id}
          className="source-bridge-action"
          to={sourceSearchLink(item, trimmed)}
          state={returnState}
        >
          <Icon name="search" size={14} />
          <span>{item.label}</span>
          <span className="source-bridge-kind">{BRIDGE_CHANNEL_LABELS[item.channel]}</span>
        </Link>
      ))}
    </div>
  );
}
