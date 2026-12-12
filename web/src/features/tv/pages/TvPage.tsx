import { registerBackLayer } from '../../../ui/back-layers.ts';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ExtensionForm, ExtensionPage, SourceInstance } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useMediaEnabled } from '../../../shared/stores/features.ts';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { SourcePlaybackPlayer } from '../../sources/components/SourcePlaybackPlayer.tsx';
import { preloadVideoEngines } from '../../sources/source-video.ts';
import { lastLiveKey } from '../../video/live-player-helpers.ts';
import { parseLivePrefs, type CustomLiveSourceItem } from '../../video/player-client.ts';
import { Button } from '../../../ui/toolkit.tsx';
import { Select } from '../../../ui/select.tsx';
import { Icon } from '../../../ui/icon.tsx';
import { BusyIndicator } from '../../../ui/busy.tsx';
import '../styles/tv.css';

type PageItem = NonNullable<ExtensionPage['sections']>[number]['items'][number];
interface VodHistoryEntry {
  title: string;
  site: string;
  ref: string;
  episodeTitle: string;
  poster?: string | undefined;
}
interface CachedPage {
  version: string;
  page: ExtensionPage;
  at?: number;
}
type RuleCategory = 'supported' | 'non-vod' | 'unsupported';
type RuleFilter = RuleCategory | 'all';
interface RuleStatusItem {
  id: string;
  name: string;
  type: string;
  reason?: string;
  category?: RuleCategory;
}
interface RuleStatusSummary {
  total: number;
  supported: number;
  nonVod: number;
  unsupported: number;
  byType?: Record<string, number>;
}
interface ProbeItem {
  id: string;
  name: string;
  type: string;
  ok: boolean;
  count: number;
  latencyMs: number;
  error?: string;
}
interface ProbeReport {
  checkedAt?: number | string;
  total: number;
  okCount: number;
  results: ProbeItem[];
}

const RULE_TYPE_LABELS: Record<string, string> = {
  'cms-json': 'CMS JSON',
  'cms-xml': 'CMS XML',
  xbpq: 'XBPQ',
  appysv2: 'AppYsV2',
  drpy: '已移植爬虫',
};

function ruleCategoryOf(rule: RuleStatusItem): RuleCategory {
  return rule.category ?? (rule.type === 'unsupported' ? 'unsupported' : 'supported');
}

const NON_VOD_FALLBACK_REASON = '网盘、配置、推送或专用直播规则，不参与网页点播';

function ruleTypeLabel(rule: RuleStatusItem): string {
  const category = ruleCategoryOf(rule);
  if (category === 'non-vod') {
    const reason = rule.reason || NON_VOD_FALLBACK_REASON;
    if (rule.type === 'unsupported' || rule.type === 'non-vod') return reason;
    return `${RULE_TYPE_LABELS[rule.type] ?? rule.type} · ${reason}`;
  }
  if (rule.type === 'unsupported') return rule.reason || '未移植';
  return RULE_TYPE_LABELS[rule.type] ?? rule.type;
}

const MAX_LIVE_CACHE_ENTRIES = 6;

export function rememberLivePage(cache: Map<string, CachedPage>, key: string, entry: CachedPage) {
  cache.delete(key);
  cache.set(key, entry);
  if (cache.size > 12) cache.delete(cache.keys().next().value!);
}

