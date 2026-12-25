import { rememberLivePage } from './live-page-cache.ts';
import type { LiveText } from '../media/services/localized-text.ts';
import { usePlaybackMessage, liveText } from './use-playback-message.ts';
import { t, useI18n } from '../../shared/i18n/index.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExtensionForm, ExtensionPage } from '../../api/sources.ts';
import { useChannelDrawer } from './use-channel-drawer.ts';
import { Icon } from '../../ui/icon.tsx';
import { Select } from '../../ui/select.tsx';
import { SourceCastControls } from '../sources/components/SourceCastControls.tsx';
import { playSourceVideo, preloadVideoEngines, type SourceTracks } from '../sources/source-video.ts';
import { playerEndpoint } from '../sources/device-playback.ts';
import {
  buildPlayerHash,
  returnToReader,
  parseLivePrefs,
  resolveHttpsFallback,
  workspaceItems,
  type SourcePlayerClient,
  type Video,
  type VideoItem,
  type Workspace,
} from './player-client.ts';

import {
  FIT_FULL,
  FIT_KEY,
  FIT_ORDER,
  FIT_SHORT,
  lastLiveKey,
  STATS_PIN_KEY,
  extractResolutionHint,
  findChannelItem,
  formatLatency,
  formatResolution,
  formatSpeed,
  haptic,
  isLandscapeSheet,
  measureLineLatency,
  parseLineLabel,
  preconnectOrigins,
  readFit,
  readLocalFavs,
  readStatsPin,
  sameChannel,
  type LineProbe,
  type LineStatus,
  type NoticeTone,
  type VideoFit,
} from './live-player-helpers.ts';

