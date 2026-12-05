import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ExtensionForm, ExtensionPage } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useMediaEnabled } from '../../../shared/stores/features.ts';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { SourcePlaybackPlayer } from '../../sources/components/SourcePlaybackPlayer.tsx';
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

const FAV_STORAGE_KEY = 'reader.tv.liveFavorites';
const VOD_HISTORY_KEY = 'reader.tv.vodHistory';

function readFavorites(): string[] {
  try {
    const raw = window.localStorage.getItem(FAV_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function readVodHistory(): VodHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(VOD_HISTORY_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter(
          (x): x is VodHistoryEntry =>
            Boolean(x && typeof x.title === 'string' && typeof x.site === 'string' && typeof x.ref === 'string'),
        )
      : [];
  } catch {
    return [];
  }
}

function itemHasHttps(item: PageItem): boolean {
  return (item.forms ?? []).some((f) => /\(HTTPS\)/i.test(f.submit)) || /\bHTTPS\b/i.test(item.description ?? '');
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

export function TvPage() {
  const { api } = useRuntime(),
    enabled = useMediaEnabled();
  const admin = useAuthStore((s) => s.verifiedUser?.role === 'admin');
  const [params, setParams] = useSearchParams();
  const mode = params.get('tab') === 'live' ? 'live' : params.get('tab') === 'sources' ? 'sources' : 'vod';
  const sources = useQuery({ queryKey: ['sources', api.baseUrl], queryFn: () => api.sources(), enabled });
  const source = sources.data?.find((s) => s.enabled && s.pluginId === 'reader.tv' && s.sourceType === 'video-tv');
  const bootstrap = useQuery({
    queryKey: ['tv-page', api.baseUrl, source?.id],
    queryFn: () => api.sourcePage(source!.id, 'tv'),
    enabled: !!source && enabled,
    retry: false,
  });
  const [site, setSite] = useState('bttwoo'),
    [query, setQuery] = useState(params.get('q') ?? '');
  const [category, setCategory] = useState('1');
  const [results, setResults] = useState<ExtensionPage>(),
    [episodes, setEpisodes] = useState<ExtensionPage>();
  const [selectedVodLine, setSelectedVodLine] = useState('');
  const [activeEpisodeKey, setActiveEpisodeKey] = useState('');
  const [activeVodPoster, setActiveVodPoster] = useState<string | undefined>();
  const [autoNext, setAutoNext] = useState(true);
  const [vodHistory, setVodHistory] = useState<VodHistoryEntry[]>(readVodHistory);
  const [live, setLive] = useState<ExtensionPage>(),
    [liveSource, setLiveSource] = useState('xc-live'),
    [group, setGroup] = useState(''),
    [channelQuery, setChannelQuery] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [onlyHttps, setOnlyHttps] = useState(false);
  const [favorites, setFavorites] = useState<string[]>(readFavorites);
  const [m3uCopied, setM3uCopied] = useState(false);
  const [activeChannelTitle, setActiveChannelTitle] = useState('');
  const [activeLines, setActiveLines] = useState<ExtensionForm[]>([]);
  const [activeLineIndex, setActiveLineIndex] = useState(0);
  const [failoverNotice, setFailoverNotice] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [playback, setPlayback] = useState<ExtensionPage['playback']>();
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [configText, setConfigText] = useState(''),
    [proxyText, setProxyText] = useState(''),
    [configNotice, setConfigNotice] = useState('');
  const generation = useRef(0);
  const m3uTimer = useRef<number | undefined>(undefined);
  const liveStageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setConfigText(Array.isArray(source?.config?.configUrls) ? source.config.configUrls.join('\n') : '');
    setProxyText(typeof source?.config?.relayProxyUrl === 'string' ? source.config.relayProxyUrl : '');
  }, [source?.id]);

  useEffect(() => () => window.clearTimeout(m3uTimer.current), []);

  const recordVodHistory = useCallback((entry: VodHistoryEntry) => {
    setVodHistory((prev) => {
      const next = [entry, ...prev.filter((item) => !(item.site === entry.site && item.ref === entry.ref))].slice(
        0,
        10,
      );
      try {
        window.localStorage.setItem(VOD_HISTORY_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const run = useCallback(
    async (action: string, values: Record<string, unknown>, label: string) => {
      if (!source) return;
      const n = ++generation.current;
      setBusy(label);
      setError('');
      try {
        const next = await api.sourcePage(source.id, 'tv', action, values);
        if (generation.current !== n) return;
        if (action === 'live' || action === 'live-play') setLive(next);
        else if (action === 'episodes' || action === 'play') {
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
        if (generation.current === n)
          setError(reason instanceof Error ? reason.message : '来源访问失败，请换源后重试。');
      } finally {
        if (generation.current === n) setBusy('');
      }
    },
    [api, source],
  );

  useEffect(() => {
    generation.current++;
    setError('');
    setBusy('');
    setPlayback(undefined);
    setEpisodes(undefined);
    setActiveChannelTitle('');
    setActiveLines([]);
    setActiveLineIndex(0);
    setFailoverNotice('');
    setDrawerOpen(false);
    if (source && enabled) {
      if (mode === 'live') void run('live', { source: liveSource }, '正在加载直播频道…');
      else if (mode === 'vod' && !results)
        void (params.get('q')?.trim()
          ? run('search', { site, query }, '正在搜索点播…')
          : run('discover', { site: site || 'bttwoo', category }, '正在加载点播…'));
    }
    return () => {
      generation.current++;
    };
  }, [mode, source?.id, enabled]);

  function tab(value: string) {
    setParams(value === 'vod' ? {} : { tab: value });
  }
  function choose(form: ExtensionForm) {
    void run(form.id, form.values ?? {}, form.id === 'episodes' ? '正在读取剧集…' : '正在解析播放地址…');
  }
  function toggleFavorite(title: string) {
    setFavorites((prev) => {
      const next = prev.includes(title) ? prev.filter((item) => item !== title) : [title, ...prev].slice(0, 100);
      try {
        window.localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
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
  const choices = siteChoices(bootstrap.data);

  let ruleStatus: Array<{ id: string; name: string; type: string; reason?: string }> = [];
  let configErrors: Array<{ url: string; message: string }> = [];
  let externalProxyUrl = '';
  try {
    const status = JSON.parse(bootstrap.data?.outputs?.find((o) => o.title === '来源状态')?.text ?? '{}');
    ruleStatus = status.rules ?? [];
    configErrors = status.errors ?? [];
    externalProxyUrl = typeof status.relayProxyUrl === 'string' ? status.relayProxyUrl : '';
  } catch {}

  let liveSubUrl = '';
  try {
    const sub = JSON.parse(live?.outputs?.find((o) => o.title === '直播源订阅')?.text ?? '{}');
    if (typeof sub.url === 'string') liveSubUrl = sub.url;
  } catch {}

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
    (item: PageItem, lineIndex = 0) => {
      const lines = (item.forms ?? []).filter((f) => f.id === 'live-play');
      const target = lines[lineIndex] ?? lines[0];
      if (!target) return;
      setActiveChannelTitle(item.title);
      setActiveLines(lines);
      setActiveLineIndex(lineIndex);
      setFailoverNotice('');
      liveStageRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      void run('live-play', target.values ?? {}, `正在切换到 ${item.title}…`);
    },
    [run],
  );

  const switchLine = useCallback(
    (index: number) => {
      const target = activeLines[index];
      if (!target) return;
      setActiveLineIndex(index);
      setFailoverNotice('');
      void run('live-play', target.values ?? {}, `正在切换到线路 ${index + 1}…`);
    },
    [activeLines, run],
  );

  const handleLiveFailover = useCallback(() => {
    if (mode !== 'live' || !activeLines.length) return;
    const nextIndex = activeLineIndex + 1;
    if (nextIndex < activeLines.length) {
      const nextForm = activeLines[nextIndex]!;
      setActiveLineIndex(nextIndex);
      setFailoverNotice(`线路 ${activeLineIndex + 1} 不可用，已自动尝试线路 ${nextIndex + 1}…`);
      void run('live-play', nextForm.values ?? {}, `正在尝试线路 ${nextIndex + 1}…`);
    } else if (activeLines.length > 1) {
      setFailoverNotice(`该频道全部 ${activeLines.length} 条线路均暂不可用，请切换其他频道或直播来源。`);
    }
  }, [mode, activeLines, activeLineIndex, run]);

  const activeChannelIdx = useMemo(
    () => (mode === 'live' && activeChannelTitle ? items.findIndex((i) => i.title === activeChannelTitle) : -1),
    [mode, activeChannelTitle, items],
  );

  const stepChannel = useCallback(
    (delta: number) => {
      if (mode !== 'live' || !items.length || busy) return;
      const base = activeChannelIdx >= 0 ? activeChannelIdx : delta > 0 ? -1 : items.length;
      const nextIdx = (base + delta + items.length) % items.length;
      const target = items[nextIdx];
      if (target) playLiveItem(target, 0);
    },
    [mode, items, busy, activeChannelIdx, playLiveItem],
  );

  const playVodEpisode = useCallback(
    (item: PageItem, form: ExtensionForm) => {
      const key = `${String(form.values?.site ?? '')}:${String(form.values?.ref ?? '')}:${String(form.values?.episode ?? item.title)}`;
      setActiveEpisodeKey(key);
      if (episodes) {
        recordVodHistory({
          title: episodes.title,
          site: String(form.values?.site ?? site),
          ref: String(form.values?.ref ?? ''),
          episodeTitle: item.title,
          poster: activeVodPoster,
        });
      }
      void run('play', form.values ?? {}, `正在解析 ${item.title}…`);
    },
    [episodes, site, activeVodPoster, recordVodHistory, run],
  );

  const handleVodEnded = useCallback(() => {
    if (mode !== 'vod' || !autoNext || !vodEpisodeItems.length || !activeEpisodeKey) return;
    const idx = vodEpisodeItems.findIndex((item) => {
      const f = item.forms?.find((x) => x.id === 'play');
      const key = `${String(f?.values?.site ?? '')}:${String(f?.values?.ref ?? '')}:${String(f?.values?.episode ?? item.title)}`;
      return key === activeEpisodeKey;
    });
    const nextItem = idx >= 0 ? vodEpisodeItems[idx + 1] : undefined;
    const nextForm = nextItem?.forms?.find((x) => x.id === 'play');
    if (nextItem && nextForm) playVodEpisode(nextItem, nextForm);
  }, [mode, autoNext, vodEpisodeItems, activeEpisodeKey, playVodEpisode]);

  useEffect(() => {
    if (mode !== 'live') return;
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        stepChannel(-1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        stepChannel(1);
      } else if (event.key === 'ArrowLeft' && activeLines.length > 1) {
        event.preventDefault();
        switchLine((activeLineIndex - 1 + activeLines.length) % activeLines.length);
      } else if (event.key === 'ArrowRight' && activeLines.length > 1) {
        event.preventDefault();
        switchLine((activeLineIndex + 1) % activeLines.length);
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        setDrawerOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, stepChannel, activeLines.length, activeLineIndex, switchLine]);

  if (!enabled)
    return (
      <main className="tv-page">
        <h1>TV</h1>
        <p>此账号尚未启用影音，请联系管理员。</p>
      </main>
    );

  const liveQuickControls =
    mode === 'live' ? (
      <>
        <Button type="button" disabled={!!busy || !items.length} onClick={() => stepChannel(-1)}>
          上一台
        </Button>
        <Button type="button" disabled={!!busy || !items.length} onClick={() => stepChannel(1)}>
          下一台
        </Button>
        {activeChannelTitle && (
          <Button
            type="button"
            aria-pressed={favorites.includes(activeChannelTitle)}
            onClick={() => toggleFavorite(activeChannelTitle)}
          >
            {favorites.includes(activeChannelTitle) ? '★ 已收藏' : '☆ 收藏'}
          </Button>
        )}
      </>
    ) : undefined;

  const liveFullscreenExtra =
    mode === 'live' ? (
      <>
        <Button type="button" disabled={!!busy || !items.length} onClick={() => stepChannel(-1)}>
          上一台
        </Button>
        <Button type="button" disabled={!!busy || !items.length} onClick={() => stepChannel(1)}>
          下一台
        </Button>
        {activeLines.length > 1 && (
          <Button
            type="button"
            disabled={!!busy}
            onClick={() => switchLine((activeLineIndex + 1) % activeLines.length)}
          >
            线{activeLineIndex + 1}/{activeLines.length}
          </Button>
        )}
      </>
    ) : undefined;

  const toggleDrawer = useCallback((open?: boolean) => {
    setDrawerOpen((prev) => (typeof open === 'boolean' ? open : !prev));
  }, []);

  const liveDrawerOverlay =
    mode === 'live' ? (
      <aside
        className={'tv-channel-drawer' + (drawerOpen ? ' is-open' : '')}
        aria-label="全屏频道抽屉"
        aria-hidden={!drawerOpen}
      >
        <div className="tv-drawer-head">
          <strong>频道列表（{items.length}）</strong>
          <Button type="button" onClick={() => setDrawerOpen(false)}>
            收起
          </Button>
        </div>
        <div className="tv-drawer-groups" role="tablist" aria-label="抽屉分组">
          {groups.map((option) => (
            <button
              key={option.value || 'all'}
              type="button"
              className={'tv-drawer-item' + (!onlyFavorites && group === option.value ? ' is-active' : '')}
              onClick={() => {
                setOnlyFavorites(false);
                setGroup(option.value);
                void run('live', { source: liveSource, group: option.value, query: channelQuery }, '正在筛选频道…');
              }}
            >
              <span>{option.label}</span>
            </button>
          ))}
          {favorites.length > 0 && (
            <button
              type="button"
              className={'tv-drawer-item' + (onlyFavorites ? ' is-active' : '')}
              onClick={() => setOnlyFavorites((prev) => !prev)}
            >
              <span>★ 收藏 ({favorites.length})</span>
            </button>
          )}
        </div>
        <div className="tv-drawer-channels" role="list" aria-label="抽屉频道">
          {items.map((item, idx) => {
            const liveForms = (item.forms ?? []).filter((f) => f.id === 'live-play');
            const isPlaying = activeChannelTitle === item.title;
            const hasHttps = itemHasHttps(item);
            return (
              <button
                key={String(liveForms[0]?.values?.channel ?? idx)}
                type="button"
                className={'tv-drawer-item' + (isPlaying ? ' is-active' : '')}
                onClick={() => {
                  playLiveItem(item, 0);
                  setDrawerOpen(false);
                }}
              >
                <span>{item.title}</span>
                <em className="tv-drawer-proto">{hasHttps ? 'HTTPS' : 'HTTP'}</em>
              </button>
            );
          })}
        </div>
        {activeLines.length > 1 && (
          <div className="tv-drawer-footer" role="group" aria-label="抽屉线路切换">
            {activeLines.map((line, idx) => (
              <Button
                key={String(line.values?.channel ?? idx)}
                type="button"
                aria-pressed={activeLineIndex === idx}
                onClick={() => switchLine(idx)}
              >
                {line.submit || `线路 ${idx + 1}`}
              </Button>
            ))}
          </div>
        )}
      </aside>
    ) : undefined;

  return (
    <main className={'tv-page' + (mode === 'live' ? ' is-live-mode' : '')}>
      <header className="tv-header">
        <h1>TV</h1>
        <Button
          disabled={!!busy}
          onClick={() => {
            if (mode === 'live') void run('live', { source: liveSource, group, query: channelQuery }, '正在刷新频道…');
            else void run('discover', { site: site || 'bttwoo', category }, '正在刷新点播…');
          }}
        >
          <Icon name="refresh" size={16} />
          刷新
        </Button>
      </header>
      <nav className="tv-tabs" aria-label="TV 功能">
        {[
          ['vod', '点播'],
          ['live', '直播'],
          ['sources', '来源'],
        ].map(([id, label]) => (
          <Button key={id} aria-current={mode === id ? 'page' : undefined} onClick={() => tab(id!)}>
            {label}
          </Button>
        ))}
      </nav>
      {sources.isPending || (bootstrap.isPending && source) ? <BusyIndicator busy label="正在加载 TV 来源…" /> : null}
      {sources.error || bootstrap.error ? <p role="alert">TV 来源加载失败，请刷新重试。</p> : null}
      {!sources.isPending && !source && (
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
            void run('search', { site, query }, '正在搜索点播…');
          }}
        >
          <label>
            点播来源
            <Select value={site} onChange={(e) => setSite(e.currentTarget.value)}>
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
                void run('discover', { site: site || 'bttwoo', category: e.currentTarget.value }, '正在加载分类…');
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
                  const relayProxyUrl = proxyText.trim();
                  const nextConfig: Record<string, unknown> = { ...source.config, configUrls };
                  if (relayProxyUrl) nextConfig.relayProxyUrl = relayProxyUrl;
                  else delete nextConfig.relayProxyUrl;
                  await api.saveSource(source.id, { config: nextConfig });
                  const refreshed = await bootstrap.refetch();
                  if (refreshed.error) throw refreshed.error;
                  setConfigNotice(
                    '已保存配置，来源列表已刷新。' + (skipped ? `已跳过 ${skipped} 个 MD5 校验地址。` : ''),
                  );
                } catch (reason) {
                  setError(reason instanceof Error ? reason.message : '配置导入失败');
                } finally {
                  setBusy('');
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
              <label className="field is-stacked">
                外部 HTTPS 转发代理前缀（选填，用于 HTTP 直播 0 主机流量转发）
                <input
                  type="url"
                  value={proxyText}
                  maxLength={512}
                  placeholder="例如 https://proxy.example.com/?url="
                  onChange={(e) => setProxyText(e.currentTarget.value)}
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
            <details>
              <summary>查看 {ruleStatus.length} 个来源的适配状态</summary>
              <ul className="tv-rule-status">
                {ruleStatus.map((rule) => (
                  <li key={rule.id}>
                    <strong>{rule.name}</strong>
                    <span>{rule.type === 'unsupported' ? rule.reason : '已适配，实际可用性以搜索结果为准'}</span>
                  </li>
                ))}
              </ul>
            </details>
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
        <div className="tv-live-workspace">
          <div ref={liveStageRef} className={'tv-live-stage' + (playback ? '' : ' is-empty')}>
            {playback ? (
              <>
                <SourcePlaybackPlayer
                  key={playback.path}
                  playback={playback}
                  baseUrl={api.baseUrl}
                  api={api}
                  externalProxyUrl={externalProxyUrl}
                  onClose={() => {
                    setPlayback(undefined);
                    setActiveChannelTitle('');
                    setActiveLines([]);
                    setFailoverNotice('');
                    setDrawerOpen(false);
                  }}
                  onPlaybackFailed={handleLiveFailover}
                  controlsExtra={liveQuickControls}
                  fullscreenExtra={liveFullscreenExtra}
                  liveMode
                  drawerOpen={drawerOpen}
                  onToggleDrawer={toggleDrawer}
                  drawerOverlay={liveDrawerOverlay}
                  onSwipeChannel={stepChannel}
                />
                {activeLines.length > 1 && (
                  <div className="tv-live-lines" role="group" aria-label="切换线路">
                    <span>线路：</span>
                    {activeLines.map((line, idx) => (
                      <Button
                        key={String(line.values?.channel ?? idx)}
                        type="button"
                        disabled={!!busy}
                        aria-pressed={activeLineIndex === idx}
                        onClick={() => switchLine(idx)}
                      >
                        {line.submit || `线路 ${idx + 1}`}
                      </Button>
                    ))}
                  </div>
                )}
                {failoverNotice && (
                  <p className="tv-live-notice" role="status">
                    {failoverNotice}
                  </p>
                )}
              </>
            ) : (
              <section className="tv-live-placeholder">
                <h2>选择右侧频道开始观看</h2>
                <p>支持多线路自动切换与键盘上下键快速换台；HTTP 源可一键转发或唤醒本机播放器。</p>
              </section>
            )}
          </div>
          <aside className="tv-live-panel" aria-label="直播频道面板">
            <form
              className="tv-live-controls"
              onSubmit={(e) => {
                e.preventDefault();
                setOnlyFavorites(false);
                void run('live', { source: liveSource, group, query: channelQuery }, '正在查找频道…');
              }}
            >
              <div className="tv-live-source-row">
                <Select
                  aria-label="直播来源"
                  value={liveSource}
                  onChange={(e) => {
                    setLiveSource(e.currentTarget.value);
                    setGroup('');
                    setOnlyFavorites(false);
                    setOnlyHttps(false);
                    void run('live', { source: e.currentTarget.value }, '正在加载直播频道…');
                  }}
                >
                  {(liveSources.length ? liveSources : [{ value: 'xc-live', label: 'Yoursmile 直播' }]).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
                <Button type="button" aria-pressed={onlyHttps} onClick={() => setOnlyHttps((prev) => !prev)}>
                  {onlyHttps ? '仅看 HTTPS ✓' : '仅看 HTTPS'}
                </Button>
                {liveSubUrl && (
                  <Button type="button" onClick={copyLiveSubscription}>
                    {m3uCopied ? '已复制 M3U' : '复制 M3U'}
                  </Button>
                )}
              </div>
              <div className="tv-live-search-row">
                <input
                  type="search"
                  aria-label="搜索频道"
                  value={channelQuery}
                  placeholder="搜索 CCTV、卫视或频道名"
                  maxLength={120}
                  onChange={(e) => setChannelQuery(e.currentTarget.value)}
                />
                <Button type="submit" disabled={!!busy}>
                  搜索
                </Button>
              </div>
            </form>
            {groups.length > 0 && (
              <div className="tv-group-chips" role="tablist" aria-label="频道分组">
                {groups.map((option) => (
                  <Button
                    key={option.value || 'all'}
                    type="button"
                    aria-pressed={!onlyFavorites && group === option.value}
                    onClick={() => {
                      setOnlyFavorites(false);
                      setGroup(option.value);
                      void run(
                        'live',
                        { source: liveSource, group: option.value, query: channelQuery },
                        '正在筛选频道…',
                      );
                    }}
                  >
                    {option.label}
                  </Button>
                ))}
                {favorites.length > 0 && (
                  <Button
                    type="button"
                    aria-pressed={onlyFavorites}
                    onClick={() => setOnlyFavorites((prev) => !prev)}
                  >
                    ★ 收藏 ({favorites.length})
                  </Button>
                )}
              </div>
            )}
            {active && (
              <section className="tv-list-section tv-live-list-wrap" aria-label="直播频道">
                <header>
                  <h2>{onlyFavorites ? `收藏频道（${items.length}）` : (active.sections?.[0]?.title ?? '直播频道')}</h2>
                </header>
                {active.notice && (
                  <p
                    role={active.noticeKind === 'error' ? 'alert' : 'status'}
                    className={active.noticeKind === 'error' ? 'tv-error' : 'tv-live-meta'}
                  >
                    {active.notice}
                  </p>
                )}
                {!busy && !items.length && !active.noticeKind && (
                  <p>
                    {onlyFavorites
                      ? '当前列表里暂无已收藏的频道。'
                      : active.sections?.[0]?.emptyText || '没有匹配频道，请换分组或关键词。'}
                  </p>
                )}
                <ul className="tv-results tv-live-list">
                  {items.map((item, index) => {
                    const liveForms = (item.forms ?? []).filter((f) => f.id === 'live-play');
                    const primary = liveForms[0];
                    const isPlaying = activeChannelTitle === item.title;
                    const isFav = favorites.includes(item.title);
                    const hasHttps = itemHasHttps(item);
                    const hasHttp =
                      liveForms.some((f) => /\(HTTP\)/i.test(f.submit)) || /\bHTTP\b/i.test(item.description ?? '');
                    const protoText = hasHttps && hasHttp ? 'HTTPS/HTTP' : hasHttps ? 'HTTPS' : hasHttp ? 'HTTP' : '';
                    return (
                      <li key={String(primary?.values?.channel ?? index)} className="tv-live-item">
                        <button
                          type="button"
                          disabled={!!busy || !primary}
                          aria-current={isPlaying ? 'true' : undefined}
                          className={'tv-result' + (isPlaying ? ' is-active' : '')}
                          onClick={() => playLiveItem(item, 0)}
                        >
                          <strong className="tv-live-title">
                            {item.title}
                            {protoText && (
                              <em className={'tv-proto-tag ' + (hasHttps ? 'is-https' : 'is-http')}>{protoText}</em>
                            )}
                          </strong>
                          {item.description && <small>{item.description}</small>}
                          <span>{isPlaying ? '播放中' : liveForms.length > 1 ? `${liveForms.length} 线路` : '播放'}</span>
                        </button>
                        <button
                          type="button"
                          className={'tv-fav-btn' + (isFav ? ' is-fav' : '')}
                          aria-label={isFav ? `取消收藏 ${item.title}` : `收藏 ${item.title}`}
                          aria-pressed={isFav}
                          onClick={() => toggleFavorite(item.title)}
                        >
                          {isFav ? '★' : '☆'}
                        </button>
                      </li>
                    );
                  })}
                </ul>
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
          </aside>
        </div>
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
          api={api}
          externalProxyUrl={externalProxyUrl}
          onClose={() => setPlayback(undefined)}
          onEnded={handleVodEnded}
          controlsExtra={
            episodes ? (
              <Button type="button" aria-pressed={autoNext} onClick={() => setAutoNext((prev) => !prev)}>
                {autoNext ? '自动连播：开' : '自动连播：关'}
              </Button>
            ) : undefined
          }
        />
      )}
      {mode === 'vod' && active && (
        <section className="tv-list-section" aria-label="点播结果">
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
