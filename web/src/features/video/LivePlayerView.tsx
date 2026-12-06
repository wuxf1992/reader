import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExtensionForm, ExtensionPage } from '../../api/sources.ts';
import { Icon } from '../../ui/icon.tsx';
import { Select } from '../../ui/select.tsx';
import { playSourceVideo, preloadVideoEngines, type SourceTracks } from '../sources/source-video.ts';
import { playerEndpoint } from '../sources/device-playback.ts';
import {
  parseLivePrefs,
  workspaceItems,
  type SourcePlayerClient,
  type Video,
  type VideoItem,
  type Workspace,
} from './player-client.ts';

type VideoFit = 'contain' | '16x9' | '4x3' | 'cover' | 'fill';
type LineStatus = 'connecting' | 'playing' | 'error';
type NoticeTone = 'neutral' | 'success' | 'error';
type LineProbe =
  | { state: 'testing' }
  | { state: 'ok'; ms: number; at: number }
  | { state: 'dead'; status: number; at: number }
  | { state: 'cors'; at: number }
  | { state: 'timeout'; at: number }
  | { state: 'mixed'; at: number };

const FIT_KEY = 'reader.live.videoFit';
const STATS_PIN_KEY = 'reader.live.alwaysShowStats';
const LAST_LIVE_KEY = 'reader.tv.lastLiveChannel';
const FIT_ORDER: VideoFit[] = ['contain', '16x9', '4x3', 'cover', 'fill'];
const FIT_SHORT: Record<VideoFit, string> = {
  contain: '原始',
  '16x9': '16:9',
  '4x3': '4:3',
  cover: '铺满',
  fill: '拉伸',
};
const FIT_FULL: Record<VideoFit, string> = {
  contain: '原始比例',
  '16x9': '强制 16:9',
  '4x3': '强制 4:3',
  cover: '等比铺满',
  fill: '全屏拉伸',
};

function haptic() {
  try {
    navigator.vibrate?.(8);
  } catch {}
}

function readFit(): VideoFit {
  try {
    const v = localStorage.getItem(FIT_KEY);
    if (v === 'contain' || v === '16x9' || v === '4x3' || v === 'cover' || v === 'fill') return v;
  } catch {}
  return 'contain';
}

function readStatsPin(): boolean {
  try {
    return localStorage.getItem(STATS_PIN_KEY) === '1';
  } catch {
    return false;
  }
}

function extractResolutionHint(url: string): string {
  if (!url) return '';
  if (/(?:^|[^0-9])(?:4k|2160p?)(?:[^0-9]|$)/i.test(url)) return '4K';
  if (/(?:^|[^0-9])1080p?(?:[^0-9]|$)/i.test(url)) return '1080p';
  if (/(?:^|[^0-9])720p?(?:[^0-9]|$)/i.test(url)) return '720p';
  if (/(?:^|[^0-9])576p?(?:[^0-9]|$)/i.test(url)) return '576p';
  if (/(?:^|[^0-9])480p?(?:[^0-9]|$)/i.test(url)) return '480p';
  if (/(?:hd|hq|fhd|uhd)(?:[^a-z]|$)/i.test(url)) return '高清';
  return '';
}

