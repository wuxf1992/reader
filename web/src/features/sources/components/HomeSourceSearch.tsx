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
  return useMemo(() => classifySources(query.data, { admin, mediaEnabled }), [query.data, admin, mediaEnabled]);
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
    return (
      query.data.find(
        (type) => (type.pluginId === 'reader.tv' || !type.builtin) && inferChannel(type.id) === channel,
      ) ?? null
    );
  }, [canQuery, channel, query.data]);
}

function addSourceLink(type: SourceType, channel: MediaChannel): string {
  const defaultName = `在线${BRIDGE_CHANNEL_LABELS[channel]}`;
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
    <section className="search-page-section source-bridge-section" aria-label="在线书源搜索">
      <header>
        <h2>
          在线书源<small>{sources.length} 个来源可用</small>
        </h2>
        <Link to={`/sources?q=${encodeURIComponent(query)}`} state={returnState}>
          前往书源中心
          <Icon name="chevron-right" size={16} />
        </Link>
      </header>
      <div className="source-bridge-tabs" role="group" aria-label="选择在线书源">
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
        <p className="source-bridge-status">点选上方在线书源，立即按「{query}」检索外部资源。</p>
      )}
    </section>
  );
}

/**
 * Mounted on `/media/search`: automatically searches enabled online video/audiobook sources
 * matching the active scope when a query is submitted, with in-place episodes and playback.
 */
export function MediaSourceSearchSection({ scope, query }: { scope: MediaChannel | 'all'; query: string }) {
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
      <div className="source-bridge-hint" aria-label={`启用在线${label}源提示`}>
        <span>插件已支持在线{label}源，添加后即可在此搜索与播放。</span>
        <Link className="source-bridge-link" to={addSourceLink(availableType, scope)} state={returnState}>
          添加在线{label}源
          <Icon name="chevron-right" size={16} />
        </Link>
      </div>
    );
  }

  const active = sources.find((item) => item.source.id === selectedId) ?? sources[0]!;

  if (!trimmed) {
    return (
      <div className="source-bridge-hint" aria-label="在线片源提示">
        <span>
          在线{scope === 'audiobook' ? '有声书' : scope === 'video' ? '视频' : '影音'}源已就绪：
          {sources.map((item) => item.label).join('、')}（提交关键词后同步搜索）
        </span>
        <Link className="source-bridge-link" to={sourceManageLink(active)} state={returnState}>
          管理规则
          <Icon name="chevron-right" size={16} />
        </Link>
      </div>
    );
  }

  return (
    <section className="search-page-section source-bridge-section" aria-label="在线影音源结果">
      <header>
        <h2>
          在线{BRIDGE_CHANNEL_LABELS[active.channel]}源
          {sources.length > 1 ? <small>{sources.length} 个来源</small> : null}
        </h2>
        <Link className="source-bridge-link" to={sourceManageLink(active)} state={returnState}>
          管理规则
          <Icon name="chevron-right" size={16} />
        </Link>
      </header>
      {sources.length > 1 && (
        <div className="source-bridge-tabs" role="group" aria-label="切换在线影音源">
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
        <div className="source-bridge-hint" aria-label={`添加在线${label}源`}>
          <span>插件已支持在线{label}源，添加后可直接搜索与浏览。</span>
          <Link className="source-bridge-link" to={addPath} state={returnState}>
            一键添加
          </Link>
        </div>
      );
    return (
      <section className="source-bridge-shortcut" aria-label={`添加在线${label}源入口`}>
        <h3>也可以启用在线{label}源</h3>
        <p>插件已支持在线{label}，添加并导入规则后即可在此搜索、逛发现与播放。</p>
        <div className="source-bridge-shortcut-actions">
          <Link className="source-bridge-action is-primary" to={addPath} state={returnState}>
            添加在线{label}源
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
      <div className="source-bridge-hint" aria-label={`在线${label}源`}>
        <span>
          在线{label}源：{sources.map((item) => item.label).join('、')}
        </span>
        <span className="source-bridge-hint-actions">
          <Link className="source-bridge-link" to={search}>
            搜索
          </Link>
          {browsable && (
            <Link className="source-bridge-link" to={sourceExploreLink(browsable)} state={returnState}>
              浏览
            </Link>
          )}
          <Link className="source-bridge-link" to={sourceManageLink(primary)} state={returnState}>
            管理规则
          </Link>
        </span>
      </div>
    );

  return (
    <section className="source-bridge-shortcut" aria-label={`在线${label}源入口`}>
      <h3>也可以直接搜索在线{label}源</h3>
      <p>已启用：{sources.map((item) => item.label).join('、')}</p>
      <div className="source-bridge-shortcut-actions">
        <Link className="source-bridge-action is-primary" to={search}>
          <Icon name="search" size={14} />
          搜索在线{label}
        </Link>
        {browsable && (
          <Link className="source-bridge-action" to={sourceExploreLink(browsable)} state={returnState}>
            浏览
          </Link>
        )}
        <Link className="source-bridge-action" to={sourceManageLink(primary)} state={returnState}>
          管理规则
        </Link>
      </div>
    </section>
  );
}

/** Mounted in `/shelf`'s 发现 row: the way into browsing a novel or comic source by category. */
export function ShelfDiscoverLink() {
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const source = useMemo(() => sourcesForBookShelf(allSources).find((item) => item.browsable), [allSources]);
  if (!source) return null;
  return (
    <Link className="button collection-link" to={sourceExploreLink(source)} state={returnState}>
      <Icon name="search" size={18} />
      <span>在线发现</span>
      <Icon name="chevron-right" />
    </Link>
  );
}

/**
 * Mounted on `/shelf`: whenever a user filters the shelf by keyword, offers one-click links to
 * search enabled novel/comic sources directly with the same keyword.
 */
export function ShelfSourceSearchStrip({ query }: { query: string }) {
  const allSources = useBridgeSources();
  const returnState = useReturnState();
  const sources = useMemo(() => sourcesForBookShelf(allSources), [allSources]);
  const trimmed = query.trim();
  if (!trimmed || sources.length === 0) return null;

  return (
    <div className="source-bridge-shelf-strip" aria-label="在在线书源中搜索">
      <span>没找到？去在线书源搜「{trimmed}」：</span>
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