/** Live TV overlays share one full-size video surface; VOD keeps its own controls. */
export function LivePlayerView({ client, onSwitchToVod }: { client: SourcePlayerClient; onSwitchToVod?: () => void }) {
  useI18n();
  const [video, setVideo] = useState<Video>(() => client.initialVideo());
  const [workspace, setWorkspace] = useState<Workspace>();
  const [items, setItems] = useState<VideoItem[]>([]);
  const [busy, setBusy] = usePlaybackMessage('');
  const [loadingStream, setLoadingStream] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [error, setError] = usePlaybackMessage('');
  const [notice, setNotice] = usePlaybackMessage('');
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
  const [linesOpen, setLinesOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(false);
  const [locked, setLocked] = useState(false);
  const [lockHint, setLockHint] = useState(false);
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
  const searchInputRef = useRef<HTMLInputElement>(null);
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
    | ((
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
      ) => void)
    | null
  >(null);
  const hudTimer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const lockTimer = useRef<number | undefined>(undefined);
  const searchTimer = useRef<number | undefined>(undefined);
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
  const favKey = 'reader.video.favorites:' + JSON.stringify([base, scope]);
  const drawer = useChannelDrawer(base, !!client.initial?.workspace || !!items.length || !!workspace?.tv, locked);
  const { open: drawerOpen, docked, toggle: setDrawerOpen } = drawer;
  const floatingDrawer = drawerOpen && !docked;
  const anySheetOpen = floatingDrawer || linesOpen || moreOpen;

  const flashNotice = useCallback((msg: LiveText, tone: NoticeTone = 'neutral') => {
    setNotice(msg);
    setNoticeTone(tone);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), tone === 'success' ? 2800 : 2400);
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
    }
    if (!drawerOpen) {
      window.clearTimeout(searchTimer.current);
      if (!query) setSearchOpen(false);
    }
  }, [anySheetOpen, locked, drawerOpen, query]);

  useEffect(
    () => () => {
      window.clearTimeout(hudTimer.current);
      window.clearTimeout(noticeTimer.current);
      window.clearTimeout(lockTimer.current);
      window.clearTimeout(searchTimer.current);
      if (rafId.current) window.cancelAnimationFrame(rafId.current);
      probeAbort.current?.abort();
      prefetchAbort.current?.abort();
    },
    [],
  );

  // Persist last watched live channel title for TvPage "Continue Watching" pill.
  useEffect(() => {
    if (!video.title || !workspace?.scope) return;
    try {
      localStorage.setItem(lastLiveKey(base, workspace.scope), JSON.stringify({ title: video.title, at: Date.now() }));
    } catch {}
  }, [base, workspace?.scope, video.title]);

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

  const liveForm = workspace?.page.tabs?.find((t) => t.id === 'live')?.forms?.[0] ?? workspace?.page.forms?.[0];
  const sourceOptions = liveForm?.fields.find((f) => f.key === 'source')?.options ?? [];
  const groupOptions = liveForm?.fields.find((f) => f.key === 'group')?.options ?? [];
  const activeSource = String(
    workspace?.values?.source ?? liveForm?.values?.source ?? sourceOptions[0]?.value ?? 'iptv',
  );
  const activeGroup = String(workspace?.values?.group ?? liveForm?.values?.group ?? '');
  const pager = useMemo(
    () =>
      [
        ...(workspace?.page.forms ?? []),
        ...(workspace?.page.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.forms ?? [])),
      ].filter((f) => f.id === 'live' && /\u4e0a\u4e00\u9875|\u4e0b\u4e00\u9875/.test(f.submit)),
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
  const lines = useMemo(() => currentChannel?.forms?.filter((f) => f.id === 'live-play') ?? [], [currentChannel]);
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

  const selectedRow = useMemo(
    () => findChannelItem([filteredItems], video, activeChannelId),
    [filteredItems, video, activeChannelId],
  );

  // Only move the inner scroller, and leave visible rows in place during tuning
  // or background refreshes. scrollIntoView can move the entire stage in WebKit.
  useEffect(() => {
    if (!drawerOpen || !selectedRow) return;
    const frame = window.requestAnimationFrame(() => {
      const list = drawerListRef.current;
      const current = list?.querySelector<HTMLElement>('.live-channel-row.is-current');
      if (!list || !current) return;
      const top = current.offsetTop;
      if (top < list.scrollTop || top + current.offsetHeight > list.scrollTop + list.clientHeight) {
        list.scrollTop = Math.max(0, top - (list.clientHeight - current.offsetHeight) / 2);
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [drawerOpen, docked, selectedRow?.id]);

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
      const activeHost = (() => {
        try {
          return video.url ? new URL(video.url).host : '';
        } catch {
          return '';
        }
      })();
      const targets = lines
        .map((entry, idx) => ({
          id: String(entry.values?.channel ?? idx),
          url: typeof entry.values?.probe === 'string' ? entry.values.probe : idx === currentLineIdx ? video.url : '',
        }))
        .filter((t) => {
          if (!t.url) return false;
          if (activeHost) {
            try {
              if (new URL(t.url).host === activeHost) return false;
            } catch {}
          }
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
          const result = await measureLineLatency(current.url, abort.signal, video.url);
          if (abort.signal.aborted || !alive.current) return;
          setLineLatencies((prev) => {
            const next = { ...prev, [current.id]: result };
            lineLatenciesRef.current = next;
            return next;
          });
        }
      };
      void worker();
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
      const stateFavKey = 'reader.video.favorites:' + JSON.stringify([client.base, state.scope]);
      const nextItems = workspaceItems(state.page);
      setItems(nextItems);
      const prefs = parseLivePrefs(state.page);
      if (prefs) {
        setFavorites(prefs.favorites);
        setDemoted(prefs.demoted);
        setPreferredMap(prefs.preferred);
        try {
          if (state.scope) localStorage.setItem(stateFavKey, JSON.stringify(prefs.favorites));
        } catch {}
      } else {
        setFavorites((prev) => (prev.length || !state.scope ? prev : readLocalFavs(stateFavKey)));
      }
      // Cache non-search group listings for instant 0ms drawer group switching.
      const src = String(state.values?.source ?? prefs?.source ?? '');
      const grp = String(state.values?.group ?? '');
      const favOnly = state.values?.favoritesOnly === true;
      const q = String(state.values?.query ?? '');
      if (src && !q && !favOnly && nextItems.length > 0) {
        rememberLivePage(groupCacheRef.current, `${src}|${grp}`, {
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
        const nextHash = buildPlayerHash(state.playback.title, nextUrl, nextKind, 'live');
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
    [client.base],
  );

  const runAction = useCallback(
    async (
      form: Pick<ExtensionForm, 'id' | 'values'>,
      options?: { switchStream?: boolean; label?: LiveText; silent?: boolean },
    ) => {
      prefetchAbort.current?.abort();
      operation.current?.abort();
      const abort = new AbortController();
      operation.current = abort;
      setBusy(options?.label && !options.silent ? options.label : '');
      if (!options?.silent) setError('');
      try {
        const state = await client.action(form, abort.signal);
        if (abort.signal.aborted || !alive.current) return;
        applyWorkspace(state, options?.switchStream ?? form.id === 'live-play');
      } catch (e) {
        if (!abort.signal.aborted && alive.current && !options?.silent) {
          setError(liveText(() => (e instanceof Error ? e.message : t('customMedia.actionFailedTryAgain'))));
        }
      } finally {
        if (alive.current && operation.current === abort) setBusy('');
      }
    },
    [client, applyWorkspace],
  );

  // Preload video engines & channel list in parallel while initial stream starts.
  useEffect(() => {
    alive.current = true;
    preloadVideoEngines();
    operation.current?.abort();
    const abort = new AbortController();
    operation.current = abort;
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
      .map((opt) => ({
        key: `${activeSource}|${opt.value}`,
        values: { source: activeSource, group: opt.value, limit: 200, page: 1 },
      }));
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
            rememberLivePage(groupCacheRef.current, target.key, {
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
      const probeUrl =
        typeof baseValues.probe === 'string' && /^https?:\/\//i.test(baseValues.probe) ? baseValues.probe : '';
      const label =
        opts.switchKind === 'line' && opts.lineNum ? t('customMedia.lineNumber', { p0: opts.lineNum }) : opts.title;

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
        const nextHash = buildPlayerHash(opts.title, probeUrl, nextKind, 'live');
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
      return (
        (prefId ? channelLines.find((f) => String(f.values?.channel ?? '') === prefId) : undefined) ?? channelLines[0]
      );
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
        flashNotice(liveText(() => t('customMedia.switch', { p0: next.title })));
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
        flashNotice(liveText(() => t('customMedia.lineAlreadyPlaying', { p0: idx + 1 })));
        return;
      }
      if (idx === currentLineIdx && lineStatus === 'error') {
        pendingSwitchRef.current = {
          kind: 'line',
          label: t('customMedia.lineNumber', { p0: idx + 1 }),
          startedAt: Date.now(),
        };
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
        flashNotice(liveText(() => t('customMedia.errorMarkRemoved')));
        void runAction(
          {
            id: 'live-pref',
            values: { op: 'undemote', title: video.title, channel: lineId, source: activeSource, group: activeGroup },
          },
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
          flashNotice(liveText(() => t('customMedia.markedFaultySwitchingLine', { p0: fallbackIdx + 1 })));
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
      flashNotice(liveText(() => t('customMedia.markedFaultyMovedEnd')));
      void runAction(
        {
          id: 'live-pref',
          values: { op: 'demote', title: video.title, channel: lineId, source: activeSource, group: activeGroup },
        },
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
          if (workspace?.scope) localStorage.setItem(favKey, JSON.stringify(next));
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
    [activeSource, activeGroup, onlyFavorites, favKey, workspace?.scope, runAction],
  );

  const chooseFit = useCallback(
    (next: VideoFit) => {
      haptic();
      setFit(next);
      try {
        localStorage.setItem(FIT_KEY, next);
      } catch {}
      flashNotice(liveText(() => FIT_FULL[next]));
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
    element.setAttribute('x-webkit-airplay', 'allow');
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
        const curId =
          activeChannelIdRef.current ||
          String(availLines[Math.max(0, currentLineRef.current.num - 1)]?.values?.channel ?? '');
        if (curId) autoFailoverRef.current.tried.add(curId);
        if (autoFailoverRef.current.count < 3) {
          const nextIdx = availLines.findIndex((entry) => {
            const id = String(entry.values?.channel ?? '');
            return (
              id &&
              !autoFailoverRef.current.tried.has(id) &&
              !demotedRef.current.includes(id) &&
              !/\u6807\u9519/.test(entry.submit)
            );
          });
          if (nextIdx >= 0) {
            const target = availLines[nextIdx]!;
            const nextId = String(target.values?.channel ?? '');
            if (nextId) autoFailoverRef.current.tried.add(nextId);
            autoFailoverRef.current.count++;
            flashNotice(
              liveText(() =>
                t('customMedia.lineFailedSwitchingLine', { p0: currentLineRef.current.num, p1: nextIdx + 1 }),
              ),
            );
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
      const lineLabel =
        sw?.kind === 'line' ? sw.label : total > 1 ? t('customMedia.linePosition', { p0: num, p1: total }) : '';
      const detail = msg || t('customMedia.playbackUnavailableRetryChooseAnotherLine');
      setError(liveText(() => (lineLabel ? t('customMedia.failed', { p0: lineLabel, p1: detail }) : detail)));
      if (sw?.kind === 'line') {
        flashNotice(
          liveText(() => t('customMedia.connectionFailed', { p0: sw.label })),
          'error',
        );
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
        void resolveHttpsFallback(client, video, infoAbort.signal).then((result) => {
          if (disposed || failed) return;
          if (result.handled) {
            if (result.next) setVideo((prev) => ({ ...prev, ...result.next }));
            return;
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
      armStall(t('customMedia.bufferingTimedOutRetryChooseAnotherLine'));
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
          liveText(() =>
            sw.kind === 'line'
              ? t('customMedia.switched', { p0: sw.label, p1: res ? ' · ' + res : ` (${secs}s)` })
              : t('customMedia.switched2', { p0: sw.label, p1: res ? ' · ' + res : '' }),
          ),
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
    armStall(t('customMedia.connectionTimedOutRetryChooseAnotherLine'), true);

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
      const target = event.target instanceof Element ? event.target : null;
      if (event.key !== 'Escape' && target?.closest('input,textarea,select,button,a,[contenteditable]')) return;
      if (event.key === 'Escape') {
        if (moreOpen) setMoreOpen(false);
        else if (linesOpen) setLinesOpen(false);
        else if (drawerOpen && (searchOpen || query)) toggleSearch(false);
        else if (drawerOpen) setDrawerOpen(false);
        else setHudVisible(false);
      } else if (event.key === 'Enter' || event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setLinesOpen(false);
        setMoreOpen(false);
        setDrawerOpen(!drawerOpen);
      } else if (event.key === ' ') {
        event.preventDefault();
        if (floatingDrawer) setDrawerOpen(false);
        setLinesOpen(false);
        setMoreOpen(false);
        bumpHud();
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
  }, [
    anySheetOpen,
    drawerOpen,
    floatingDrawer,
    setDrawerOpen,
    linesOpen,
    moreOpen,
    searchOpen,
    query,
    stepChannel,
    stepLine,
    bumpHud,
  ]);

  function enterFullscreen() {
    haptic();
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (root.current?.requestFullscreen) {
      void root.current
        .requestFullscreen()
        .catch(() => flashNotice(liveText(() => t('customMedia.usingBrowserFullscreenRotateDeviceWiderView'))));
    } else {
      // Native video fullscreen drops the channel overlays on iPhone.
      flashNotice(liveText(() => t('customMedia.usingBrowserFullscreenRotateDeviceWiderView')));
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
    if (floatingDrawer) setDrawerOpen(false);
    setMoreOpen(false);
    setLinesOpen(true);
  }

  function openMoreSheet() {
    if (floatingDrawer) setDrawerOpen(false);
    setLinesOpen(false);
    setMoreOpen(true);
  }

  function toggleSearch(open: boolean) {
    setSearchOpen(open);
    if (open) {
      window.requestAnimationFrame(() => searchInputRef.current?.focus());
    } else if (query) {
      setQuery('');
      submitDrawerSearch('');
    }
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
    if (floatingDrawer) {
      setDrawerOpen(false);
      return;
    }
    if (hudVisible) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(false);
    } else {
      bumpHud();
    }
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
  const bufferText = bufferSec !== null ? t('customMedia.bufferS', { p0: bufferSec.toFixed(1) }) : '';
  const lineTotal = Math.max(1, lines.length);
  const lineNum = Math.max(1, currentLineIdx + 1);
  const nextLineNum = lines.length > 1 ? ((Math.max(0, currentLineIdx) + 1) % lines.length) + 1 : 1;
  const displayResolution =
    resolution ||
    mediaTracks?.qualities.find((q) => q.value === selectedQuality)?.label ||
    mediaTracks?.qualities[0]?.label ||
    extractResolutionHint(video.url) ||
    t('customMedia.original');
  const hudTelemetry = [bufferText, speedText].filter(Boolean);
  const telemetryParts = [displayResolution, ...hudTelemetry];
  const canFullscreen =
    typeof document !== 'undefined' &&
    Boolean(document.fullscreenEnabled || typeof document.documentElement?.requestFullscreen === 'function');
  const connectingLabel =
    lines.length > 1 && lineStatus === 'connecting'
      ? t('customMedia.connectingLine', { p0: lineNum })
      : stalled
        ? t('customMedia.bufferingStalled')
        : t('customMedia.buffering');
  const loadingText = busy
    ? busy
    : [connectingLabel, bufferText, speedText, !bufferText && !speedText && waitSec > 0 ? `${waitSec}s` : '']
        .filter(Boolean)
        .join(' · ');

  const stageClass =
    'live-stage' +
    (hudVisible && !anySheetOpen && !locked ? ' is-hud' : '') +
    (drawerOpen ? ' is-drawer' : '') +
    (docked ? ' is-docked' : '') +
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
        <div ref={videoFrameRef} className="live-video-frame">
          <video
            ref={media}
            className={`live-video fit-${fit}`}
            aria-label={video.title}
            autoPlay
            playsInline
            muted={muted}
          />
        </div>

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
              flashNotice(liveText(() => t('customMedia.screenUnlocked')));
            }}
          >
            <Icon name="lock" size={16} />
            <span>{t('customMedia.tapUnlock')}</span>
          </button>
        )}

        {autoplayBlocked && !error && !anySheetOpen && (
          <div className="live-center-overlay" role="status">
            <button type="button" className="live-play-prompt" onClick={startFromPrompt}>
              <Icon name="play" size={20} filled />
              <span>
                {t('customMedia.tapPlay')}
                {video.title}
              </span>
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
                    {t('customMedia.nextLineButton')}
                    {nextLineNum})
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
                  {t('customMedia.retry')}
                </button>
                <button type="button" onClick={openLinesSheet}>
                  {t('customMedia.linesButton')}
                  {lineTotal})
                </button>
                <button type="button" onClick={openChannelDrawer}>
                  {t('customMedia.channels')}
                </button>
              </div>
              {video.url && (
                <div className="live-ext-row">
                  <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC</a>
                  <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse</a>
                  <a href={video.url} target="_blank" rel="noopener noreferrer">
                    {t('customMedia.sourceUrl')}
                  </a>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Minimal Translucent Top Bar */}
      <header
        className="live-hud-top"
        inert={!hudVisible || anySheetOpen || locked}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="live-hud-inner">
          <div className="live-hud-left">
            {back && (
              <a
                className="live-bar-icon"
                href={back}
                aria-label={t('customMedia.backChannels')}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return;
                  event.preventDefault();
                  returnToReader(client, back);
                }}
              >
                <Icon name="chevron-left" size={20} />
              </a>
            )}
            <div className="live-title-stack">
              <div className="live-title-row">
                <span
                  className={'live-dot' + (stalled || lineStatus === 'error' ? ' is-warn' : '')}
                  aria-hidden="true"
                />
                <h1 className="live-title">{video.title}</h1>
                <span className="live-res-tag">{displayResolution}</span>
              </div>
              {hudTelemetry.length > 0 && <span className="live-telemetry">{hudTelemetry.join(' · ')}</span>}
            </div>
          </div>
          <div className="live-hud-actions">
            <button
              type="button"
              className={'live-bar-icon' + (isFav ? ' is-active' : '')}
              aria-label={isFav ? t('customMedia.removeFavorite') : t('customMedia.favoriteChannel')}
              aria-pressed={isFav}
              onClick={() => {
                toggleFavorite(video.title);
                bumpHud();
              }}
            >
              <Icon name="star" size={18} filled={isFav} />
            </button>
            <button
              type="button"
              className={'live-bar-icon' + (muted ? ' is-muted' : '')}
              aria-label={muted ? t('customMedia.unmute') : t('customMedia.mute')}
              aria-pressed={muted}
              onClick={() => {
                haptic();
                setMuted((m) => !m);
                bumpHud();
              }}
            >
              <Icon name="speaker" size={18} />
            </button>
            <button
              type="button"
              className="live-bar-icon"
              aria-label={t('customMedia.liveSettings')}
              onClick={openMoreSheet}
            >
              <Icon name="settings" size={18} />
            </button>
          </div>
        </div>
      </header>

      {/* Minimal Translucent Bottom Bar */}
      <footer
        className="live-hud-bottom"
        inert={!hudVisible || anySheetOpen || locked}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div className="live-controls-bar">
          <div className="live-bar-group">
            <button
              type="button"
              className="live-bar-btn is-lead"
              aria-expanded={drawerOpen}
              onClick={() => (docked ? setDrawerOpen(false) : openChannelDrawer())}
            >
              <Icon name="menu" size={16} />
              <span>{t('customMedia.channel')}</span>
            </button>
            {queueItems.length > 1 && (
              <>
                <button
                  type="button"
                  className="live-bar-icon"
                  aria-label={t('customMedia.previousChannel')}
                  onClick={() => {
                    stepChannel(-1);
                    bumpHud();
                  }}
                >
                  <Icon name="chevron-left" size={16} />
                </button>
                <button
                  type="button"
                  className="live-bar-icon"
                  aria-label={t('customMedia.nextChannel')}
                  onClick={() => {
                    stepChannel(1);
                    bumpHud();
                  }}
                >
                  <Icon name="chevron-right" size={16} />
                </button>
              </>
            )}
          </div>
          <div className="live-bar-group">
            <button type="button" className="live-bar-btn" onClick={openLinesSheet}>
              <span
                className={
                  'live-line-dot' +
                  (lineStatus === 'playing' ? ' is-ok' : lineStatus === 'error' ? ' is-err' : ' is-connecting')
                }
                aria-hidden="true"
              />
              <span>
                {t('customMedia.lineLabel')}
                {lineNum}/{lineTotal}
              </span>
            </button>
            <button
              type="button"
              className="live-bar-icon"
              aria-label={t('customMedia.reconnect')}
              onClick={() => {
                haptic();
                setError('');
                setLineStatus('connecting');
                setRetry((r) => r + 1);
                bumpHud();
              }}
            >
              <Icon name="refresh" size={16} />
            </button>
            {canFullscreen && (
              <button
                type="button"
                className="live-bar-icon"
                aria-label={drawer.fullscreen ? t('customMedia.exitFullscreen') : t('customMedia.fullscreen')}
                onClick={enterFullscreen}
              >
                <Icon name="fullscreen" size={18} />
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* Shared channel list stays mounted across docking, rotation and fullscreen. */}
      <aside
        ref={drawerRef}
        className="live-drawer"
        inert={!drawerOpen}
        aria-label={t('customMedia.channelMenu')}
        aria-hidden={!drawerOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone live-float-head"
          onTouchStart={(e) => startSheetDrag(e, drawerRef, 'left', () => setDrawerOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          {searchOpen || query ? (
            <form
              className="live-inline-search"
              onSubmit={(event) => {
                event.preventDefault();
                submitDrawerSearch(query);
              }}
            >
              <Icon name="search" size={16} />
              <input
                ref={searchInputRef}
                type="search"
                aria-label={t('customMedia.filterChannels')}
                placeholder={t('customMedia.searchChannelNames')}
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  window.clearTimeout(searchTimer.current);
                  searchTimer.current = window.setTimeout(() => submitDrawerSearch(val), 350);
                }}
              />
              <button
                type="button"
                className="live-head-icon"
                aria-label={t('customMedia.cancelSearch')}
                onClick={() => toggleSearch(false)}
              >
                <Icon name="close" size={16} />
              </button>
            </form>
          ) : (
            <>
              {sourceOptions.length > 1 ? (
                <div className="live-drawer-source">
                  <Select
                    aria-label={t('customMedia.liveSource')}
                    value={activeSource}
                    onChange={(event) => {
                      groupCacheRef.current.clear();
                      setOnlyFavorites(false);
                      setQuery('');
                      void runAction(
                        { id: 'live', values: { source: event.target.value, saveSource: true, limit: 200, page: 1 } },
                        { switchStream: false, label: liveText(() => t('customMedia.switchSource')) },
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
                <strong className="live-float-title">
                  {sourceOptions[0]?.label || t('customMedia.channel')}
                  {filteredItems.length > 0 && <small>{filteredItems.length}</small>}
                </strong>
              )}
              <div className="live-head-actions">
                <button
                  type="button"
                  className="live-head-icon"
                  aria-label={t('customMedia.searchChannels')}
                  onClick={() => toggleSearch(true)}
                >
                  <Icon name="search" size={16} />
                </button>
                <button
                  type="button"
                  className="live-head-icon"
                  aria-label={t('customMedia.closeChannelMenu')}
                  onClick={() => setDrawerOpen(false)}
                >
                  <Icon name="close" size={16} />
                </button>
              </div>
            </>
          )}
        </div>

        <div className="live-drawer-body">
          <nav className="live-drawer-groups" aria-label={t('customMedia.channelGroups')}>
            <button
              type="button"
              className={'live-drawer-tab' + (onlyFavorites ? ' is-active' : '')}
              onClick={() => selectGroup('', true)}
            >
              {t('customMedia.favorites')}
              {favorites.length ? ` ${favorites.length}` : ''}
            </button>
            {(groupOptions.length ? groupOptions : [{ value: '', label: t('customMedia.all') }]).map((opt) => (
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
            <div ref={drawerListRef} className="live-drawer-list" role="list">
              {filteredItems.map((item) => {
                const current = item === selectedRow;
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
                          drawer.afterTune();
                        }
                      }}
                    >
                      <strong>{item.title}</strong>
                      {current ? (
                        <span className="live-eq" aria-label={t('customMedia.playing')}>
                          <i />
                          <i />
                          <i />
                        </span>
                      ) : (
                        count > 0 && (
                          <small>
                            {count}
                            {t('customMedia.linesUnit')}
                          </small>
                        )
                      )}
                    </button>
                    <button
                      type="button"
                      className={'live-fav-icon' + (fav ? ' is-fav' : '')}
                      aria-label={(fav ? t('customMedia.removeFavorite2') : t('customMedia.favorite')) + item.title}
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
                  {busy
                    ? t('customMedia.loadingChannels')
                    : onlyFavorites
                      ? t('customMedia.noFavoritesTapStarAddOne')
                      : t('customMedia.noMatchingChannels')}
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
                      void runAction(
                        { id: entry.id, values: { ...(entry.values ?? {}), limit: 200 } },
                        { switchStream: false },
                      )
                    }
                  >
                    {entry.submit}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {!docked && (error || autoplayBlocked) && (
          <div className="live-drawer-alert" role={error ? 'alert' : 'status'}>
            {autoplayBlocked && !error ? (
              <button type="button" className="live-inline-play" onClick={startFromPrompt}>
                <Icon name="play" size={16} filled />
                <span>
                  {t('customMedia.tapPlay')}
                  {video.title}
                </span>
              </button>
            ) : (
              <span>{error}</span>
            )}
          </div>
        )}
      </aside>

      {/* Compact Translucent Floating Line Window (always displays even when only 1 line) */}
      <aside
        ref={linesRef}
        className="live-lines-sheet"
        inert={!linesOpen}
        aria-label={t('customMedia.switchLine')}
        aria-hidden={!linesOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone live-float-head"
          onTouchStart={(e) => startSheetDrag(e, linesRef, 'right', () => setLinesOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          <div className="live-lines-head-meta">
            <strong>
              {t('customMedia.lineLabel')}
              {lineNum}/{lineTotal}
            </strong>
            <span>{video.title}</span>
          </div>
          <div className="live-head-actions">
            {lines.length > 0 && (
              <button type="button" className="live-probe-btn" onClick={() => probeAllLines(true)}>
                <Icon name="speed" size={14} />
                <span>{t('customMedia.testSpeed')}</span>
              </button>
            )}
            <button
              type="button"
              className="live-head-icon"
              aria-label={t('customMedia.closeLineMenu')}
              onClick={() => setLinesOpen(false)}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        </div>
        <div className="live-lines-list" role="list">
          {lines.length > 0 ? (
            lines.map((entry, idx) => {
              const id = String(entry.values?.channel ?? idx);
              const isCurrent = idx === currentLineIdx;
              const parsed = parseLineLabel(entry.submit, idx);
              const isBad = demoted.includes(id) || parsed.bad;
              const isPref = preferredMap[video.title] === id;
              const latency = formatLatency(lineLatencies[id]);
              const probeUrl = typeof entry.values?.probe === 'string' ? entry.values.probe : '';
              const lineRes =
                (isCurrent && displayResolution) ||
                lineResolutions[id] ||
                extractResolutionHint(probeUrl || entry.submit);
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
                        {isPref && !isCurrent && <span className="live-line-badge">{t('customMedia.default')}</span>}
                        {isBad ? t('customMedia.markedFaulty') : ''}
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
                              <span>{t('customMedia.playing')}</span>
                            </>
                          ) : lineStatus === 'error' ? (
                            t('customMedia.failed2')
                          ) : (
                            t('customMedia.connecting')
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="live-line-flag"
                    disabled={Boolean(busy)}
                    aria-label={
                      isBad
                        ? t('customMedia.unmarkLine', { p0: idx + 1 })
                        : t('customMedia.markLineFaulty', { p0: idx + 1 })
                    }
                    onClick={() => toggleDemoteLine(id, isBad)}
                  >
                    {isBad ? t('customMedia.restore') : t('customMedia.markFaulty')}
                  </button>
                </div>
              );
            })
          ) : (
            <div role="listitem" className="live-line-row is-current">
              <div className="live-line-pick">
                <span className="live-line-info">
                  <strong>
                    {t('customMedia.firstLine')}
                    <span className="live-line-badge">{displayResolution}</span>
                  </strong>
                  <small>{engine || t('customMedia.currentLiveStream')}</small>
                </span>
                <span
                  className={
                    'live-line-state' + (lineStatus === 'playing' ? ' is-ok' : lineStatus === 'error' ? ' is-err' : '')
                  }
                >
                  {lineStatus === 'playing'
                    ? t('customMedia.playing')
                    : lineStatus === 'error'
                      ? t('customMedia.failed2')
                      : t('customMedia.connecting')}
                </span>
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Compact Translucent Floating Settings Popover */}
      <aside
        ref={moreRef}
        className="live-more-sheet"
        inert={!moreOpen}
        aria-label={t('customMedia.liveSettings')}
        aria-hidden={!moreOpen}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={(e) => e.stopPropagation()}
      >
        <div
          className="live-drag-zone live-float-head"
          onTouchStart={(e) => startSheetDrag(e, moreRef, 'right', () => setMoreOpen(false))}
          onTouchMove={moveSheetDrag}
          onTouchEnd={endSheetDrag}
        >
          <strong className="live-float-title">{t('customMedia.settings')}</strong>
          <button
            type="button"
            className="live-head-icon"
            aria-label={t('customMedia.closeSettings')}
            onClick={() => setMoreOpen(false)}
          >
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="live-more-body">
          <div className="live-more-section">
            <span className="live-more-label">{t('customMedia.resolution')}</span>
            <div className="live-seg-row" role="group" aria-label={t('customMedia.chooseResolution')}>
              {mediaTracks && mediaTracks.qualities.length > 1 ? (
                <>
                  <button
                    type="button"
                    className={selectedQuality === -1 ? 'is-active' : undefined}
                    aria-pressed={selectedQuality === -1}
                    onClick={() => {
                      haptic();
                      setSelectedQuality(-1);
                      mediaTracks.quality(-1);
                      flashNotice(liveText(() => t('customMedia.resolutionAuto')));
                    }}
                  >
                    {t('customMedia.auto')}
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
                        flashNotice(liveText(() => t('customMedia.resolution2', { p0: q.label })));
                      }}
                    >
                      {q.label}
                    </button>
                  ))}
                </>
              ) : (
                <button
                  type="button"
                  className="is-active"
                  aria-pressed="true"
                  onClick={() =>
                    flashNotice(liveText(() => t('customMedia.currentResolution', { p0: displayResolution })))
                  }
                >
                  {displayResolution}
                </button>
              )}
            </div>
          </div>

          <div className="live-more-section">
            <span className="live-more-label">{t('customMedia.aspectRatio')}</span>
            <div className="live-ratio-bar" role="group" aria-label={t('customMedia.aspectRatio')}>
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

          <div className="live-more-list">
            <button
              type="button"
              className="live-more-item"
              aria-pressed={alwaysShowStats}
              onClick={() => {
                haptic();
                setAlwaysShowStats((prev) => {
                  const next = !prev;
                  try {
                    localStorage.setItem(STATS_PIN_KEY, next ? '1' : '0');
                  } catch {}
                  flashNotice(
                    liveText(() =>
                      next ? t('customMedia.statusAlwaysVisible') : t('customMedia.statusWillHideControls'),
                    ),
                  );
                  return next;
                });
              }}
            >
              <span className="live-more-item-lead">
                <Icon name="speed" size={16} />
                <span>{t('customMedia.alwaysShowStatus')}</span>
              </span>
              <span className={'live-switch-state' + (alwaysShowStats ? ' is-on' : '')}>
                {alwaysShowStats ? t('customMedia.label') : t('customMedia.off')}
              </span>
            </button>

            <button
              type="button"
              className="live-more-item"
              onClick={() => {
                haptic();
                setMoreOpen(false);
                setLocked(true);
                showLockButtonBriefly();
              }}
            >
              <span className="live-more-item-lead">
                <Icon name="lock" size={16} />
                <span>{t('customMedia.lockScreen')}</span>
              </span>
            </button>

            {document.pictureInPictureEnabled && (
              <button
                type="button"
                className="live-more-item"
                onClick={() => {
                  void media.current
                    ?.requestPictureInPicture?.()
                    .catch(() => flashNotice(liveText(() => t('customMedia.picturePictureUnavailable'))));
                  setMoreOpen(false);
                }}
              >
                <span className="live-more-item-lead">
                  <Icon name="fit-whole" size={16} />
                  <span>{t('customMedia.picturePicture')}</span>
                </span>
              </button>
            )}

            {onSwitchToVod && workspace?.tv && (
              <button
                type="button"
                className="live-more-item"
                onClick={() => {
                  setMoreOpen(false);
                  onSwitchToVod();
                }}
              >
                <span className="live-more-item-lead">
                  <Icon name="video" size={16} />
                  <span>{t('customMedia.browseDemand')}</span>
                </span>
              </button>
            )}
          </div>

          {video.url && (
            <div className="live-more-section">
              <span className="live-more-label">{t('customMedia.cast')}</span>
              <SourceCastControls
                media={media}
                url={video.url}
                kind={video.kind}
                title={video.title}
                isLive
                remoteDisabled={Boolean(videoEl?.disableRemotePlayback)}
              />
            </div>
          )}

          <div className="live-more-footer">
            {video.url && (
              <div className="live-ext-links">
                <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC</a>
                <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse</a>
                <a href={video.url} target="_blank" rel="noopener noreferrer">
                  {t('customMedia.sourceUrl')}
                </a>
              </div>
            )}
            <span className="live-more-meta">{engine || t('customMedia.directPlayback')}</span>
          </div>
        </div>
      </aside>

      {notice && (
        <p
          className={
            'live-toast' + (noticeTone === 'success' ? ' is-success' : noticeTone === 'error' ? ' is-error' : '')
          }
          role="status"
        >
          {notice}
        </p>
      )}
    </main>
  );
}