function readJson<T>(key: string): T | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : undefined;
  } catch {
    return undefined;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function writeLiveCache(prefix: string, key: string, entry: CachedPage): void {
  // Maintain a compact eviction list instead of parsing every cached channel page.
  const indexKey = prefix + 'index';
  try {
    const previous = readJson<string[]>(indexKey);
    const keys = Array.isArray(previous)
      ? previous.filter((k) => typeof k === 'string' && k.startsWith(prefix) && k !== key)
      : [];
    keys.push(key);
    while (keys.length > MAX_LIVE_CACHE_ENTRIES) window.localStorage.removeItem(keys.shift()!);
    writeJson(indexKey, keys);
    writeJson(key, entry);
  } catch {}
}

function pageSignature(page: ExtensionPage): string {
  const version = parseLivePrefs(page)?.version;
  if (version) return 'v:' + version;
  return JSON.stringify(page.sections ?? []) + '|' + (page.notice ?? '');
}

function readFavorites(FAV_STORAGE_KEY: string): string[] {
  const parsed = readJson<unknown>(FAV_STORAGE_KEY);
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
}

function readVodHistory(VOD_HISTORY_KEY: string): VodHistoryEntry[] {
  const parsed = readJson<unknown>(VOD_HISTORY_KEY);
  return Array.isArray(parsed)
    ? parsed.filter((x): x is VodHistoryEntry =>
        Boolean(x && typeof x.title === 'string' && typeof x.site === 'string' && typeof x.ref === 'string'),
      )
    : [];
}

function itemHasHttps(item: PageItem): boolean {
  return (item.forms ?? []).some((f) => /\bHTTPS\b/i.test(f.submit)) || /\bHTTPS\b/i.test(item.description ?? '');
}

const siteChoices = (page?: ExtensionPage) =>
  page?.tabs
    ?.find((t) => t.id === 'search')
    ?.forms.find((f) => f.id === 'search')
    ?.fields.find((f) => f.key === 'site')?.options ?? [];

function PosterThumb({ poster, title }: { poster?: string | undefined; title: string }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [poster]);
  if (!poster || broken)
    return (
      <div className="tv-poster-fallback" aria-hidden="true">
        <span>{title}</span>
      </div>
    );
  return (
    <img
      className="tv-poster-img"
      src={poster}
      alt=""
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

/** Pre-warm the player page and HTTP origin while browsing TV so playback opens faster. */
function prewarmPlayerAssets(baseUrl: string) {
  if (typeof document === 'undefined' || !document.head) return;
  const ensure = (rel: string, href: string) => {
    if (!href || document.head.querySelector(`link[rel="${rel}"][href="${href}"]`)) return;
    const link = document.createElement('link');
    link.rel = rel;
    link.href = href;
    document.head.append(link);
  };
  try {
    const base = new URL(baseUrl || '/', window.location.href);
    ensure('prefetch', base.href.replace(/\/$/, '') + '/device-player.html');
  } catch {}
  const httpEndpoint = import.meta.env.VITE_TV_DEVICE_PLAYER_URL;
  if (typeof httpEndpoint === 'string' && httpEndpoint.startsWith('http:')) {
    try {
      const origin = new URL(httpEndpoint).origin;
      ensure('dns-prefetch', origin);
      ensure('preconnect', origin);
    } catch {}
  }
  preloadVideoEngines();
}

export function TvPage() {
  const { api } = useRuntime(),
    enabled = useMediaEnabled();
  const userId = useAuthStore((s) => (s.verifiedUser ?? s.session?.user)?.id);
  const sources = useQuery({
    queryKey: ['sources', api.baseUrl, userId],
    queryFn: () => api.sources(),
    enabled,
    staleTime: 5 * 60_000,
  });
  const source = sources.data?.find((s) => s.enabled && s.pluginId === 'reader.tv' && s.sourceType === 'video-tv');
  const scope = JSON.stringify([api.baseUrl, userId, source?.id]);
  return <ScopedTvPage key={scope} scope={scope} source={source} pending={sources.isPending} failed={sources.isError} />;
}

function ScopedTvPage({ scope, source, pending, failed }: {
  scope: string;
  source: SourceInstance | undefined;
  pending: boolean;
  failed: boolean;
}) {
  const { api } = useRuntime();
  const enabled = useMediaEnabled();
  const queryClient = useQueryClient();
  const admin = useAuthStore((s) => s.verifiedUser?.role === 'admin');
  const [params, setParams] = useSearchParams();
  const mode = params.get('tab') === 'live' ? 'live' : params.get('tab') === 'sources' ? 'sources' : 'vod';
  const prefix = 'reader.tv.v3:' + scope + ':';
  const FAV_STORAGE_KEY = prefix + 'favorites';
  const VOD_HISTORY_KEY = prefix + 'history';
  const LAST_LIVE_KEY = prefix + 'last';
  const DEFAULT_LIVE_SOURCE_KEY = prefix + 'default';
  const LIVE_CACHE_PREFIX = prefix + 'live:';
  const bootstrapKey = source ? prefix + 'bootstrap' : '';
  const bootstrap = useQuery({
    queryKey: ['tv-page', scope],
    queryFn: async () => {
      const next = await api.sourcePage(source!.id, 'tv');
      if (bootstrapKey) writeJson(bootstrapKey, next);
      return next;
    },
    enabled: !!source && enabled,
    staleTime: 10 * 60_000,
    placeholderData: () => (bootstrapKey ? readJson<ExtensionPage>(bootstrapKey) : undefined),
    retry: false,
  });
  const [site, setSite] = useState<string | undefined>(undefined),
    [query, setQuery] = useState(params.get('q') ?? '');
  const [category, setCategory] = useState('1');
  const [results, setResults] = useState<ExtensionPage>(),
    [episodes, setEpisodes] = useState<ExtensionPage>();
  const [selectedVodLine, setSelectedVodLine] = useState('');
  const [activeEpisodeKey, setActiveEpisodeKey] = useState('');
  const [activeVodPoster, setActiveVodPoster] = useState<string | undefined>();
  const [vodHistory, setVodHistory] = useState<VodHistoryEntry[]>(() => readVodHistory(VOD_HISTORY_KEY));
  const [live, setLive] = useState<ExtensionPage>(),
    [liveSource, setLiveSource] = useState(() => readJson<string>(DEFAULT_LIVE_SOURCE_KEY) ?? ''),
    [group, setGroup] = useState(''),
    [channelQuery, setChannelQuery] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyHttps, setOnlyHttps] = useState(false);
  const menuRef = useCallback(
    (node: HTMLElement | null) => (node ? registerBackLayer(node, () => setLiveMenuOpen(false)) : undefined),
    [],
  );
  const managerRef = useCallback(
    (node: HTMLElement | null) => (node ? registerBackLayer(node, () => setSourceMgrOpen(false)) : undefined),
    [],
  );
  const episodesRef = useCallback(
    (node: HTMLElement | null) =>
      node
        ? registerBackLayer(node, () => {
            setEpisodes(undefined);
            setPlayback(undefined);
          })
        : undefined,
    [],
  );
  const [liveMenuOpen, setLiveMenuOpen] = useState(false);
  const [sourceMgrOpen, setSourceMgrOpen] = useState(false);
  const [customSources, setCustomSources] = useState<CustomLiveSourceItem[]>([]);
  const [srcEditId, setSrcEditId] = useState('');
  const [srcName, setSrcName] = useState('');
  const [srcUrl, setSrcUrl] = useState('');
  const [sourceNotice, setSourceNotice] = useState('');
  const [favorites, setFavorites] = useState<string[]>(() => readFavorites(FAV_STORAGE_KEY));
  const [m3uCopied, setM3uCopied] = useState(false);
  const [activeChannelTitle, setActiveChannelTitle] = useState('');
  const [lastLiveTitle, setLastLiveTitle] = useState(() => readJson<{ title?: string }>(LAST_LIVE_KEY)?.title ?? '');
  const [playback, setPlayback] = useState<ExtensionPage['playback']>();
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [configText, setConfigText] = useState(''),
    [configNotice, setConfigNotice] = useState('');
  const [ruleFilter, setRuleFilter] = useState<RuleFilter>('supported');
  const [probeReport, setProbeReport] = useState<ProbeReport | undefined>();
  const generation = useRef(0);
  const m3uTimer = useRef<number | undefined>(undefined);
  const liveSearchTimer = useRef<number | undefined>(undefined);
  const displayedLive = useRef<ExtensionPage | undefined>(undefined);
  const liveMemoryCache = useRef(new Map<string, CachedPage>());

  const liveCacheKey = useCallback(
    (src: string, grp: string, q: string) => LIVE_CACHE_PREFIX + JSON.stringify([src, grp, q]),
    [LIVE_CACHE_PREFIX],
  );

  const savedConfigUrls = Array.isArray(source?.config?.configUrls) ? source.config.configUrls.join('\n') : '';
  const lastSyncedConfigRef = useRef<{ sourceId?: string | undefined; urls: string }>({
    sourceId: undefined,
    urls: '',
  });
  useEffect(() => {
    const prev = lastSyncedConfigRef.current;
    if (prev.sourceId !== source?.id) {
      lastSyncedConfigRef.current = { sourceId: source?.id, urls: savedConfigUrls };
      setConfigText(savedConfigUrls);
      return;
    }
    if (prev.urls !== savedConfigUrls) {
      lastSyncedConfigRef.current = { sourceId: source?.id, urls: savedConfigUrls };
      setConfigText((current) => (current === prev.urls ? savedConfigUrls : current));
    }
  }, [source?.id, savedConfigUrls]);

  useEffect(
    () => () => {
      window.clearTimeout(m3uTimer.current);
      window.clearTimeout(liveSearchTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!liveMenuOpen) return;
    const close = () => setLiveMenuOpen(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [liveMenuOpen]);

  useEffect(() => {
    if (!enabled) return;
    const timer = window.setTimeout(() => prewarmPlayerAssets(api.baseUrl), 600);
    return () => window.clearTimeout(timer);
  }, [enabled, api.baseUrl]);

  const applyLivePage = useCallback((next: ExtensionPage, cacheKey?: string, persistCache = true) => {
    const sig = pageSignature(next);
    const previous = cacheKey && liveMemoryCache.current.get(cacheKey);
    if (previous && previous.version === sig && previous.page === displayedLive.current) {
      const source = parseLivePrefs(next)?.source;
      if (source) setLiveSource(source);
      return;
    }
    const prefs = parseLivePrefs(next);
    if (prefs?.favorites) {
      setFavorites(prefs.favorites);
      writeJson(FAV_STORAGE_KEY, prefs.favorites);
    }
    if (prefs?.source) {
      setLiveSource(prefs.source);
      writeJson(DEFAULT_LIVE_SOURCE_KEY, prefs.source);
    }
    if (prefs?.customSources) {
      setCustomSources(prefs.customSources);
    }
    if (cacheKey) {
      const entry: CachedPage = { version: sig, page: next, at: Date.now() };
      rememberLivePage(liveMemoryCache.current, cacheKey, entry);
      if (persistCache) writeLiveCache(LIVE_CACHE_PREFIX, cacheKey, entry);
    }
    displayedLive.current = next;
    setLive(next);
  }, []);

  const recordVodHistory = useCallback((entry: VodHistoryEntry) => {
    setVodHistory((prev) => {
      const next = [entry, ...prev.filter((item) => !(item.site === entry.site && item.ref === entry.ref))].slice(
        0,
        10,
      );
      writeJson(VOD_HISTORY_KEY, next);
      return next;
    });
  }, []);

  const run = useCallback(
    async (
      action: string,
      values: Record<string, unknown>,
      label: string,
      options?: { silent?: boolean; cacheKey?: string; persistCache?: boolean },
    ) => {
      if (!source) return;
      const n = ++generation.current;
      setBusy(options?.silent ? '' : label);
      setError('');
      try {
        const next = await api.sourcePage(source.id, 'tv', action, values);
        if (generation.current !== n) return;
        if (action === 'live' || action === 'live-play' || action === 'live-pref') {
          applyLivePage(next, action === 'live' ? options?.cacheKey : undefined, options?.persistCache ?? true);
        } else if (action === 'episodes' || action === 'play') {
          setEpisodes(next);
          if (action === 'episodes') {
            setSelectedVodLine('');
            setActiveEpisodeKey('');
          }
        } else {
          setResults((previous) =>
            Number(values.round ?? 0) > 0 && previous
              ? {
                  ...next,
                  sections: [
                    {
                      title: '搜索结果',
                      items: [...(previous.sections?.[0]?.items ?? []), ...(next.sections?.[0]?.items ?? [])],
                    },
                  ],
                }
              : next,
          );
          setEpisodes(undefined);
        }
        if (next.playback) setPlayback(next.playback);
        return next;
      } catch (reason) {
        if (generation.current === n && !options?.silent)
          setError(reason instanceof Error ? reason.message : '来源访问失败，请换源后重试。');
      } finally {
        if (generation.current === n) setBusy('');
      }
    },
    [api, source, applyLivePage],
  );

  const loadLive = useCallback(
    (src: string, grp: string, q: string, force = false, saveSource = false, favoritesOnlyMode = false) => {
      const persistCache = !q.trim();
      const key = liveCacheKey(src || 'default', favoritesOnlyMode ? '__fav__' : grp, q);
      const cached = liveMemoryCache.current.get(key) ?? (persistCache ? readJson<CachedPage>(key) : undefined);
      const payload: Record<string, unknown> = {
        limit: 200,
        ...(src ? { source: src } : {}),
        ...(favoritesOnlyMode ? { favoritesOnly: true } : grp ? { group: grp } : {}),
        ...(q ? { query: q } : {}),
        ...(saveSource ? { saveSource: true } : {}),
      };
      if (cached && !force && !favoritesOnlyMode) {
        rememberLivePage(liveMemoryCache.current, key, cached);
        displayedLive.current = cached.page;
        setLive(cached.page);
        const prefs = parseLivePrefs(cached.page);
        if (prefs?.favorites) setFavorites(prefs.favorites);
        if (prefs?.customSources) setCustomSources(prefs.customSources);
        // Revalidate silently in the background; UI updates only when version/content changed.
        void run('live', payload, '', {
          silent: true,
          cacheKey: key,
          persistCache,
        });
        return;
      }
      void run(
        'live',
        { ...payload, ...(force ? { refresh: true } : {}) },
        force ? '正在刷新频道…' : '正在加载直播频道…',
        favoritesOnlyMode ? undefined : { cacheKey: key, persistCache },
      );
    },
    [liveCacheKey, run],
  );

  const choices = siteChoices(bootstrap.data);
  const firstSite = choices.find((c) => c.value)?.value || 'bttwoo';
  const activeSite = site ?? firstSite;

  useEffect(() => {
    generation.current++;
    setError('');
    setBusy('');
    setPlayback(undefined);
    setEpisodes(undefined);
    setActiveChannelTitle('');
    setLiveMenuOpen(false);
    if (source && enabled && mode === 'live') {
      loadLive(liveSource, group, channelQuery, false, false, onlyFavorites);
    }
    return () => {
      generation.current++;
    };
  }, [mode, source?.id, enabled]);

  useEffect(() => {
    if (mode !== 'vod' || !source || !enabled || results || bootstrap.isPending || (bootstrap.isPlaceholderData && bootstrap.isFetching)) return;
    void (params.get('q')?.trim()
      ? run('search', { site: activeSite, query }, '正在搜索点播…')
      : run('discover', { site: activeSite || firstSite, category }, '正在加载点播…'));
  }, [mode, source?.id, enabled, bootstrap.isPending, bootstrap.isPlaceholderData, bootstrap.isFetching, results]);

  // Clear stale handoff bar when returning via browser Back (bfcache).
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setPlayback(undefined);
        setActiveChannelTitle('');
      }
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  // The separate player receives only the server hash of account + source.
  const playerScope = useRef('');
  const userId = useAuthStore((s) => (s.verifiedUser ?? s.session?.user)?.id);
  const refreshLastChannel = useCallback(() => {
    const local = readJson<{ title: string; at: number }>(LAST_LIVE_KEY);
    const player = playerScope.current
      ? readJson<{ title: string; at: number }>(lastLiveKey(api.baseUrl, playerScope.current))
      : undefined;
    setLastLiveTitle((player && player.at > (local?.at ?? 0) ? player : local)?.title ?? '');
  }, [api.baseUrl, LAST_LIVE_KEY]);
  useEffect(() => {
    if (!source || !userId || !globalThis.crypto?.subtle) return;
    let active = true;
    const bytes = new TextEncoder().encode(userId + '\0' + source.id);
    void crypto.subtle.digest('SHA-256', bytes).then((digest) => {
      if (!active) return;
      const hash = Array.from(new Uint8Array(digest, 0, 12), (byte) => byte.toString(16).padStart(2, '0')).join('');
      playerScope.current = hash;
      refreshLastChannel();
    }).catch(() => {});
    return () => { active = false; };
  }, [api.baseUrl, source, userId, refreshLastChannel]);

  // Silently sync favorites and preferred lines when returning from the standalone live player.
  useEffect(() => {
    if (mode !== 'live' || !source || !enabled) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        refreshLastChannel();
        loadLive(liveSource, group, channelQuery, false, false, onlyFavorites);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [mode, source, enabled, liveSource, group, channelQuery, onlyFavorites, loadLive]);

  // Preload top live channel groups in the background so tapping group chips renders instantly.
  useEffect(() => {
    if (mode !== 'live' || !source || !enabled || !live || document.hidden) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || connection?.effectiveType?.includes('2g')) return;
    const liveGroups =
      live.tabs
        ?.find((t) => t.id === 'live')
        ?.forms[0]?.fields.find((f) => f.key === 'group')
        ?.options?.filter((opt) => opt.value && opt.value !== group)
        .slice(0, window.innerWidth < 768 ? 2 : 4) ?? [];
    if (!liveGroups.length) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const opt of liveGroups) {
          if (cancelled || document.hidden) return;
          const key = liveCacheKey(liveSource || 'default', opt.value, '');
          if (liveMemoryCache.current.has(key) || readJson<CachedPage>(key)) continue;
          try {
            const page = await api.sourcePage(source.id, 'tv', 'live', {
              limit: 200,
              ...(liveSource ? { source: liveSource } : {}),
              group: opt.value,
            });
            if (cancelled || document.hidden) return;
            const entry: CachedPage = { version: pageSignature(page), page, at: Date.now() };
            rememberLivePage(liveMemoryCache.current, key, entry);
            writeLiveCache(LIVE_CACHE_PREFIX, key, entry);
          } catch {}
        }
      })();
    }, 1200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mode, source, enabled, live, liveSource, group, api, liveCacheKey]);

  function tab(value: string) {
    setParams(value === 'vod' ? {} : { tab: value });
  }
  function choose(form: ExtensionForm) {
    void run(form.id, form.values ?? {}, form.id === 'episodes' ? '正在读取剧集…' : '正在解析播放地址…');
  }
  function toggleFavorite(title: string) {
    setFavorites((prev) => {
      const next = prev.includes(title) ? prev.filter((item) => item !== title) : [title, ...prev].slice(0, 500);
      writeJson(FAV_STORAGE_KEY, next);
      return next;
    });
    if (source) {
      void api.sourcePage(source.id, 'tv', 'live-pref', { op: 'favorite', title, source: liveSource }).catch(() => {});
    }
  }

  const active = mode === 'live' ? live : (episodes ?? results);
  const rawItems: PageItem[] = useMemo(() => active?.sections?.flatMap((s) => s.items) ?? [], [active]);
  const items: PageItem[] = useMemo(() => {
    if (mode !== 'live') return rawItems;
    return rawItems.filter(
      (item) => (!onlyFavorites || favorites.includes(item.title)) && (!onlyHttps || itemHasHttps(item)),
    );
  }, [mode, onlyFavorites, onlyHttps, rawItems, favorites]);

  const vodLineGroups = useMemo(() => {
    if (mode !== 'vod' || !episodes) return [] as Array<{ name: string; items: PageItem[] }>;
    const map = new Map<string, PageItem[]>();
    for (const item of rawItems) {
      const hasPlay = item.forms?.some((f) => f.id === 'play');
      if (!hasPlay) continue;
      const lineName = item.description?.trim() || '默认线路';
      const list = map.get(lineName) ?? [];
      list.push(item);
      map.set(lineName, list);
    }
    return [...map.entries()].map(([name, groupItems]) => ({ name, items: groupItems }));
  }, [mode, episodes, rawItems]);

  const currentVodLine = useMemo(() => {
    if (!vodLineGroups.length) return undefined;
    return vodLineGroups.find((g) => g.name === selectedVodLine) ?? vodLineGroups[0];
  }, [vodLineGroups, selectedVodLine]);

  const vodEpisodeItems = currentVodLine ? currentVodLine.items : rawItems;

  const liveForm = live?.tabs?.find((t) => t.id === 'live')?.forms[0];
  const liveSources = liveForm?.fields.find((f) => f.key === 'source')?.options ?? [];
  const groups = liveForm?.fields.find((f) => f.key === 'group')?.options ?? [];
  let ruleStatus: RuleStatusItem[] = [];
  let ruleSummary: RuleStatusSummary | undefined;
  let rulesTruncated = false;
  let configErrors: Array<{ url: string; message: string }> = [];
  try {
    const status = JSON.parse(bootstrap.data?.outputs?.find((o) => o.title === '来源状态')?.text ?? '{}');
    ruleStatus = Array.isArray(status.rules) ? status.rules : [];
    if (status.summary && typeof status.summary === 'object') ruleSummary = status.summary as RuleStatusSummary;
    rulesTruncated = Boolean(status.truncated);
    configErrors = Array.isArray(status.errors) ? status.errors : [];
  } catch {}

  const supportedCount = ruleSummary?.supported ?? ruleStatus.filter((r) => ruleCategoryOf(r) === 'supported').length;
  const unsupportedCount =
    ruleSummary?.unsupported ?? ruleStatus.filter((r) => ruleCategoryOf(r) === 'unsupported').length;
  const nonVodCount = ruleSummary?.nonVod ?? ruleStatus.filter((r) => ruleCategoryOf(r) === 'non-vod').length;
  const totalRules = ruleSummary?.total ?? ruleStatus.length;
  const filteredRules =
    ruleFilter === 'all' ? ruleStatus : ruleStatus.filter((r) => ruleCategoryOf(r) === ruleFilter);
  const probeById = useMemo(
    () => new Map((probeReport?.results ?? []).map((item) => [item.id, item])),
    [probeReport],
  );
  const builtinProbes = useMemo(
    () => (probeReport?.results ?? []).filter((item) => item.type === 'builtin'),
    [probeReport],
  );

  let liveSubUrl = '';
  let liveUpdatedAt = 0;
  try {
    const sub = JSON.parse(live?.outputs?.find((o) => o.title === '直播源订阅')?.text ?? '{}');
    if (typeof sub.url === 'string') liveSubUrl = sub.url;
    if (typeof sub.updatedAt === 'number' && Number.isFinite(sub.updatedAt)) liveUpdatedAt = sub.updatedAt;
  } catch {}

  const updatedLabel = liveUpdatedAt
    ? new Date(liveUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : '';

  function clearLiveCaches() {
    liveMemoryCache.current.clear();
    try {
      for (let i = window.localStorage.length - 1; i >= 0; i--) {
        const k = window.localStorage.key(i);
        if (k && k.startsWith(LIVE_CACHE_PREFIX)) window.localStorage.removeItem(k);
      }
    } catch {}
  }

  async function saveCustomLiveSource(event: FormEvent) {
    event.preventDefault();
    const name = srcName.trim();
    const url = srcUrl.trim();
    if (!name || !url) {
      setError('请填写直播源名称和 M3U / TXT 订阅地址');
      return;
    }
    setSourceNotice('');
    const editing = Boolean(srcEditId);
    const next = await run(
      'live-pref',
      {
        op: 'save-source',
        ...(srcEditId ? { sourceId: srcEditId } : {}),
        name,
        url,
        makeDefault: true,
        limit: 200,
      },
      editing ? '正在验证并保存直播源…' : '正在验证并添加直播源…',
    );
    if (next) {
      clearLiveCaches();
      setGroup('');
      setOnlyFavorites(false);
      setSrcEditId('');
      setSrcName('');
      setSrcUrl('');
      setSourceNotice(editing ? `已更新「${name}」并加载最新频道` : `已创建「${name}」并切换为当前直播源`);
    }
  }

  async function deleteCustomLiveSource(item: CustomLiveSourceItem) {
    setSourceNotice('');
    const next = await run(
      'live-pref',
      { op: 'delete-source', sourceId: item.id, source: liveSource, limit: 200 },
      `正在删除「${item.name}」…`,
    );
    if (next) {
      clearLiveCaches();
      if (srcEditId === item.id) {
        setSrcEditId('');
        setSrcName('');
        setSrcUrl('');
      }
      setSourceNotice(`已删除自定义源「${item.name}」`);
    }
  }

  function refreshLiveSource(targetSource = liveSource, targetLabel?: string) {
    setSourceNotice('');
    const src = targetSource || 'iptv';
    const sameSource = src === (liveSource || 'iptv');
    const activeGrp = sameSource ? group : '';
    const activeQ = sameSource ? channelQuery : '';
    if (!sameSource) {
      setGroup('');
      setChannelQuery('');
      setOnlyFavorites(false);
    }
    const key = liveCacheKey(src, activeGrp, activeQ);
    liveMemoryCache.current.delete(key);
    void run(
      'live',
      {
        source: src,
        ...(activeGrp ? { group: activeGrp } : {}),
        ...(activeQ ? { query: activeQ } : {}),
        refresh: true,
        limit: 200,
      },
      targetLabel ? `正在更新「${targetLabel}」…` : '正在更新当前直播源…',
      { cacheKey: key, persistCache: !activeQ.trim() },
    ).then((next) => {
      if (next) {
        const count = next.sections?.[0]?.items?.length ?? 0;
        setSourceNotice(`已更新${targetLabel ? `「${targetLabel}」` : '当前直播源'}（当前页 ${count} 个频道）`);
      }
    });
  }

  function copyLiveSubscription() {
    if (!liveSubUrl || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(liveSubUrl).then(
      () => {
        setM3uCopied(true);
        window.clearTimeout(m3uTimer.current);
        m3uTimer.current = window.setTimeout(() => setM3uCopied(false), 2000);
      },
      () => {},
    );
  }

  const playLiveItem = useCallback(
    (item: PageItem) => {
      const lines = (item.forms ?? []).filter((f) => f.id === 'live-play');
      const preferredId = parseLivePrefs(live)?.preferred?.[item.title];
      const target =
        (preferredId ? lines.find((f) => String(f.values?.channel ?? '') === preferredId) : undefined) ?? lines[0];
      if (!target) return;
      setActiveChannelTitle(item.title);
      setLastLiveTitle(item.title);
      writeJson(LAST_LIVE_KEY, { title: item.title, at: Date.now() });
      void run('live-play', target.values ?? {}, `正在打开 ${item.title}…`);
    },
    [live, run],
  );

  const playVodEpisode = useCallback(
    (item: PageItem, form: ExtensionForm) => {
      const key = `${String(form.values?.site ?? '')}:${String(form.values?.ref ?? '')}:${String(form.values?.episode ?? item.title)}`;
      setActiveEpisodeKey(key);
      if (episodes) {
        recordVodHistory({
          title: episodes.title,
          site: String(form.values?.site ?? (activeSite || firstSite)),
          ref: String(form.values?.ref ?? ''),
          episodeTitle: item.title,
          poster: activeVodPoster,
        });
      }
      void run('play', form.values ?? {}, `正在解析 ${item.title}…`);
    },
    [episodes, activeSite, firstSite, activeVodPoster, recordVodHistory, run],
  );

  async function refreshTvConfig() {
    if (!source) return;
    const n = ++generation.current;
    setBusy('正在刷新配置…');
    setError('');
    setConfigNotice('');
    try {
      const next = await api.sourcePage(source.id, 'tv', 'refresh-config', {});
      if (generation.current !== n) return;
      if (next?.outputs?.some((o) => o.title === '来源状态') || next?.tabs?.length) {
        queryClient.setQueryData(['tv-page', scope], next);
        if (bootstrapKey) writeJson(bootstrapKey, next);
      } else {
        const refreshed = await bootstrap.refetch();
        if (refreshed.error) throw refreshed.error;
      }
      setSite(undefined);
      setResults(undefined);
      setProbeReport(undefined);
      setConfigNotice('已刷新 TVBox 配置与来源状态。');
    } catch (reason) {
      if (generation.current === n)
        setError(reason instanceof Error ? reason.message : '配置刷新失败，请稍后重试。');
    } finally {
      if (generation.current === n) setBusy('');
    }
  }

  async function probeSources() {
    if (!source) return;
    const n = ++generation.current;
    setBusy('正在测试可用性…');
    setError('');
    try {
      const next = await api.sourcePage(source.id, 'tv', 'probe', {});
      if (generation.current !== n) return;
      const raw = next?.outputs?.find((o) => o.title === '测活结果')?.text;
      if (!raw) throw new Error('未返回测活结果');
      const parsed = JSON.parse(raw) as ProbeReport;
      setProbeReport({
        ...parsed,
        results: Array.isArray(parsed.results) ? parsed.results : [],
      });
    } catch (reason) {
      if (generation.current === n)
        setError(reason instanceof Error ? reason.message : '测活失败，请稍后重试。');
    } finally {
      if (generation.current === n) setBusy('');
    }
  }

  function openVodSource(ruleId: string) {
    setSite(ruleId);
    setQuery('');
    setEpisodes(undefined);
    setPlayback(undefined);
    setResults(undefined);
    tab('vod');
  }

  if (!enabled)
    return (
      <main className="tv-page">
        <h1>TV</h1>
        <p>此账号尚未启用影音，请联系管理员。</p>
      </main>
    );

  return (
    <main className={'tv-page' + (mode === 'live' ? ' is-live-mode' : '')}>
      <header className="tv-header">
        <h1>TV</h1>
        <nav className="tv-tabs" aria-label="TV 功能">
          {[
            ['vod', '点播'],
            ['live', '直播'],
            ['sources', '来源'],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="tv-tab-btn"
              aria-current={mode === id ? 'page' : undefined}
              onClick={() => tab(id!)}
            >
              {label}
            </button>
          ))}
        </nav>
        <div className="tv-header-actions">
          {mode === 'live' ? (
            <div className="tv-more-wrap" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="tv-icon-btn"
                aria-label="直播更多选项"
                aria-expanded={liveMenuOpen}
                onClick={() => setLiveMenuOpen((v) => !v)}
              >
                <Icon name="more" size={18} />
              </button>
              {liveMenuOpen && (
                <div className="tv-more-menu" ref={menuRef} role="menu">
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={onlyHttps}
                    onClick={() => {
                      setOnlyHttps((prev) => !prev);
                      setLiveMenuOpen(false);
                    }}
                  >
                    <span>仅看 HTTPS 频道</span>
                    {onlyHttps && <Icon name="check" size={16} />}
                  </button>
                  {liveSubUrl && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        copyLiveSubscription();
                        setLiveMenuOpen(false);
                      }}
                    >
                      <span>{m3uCopied ? '已复制 M3U 地址' : '复制 M3U 订阅'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setSourceMgrOpen((v) => !v);
                      setLiveMenuOpen(false);
                    }}
                  >
                    <span>{sourceMgrOpen ? '收起直播源管理' : '新建 / 管理直播源'}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!!busy}
                    onClick={() => {
                      setLiveMenuOpen(false);
                      refreshLiveSource(liveSource);
                    }}
                  >
                    <span>立即更新当前源</span>
                  </button>
                </div>
              )}
            </div>
          ) : (
            <button
              type="button"
              className="tv-icon-btn"
              aria-label="刷新"
              disabled={!!busy}
              onClick={() =>
                mode === 'sources'
                  ? void refreshTvConfig()
                  : void run('discover', { site: activeSite || firstSite, category }, '正在刷新点播…')
              }
            >
              <Icon name="refresh" size={18} />
            </button>
          )}
        </div>
      </header>
      {pending || (bootstrap.isPending && source && !bootstrap.data) ? (
        <BusyIndicator busy label="正在加载 TV 来源…" />
      ) : null}
      {failed || bootstrap.error ? <p role="alert">TV 来源加载失败，请刷新重试。</p> : null}
      {!pending && !source && (
        <p>
          还没有启用的 TV 来源。
          {admin && <Link to="/sources/manage/new?type=reader.tv%2Fvideo-tv&name=TV">添加 TV 来源</Link>}
        </p>
      )}
      {source && mode === 'vod' && (
        <form
          className="tv-toolbar"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setPlayback(undefined);
            void run('search', { site: activeSite, query }, '正在搜索点播…');
          }}
        >
          <label>
            点播来源
            <Select
              value={activeSite}
              onChange={(e) => {
                const nextSite = e.currentTarget.value;
                setSite(nextSite);
                setPlayback(undefined);
                setEpisodes(undefined);
                if (query.trim()) {
                  void run('search', { site: nextSite, query }, '正在搜索点播…');
                } else if (nextSite) {
                  void run('discover', { site: nextSite, category }, '正在加载点播…');
                }
              }}
            >
              {(choices.length
                ? choices
                : [
                    { value: 'bttwoo', label: '比特' },
                    { value: 'wencai', label: '文采' },
                  ]
              ).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="tv-query field is-stacked">
            片名
            <input
              type="search"
              value={query}
              maxLength={200}
              placeholder="输入片名搜索"
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </label>
          <Button type="submit" className="primary" disabled={!query.trim() || !!busy}>
            搜索
          </Button>
          <label>
            分类
            <Select
              value={category}
              onChange={(e) => {
                setCategory(e.currentTarget.value);
                setPlayback(undefined);
                void run('discover', { site: activeSite || firstSite, category: e.currentTarget.value }, '正在加载分类…');
              }}
            >
              <option value="1">电影</option>
              <option value="2">电视剧</option>
              <option value="animation">动漫</option>
            </Select>
          </label>
        </form>
      )}
      {mode === 'sources' && (
        <section className="tv-source-settings">
          <h2>TVBox 配置</h2>
          <p>配置提供点播规则和直播列表。来源访问失败会单独提示，不会当成“没有结果”。</p>
          {admin ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!source) return;
                const n = ++generation.current;
                setBusy('正在导入配置…');
                setError('');
                try {
                  const addresses = [
                    ...new Set(configText.replace(/\\(?=[:./])/g, '').match(/https?:\/\/[^\s<>"'\]\)]+/g) ?? []),
                  ];
                  const skipped = addresses.filter((address) => /\.md5(?:[?#]|$)/i.test(address)).length;
                  const configUrls = addresses.filter((address) => !/\.md5(?:[?#]|$)/i.test(address));
                  if (configText.trim() && !configUrls.length)
                    throw new Error('没有可导入的配置地址；MD5 校验地址不能作为配置。');
                  const nextConfig: Record<string, unknown> = { ...source.config, configUrls };
                  await api.saveSource(source.id, { config: nextConfig });
                  if (generation.current !== n) return;
                  await queryClient.invalidateQueries({ queryKey: ['sources', api.baseUrl] });
                  if (generation.current !== n) return;
                  const refreshed = await bootstrap.refetch();
                  if (generation.current !== n) return;
                  if (refreshed.error) throw refreshed.error;
                  const normalizedText = configUrls.join('\n');
                  lastSyncedConfigRef.current = { sourceId: source.id, urls: normalizedText };
                  setConfigText(normalizedText);
                  setSite(undefined);
                  setResults(undefined);
                  setProbeReport(undefined);
                  setConfigNotice(
                    '已保存配置，来源列表已刷新。' + (skipped ? `已跳过 ${skipped} 个 MD5 校验地址。` : ''),
                  );
                } catch (reason) {
                  if (generation.current === n) setError(reason instanceof Error ? reason.message : '配置导入失败');
                } finally {
                  if (generation.current === n) setBusy('');
                }
              }}
            >
              <label className="field is-stacked">
                配置地址，每行一个
                <textarea
                  rows={6}
                  value={configText}
                  placeholder="TVBox JSON 配置地址"
                  onChange={(e) => setConfigText(e.currentTarget.value)}
                />
              </label>
              <Button type="submit" disabled={!!busy}>
                保存并导入
              </Button>
              <Link to={'/sources/manage/' + source?.id}>直播列表设置</Link>
            </form>
          ) : (
            <p>由管理员统一维护配置，你可以在点播、直播中选择来源。</p>
          )}
          {configNotice && <p role="status">{configNotice}</p>}
          {bootstrap.data?.notice && <p role="status">{bootstrap.data.notice}</p>}
          {configErrors.map((item) => (
            <p role="alert" key={item.url}>
              {item.url}：{item.message}
            </p>
          ))}
          {ruleStatus.length > 0 && (
            <section aria-label="来源适配状态">
              <header className="tv-live-section-head">
                <h2>
                  来源状态
                  <span className="tv-live-count">
                    可用 {supportedCount} · 未移植 {unsupportedCount} · 网盘/工具 {nonVodCount}
                  </span>
                </h2>
                {supportedCount > 0 && (
                  <div className="tv-live-head-tools">
                    <button
                      type="button"
                      className="tv-filter-pill"
                      disabled={!!busy}
                      onClick={() => void probeSources()}
                    >
                      测试可用性
                    </button>
                  </div>
                )}
              </header>
              <div className="tv-group-chips" role="group" aria-label="来源状态筛选">
                {(
                  [
                    ['supported', `可用 ${supportedCount}`],
                    ['unsupported', `未移植 ${unsupportedCount}`],
                    ['non-vod', `网盘/工具 ${nonVodCount}`],
                    ['all', `全部 ${totalRules}`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="tv-chip"
                    aria-pressed={ruleFilter === key}
                    onClick={() => setRuleFilter(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {ruleFilter === 'unsupported' && (
                <p className="tv-custom-notice">
                  网页端不运行安卓 DEX/JAR 字节码，仅自动运行 CMS / XBPQ / AppYsV2 及已移植规则，其他规则请直接在「可用」列表选源或换用带 CMS/XBPQ 的配置。
                </p>
              )}
              {probeReport && (
                <p className="tv-custom-notice" role="status">
                  测活完成：可用 {probeReport.okCount} / {probeReport.total}
                  {builtinProbes.length > 0
                    ? `（内置源：${builtinProbes.map((item) => `${item.name} ${item.ok ? '可用' : '不可用'}`).join(' · ')}）`
                    : ''}
                </p>
              )}
              {filteredRules.length === 0 ? (
                <p className="tv-live-empty">当前分组暂无来源。</p>
              ) : (
                <ul className="tv-rule-status">
                  {filteredRules.map((rule) => {
                    const isSupported = ruleCategoryOf(rule) === 'supported';
                    const probe = probeById.get(rule.id);
                    const probeText = probe
                      ? probe.ok
                        ? `可用 · ${probe.count} 条 · ${probe.latencyMs}ms`
                        : `不可用${probe.error ? ` · ${probe.error}` : ''}`
                      : '';
                    return (
                      <li key={rule.id}>
                        {isSupported ? (
                          <button
                            type="button"
                            className="tv-live-main"
                            disabled={!!busy}
                            onClick={() => openVodSource(rule.id)}
                          >
                            <span className="tv-live-name-wrap">
                              <strong>{rule.name}</strong>
                              <span>
                                {ruleTypeLabel(rule)}
                                {probeText ? ` · ${probeText}` : ''}
                              </span>
                            </span>
                            <Icon name="chevron-right" size={16} />
                          </button>
                        ) : (
                          <>
                            <strong>{rule.name}</strong>
                            <span>{ruleTypeLabel(rule)}</span>
                          </>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {rulesTruncated && <p className="tv-custom-notice">规则较多，已优先展示可用来源。</p>}
            </section>
          )}
        </section>
      )}
      {busy && <BusyIndicator busy label={busy} />}
      {error && (
        <p className="tv-error" role="alert">
          {error}
        </p>
      )}
      {source && mode === 'live' && (
        <section className="tv-live-panel" aria-label="直播频道面板">
          {playback && (
            <SourcePlaybackPlayer
              key={playback.path}
              playback={playback}
              baseUrl={api.baseUrl}
              onClose={() => {
                setPlayback(undefined);
                setActiveChannelTitle('');
              }}
              liveMode
            />
          )}
          <form
            className="tv-live-toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              window.clearTimeout(liveSearchTimer.current);
              setOnlyFavorites(false);
              loadLive(liveSource, group, channelQuery, false);
            }}
          >
            <div className="tv-live-search">
              <Icon name="search" size={16} />
              <input
                type="search"
                aria-label="搜索频道"
                value={channelQuery}
                placeholder="搜央视、卫视或频道名"
                maxLength={120}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  setChannelQuery(val);
                  window.clearTimeout(liveSearchTimer.current);
                  liveSearchTimer.current = window.setTimeout(() => {
                    setOnlyFavorites(false);
                    loadLive(liveSource, val.trim() ? '' : group, val.trim(), false);
                  }, 320);
                }}
              />
            </div>
            <div className="tv-live-source">
              <Select
                aria-label="直播来源"
                value={liveSource || 'iptv'}
                onChange={(e) => {
                  const nextSource = e.currentTarget.value;
                  setLiveSource(nextSource);
                  writeJson(DEFAULT_LIVE_SOURCE_KEY, nextSource);
                  setGroup('');
                  setOnlyFavorites(false);
                  setOnlyHttps(false);
                  loadLive(nextSource, '', '', false, true);
                }}
              >
                {(liveSources.length ? liveSources : [{ value: 'iptv', label: '国内央视与卫视（咪咕/电信）' }]).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
          </form>
          {sourceMgrOpen && (
            <section className="tv-custom-sources" ref={managerRef} aria-label="直播源管理">
              <div className="tv-custom-head">
                <div>
                  <strong>直播源管理</strong>
                  {updatedLabel && <small>上次更新 {updatedLabel}</small>}
                </div>
                <div className="tv-custom-head-actions">
                  <Button type="button" disabled={!!busy} onClick={() => refreshLiveSource(liveSource)}>
                    更新当前源
                  </Button>
                  <Button type="button" onClick={() => setSourceMgrOpen(false)}>
                    收起
                  </Button>
                </div>
              </div>
              <form className="tv-custom-form" onSubmit={(e) => void saveCustomLiveSource(e)}>
                <input
                  type="text"
                  aria-label="直播源名称"
                  placeholder="源名称（如：自用电信源）"
                  maxLength={60}
                  value={srcName}
                  onChange={(e) => setSrcName(e.currentTarget.value)}
                />
                <input
                  type="url"
                  aria-label="直播源地址"
                  placeholder="M3U / TXT 订阅地址（http/https）"
                  maxLength={2048}
                  value={srcUrl}
                  onChange={(e) => setSrcUrl(e.currentTarget.value)}
                />
                <div className="tv-custom-form-actions">
                  <Button type="submit" className="primary" disabled={!!busy || !srcName.trim() || !srcUrl.trim()}>
                    {srcEditId ? '保存修改' : '添加并使用'}
                  </Button>
                  {srcEditId && (
                    <Button
                      type="button"
                      onClick={() => {
                        setSrcEditId('');
                        setSrcName('');
                        setSrcUrl('');
                      }}
                    >
                      取消编辑
                    </Button>
                  )}
                </div>
              </form>
              {sourceNotice && (
                <p className="tv-custom-notice" role="status">
                  {sourceNotice}
                </p>
              )}
              {customSources.length > 0 && (
                <ul className="tv-custom-list">
                  {customSources.map((item) => (
                    <li key={item.id} className="tv-custom-item">
                      <div className="tv-custom-item-info">
                        <strong>{item.name}</strong>
                        <small>{item.url}</small>
                      </div>
                      <div className="tv-custom-item-actions">
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => {
                            setGroup('');
                            setOnlyFavorites(false);
                            loadLive(item.id, '', '', false, true);
                          }}
                        >
                          使用
                        </button>
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => refreshLiveSource(item.id, item.name)}
                        >
                          更新
                        </button>
                        <button
                          type="button"
                          disabled={!!busy}
                          onClick={() => {
                            setSrcEditId(item.id);
                            setSrcName(item.name);
                            setSrcUrl(item.url);
                          }}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="is-danger"
                          disabled={!!busy}
                          onClick={() => void deleteCustomLiveSource(item)}
                        >
                          删除
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          {!sourceMgrOpen && sourceNotice && (
            <p className="tv-custom-notice" role="status">
              {sourceNotice}
            </p>
          )}
          {groups.length > 0 && (
            <div className="tv-group-chips" role="tablist" aria-label="频道分组">
              {favorites.length > 0 && (
                <button
                  type="button"
                  className="tv-chip"
                  aria-pressed={onlyFavorites}
                  onClick={() => {
                    const nextFav = !onlyFavorites;
                    setOnlyFavorites(nextFav);
                    loadLive(liveSource, nextFav ? '' : group, nextFav ? '' : channelQuery, false, false, nextFav);
                  }}
                >
                  <Icon name="star" size={14} filled={onlyFavorites} />
                  <span>收藏 {favorites.length}</span>
                </button>
              )}
              {groups.map((option) => (
                <button
                  key={option.value || 'all'}
                  type="button"
                  className="tv-chip"
                  aria-pressed={!onlyFavorites && group === option.value}
                  onClick={() => {
                    setOnlyFavorites(false);
                    setGroup(option.value);
                    loadLive(liveSource, option.value, channelQuery, false);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          {!active && busy && (
            <div className="tv-live-skeleton" aria-hidden="true">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="tv-skeleton-row" />
              ))}
            </div>
          )}
          {active && (
            <section className="tv-list-section tv-live-list-wrap" aria-label="直播频道">
              {lastLiveTitle &&
                !playback &&
                (() => {
                  const resumeItem = rawItems.find((it) => it.title === lastLiveTitle);
                  if (!resumeItem) return null;
                  return (
                    <button
                      type="button"
                      className="tv-resume-pill"
                      disabled={!!busy}
                      onClick={() => playLiveItem(resumeItem)}
                    >
                      <Icon name="play" size={14} filled />
                      <span>继续观看 · {resumeItem.title}</span>
                      <Icon name="chevron-right" size={16} />
                    </button>
                  );
                })()}
              <header className="tv-live-section-head">
                <h2>
                  {onlyFavorites ? '收藏频道' : group || '全部频道'}
                  <span className="tv-live-count">{items.length}</span>
                </h2>
                <div className="tv-live-head-tools">
                  {onlyHttps && (
                    <button type="button" className="tv-filter-pill" onClick={() => setOnlyHttps(false)}>
                      仅 HTTPS ×
                    </button>
                  )}
                  <button
                    type="button"
                    className="tv-filter-pill"
                    disabled={!!busy}
                    onClick={() => refreshLiveSource(liveSource)}
                  >
                    更新源
                  </button>
                  <button
                    type="button"
                    className="tv-filter-pill"
                    aria-expanded={sourceMgrOpen}
                    onClick={() => setSourceMgrOpen((v) => !v)}
                  >
                    {sourceMgrOpen ? '收起管理' : '+ 自定义源'}
                  </button>
                </div>
              </header>
              {active.notice && active.noticeKind === 'error' && (
                <p role="alert" className="tv-error">
                  {active.notice}
                </p>
              )}
              {!busy && !items.length && !active.noticeKind && (
                <p className="tv-live-empty">
                  {onlyFavorites
                    ? '暂无收藏频道，点右侧星标收藏常看台'
                    : active.sections?.[0]?.emptyText || '没有匹配频道，请换分组或关键词'}
                </p>
              )}
              {items.length > 0 && (
                <ul className="tv-results tv-live-list">
                  {items.map((item, index) => {
                    const liveForms = (item.forms ?? []).filter((f) => f.id === 'live-play');
                    const primary = liveForms[0];
                    const isPlaying = activeChannelTitle === item.title;
                    const isFav = favorites.includes(item.title);
                    const itemGroup = item.description?.split(' · ')[0] ?? '';
                    const showSub = (!group || Boolean(channelQuery.trim())) && Boolean(itemGroup);
                    return (
                      <li
                        key={String(primary?.values?.channel ?? index)}
                        className={'tv-live-item' + (isPlaying ? ' is-active' : '')}
                      >
                        <button
                          type="button"
                          disabled={!!busy || !primary}
                          aria-current={isPlaying ? 'true' : undefined}
                          className="tv-live-main"
                          onClick={() => playLiveItem(item)}
                        >
                          <span className="tv-live-num">{String(index + 1).padStart(2, '0')}</span>
                          <span className="tv-live-name-wrap">
                            <strong className="tv-live-title">{item.title}</strong>
                            {showSub && <small className="tv-live-group">{itemGroup}</small>}
                          </span>
                          {isPlaying ? (
                            <span className="tv-eq" aria-label="播放中">
                              <i />
                              <i />
                              <i />
                            </span>
                          ) : (
                            <span className="tv-live-meta-tag">
                              {liveForms.length > 1 ? `${liveForms.length} 线` : ''}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className={'tv-fav-btn' + (isFav ? ' is-fav' : '')}
                          aria-label={isFav ? `取消收藏 ${item.title}` : `收藏 ${item.title}`}
                          aria-pressed={isFav}
                          onClick={() => toggleFavorite(item.title)}
                        >
                          <Icon name="star" size={16} filled={isFav} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {!onlyFavorites && (
                <div className="tv-pagination">
                  {active.forms
                    .filter((f) => f.submit === '下一页' || f.submit === '上一页')
                    .map((f) => (
                      <Button key={f.submit} disabled={!!busy} onClick={() => choose(f)}>
                        {f.title || f.submit}
                      </Button>
                    ))}
                </div>
              )}
            </section>
          )}
        </section>
      )}
      {source && mode === 'vod' && !episodes && vodHistory.length > 0 && (
        <section className="tv-history-strip" aria-label="继续观看">
          <span className="tv-history-label">继续观看</span>
          <div className="tv-history-list">
            {vodHistory.map((entry) => (
              <button
                key={`${entry.site}:${entry.ref}`}
                type="button"
                className="tv-history-chip"
                disabled={!!busy}
                onClick={() => {
                  setActiveVodPoster(entry.poster);
                  void run('episodes', { site: entry.site, ref: entry.ref }, `正在打开 ${entry.title}…`);
                }}
              >
                <strong>{entry.title}</strong>
                <small>{entry.episodeTitle}</small>
              </button>
            ))}
          </div>
        </section>
      )}
      {playback && mode === 'vod' && (
        <SourcePlaybackPlayer
          key={playback.path}
          playback={playback}
          baseUrl={api.baseUrl}
          onClose={() => setPlayback(undefined)}
        />
      )}
      {mode === 'vod' && active && (
        <section className="tv-list-section" aria-label="点播结果" ref={episodes ? episodesRef : undefined}>
          <header>
            <h2>{episodes ? episodes.title : (active.sections?.[0]?.title ?? '节目')}</h2>
            {episodes && (
              <Button
                onClick={() => {
                  setEpisodes(undefined);
                  setPlayback(undefined);
                }}
              >
                返回列表
              </Button>
            )}
          </header>
          {active.notice && (
            <p
              role={active.noticeKind === 'error' ? 'alert' : 'status'}
              className={active.noticeKind === 'error' ? 'tv-error' : undefined}
            >
              {active.notice}
            </p>
          )}
          {!busy && !items.length && !active.noticeKind && (
            <p>{active.sections?.[0]?.emptyText || '没有匹配结果，请换片名或来源。'}</p>
          )}
          {episodes ? (
            <>
              {vodLineGroups.length > 1 && (
                <div className="tv-line-tabs" role="tablist" aria-label="播放线路">
                  {vodLineGroups.map((line) => (
                    <Button
                      key={line.name}
                      type="button"
                      aria-pressed={currentVodLine?.name === line.name}
                      onClick={() => setSelectedVodLine(line.name)}
                    >
                      {line.name} ({line.items.length})
                    </Button>
                  ))}
                </div>
              )}
              <ul className="tv-episodes">
                {vodEpisodeItems.map((item, index) => {
                  const form = item.forms?.find((f) => ['play', 'episodes'].includes(f.id));
                  const epKey = `${String(form?.values?.site ?? '')}:${String(form?.values?.ref ?? '')}:${String(form?.values?.episode ?? item.title)}`;
                  const isCurrent = Boolean(activeEpisodeKey && epKey === activeEpisodeKey);
                  return (
                    <li key={String(form?.values?.episode ?? form?.values?.ref ?? index)}>
                      <button
                        type="button"
                        disabled={!!busy || !form}
                        aria-current={isCurrent ? 'true' : undefined}
                        className={'tv-result' + (isCurrent ? ' is-active' : '')}
                        onClick={() => {
                          if (!form) return;
                          if (form.id === 'play') playVodEpisode(item, form);
                          else choose(form);
                        }}
                      >
                        <strong>{item.title}</strong>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <ul className="tv-results tv-poster-grid">
              {items.map((item, index) => {
                const form = item.forms?.find((f) => ['episodes', 'play'].includes(f.id));
                return (
                  <li key={String(form?.values?.ref ?? index)}>
                    <button
                      type="button"
                      disabled={!!busy || !form}
                      className="tv-poster-card"
                      onClick={() => {
                        if (!form) return;
                        setActiveVodPoster(item.poster);
                        choose(form);
                      }}
                    >
                      <div className="tv-poster-box">
                        <PosterThumb poster={item.poster} title={item.title} />
                        {item.description && <span className="tv-poster-badge">{item.description}</span>}
                      </div>
                      <strong className="tv-poster-title">{item.title}</strong>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="tv-pagination">
            {active.forms
              .filter((f) => f.submit === '下一页' || f.submit === '上一页')
              .map((f) => (
                <Button key={f.submit} disabled={!!busy} onClick={() => choose(f)}>
                  {f.title || f.submit}
                </Button>
              ))}
          </div>
        </section>
      )}
    </main>
  );
}