function readLocalFavs(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function buildLiveHash(title: string, url: string, kind: 'hls' | 'file'): string {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  params.set('url', url);
  params.set('title', title.slice(0, 300));
  params.set('kind', kind);
  params.set('mode', 'live');
  return '#' + params.toString();
}

function parseLineLabel(submit: string, idx: number): { name: string; meta: string; bad: boolean } {
  const match = /^([^(]+?)(?:\s*\(([^)]+)\))?$/.exec(submit.trim());
  const rawName = match?.[1]?.trim() || `线路 ${idx + 1}`;
  const name = /^播放$/.test(rawName) ? `线路 ${idx + 1}` : rawName;
  const rawMeta = match?.[2]?.trim() ?? '';
  const bad = /标错/.test(submit);
  const meta = rawMeta
    .split('·')
    .map((s) => s.trim())
    .filter((s) => s && s !== '标错')
    .join(' · ');
  return { name, meta, bad };
}

function formatSpeed(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps < 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

function formatResolution(w: number, h: number): string {
  if (!w || !h) return '';
  if (h >= 2100 || w >= 3800) return '4K';
  if (h >= 1000) return '1080p';
  if (h >= 700) return '720p';
  if (h >= 540) return '576p';
  if (h >= 460) return '480p';
  return `${w}×${h}`;
}

function formatLatency(probe?: LineProbe): { text: string; tone: string } | null {
  if (!probe) return null;
  if (probe.state === 'testing') return { text: '测速中', tone: '' };
  if (probe.state === 'mixed') return { text: 'HTTP 源', tone: '' };
  if (probe.state === 'dead') return { text: `${probe.status} 不可用`, tone: 'is-slow' };
  if (probe.state === 'cors') return { text: '跨域受限', tone: 'is-slow' };
  if (probe.state === 'timeout') return { text: '超时', tone: 'is-slow' };
  if (probe.ms >= 1000) return { text: `${(probe.ms / 1000).toFixed(1)}s`, tone: 'is-slow' };
  return { text: `${probe.ms}ms`, tone: probe.ms < 320 ? 'is-fast' : 'is-mid' };
}

async function measureLineLatency(url: string, signal: AbortSignal): Promise<LineProbe> {
  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && url.startsWith('http:')) {
    return { state: 'mixed', at: Date.now() };
  }
  const abort = new AbortController();
  let timedOut = false;
  const onAbort = () => abort.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, 3000);
  const started = performance.now();
  try {
    const res = await fetch(url, { mode: 'cors', cache: 'no-store', credentials: 'omit', signal: abort.signal });
    const ms = Math.max(1, Math.round(performance.now() - started));
    void res.body?.cancel().catch(() => {});
    abort.abort();
    if (!res.ok) return { state: 'dead', status: res.status, at: Date.now() };
    return { state: 'ok', ms, at: Date.now() };
  } catch {
    return { state: timedOut ? 'timeout' : 'cors', at: Date.now() };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

function preconnectOrigins(urls: string[]) {
  if (typeof document === 'undefined' || !document.head) return;
  const seen = new Set<string>();
  for (const raw of urls) {
    if (seen.size >= 6) break;
    try {
      const origin = new URL(raw).origin;
      if (seen.has(origin)) continue;
      seen.add(origin);
      if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) continue;
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      document.head.append(link);
    } catch {}
  }
}

function findChannelItem(
  lists: VideoItem[][],
  video: Video | undefined,
  activeChannelId: string,
): VideoItem | undefined {
  if (!video) return undefined;
  if (activeChannelId) {
    for (const list of lists) {
      const exact = list.find((item) =>
        item.forms?.some((f) => f.id === 'live-play' && String(f.values?.channel ?? '') === activeChannelId),
      );
      if (exact) return exact;
    }
  }
  if (video.url) {
    for (const list of lists) {
      const byProbe = list.find((item) =>
        item.forms?.some((f) => f.id === 'live-play' && String(f.values?.probe ?? '') === video.url),
      );
      if (byProbe) return byProbe;
    }
  }
  // Fallback by title: if duplicate channel titles exist across groups, prefer the bucket with the most lines.
  let best: VideoItem | undefined;
  let bestCount = -1;
  for (const list of lists) {
    for (const item of list) {
      if (item.title !== video.title) continue;
      const count = item.forms?.filter((f) => f.id === 'live-play').length ?? 0;
      if (count > bestCount) {
        best = item;
        bestCount = count;
      }
    }
  }
  return best;
}

const sameChannel = (video: Video | undefined, item: VideoItem) => Boolean(video && video.title === item.title);
const isLandscapeSheet = () =>
  typeof window !== 'undefined' && (window.innerWidth >= 721 || window.innerWidth > window.innerHeight);

/** Cinema dark-glass live TV player with vsync rAF gestures, drag-to-dismiss sheets, and live telemetry. */
export function LivePlayerView({
  client,
  onSwitchToVod,
}: {
  client: SourcePlayerClient;
  onSwitchToVod?: () => void;
}) {
  const [video, setVideo] = useState<Video>(() => client.initialVideo());
  const [workspace, setWorkspace] = useState<Workspace>();
  const [items, setItems] = useState<VideoItem[]>([]);
  const [busy, setBusy] = useState('');
  const [loadingStream, setLoadingStream] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [noticeTone, setNoticeTone] = useState<NoticeTone>('neutral');
  const [lineStatus, setLineStatus] = useState<LineStatus>('connecting');
  const [engine, setEngine] = useState('');
  const [resolution, setResolution] = useState('');
  const [lineResolutions, setLineResolutions] = useState<Record<string, string>>({});
  const [mediaTracks, setMediaTracks] = useState<SourceTracks | null>(null);
  const [selectedQuality, setSelectedQuality] = useState(-1);
  const [alwaysShowStats, setAlwaysShowStats] = useState(readStatsPin);
  const [speedBps, setSpeedBps] = useState<number | null>(null);
  const [bufferSec, setBufferSec] = useState<number | null>(null);
  const [waitSec, setWaitSec] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [lineLatencies, setLineLatencies] = useState<Record<string, LineProbe>>({});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [linesOpen, setLinesOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [locked, setLocked] = useState(false);
  const [lockHint, setLockHint] = useState(false);
  const [pulseIcon, setPulseIcon] = useState<'play' | 'pause' | null>(null);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [fit, setFit] = useState<VideoFit>(readFit);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [demoted, setDemoted] = useState<string[]>([]);
  const [preferredMap, setPreferredMap] = useState<Record<string, string>>({});
  const [activeChannelId, setActiveChannelId] = useState('');

  const root = useRef<HTMLElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const videoFrameRef = useRef<HTMLDivElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const linesRef = useRef<HTMLElement>(null);
  const moreRef = useRef<HTMLElement>(null);
  const drawerListRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const operation = useRef<AbortController | null>(null);
  const prefetchAbort = useRef<AbortController | null>(null);
  const probeAbort = useRef<AbortController | null>(null);
  const groupCacheRef = useRef(new Map<string, { page: ExtensionPage; items: VideoItem[]; at: number }>());
  const pendingSwitchRef = useRef<{ kind: 'line' | 'channel'; label: string; startedAt: number } | null>(null);
  const currentLineRef = useRef<{ num: number; total: number }>({ num: 1, total: 0 });
  const lineLatenciesRef = useRef<Record<string, LineProbe>>({});
  const resolvedRedirectRef = useRef('');
  const manualLinePickRef = useRef(false);
  const autoFailoverRef = useRef<{ title: string; tried: Set<string>; count: number }>({
    title: '',
    tried: new Set(),
    count: 0,
  });
  const linesRefLatest = useRef<ExtensionForm[]>([]);
  const demotedRef = useRef<string[]>([]);
  const activeChannelIdRef = useRef('');
  const switchToFormRef = useRef<
    ((
      entry: ExtensionForm,
      opts: {
        title: string;
        switchKind: 'line' | 'channel';
        lineNum?: number;
        prefer?: boolean;
        demote?: string;
        demoteTitle?: string;
        autoFailover?: boolean;
      },
    ) => void) | null
  >(null);
  const hudTimer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const lockTimer = useRef<number | undefined>(undefined);
  const pulseTimer = useRef<number | undefined>(undefined);
  const searchTimer = useRef<number | undefined>(undefined);
  const tapTimer = useRef<number | undefined>(undefined);
  const rafId = useRef<number | undefined>(undefined);
  const lastStatAt = useRef(0);
  const lastPerfIdx = useRef(0);
  const speedEmaRef = useRef<number | null>(null);
  const hasRealSpeedRef = useRef(false);

  // VSync pinch-to-zoom state kept strictly in refs to avoid React re-renders during 60/120Hz touchmove.
  const canvasTouch = useRef<{
    mode: 'none' | 'pinch';
    pinchStart: number;
    pinchScale: number;
  }>({ mode: 'none', pinchStart: 0, pinchScale: 1 });

  const sheetDrag = useRef<{
    el: HTMLElement | null;
    axis: 'y' | 'x-left' | 'x-right';
    startX: number;
    startY: number;
    startTime: number;
    delta: number;
    active: boolean;
    close: () => void;
  } | null>(null);

  const base = client.base;
  const back = base ? base + '/#/tv?tab=live' : '';
  const scope = workspace?.scope ?? 'source';
  const favKey = 'reader.video.favorites:' + scope;
  const anySheetOpen = drawerOpen || linesOpen || moreOpen;

  const flashNotice = useCallback((msg: string, tone: NoticeTone = 'neutral') => {
    setNotice(msg);
    setNoticeTone(tone);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), tone === 'success' ? 2800 : 2400);
  }, []);

  const triggerPulse = useCallback((icon: 'play' | 'pause') => {
    setPulseIcon(icon);
    window.clearTimeout(pulseTimer.current);
    pulseTimer.current = window.setTimeout(() => setPulseIcon(null), 520);
  }, []);

  const bumpHud = useCallback((keepOpen = false) => {
    setHudVisible(true);
    window.clearTimeout(hudTimer.current);
    if (!keepOpen) {
      hudTimer.current = window.setTimeout(() => setHudVisible(false), 3800);
    }
  }, []);

  useEffect(() => {
    if (anySheetOpen || locked) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(false);
    } else if (error || paused || autoplayBlocked) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(true);
    } else {
      bumpHud(false);
    }
  }, [anySheetOpen, locked, error, paused, autoplayBlocked, bumpHud]);

  useEffect(
    () => () => {
      window.clearTimeout(hudTimer.current);
      window.clearTimeout(noticeTimer.current);
      window.clearTimeout(lockTimer.current);
      window.clearTimeout(pulseTimer.current);
      window.clearTimeout(searchTimer.current);
      window.clearTimeout(tapTimer.current);
      if (rafId.current) window.cancelAnimationFrame(rafId.current);
      probeAbort.current?.abort();
      prefetchAbort.current?.abort();
    },
    [],
  );

  // Persist last watched live channel title for TvPage "Continue Watching" pill.
  useEffect(() => {
    if (!video.title) return;
    try {
      localStorage.setItem(LAST_LIVE_KEY, JSON.stringify({ title: video.title, at: Date.now() }));
    } catch {}
  }, [video.title]);

  // Auto-resume live playback smoothly when returning from iOS background / lock screen.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const el = media.current;
      if (!el || paused || error || autoplayBlocked) return;
      if (el.paused || el.readyState < 2) {
        void el.play().catch(() => {});
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [paused, error, autoplayBlocked]);

  // Scroll ONLY the inner list container (never scrollIntoView, which scrolls outer fixed stages in WebKit).
  useEffect(() => {
    if (!drawerOpen) return;
    const frame = window.requestAnimationFrame(() => {
      const list = drawerListRef.current;
      const current = list?.querySelector<HTMLElement>('.live-channel-row.is-current');
      if (list && current) {
        list.scrollTop = Math.max(0, current.offsetTop - list.clientHeight / 2 + current.clientHeight / 2);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen]);

  const liveForm = workspace?.page.tabs?.find((t) => t.id === 'live')?.forms?.[0] ?? workspace?.page.forms?.[0];
  const sourceOptions = liveForm?.fields.find((f) => f.key === 'source')?.options ?? [];
  const groupOptions = liveForm?.fields.find((f) => f.key === 'group')?.options ?? [];
  const activeSource = String(workspace?.values?.source ?? liveForm?.values?.source ?? sourceOptions[0]?.value ?? 'iptv');
  const activeGroup = String(workspace?.values?.group ?? liveForm?.values?.group ?? '');
  const pager = useMemo(
    () =>
      [
        ...(workspace?.page.forms ?? []),
        ...(workspace?.page.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.forms ?? [])),
      ].filter((f) => f.id === 'live' && /上一页|下一页/.test(f.submit)),
    [workspace],
  );

  const queueItems = useMemo(
    () => (workspace?.queue?.page ? workspaceItems(workspace.queue.page) : items),
    [workspace, items],
  );
  const currentChannel = useMemo(
    () => findChannelItem([queueItems, items], video, activeChannelId),
    [queueItems, items, video, activeChannelId],
  );
  const lines = useMemo(
    () => currentChannel?.forms?.filter((f) => f.id === 'live-play') ?? [],
    [currentChannel],
  );
  const currentLineIdx = useMemo(() => {
    if (!lines.length) return -1;
    if (activeChannelId) {
      const byId = lines.findIndex((l) => String(l.values?.channel ?? '') === activeChannelId);
      if (byId >= 0) return byId;
    }
    if (video.url) {
      const byUrl = lines.findIndex((l) => String(l.values?.probe ?? '') === video.url);
      if (byUrl >= 0) return byUrl;
    }
    return 0;
  }, [lines, activeChannelId, video.url]);
  currentLineRef.current = { num: Math.max(1, currentLineIdx + 1), total: lines.length };
  linesRefLatest.current = lines;
  demotedRef.current = demoted;
  activeChannelIdRef.current = activeChannelId;

  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          (!onlyFavorites || favorites.includes(item.title)) &&
          (!query.trim() || item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
      ),
    [items, onlyFavorites, favorites, query],
  );

  const adjacentChannel = useCallback(
    (delta: number) => {
      const list =
        currentChannel && queueItems.some((item) => item.id === currentChannel.id)
          ? queueItems
          : items.length
            ? items
            : queueItems;
      if (!list.length) return undefined;
      const idx = currentChannel
        ? list.findIndex((item) => item.id === currentChannel.id)
        : list.findIndex((item) => sameChannel(video, item));
      return list[(Math.max(0, idx) + delta + list.length) % list.length];
    },
    [queueItems, items, currentChannel, video],
  );

  // Preconnect to all line origins of the current channel so manual line switches skip DNS/TLS setup.
  useEffect(() => {
    const urls = lines.map((l) => (typeof l.values?.probe === 'string' ? l.values.probe : '')).filter(Boolean);
    if (urls.length) preconnectOrigins(urls);
  }, [lines]);

  const probeAllLines = useCallback(
    (force = false) => {
      probeAbort.current?.abort();
      if (!lines.length) return;
      const now = Date.now();
      const targets = lines
        .map((entry, idx) => ({
          id: String(entry.values?.channel ?? idx),
          url: typeof entry.values?.probe === 'string' ? entry.values.probe : idx === currentLineIdx ? video.url : '',
        }))
        .filter((t) => {
          if (!t.url) return false;
          if (force) return true;
          const cached = lineLatenciesRef.current[t.id];
          return !cached || cached.state === 'testing' || now - cached.at > 45_000;
        });
      if (!targets.length) return;
      const abort = new AbortController();
      probeAbort.current = abort;
      setLineLatencies((prev) => {
        const next = { ...prev };
        for (const t of targets) next[t.id] = { state: 'testing' };
        lineLatenciesRef.current = next;
        return next;
      });
      let cursor = 0;
      const worker = async () => {
        while (cursor < targets.length && !abort.signal.aborted) {
          const current = targets[cursor++]!;
          const result = await measureLineLatency(current.url, abort.signal);
          if (abort.signal.aborted || !alive.current) return;
          setLineLatencies((prev) => {
            const next = { ...prev, [current.id]: result };
            lineLatenciesRef.current = next;
            return next;
          });
        }
      };
      const concurrency = Math.min(4, targets.length);
      for (let i = 0; i < concurrency; i++) void worker();
    },
    [lines, currentLineIdx, video.url],
  );

  // Probe line latency only when the user opens the line selector (never compete with active live playback).
  useEffect(() => {
    if (!linesOpen) {
      probeAbort.current?.abort();
      return;
    }
    probeAllLines(false);
    return () => {
      probeAbort.current?.abort();
    };
  }, [linesOpen, probeAllLines]);

  const applyWorkspace = useCallback(
    (state: Workspace, switchStream: boolean) => {
      setWorkspace(state);
      const nextItems = workspaceItems(state.page);
      setItems(nextItems);
      const prefs = parseLivePrefs(state.page);
      if (prefs) {
        setFavorites(prefs.favorites);
        setDemoted(prefs.demoted);
        setPreferredMap(prefs.preferred);
        try {
          localStorage.setItem(favKey, JSON.stringify(prefs.favorites));
        } catch {}
      } else {
        setFavorites((prev) => (prev.length ? prev : readLocalFavs(favKey)));
      }
      // Cache non-search group listings for instant 0ms drawer group switching.
      const src = String(state.values?.source ?? prefs?.source ?? '');
      const grp = String(state.values?.group ?? '');
      const favOnly = state.values?.favoritesOnly === true;
      const q = String(state.values?.query ?? '');
      if (src && !q && nextItems.length > 0) {
        groupCacheRef.current.set(`${src}|${favOnly ? 'fav' : grp}`, {
          page: state.page,
          items: nextItems,
          at: Date.now(),
        });
      }
      const chId = String(state.queue?.values?.channel ?? state.values?.channel ?? '');
      if (chId) {
        setActiveChannelId((prev) => (switchStream || !prev ? chId : prev));
      }
      if (switchStream && state.playback?.url) {
        const nextUrl = state.playback.url;
        const nextKind: 'hls' | 'file' = state.playback.kind === 'file' ? 'file' : 'hls';
        const nextHash = buildLiveHash(state.playback.title, nextUrl, nextKind);
        if (nextUrl.startsWith('http:') && location.protocol === 'https:') {
          const target = playerEndpoint(nextUrl, client.base);
          if (target) {
            location.replace(target + nextHash);
            return;
          }
        }
        try {
          if (location.hash !== nextHash) history.replaceState(null, '', nextHash);
        } catch {}
        const nextVideo: Video = {
          title: state.playback.title,
          url: nextUrl,
          kind: nextKind,
          mode: 'live',
          key: `${state.scope ?? 'source'}:${state.playback.title}`,
        };
        setVideo((prev) => (prev.url === nextVideo.url && prev.title === nextVideo.title ? prev : nextVideo));
      }
    },
    [client.base, favKey],
  );

  const runAction = useCallback(
    async (
      form: Pick<ExtensionForm, 'id' | 'values'>,
      options?: { switchStream?: boolean; label?: string; silent?: boolean },
    ) => {
      prefetchAbort.current?.abort();
      operation.current?.abort();
      const abort = new AbortController();
      operation.current = abort;
      if (options?.label && !options.silent) setBusy(options.label);
      if (!options?.silent) setError('');
      try {
        const state = await client.action(form, abort.signal);
        if (abort.signal.aborted || !alive.current) return;
        applyWorkspace(state, options?.switchStream ?? form.id === 'live-play');
      } catch (e) {
        if (!abort.signal.aborted && alive.current && !options?.silent) {
          setError(e instanceof Error ? e.message : '操作失败，请重试');
        }
      } finally {
        if (alive.current && operation.current === abort && !options?.silent) setBusy('');
      }
    },
    [client, applyWorkspace],
  );

  // Preload video engines & channel list in parallel while initial stream starts.
  useEffect(() => {
    alive.current = true;
    preloadVideoEngines();
    const abort = new AbortController();
    void client
      .load(abort.signal)
      .then((state) => {
        if (!abort.signal.aborted && alive.current) applyWorkspace(state, true);
      })
      .catch(() => {});
    return () => {
      alive.current = false;
      abort.abort();
      operation.current?.abort();
      prefetchAbort.current?.abort();
    };
  }, [client, applyWorkspace]);

  // Sequentially preload top channel groups into memory once workspace loads so drawer tab switches are instant.
  useEffect(() => {
    if (!workspace || typeof client.prefetch !== 'function') return;
    const targets = groupOptions
      .filter((opt) => opt.value !== activeGroup)
      .slice(0, 5)
      .map((opt) => ({ key: `${activeSource}|${opt.value}`, values: { source: activeSource, group: opt.value, limit: 200, page: 1 } }));
    if (!targets.length) return;
    const abort = new AbortController();
    prefetchAbort.current?.abort();
    prefetchAbort.current = abort;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const target of targets) {
          if (abort.signal.aborted || !alive.current) return;
          if (groupCacheRef.current.has(target.key)) continue;
          try {
            const state = await client.prefetch({ id: 'live', values: target.values }, abort.signal);
            if (!state || abort.signal.aborted || !alive.current) return;
            groupCacheRef.current.set(target.key, {
              page: state.page,
              items: workspaceItems(state.page),
              at: Date.now(),
            });
          } catch {
            // Stop quietly if superseded by a user action or aborted.
            return;
          }
        }
      })();
    }, 1500);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [workspace?.scope, activeSource, groupOptions.length]);

  const switchToForm = useCallback(
    (
      entry: ExtensionForm,
      opts: {
        title: string;
        switchKind: 'line' | 'channel';
        lineNum?: number;
        prefer?: boolean;
        demote?: string;
        demoteTitle?: string;
        autoFailover?: boolean;
      },
    ) => {
      if (opts.switchKind === 'channel') {
        manualLinePickRef.current = false;
        autoFailoverRef.current = { title: opts.title, tried: new Set(), count: 0 };
      } else if (!opts.autoFailover) {
        manualLinePickRef.current = true;
      }
      const baseValues = entry.values ?? {};
      const actionValues: Record<string, unknown> = {
        ...baseValues,
        ...(opts.prefer ? { prefer: true } : {}),
        ...(opts.demote ? { demote: opts.demote, demoteTitle: opts.demoteTitle ?? opts.title } : {}),
      };
      const targetChannelId = String(baseValues.channel ?? '');
      const probeUrl = typeof baseValues.probe === 'string' && /^https?:\/\//i.test(baseValues.probe) ? baseValues.probe : '';
      const label = opts.switchKind === 'line' && opts.lineNum ? `线路 ${opts.lineNum}` : opts.title;

      pendingSwitchRef.current = { kind: opts.switchKind, label, startedAt: Date.now() };
      setLineStatus('connecting');
      setError('');
      if (opts.prefer && targetChannelId) {
        setPreferredMap((prev) => ({ ...prev, [opts.title]: targetChannelId }));
      }

      const needsHttpHandoff = probeUrl.startsWith('http:') && location.protocol === 'https:';
      if (probeUrl && !needsHttpHandoff) {
        // 0ms instant switch: jump directly to the already-known stream URL, then persist state in background.
        if (targetChannelId) setActiveChannelId(targetChannelId);
        const nextKind: 'hls' | 'file' = /\.mp4(?:[?#]|$)/i.test(probeUrl) ? 'file' : 'hls';
        const nextHash = buildLiveHash(opts.title, probeUrl, nextKind);
        try {
          if (location.hash !== nextHash) history.replaceState(null, '', nextHash);
        } catch {}
        setVideo({
          title: opts.title,
          url: probeUrl,
          kind: nextKind,
          mode: 'live',
          key: `${scope}:${opts.title}`,
        });
        void runAction({ id: 'live-play', values: actionValues }, { switchStream: false, silent: true });
        return;
      }
      void runAction({ id: 'live-play', values: actionValues }, { switchStream: true });
    },
    [scope, runAction],
  );
  switchToFormRef.current = switchToForm;

  const pickChannelForm = useCallback(
    (item: VideoItem): ExtensionForm | undefined => {
      const channelLines = item.forms?.filter((f) => f.id === 'live-play') ?? [];
      const prefId = preferredMap[item.title];
      return (prefId ? channelLines.find((f) => String(f.values?.channel ?? '') === prefId) : undefined) ?? channelLines[0];
    },
    [preferredMap],
  );

  const selectGroup = useCallback(
    (nextGroup: string, favoritesOnlyMode = false) => {
      setOnlyFavorites(favoritesOnlyMode);
      setQuery('');
      const cacheKey = `${activeSource}|${favoritesOnlyMode ? 'fav' : nextGroup}`;
      const cached = groupCacheRef.current.get(cacheKey);
      if (cached && !favoritesOnlyMode) {
        setItems(cached.items);
        setWorkspace((prev) =>
          prev
            ? {
                ...prev,
                page: cached.page,
                values: { ...prev.values, source: activeSource, group: nextGroup, favoritesOnly: false },
              }
            : prev,
        );
        if (Date.now() - cached.at > 60_000) {
          void runAction(
            { id: 'live', values: { source: activeSource, group: nextGroup, limit: 200, page: 1 } },
            { switchStream: false, silent: true },
          );
        }
        return;
      }
      void runAction(
        {
          id: 'live',
          values: favoritesOnlyMode
            ? { source: activeSource, favoritesOnly: true, limit: 200, page: 1 }
            : { source: activeSource, group: nextGroup, limit: 200, page: 1 },
        },
        { switchStream: false },
      );
    },
    [activeSource, runAction],
  );

  const stepChannel = useCallback(
    (delta: number) => {
      const next = adjacentChannel(delta);
      const target = next ? pickChannelForm(next) : undefined;
      if (next && target) {
        haptic();
        flashNotice(`切换到 ${next.title}`);
        switchToForm(target, { title: next.title, switchKind: 'channel' });
      }
    },
    [adjacentChannel, pickChannelForm, switchToForm, flashNotice],
  );

  const selectLine = useCallback(
    (entry: ExtensionForm, idx: number) => {
      haptic();
      setLinesOpen(false);
      if (idx === currentLineIdx && lineStatus === 'playing') {
        flashNotice(`当前已在播放线路 ${idx + 1}`);
        return;
      }
      if (idx === currentLineIdx && lineStatus === 'error') {
        pendingSwitchRef.current = { kind: 'line', label: `线路 ${idx + 1}`, startedAt: Date.now() };
        setError('');
        setLineStatus('connecting');
        setRetry((r) => r + 1);
        return;
      }
      switchToForm(entry, { title: video.title, switchKind: 'line', lineNum: idx + 1, prefer: true });
    },
    [currentLineIdx, lineStatus, video.title, switchToForm, flashNotice],
  );

  const stepLine = useCallback(
    (delta: number) => {
      if (lines.length < 2) return;
      const baseIdx = Math.max(0, currentLineIdx);
      const nextIdx = (baseIdx + delta + lines.length) % lines.length;
      const target = lines[nextIdx];
      if (target) selectLine(target, nextIdx);
    },
    [lines, currentLineIdx, selectLine],
  );

  const toggleDemoteLine = useCallback(
    (lineId: string, isCurrentlyBad: boolean) => {
      if (!lineId) return;
      haptic();
      if (isCurrentlyBad) {
        setDemoted((prev) => prev.filter((id) => id !== lineId));
        flashNotice('已取消标错');
        void runAction(
          { id: 'live-pref', values: { op: 'undemote', title: video.title, channel: lineId, source: activeSource, group: activeGroup } },
          { switchStream: false },
        );
        return;
      }
      const nextDemoted = [...new Set([...demoted, lineId])];
      setDemoted(nextDemoted);
      if (lineId === activeChannelId) {
        const fallbackIdx = lines.findIndex((l) => {
          const id = String(l.values?.channel ?? '');
          return id && id !== lineId && !nextDemoted.includes(id);
        });
        const fallback = fallbackIdx >= 0 ? lines[fallbackIdx] : undefined;
        if (fallback) {
          flashNotice(`已标错沉底，切换到线路 ${fallbackIdx + 1}`);
          switchToForm(fallback, {
            title: video.title,
            switchKind: 'line',
            lineNum: fallbackIdx + 1,
            prefer: true,
            demote: lineId,
            demoteTitle: video.title,
          });
          return;
        }
      }
      flashNotice('已标错并沉底');
      void runAction(
        { id: 'live-pref', values: { op: 'demote', title: video.title, channel: lineId, source: activeSource, group: activeGroup } },
        { switchStream: false },
      );
    },
    [activeChannelId, demoted, lines, video.title, activeSource, activeGroup, switchToForm, runAction, flashNotice],
  );

  const toggleFavorite = useCallback(
    (title: string) => {
      haptic();
      setFavorites((prev) => {
        const next = prev.includes(title) ? prev.filter((x) => x !== title) : [title, ...prev].slice(0, 500);
        try {
          localStorage.setItem(favKey, JSON.stringify(next));
        } catch {}
        return next;
      });
      void runAction(
        {
          id: 'live-pref',
          values: {
            op: 'favorite',
            title,
            source: activeSource,
            group: activeGroup,
            ...(onlyFavorites ? { favoritesOnly: true, limit: 200 } : {}),
          },
        },
        { switchStream: false },
      );
    },
    [activeSource, activeGroup, onlyFavorites, favKey, runAction],
  );

  const togglePlayPause = useCallback(
    (withPulse = false) => {
      const el = media.current;
      if (!el) return;
      haptic();
      if (el.paused) {
        setAutoplayBlocked(false);
        if (withPulse) triggerPulse('play');
        void el.play().catch(() => setAutoplayBlocked(true));
      } else {
        if (withPulse) triggerPulse('pause');
        el.pause();
      }
    },
    [triggerPulse],
  );

  const chooseFit = useCallback(
    (next: VideoFit) => {
      haptic();
      setFit(next);
      try {
        localStorage.setItem(FIT_KEY, next);
      } catch {}
      flashNotice(FIT_FULL[next]);
    },
    [flashNotice],
  );

  // VSync-locked sheet drag handlers (portrait pull-down / landscape pull-aside)
  function startSheetDrag(
    event: React.TouchEvent,
    ref: React.RefObject<HTMLElement | null>,
    sideDir: 'left' | 'right',
    close: () => void,
  ) {
    if (event.touches.length !== 1 || !ref.current) return;
    const t = event.touches[0]!;
    const axis = isLandscapeSheet() ? (sideDir === 'left' ? 'x-left' : 'x-right') : 'y';
    sheetDrag.current = {
      el: ref.current,
      axis,
      startX: t.clientX,
      startY: t.clientY,
      startTime: performance.now(),
      delta: 0,
      active: false,
      close,
    };
  }

  function moveSheetDrag(event: React.TouchEvent) {
    const drag = sheetDrag.current;
    if (!drag || !drag.el || event.touches.length !== 1) return;
    const t = event.touches[0]!;
    const dx = t.clientX - drag.startX;
    const dy = t.clientY - drag.startY;
    let d = 0;
    if (drag.axis === 'y') {
      if (!drag.active && (dy < 8 || Math.abs(dy) < Math.abs(dx))) return;
      d = Math.max(0, dy);
    } else if (drag.axis === 'x-left') {
      if (!drag.active && (dx > -8 || Math.abs(dx) < Math.abs(dy))) return;
      d = Math.min(0, dx);
    } else {
      if (!drag.active && (dx < 8 || Math.abs(dx) < Math.abs(dy))) return;
      d = Math.max(0, dx);
    }
    drag.active = true;
    drag.delta = d;
    const el = drag.el;
    el.classList.add('is-dragging');
    if (rafId.current) window.cancelAnimationFrame(rafId.current);
    rafId.current = window.requestAnimationFrame(() => {
      if (drag.axis === 'y') el.style.transform = `translate3d(0, ${d}px, 0)`;
      else el.style.transform = `translate3d(${d}px, 0, 0)`;
    });
  }

  function endSheetDrag() {
    const drag = sheetDrag.current;
    sheetDrag.current = null;
    if (!drag || !drag.el) return;
    if (rafId.current) window.cancelAnimationFrame(rafId.current);
    const el = drag.el;
    el.classList.remove('is-dragging');
    el.style.transform = '';
    if (!drag.active) return;
    const elapsed = Math.max(1, performance.now() - drag.startTime);
    const dist = Math.abs(drag.delta);
    const velocity = dist / elapsed;
    const size = drag.axis === 'y' ? el.clientHeight : el.clientWidth;
    if (dist > Math.min(110, size * 0.24) || velocity > 0.45) {
      haptic();
      drag.close();
    }
  }

  // Single persistent <video> element; auto-failover runs ONLY on initial start before any video frame plays.
  useEffect(() => {
    const element = media.current;
    if (!element || !video.url) return;
    let disposed = false;
    let failed = false;
    let hasPlayed = false;
    let stallTimer: number | undefined;
    let loadingSince = Date.now();
    let prevTime = -1;
    let frozenTicks = 0;

    setError('');
    setAutoplayBlocked(false);
    setLoadingStream(true);
    setLineStatus('connecting');
    setStalled(false);
    setWaitSec(0);
    setSpeedBps(null);
    speedEmaRef.current = null;
    hasRealSpeedRef.current = false;
    setBufferSec(null);
    setResolution('');
    setMediaTracks(null);
    setSelectedQuality(-1);
    setEngine('');
    lastStatAt.current = 0;
    try {
      lastPerfIdx.current = performance.getEntriesByType('resource').length;
    } catch {
      lastPerfIdx.current = 0;
    }

    const commitFailure = (msg?: string) => {
      if (disposed || failed) return;
      failed = true;
      // TVBox-style automatic line failover ONLY on initial start before playback succeeds (never yank away an active stream).
      const availLines = linesRefLatest.current;
      if (!hasPlayed && !manualLinePickRef.current && availLines.length > 1 && switchToFormRef.current) {
        if (autoFailoverRef.current.title !== video.title) {
          autoFailoverRef.current = { title: video.title, tried: new Set(), count: 0 };
        }
        const curId = activeChannelIdRef.current || String(availLines[Math.max(0, currentLineRef.current.num - 1)]?.values?.channel ?? '');
        if (curId) autoFailoverRef.current.tried.add(curId);
        if (autoFailoverRef.current.count < 3) {
          const nextIdx = availLines.findIndex((entry) => {
            const id = String(entry.values?.channel ?? '');
            return id && !autoFailoverRef.current.tried.has(id) && !demotedRef.current.includes(id) && !/标错/.test(entry.submit);
          });
          if (nextIdx >= 0) {
            const target = availLines[nextIdx]!;
            const nextId = String(target.values?.channel ?? '');
            if (nextId) autoFailoverRef.current.tried.add(nextId);
            autoFailoverRef.current.count++;
            flashNotice(`线路 ${currentLineRef.current.num} 失败，自动切至线路 ${nextIdx + 1}…`);
            switchToFormRef.current(target, {
              title: video.title,
              switchKind: 'line',
              lineNum: nextIdx + 1,
              autoFailover: true,
            });
            return;
          }
        }
      }
      setLoadingStream(false);
      setStalled(false);
      setAutoplayBlocked(false);
      setLineStatus('error');
      const sw = pendingSwitchRef.current;
      pendingSwitchRef.current = null;
      const { num, total } = currentLineRef.current;
      const lineLabel = sw?.kind === 'line' ? sw.label : total > 1 ? `线路 ${num}/${total}` : '';
      const detail = msg || '暂时无法播放，可重试或手动切换其他线路';
      setError(lineLabel ? `${lineLabel} 失败：${detail}` : detail);
      if (sw?.kind === 'line') {
        flashNotice(`✕ ${sw.label} 连接失败`, 'error');
      }
    };
    const infoAbort = new AbortController();
    const failure = (msg?: string) => {
      if (disposed || failed) return;
      // If an HTTPS stream failed on an HTTPS page, check whether it 302-redirects to plain HTTP
      // (mixed content, e.g. Huya/Ottiptv) or to an explicit CDN stream URL.
      if (
        location.protocol === 'https:' &&
        video.url.startsWith('https:') &&
        typeof client.resolveInfo === 'function' &&
        resolvedRedirectRef.current !== video.url
      ) {
        resolvedRedirectRef.current = video.url;
        void client.resolveInfo(infoAbort.signal).then((resolved) => {
          if (disposed || failed) return;
          if (resolved && resolved !== video.url) {
            const nextKind: 'hls' | 'file' = /\.mp4(?:[?#]|$)/i.test(resolved) ? 'file' : 'hls';
            const nextHash = buildLiveHash(video.title, resolved, nextKind);
            if (resolved.startsWith('http:')) {
              const target = playerEndpoint(resolved, client.base);
              if (target) {
                location.replace(target + nextHash);
                return;
              }
            }
            try {
              history.replaceState(null, '', nextHash);
            } catch {}
            setVideo((prev) => ({ ...prev, url: resolved, kind: nextKind }));
            return;
          }
          // Extensionless HTTPS redirectors (e.g. Huya/Ottiptv) often reject HEAD and 302 to HTTP,
          // which HTTPS pages block as mixed content; hand off once to the HTTP player if configured.
          const pathname = (() => {
            try {
              return new URL(video.url).pathname;
            } catch {
              return '';
            }
          })();
          if (!/\.(?:m3u8|mp4|flv|ts)$/i.test(pathname)) {
            const httpPlayer = playerEndpoint('http://compat.invalid/', client.base);
            if (httpPlayer) {
              location.replace(httpPlayer + buildLiveHash(video.title, video.url, video.kind));
              return;
            }
          }
          commitFailure(msg);
        });
        return;
      }
      commitFailure(msg);
    };
    const armStall = (msg: string, force = false) => {
      window.clearTimeout(stallTimer);
      if (force || !element.paused) {
        stallTimer = window.setTimeout(() => {
          if (disposed || failed) return;
          // Never fail a stream that is actively advancing frames (e.g. Safari resumed without re-firing 'playing').
          if (!element.paused && element.readyState >= 3 && element.currentTime > 0 && frozenTicks < 2) return;
          failure(msg);
        }, 12_000);
      }
    };
    const updateResolution = () => {
      if (disposed) return;
      const next = formatResolution(element.videoWidth, element.videoHeight);
      setResolution(next);
      const lineId =
        activeChannelIdRef.current ||
        String(linesRefLatest.current[Math.max(0, currentLineRef.current.num - 1)]?.values?.channel ?? '');
      if (next && lineId) {
        setLineResolutions((prev) => (prev[lineId] === next ? prev : { ...prev, [lineId]: next }));
      }
    };
    const pushSpeedSample = (bps: number) => {
      if (disposed || !Number.isFinite(bps) || bps <= 0) return;
      hasRealSpeedRef.current = true;
      lastStatAt.current = Date.now();
      const prev = speedEmaRef.current;
      const smoothed = prev !== null && prev > 0 ? prev * 0.65 + bps * 0.35 : bps;
      speedEmaRef.current = smoothed;
      setSpeedBps(smoothed);
    };
    const onWaiting = () => {
      loadingSince = Date.now();
      setLoadingStream(true);
      armStall('当前线路缓冲超时，可重试或手动切换线路');
    };
    const onPlaying = () => {
      hasPlayed = true;
      setLoadingStream(false);
      setStalled(false);
      setWaitSec(0);
      setAutoplayBlocked(false);
      setPaused(false);
      setLineStatus('playing');
      updateResolution();
      window.clearTimeout(stallTimer);
      const sw = pendingSwitchRef.current;
      if (sw) {
        pendingSwitchRef.current = null;
        const res = formatResolution(element.videoWidth, element.videoHeight);
        const secs = Math.max(0.1, (Date.now() - sw.startedAt) / 1000).toFixed(1);
        flashNotice(
          sw.kind === 'line'
            ? `✓ ${sw.label} 切换成功${res ? ' · ' + res : ` (${secs}s)`}`
            : `✓ 已切至 ${sw.label}${res ? ' · ' + res : ''}`,
          'success',
        );
      }
    };
    const onPause = () => {
      setPaused(true);
      setStalled(false);
      window.clearTimeout(stallTimer);
    };
    const onCanPlay = () => {
      setLoadingStream(false);
      updateResolution();
      if (!element.paused) {
        if (element.currentTime > 0) hasPlayed = true;
        window.clearTimeout(stallTimer);
      }
    };

    element.addEventListener('waiting', onWaiting);
    element.addEventListener('playing', onPlaying);
    element.addEventListener('canplay', onCanPlay);
    element.addEventListener('pause', onPause);
    element.addEventListener('loadedmetadata', updateResolution);
    element.addEventListener('resize', updateResolution);

    const telemetry = window.setInterval(() => {
      if (disposed) return;
      if (element.videoWidth && element.videoHeight) {
        updateResolution();
      }
      let ahead: number | null = null;
      const t = element.currentTime;
      for (let i = 0; i < element.buffered.length; i++) {
        const start = element.buffered.start(i);
        const end = element.buffered.end(i);
        if (t >= start - 0.5 && t <= end + 0.5) {
          ahead = Math.max(0, end - t);
          break;
        }
      }
      setBufferSec(ahead);

      if (!element.paused && !failed) {
        if (t === prevTime) {
          frozenTicks++;
          if (frozenTicks >= 2) {
            setStalled(true);
            setWaitSec(Math.max(1, Math.round((Date.now() - loadingSince) / 1000)));
          }
        } else {
          if (t > 0) hasPlayed = true;
          prevTime = t;
          frozenTicks = 0;
          window.clearTimeout(stallTimer);
          setLoadingStream(false);
          setStalled(false);
          setWaitSec(0);
          if (t > 0) setLineStatus('playing');
          loadingSince = Date.now();
        }
      }

      if (Date.now() - lastStatAt.current > 4500) {
        try {
          const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
          if (entries.length > lastPerfIdx.current) {
            const recent = entries.slice(lastPerfIdx.current);
            lastPerfIdx.current = entries.length;
            let bytes = 0;
            let durationMs = 0;
            for (const e of recent) {
              if (e.transferSize > 0 && /\.(?:ts|m4s|m3u8|mp4|flv)(?:[?#]|$)/i.test(e.name)) {
                bytes += e.transferSize;
                durationMs += Math.max(1, e.duration);
              }
            }
            if (bytes > 0 && durationMs > 0) {
              pushSpeedSample((bytes / durationMs) * 1000);
            }
          }
        } catch {}
        // Only show 0 B/s when a measurable JS engine (hls.js/mpegts.js) actually stalled; never fake 0 B/s on Safari native HLS.
        if (hasRealSpeedRef.current && Date.now() - lastStatAt.current > 8000 && frozenTicks >= 2) {
          speedEmaRef.current = 0;
          setSpeedBps(0);
        }
      }
    }, 1000);

    const onBlocked = () => {
      if (disposed || failed) return;
      window.clearTimeout(stallTimer);
      setLoadingStream(false);
      setPaused(true);
      setAutoplayBlocked(true);
    };
    const stop = playSourceVideo(
      element,
      video.url,
      video.kind,
      true,
      failure,
      (text) => {
        if (!disposed) setEngine(text);
      },
      (value) => {
        if (!disposed) setMediaTracks(value);
      },
      (stats) => {
        if (!disposed && typeof stats.speedBps === 'number' && stats.speedBps > 0) {
          pushSpeedSample(stats.speedBps);
        }
      },
      onBlocked,
    );
    armStall('当前线路连接超时，可重试或手动切换线路', true);
    const playAttempt = element.play();
    if (playAttempt && typeof playAttempt.then === 'function') {
      void playAttempt.then(
        () => {
          if (!disposed && !hasPlayed && element.readyState < 3) {
            armStall('当前线路连接超时，可重试或手动切换线路');
          }
        },
        (err: unknown) => {
          const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
          // Only prompt tap-to-play on actual browser autoplay policy blocks; ignore NotSupportedError/AbortError while MSE attaches.
          if (name === 'NotAllowedError') onBlocked();
        },
      );
    }

    return () => {
      disposed = true;
      infoAbort.abort();
      window.clearTimeout(stallTimer);
      window.clearInterval(telemetry);
      element.removeEventListener('waiting', onWaiting);
      element.removeEventListener('playing', onPlaying);
      element.removeEventListener('canplay', onCanPlay);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('loadedmetadata', updateResolution);
      element.removeEventListener('resize', updateResolution);
      stop();
      element.pause();
      element.removeAttribute('src');
      element.load();
    };
  }, [video.url, video.kind, retry]);

  // TVBox keyboard shortcuts
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if ((event.target as HTMLElement).closest('input,textarea,select,[contenteditable]')) return;
      if (event.key === 'Escape') {
        if (moreOpen) setMoreOpen(false);
        else if (linesOpen) setLinesOpen(false);
        else if (drawerOpen) setDrawerOpen(false);
        else setHudVisible(false);
      } else if (event.key === 'Enter' || event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setLinesOpen(false);
        setMoreOpen(false);
        setDrawerOpen((v) => !v);
      } else if (event.key === ' ') {
        event.preventDefault();
        togglePlayPause(true);
      } else if (event.key === 'ArrowUp' && !anySheetOpen) {
        event.preventDefault();
        stepChannel(-1);
      } else if (event.key === 'ArrowDown' && !anySheetOpen) {
        event.preventDefault();
        stepChannel(1);
      } else if (event.key === 'ArrowLeft' && !anySheetOpen) {
        event.preventDefault();
        stepLine(-1);
      } else if (event.key === 'ArrowRight' && !anySheetOpen) {
        event.preventDefault();
        stepLine(1);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [anySheetOpen, drawerOpen, linesOpen, moreOpen, stepChannel, stepLine, togglePlayPause]);

  function cycleFit() {
    const next = FIT_ORDER[(FIT_ORDER.indexOf(fit) + 1) % FIT_ORDER.length]!;
    chooseFit(next);
  }

  function enterFullscreen() {
    haptic();
    const el = media.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (/iPhone|iPod/.test(navigator.userAgent) && el?.webkitEnterFullscreen) {
      el.webkitEnterFullscreen();
    } else {
      void root.current?.requestFullscreen?.().catch(() => {
        if (el?.webkitEnterFullscreen) el.webkitEnterFullscreen();
      });
    }
  }

  function startFromPrompt(event: React.MouseEvent) {
    event.stopPropagation();
    const el = media.current;
    if (!el) return;
    haptic();
    setAutoplayBlocked(false);
    setLoadingStream(true);
    void el.play().catch(() => {
      setLoadingStream(false);
      setAutoplayBlocked(true);
    });
  }

  function openChannelDrawer() {
    setLinesOpen(false);
    setMoreOpen(false);
    setDrawerOpen(true);
  }

  function openLinesSheet() {
    setDrawerOpen(false);
    setMoreOpen(false);
    setLinesOpen(true);
  }

  function openMoreSheet() {
    setDrawerOpen(false);
    setLinesOpen(false);
    setMoreOpen(true);
  }

  function showLockButtonBriefly() {
    setLockHint(true);
    window.clearTimeout(lockTimer.current);
    lockTimer.current = window.setTimeout(() => setLockHint(false), 2600);
  }

  function onStageClick() {
    if (locked) {
      showLockButtonBriefly();
      return;
    }
    if (moreOpen) {
      setMoreOpen(false);
      return;
    }
    if (linesOpen) {
      setLinesOpen(false);
      return;
    }
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (tapTimer.current) {
      window.clearTimeout(tapTimer.current);
      tapTimer.current = undefined;
      togglePlayPause(true);
      return;
    }
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = undefined;
      if (hudVisible) {
        window.clearTimeout(hudTimer.current);
        setHudVisible(false);
      } else {
        openChannelDrawer();
      }
    }, 200);
  }

  function onCanvasTouchStart(event: React.TouchEvent<HTMLDivElement>) {
    if (locked || anySheetOpen) return;
    if (event.touches.length === 2) {
      const a = event.touches[0]!;
      const b = event.touches[1]!;
      const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      canvasTouch.current = {
        mode: 'pinch',
        pinchStart: Math.max(1, dist),
        pinchScale: 1,
      };
    }
  }

  function onCanvasTouchMove(event: React.TouchEvent<HTMLDivElement>) {
    const g = canvasTouch.current;
    if (locked || anySheetOpen || g.mode !== 'pinch' || event.touches.length !== 2) return;
    const a = event.touches[0]!;
    const b = event.touches[1]!;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const raw = dist / g.pinchStart;
    // Gentle damped preview scale strictly via rAF GPU transform
    g.pinchScale = Math.max(0.82, Math.min(1.28, 1 + (raw - 1) * 0.55));
    if (rafId.current) window.cancelAnimationFrame(rafId.current);
    rafId.current = window.requestAnimationFrame(() => {
      const frame = videoFrameRef.current;
      if (frame) {
        frame.classList.add('is-pinching');
        frame.style.transform = `scale3d(${g.pinchScale}, ${g.pinchScale}, 1)`;
      }
    });
  }

  function onCanvasTouchEnd() {
    const g = canvasTouch.current;
    canvasTouch.current = { mode: 'none', pinchStart: 0, pinchScale: 1 };
    if (locked || g.mode !== 'pinch') return;
    if (rafId.current) window.cancelAnimationFrame(rafId.current);
    const frame = videoFrameRef.current;
    if (frame) {
      frame.classList.remove('is-pinching');
      frame.style.transform = '';
    }
    if (g.pinchScale > 1.1) chooseFit('cover');
    else if (g.pinchScale < 0.91) chooseFit('contain');
  }

  function submitDrawerSearch(nextQuery: string) {
    window.clearTimeout(searchTimer.current);
    setOnlyFavorites(false);
    void runAction(
      {
        id: 'live',
        values: {
          source: activeSource,
          group: nextQuery.trim() ? '' : activeGroup,
          query: nextQuery.trim(),
          limit: 200,
          page: 1,
        },
      },
      { switchStream: false },
    );
  }

  const isFav = favorites.includes(video.title);
  const videoEl = media.current;
  const speedText = formatSpeed(speedBps);
  const bufferText = bufferSec !== null ? `缓冲 ${bufferSec.toFixed(1)}s` : '';
  const nextLineNum = lines.length > 1 ? ((Math.max(0, currentLineIdx) + 1) % lines.length) + 1 : 1;
  const telemetryParts = [resolution, bufferText, speedText].filter(Boolean);
  const connectingLabel =
    lines.length > 1 && lineStatus === 'connecting'
      ? `线路 ${Math.max(1, currentLineIdx + 1)} 连接中`
      : stalled
        ? '卡顿缓冲'
        : '正在缓冲';
  const loadingText = busy
    ? busy
    : [
        connectingLabel,
        bufferText,
        speedText,
        !bufferText && !speedText && waitSec > 0 ? `${waitSec}s` : '',
      ]
        .filter(Boolean)
        .join(' · ');

  const stageClass =
    'live-stage' +
    (hudVisible && !anySheetOpen && !locked ? ' is-hud' : '') +
    (drawerOpen ? ' is-drawer' : '') +
    (linesOpen ? ' is-lines' : '') +
    (moreOpen ? ' is-more' : '') +
    (loadingStream ? ' is-buffering' : '');

  return (
    <main ref={root} data-theme="gray" data-mode="dark" className={stageClass}>
      <div
        className="live-canvas"
        onClick={onStageClick}
        onTouchStart={onCanvasTouchStart}
        onTouchMove={onCanvasTouchMove}
        onTouchEnd={onCanvasTouchEnd}
      >
        <div ref={videoFrameRef} className={`live-video-frame ratio-${fit}`}>
          <video
            ref={media}
            className={`live-video fit-${fit}`}
            aria-label={video.title}
            autoPlay
            playsInline
            muted={muted}
          />
        </div>

        {pulseIcon && (
          <div className="live-pulse-badge" aria-hidden="true">
            <Icon name={pulseIcon} size={24} filled />
          </div>
        )}

        {alwaysShowStats && !hudVisible && !anySheetOpen && !error && !autoplayBlocked && telemetryParts.length > 0 && (
          <div className="live-stats-pin" role="status">
            {telemetryParts.join(' · ')}
          </div>
        )}

        {locked && lockHint && (
          <button
            type="button"
            className="live-unlock-pill"
            onClick={(e) => {
              e.stopPropagation();
              haptic();
              setLocked(false);
              setLockHint(false);
              bumpHud(false);
              flashNotice('已解锁屏幕');
            }}
          >
            <Icon name="lock" size={16} />
            <span>点击解锁</span>
          </button>
        )}

        {autoplayBlocked && !error && !anySheetOpen && (
          <div className="live-center-overlay" role="status">
            <button type="button" className="live-play-prompt" onClick={startFromPrompt}>
              <Icon name="play" size={20} filled />
              <span>点击播放 {video.title}</span>
            </button>
          </div>
        )}

        {!autoplayBlocked && !error && !anySheetOpen && (loadingStream || stalled || busy) && (
          <div className={'live-loading-pill' + (stalled ? ' is-stalled' : '')} role="status">
            <Icon name="refresh" size={14} className="is-spinning" />
            <span>{loadingText}</span>
          </div>
        )}

        {!autoplayBlocked && error && !anySheetOpen && (
          <div className="live-center-overlay" role="alert">
            <div className="live-error-card" onClick={(e) => e.stopPropagation()}>
              <Icon name="warning" size={24} />
              <p>{error}</p>
              <div className="live-feedback-actions">
                {lines.length > 1 && (
                  <button type="button" className="is-primary" onClick={() => stepLine(1)}>
                    换下一条 (线路 {nextLineNum})
                  </button>
                )}
                <button
                  type="button"
                  className={lines.length > 1 ? undefined : 'is-primary'}
                  onClick={() => {
                    setError('');
                    setLineStatus('connecting');
                    setRetry((r) => r + 1);
                  }}
                >
                  重试
                </button>
                {lines.length > 1 && (
                  <button type="button" onClick={openLinesSheet}>
                    全部线路 ({lines.length})
                  </button>
                )}
                <button type="button" onClick={openChannelDrawer}>
                  选其他频道
                </button>
              </div>
              {video.url && (
                <div className="live-ext-row">
                  <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC</a>
                  <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse</a>
                  <a href={video.url} target="_blank" rel="noopener noreferrer">
                    源地址
                  </a>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Minimal Floating Top Glass HUD */}
      <header
        className="live-hud-top"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="live-hud-inner">
          <div className="live-hud-left">
            {back && (
              <a className="live-glass-circle" href={back} aria-label="返回频道列表">
                <Icon name="chevron-left" size={20} />
              </a>
            )}
            <div className="live-title-stack">
              <div className="live-title-row">
                <span className={'live-dot' + (stalled ? ' is-warn' : '')} aria-hidden="true" />
                <h1 className="live-title">{video.title}</h1>
              </div>
              {telemetryParts.length > 0 && <span className="live-telemetry">{telemetryParts.join(' · ')}</span>}
            </div>
          </div>
          <div className="live-dock-island">
            <button
              type="button"
              className={'live-dock-icon' + (muted ? ' is-active' : '')}
              aria-label={muted ? '取消静音' : '静音'}
              onClick={() => {
                haptic();
                setMuted((m) => !m);
              }}
            >
              <Icon name="speaker" size={18} />
            </button>
            <span className="live-dock-sep" aria-hidden="true" />
            <button type="button" className="live-dock-btn" aria-label="切换画面比例" onClick={cycleFit}>
              <span>{FIT_SHORT[fit]}</span>
            </button>
            <span className="live-dock-sep" aria-hidden="true" />
            <button
              type="button"
              className={'live-dock-icon' + (isFav ? ' is-active' : '')}
              aria-label={isFav ? '取消收藏' : '收藏频道'}
              aria-pressed={isFav}
              onClick={() => toggleFavorite(video.title)}
            >
              <Icon name="star" size={18} filled={isFav} />
            </button>
            <span className="live-dock-sep" aria-hidden="true" />
            <button
              type="button"
              className="live-dock-icon"
              aria-label="更多选项"
              aria-expanded={moreOpen}
              onClick={openMoreSheet}
            >
              <Icon name="more" size={18} />
            </button>
          </div>
        </div>
      </header>

      {/* Right-Edge Floating Lock Button (standard mobile video player position) */}
      <button
        type="button"
        className="live-side-lock"
        aria-label="锁定屏幕"
        onClick={(e) => {
          e.stopPropagation();
          haptic();
          setLocked(true);
          showLockButtonBriefly();
        }}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <Icon name="unlock" size={18} />
      </button>

      {/* Suspended Floating Glass Dock */}
      <footer
        className="live-hud-bottom"
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="live-controls-bar">
          <div className="live-dock-island">
            <button type="button" className="live-dock-btn is-lead" onClick={openChannelDrawer}>
              <Icon name="menu" size={16} />
              <span>频道</span>
            </button>
            {queueItems.length > 1 && (
              <>
                <span className="live-dock-sep" aria-hidden="true" />
                <button type="button" className="live-dock-icon" aria-label="上一台" onClick={() => stepChannel(-1)}>
                  <Icon name="chevron-left" size={16} />
                </button>
                <button type="button" className="live-dock-icon" aria-label="下一台" onClick={() => stepChannel(1)}>
                  <Icon name="chevron-right" size={16} />
                </button>
              </>
            )}
            {lines.length > 0 && (
              <>
                <span className="live-dock-sep" aria-hidden="true" />
                <button type="button" className="live-dock-btn" onClick={openLinesSheet}>
                  <span
                    className={
                      'live-line-dot' +
                      (lineStatus === 'playing' ? ' is-ok' : lineStatus === 'error' ? ' is-err' : ' is-connecting')
                    }
                    aria-hidden="true"
                  />
                  <span>
                    线路 {Math.max(1, currentLineIdx + 1)}/{lines.length}
                  </span>
                </button>
              </>
            )}
          </div>
          <div className="live-dock-island">
            <button
              type="button"
              className="live-dock-icon"
              aria-label={paused ? '播放' : '暂停'}
              onClick={() => togglePlayPause(false)}
            >
              <Icon name={paused ? 'play' : 'pause'} size={18} />
            </button>
            <span className="live-dock-sep" aria-hidden="true" />
            <button type="button" className="live-dock-icon" aria-label="全屏" onClick={enterFullscreen}>
              <Icon name="fullscreen" size={18} />
            </button>
          </div>
        </div>
      </footer>

      {/* Adaptive Dark-Glass Channel Drawer with VSync Drag-to-Dismiss */}
      <aside
        ref={drawerRef}
        className="live-drawer"
        aria-label="频道菜单"
        aria-hidden={!drawerOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone"
          onTouchStart={(e) => startSheetDrag(e, drawerRef, 'left', () => setDrawerOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          <div className="live-sheet-grip" aria-hidden="true" />
          <div className="live-sheet-tabs" role="tablist" aria-label="播放器菜单">
            <button type="button" role="tab" aria-selected="true" className="is-active" onClick={openChannelDrawer}>
              频道
            </button>
            {lines.length > 0 && (
              <button type="button" role="tab" aria-selected="false" onClick={openLinesSheet}>
                线路 {Math.max(1, currentLineIdx + 1)}/{lines.length}
              </button>
            )}
            <button type="button" role="tab" aria-selected="false" onClick={openMoreSheet}>
              画面与设置
            </button>
          </div>
          <div className="live-drawer-top">
            {sourceOptions.length > 0 ? (
              <div className="live-drawer-source">
                <Select
                  aria-label="直播来源"
                  value={activeSource}
                  onChange={(event) => {
                    groupCacheRef.current.clear();
                    setOnlyFavorites(false);
                    setQuery('');
                    void runAction(
                      { id: 'live', values: { source: event.target.value, saveSource: true, limit: 200, page: 1 } },
                      { switchStream: false, label: '切换来源…' },
                    );
                  }}
                >
                  {sourceOptions.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </div>
            ) : (
              <strong className="live-drawer-heading">频道列表</strong>
            )}
            <button
              type="button"
              className="live-close-btn"
              aria-label="关闭频道菜单"
              onClick={() => setDrawerOpen(false)}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>

        <div className="live-drawer-body">
          <nav className="live-drawer-groups" aria-label="频道分组">
            <button
              type="button"
              className={'live-drawer-tab' + (onlyFavorites ? ' is-active' : '')}
              onClick={() => selectGroup('', true)}
            >
              ★ 收藏{favorites.length ? ` (${favorites.length})` : ''}
            </button>
            {(groupOptions.length ? groupOptions : [{ value: '', label: '全部分组' }]).map((opt) => (
              <button
                key={opt.value || 'all'}
                type="button"
                className={'live-drawer-tab' + (!onlyFavorites && activeGroup === opt.value ? ' is-active' : '')}
                onClick={() => selectGroup(opt.value, false)}
              >
                {opt.label}
              </button>
            ))}
          </nav>

          <div className="live-drawer-channels-pane">
            <form
              className="live-drawer-search"
              onSubmit={(event) => {
                event.preventDefault();
                submitDrawerSearch(query);
              }}
            >
              <Icon name="search" size={16} />
              <input
                type="search"
                aria-label="筛选频道"
                placeholder="搜频道名…"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  window.clearTimeout(searchTimer.current);
                  searchTimer.current = window.setTimeout(() => submitDrawerSearch(val), 350);
                }}
              />
            </form>
            <div ref={drawerListRef} className="live-drawer-list" role="list">
              {filteredItems.map((item, idx) => {
                const current = sameChannel(video, item);
                const fav = favorites.includes(item.title);
                const count = item.forms?.filter((f) => f.id === 'live-play').length ?? 0;
                return (
                  <div key={item.id} className={'live-channel-row' + (current ? ' is-current' : '')} role="listitem">
                    <button
                      type="button"
                      className="live-channel-btn"
                      aria-current={current ? 'true' : undefined}
                      onClick={() => {
                        const target = pickChannelForm(item);
                        if (target) {
                          haptic();
                          switchToForm(target, { title: item.title, switchKind: 'channel' });
                          setDrawerOpen(false);
                        }
                      }}
                    >
                      <span className="live-ch-num">{String(idx + 1).padStart(2, '0')}</span>
                      <strong>{item.title}</strong>
                      {current ? (
                        <span className="live-eq" aria-label="播放中">
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : (
                        count > 1 && <small>{count} 线</small>
                      )}
                    </button>
                    <button
                      type="button"
                      className={'live-fav-icon' + (fav ? ' is-fav' : '')}
                      aria-label={(fav ? '取消收藏 ' : '收藏 ') + item.title}
                      aria-pressed={fav}
                      onClick={() => toggleFavorite(item.title)}
                    >
                      <Icon name="star" size={14} filled={fav} />
                    </button>
                  </div>
                );
              })}
              {!filteredItems.length && (
                <p className="live-drawer-empty">
                  {busy ? '正在加载频道…' : onlyFavorites ? '暂无收藏，点频道旁星标收藏' : '没有匹配的频道'}
                </p>
              )}
            </div>
            {pager.length > 0 && !onlyFavorites && (
              <div className="live-drawer-pager">
                {pager.map((entry, idx) => (
                  <button
                    key={entry.submit + idx}
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() =>
                      void runAction({ id: entry.id, values: { ...(entry.values ?? {}), limit: 200 } }, { switchStream: false })
                    }
                  >
                    {entry.submit}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Manual Line Selector Sheet with Live Latency Probing & Drag-to-Dismiss */}
      <aside
        ref={linesRef}
        className="live-lines-sheet"
        aria-label="切换线路"
        aria-hidden={!linesOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone"
          onTouchStart={(e) => startSheetDrag(e, linesRef, 'right', () => setLinesOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          <div className="live-sheet-grip" aria-hidden="true" />
          <div className="live-sheet-tabs" role="tablist" aria-label="播放器菜单">
            <button type="button" role="tab" aria-selected="false" onClick={openChannelDrawer}>
              频道
            </button>
            <button type="button" role="tab" aria-selected="true" className="is-active" onClick={openLinesSheet}>
              线路 {Math.max(1, currentLineIdx + 1)}/{Math.max(1, lines.length)}
            </button>
            <button type="button" role="tab" aria-selected="false" onClick={openMoreSheet}>
              画面与设置
            </button>
          </div>
          <div className="live-drawer-top">
            <div className="live-lines-head-meta">
              <strong>切换线路</strong>
              <span>{video.title}</span>
            </div>
            <div className="live-sheet-head-actions">
              {lines.length > 0 && (
                <button type="button" className="live-probe-btn" onClick={() => probeAllLines(true)}>
                  <Icon name="speed" size={14} />
                  <span>测速</span>
                </button>
              )}
              <button
                type="button"
                className="live-close-btn"
                aria-label="关闭线路菜单"
                onClick={() => setLinesOpen(false)}
              >
                <Icon name="close" size={18} />
              </button>
            </div>
          </div>
        </div>
        <div className="live-lines-list" role="list">
          {lines.map((entry, idx) => {
            const id = String(entry.values?.channel ?? idx);
            const isCurrent = idx === currentLineIdx;
            const parsed = parseLineLabel(entry.submit, idx);
            const isBad = demoted.includes(id) || parsed.bad;
            const isPref = preferredMap[video.title] === id;
            const latency = formatLatency(lineLatencies[id]);
            const probeUrl = typeof entry.values?.probe === 'string' ? entry.values.probe : '';
            const lineRes =
              (isCurrent && resolution) || lineResolutions[id] || extractResolutionHint(probeUrl || entry.submit);
            return (
              <div
                key={id}
                role="listitem"
                className={'live-line-row' + (isCurrent ? ' is-current' : '') + (isBad ? ' is-bad' : '')}
              >
                <button
                  type="button"
                  className="live-line-pick"
                  aria-pressed={isCurrent}
                  onClick={() => selectLine(entry, idx)}
                >
                  <span className="live-line-info">
                    <strong>
                      {parsed.name}
                      {lineRes && <span className="live-line-badge">{lineRes}</span>}
                      {isPref && !isCurrent && <span className="live-line-badge">默认</span>}
                      {isBad ? ' · 已标错' : ''}
                    </strong>
                    {parsed.meta && <small>{parsed.meta}</small>}
                  </span>
                  <span className="live-line-right">
                    {latency && <span className={'live-latency ' + latency.tone}>{latency.text}</span>}
                    {isCurrent && (
                      <span
                        className={
                          'live-line-state' +
                          (lineStatus === 'playing' ? ' is-ok' : lineStatus === 'error' ? ' is-err' : '')
                        }
                      >
                        {lineStatus === 'playing' ? (
                          <>
                            <span className="live-eq" aria-hidden="true">
                              <i />
                              <i />
                              <i />
                            </span>
                            <span>播放中</span>
                          </>
                        ) : lineStatus === 'error' ? (
                          '失败'
                        ) : (
                          '连接中'
                        )}
                      </span>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  className="live-line-flag"
                  disabled={Boolean(busy)}
                  aria-label={isBad ? `取消标错线路 ${idx + 1}` : `标错沉底线路 ${idx + 1}`}
                  onClick={() => toggleDemoteLine(id, isBad)}
                >
                  {isBad ? '恢复' : '标错'}
                </button>
              </div>
            );
          })}
          {!lines.length && <p className="live-drawer-empty">当前频道仅有 1 条线路</p>}
        </div>
      </aside>

      {/* Symmetrical Dark-Glass Settings Sheet with Drag-to-Dismiss */}
      <aside
        ref={moreRef}
        className="live-more-sheet"
        aria-label="更多操作"
        aria-hidden={!moreOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone"
          onTouchStart={(e) => startSheetDrag(e, moreRef, 'right', () => setMoreOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          <div className="live-sheet-grip" aria-hidden="true" />
          <div className="live-sheet-tabs" role="tablist" aria-label="播放器菜单">
            <button type="button" role="tab" aria-selected="false" onClick={openChannelDrawer}>
              频道
            </button>
            {lines.length > 0 && (
              <button type="button" role="tab" aria-selected="false" onClick={openLinesSheet}>
                线路 {Math.max(1, currentLineIdx + 1)}/{lines.length}
              </button>
            )}
            <button type="button" role="tab" aria-selected="true" className="is-active" onClick={openMoreSheet}>
              画面与设置
            </button>
          </div>
          <div className="live-drawer-top">
            <strong className="live-drawer-heading">画面与播放</strong>
            <button type="button" className="live-close-btn" aria-label="关闭" onClick={() => setMoreOpen(false)}>
              <Icon name="close" size={18} />
            </button>
          </div>
        </div>
        <div className="live-more-body">
          <div className="live-more-section">
            <span className="live-more-label">
              清晰度{resolution ? `（当前 ${resolution}）` : ''}
            </span>
            {mediaTracks && mediaTracks.qualities.length > 0 ? (
              <div className="live-action-row" role="group" aria-label="清晰度选择">
                <button
                  type="button"
                  className={selectedQuality === -1 ? 'is-active' : undefined}
                  aria-pressed={selectedQuality === -1}
                  onClick={() => {
                    haptic();
                    setSelectedQuality(-1);
                    mediaTracks.quality(-1);
                    flashNotice('清晰度：自动');
                  }}
                >
                  自动
                </button>
                {mediaTracks.qualities.map((q) => (
                  <button
                    key={q.value}
                    type="button"
                    className={selectedQuality === q.value ? 'is-active' : undefined}
                    aria-pressed={selectedQuality === q.value}
                    onClick={() => {
                      haptic();
                      setSelectedQuality(q.value);
                      mediaTracks.quality(q.value);
                      flashNotice(`清晰度：${q.label}`);
                    }}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            ) : (
              <div className="live-action-row">
                <button type="button" onClick={openLinesSheet}>
                  <span>{resolution ? `当前 ${resolution} · 切换线路调整` : '切换线路调整清晰度'}</span>
                </button>
              </div>
            )}
          </div>

          <div className="live-more-section">
            <span className="live-more-label">画面比例</span>
            <div className="live-ratio-bar" role="group" aria-label="画面比例">
              {FIT_ORDER.map((mode) => (
                <button
                  key={mode}
                  type="button"
                  className={fit === mode ? 'is-active' : undefined}
                  aria-pressed={fit === mode}
                  onClick={() => chooseFit(mode)}
                >
                  {FIT_SHORT[mode]}
                </button>
              ))}
            </div>
          </div>

          <div className="live-more-section">
            <span className="live-more-label">播放控制</span>
            <div className="live-action-row">
              <button type="button" onClick={() => togglePlayPause(false)}>
                <Icon name={paused ? 'play' : 'pause'} size={16} />
                <span>{paused ? '播放' : '暂停'}</span>
              </button>
              <button
                type="button"
                className={muted ? 'is-active' : undefined}
                onClick={() => {
                  haptic();
                  setMuted((m) => !m);
                }}
              >
                <Icon name="speaker" size={16} />
                <span>{muted ? '已静音' : '静音'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  haptic();
                  setMoreOpen(false);
                  setLocked(true);
                  showLockButtonBriefly();
                }}
              >
                <Icon name="unlock" size={16} />
                <span>锁屏</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  enterFullscreen();
                }}
              >
                <Icon name="fullscreen" size={16} />
                <span>全屏</span>
              </button>
              <button
                type="button"
                className={alwaysShowStats ? 'is-active' : undefined}
                aria-pressed={alwaysShowStats}
                onClick={() => {
                  haptic();
                  setAlwaysShowStats((prev) => {
                    const next = !prev;
                    try {
                      localStorage.setItem(STATS_PIN_KEY, next ? '1' : '0');
                    } catch {}
                    flashNotice(next ? '已开启常显缓冲与网速' : '状态信息将随菜单隐藏');
                    return next;
                  });
                }}
              >
                <Icon name="speed" size={16} />
                <span>{alwaysShowStats ? '常显状态：开' : '常显状态：关'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  setError('');
                  setRetry((r) => r + 1);
                }}
              >
                <Icon name="refresh" size={16} />
                <span>重连</span>
              </button>
              {document.pictureInPictureEnabled && (
                <button
                  type="button"
                  onClick={() => {
                    void media.current?.requestPictureInPicture?.().catch(() => flashNotice('暂不支持画中画'));
                    setMoreOpen(false);
                  }}
                >
                  <Icon name="fit-whole" size={16} />
                  <span>画中画</span>
                </button>
              )}
              {videoEl && 'webkitShowPlaybackTargetPicker' in videoEl && !videoEl.disableRemotePlayback && (
                <button
                  type="button"
                  onClick={() =>
                    (
                      media.current as HTMLVideoElement & { webkitShowPlaybackTargetPicker(): void }
                    ).webkitShowPlaybackTargetPicker()
                  }
                >
                  <Icon name="external" size={16} />
                  <span>AirPlay</span>
                </button>
              )}
              {onSwitchToVod && workspace?.tv && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    onSwitchToVod();
                  }}
                >
                  <Icon name="video" size={16} />
                  <span>去点播</span>
                </button>
              )}
            </div>
          </div>

          <div className="live-more-section">
            <span className="live-more-label">外部播放器</span>
            <div className="live-ext-row">
              <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC</a>
              <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse</a>
              <a href={video.url} target="_blank" rel="noopener noreferrer">
                源地址
              </a>
            </div>
          </div>

          <div className="live-more-meta">
            <span>{engine || '设备直连'}</span>
            {telemetryParts.length > 0 && <span>{telemetryParts.join(' · ')}</span>}
          </div>
        </div>
      </aside>

      {notice && (
        <p
          className={
            'live-toast' +
            (noticeTone === 'success' ? ' is-success' : noticeTone === 'error' ? ' is-error' : '')
          }
          role="status"
        >
          {notice}
        </p>
      )}
    </main>
  );
}
