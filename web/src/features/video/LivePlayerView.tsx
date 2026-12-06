import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ExtensionForm } from '../../api/sources.ts';
import { Icon } from '../../ui/icon.tsx';
import { Select } from '../../ui/select.tsx';
import { SourceCastControls } from '../sources/components/SourceCastControls.tsx';
import { playSourceVideo } from '../sources/source-video.ts';
import { playerEndpoint } from '../sources/device-playback.ts';
import {
  parseLivePrefs,
  workspaceItems,
  type SourcePlayerClient,
  type Video,
  type VideoItem,
  type Workspace,
} from './player-client.ts';

type VideoFit = 'contain' | 'cover' | 'fill';
const FIT_KEY = 'reader.live.videoFit';
const FIT_ORDER: VideoFit[] = ['contain', 'cover', 'fill'];
const FIT_LABELS: Record<VideoFit, string> = { contain: '适应画面', cover: '铺满裁剪', fill: '拉伸填满' };

function readFit(): VideoFit {
  try {
    const v = localStorage.getItem(FIT_KEY);
    if (v === 'contain' || v === 'cover' || v === 'fill') return v;
  } catch {}
  return 'contain';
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

const sameChannel = (video: Video | undefined, item: VideoItem) => Boolean(video && video.title === item.title);

/** Adaptive TVBox / FongMi live TV player: OLED dark immersion, bottom sheet in portrait, dual-column drawer in landscape. */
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
  const [engine, setEngine] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [linesOpen, setLinesOpen] = useState(false);
  const [hudVisible, setHudVisible] = useState(true);
  const [moreOpen, setMoreOpen] = useState(false);
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(false);
  const [fit, setFit] = useState<VideoFit>(readFit);
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [demoted, setDemoted] = useState<string[]>([]);
  const [activeChannelId, setActiveChannelId] = useState('');

  const root = useRef<HTMLElement>(null);
  const media = useRef<HTMLVideoElement>(null);
  const drawerListRef = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const operation = useRef<AbortController | null>(null);
  const hudTimer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const searchTimer = useRef<number | undefined>(undefined);
  const tapTimer = useRef<number | undefined>(undefined);
  const touch = useRef<{ x: number; y: number } | null>(null);

  const base = client.base;
  const back = base ? base + '/#/tv?tab=live' : '';
  const scope = workspace?.scope ?? 'source';
  const favKey = 'reader.video.favorites:' + scope;
  const anySheetOpen = drawerOpen || linesOpen || moreOpen;

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2600);
  }, []);

  const bumpHud = useCallback((keepOpen = false) => {
    setHudVisible(true);
    window.clearTimeout(hudTimer.current);
    if (!keepOpen) {
      hudTimer.current = window.setTimeout(() => setHudVisible(false), 3800);
    }
  }, []);

  useEffect(() => {
    if (anySheetOpen) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(false);
    } else if (error || paused || autoplayBlocked) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(true);
    } else {
      bumpHud(false);
    }
  }, [anySheetOpen, error, paused, autoplayBlocked, bumpHud]);

  useEffect(
    () => () => {
      window.clearTimeout(hudTimer.current);
      window.clearTimeout(noticeTimer.current);
      window.clearTimeout(searchTimer.current);
      window.clearTimeout(tapTimer.current);
    },
    [],
  );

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
  const activeSource = String(workspace?.values?.source ?? liveForm?.values?.source ?? sourceOptions[0]?.value ?? 'xc-live');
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
    () => queueItems.find((item) => sameChannel(video, item)) ?? items.find((item) => sameChannel(video, item)),
    [queueItems, items, video],
  );
  const lines = useMemo(
    () => currentChannel?.forms?.filter((f) => f.id === 'live-play') ?? [],
    [currentChannel],
  );
  const currentLineIdx = useMemo(() => {
    if (!lines.length) return -1;
    const byId = activeChannelId ? lines.findIndex((l) => String(l.values?.channel ?? '') === activeChannelId) : -1;
    return byId >= 0 ? byId : 0;
  }, [lines, activeChannelId]);
  const filteredItems = useMemo(
    () =>
      items.filter(
        (item) =>
          (!onlyFavorites || favorites.includes(item.title)) &&
          (!query.trim() || item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
      ),
    [items, onlyFavorites, favorites, query],
  );

  const applyWorkspace = useCallback(
    (state: Workspace, switchStream: boolean) => {
      setWorkspace(state);
      const nextItems = workspaceItems(state.page);
      setItems(nextItems);
      const prefs = parseLivePrefs(state.page);
      if (prefs) {
        setFavorites(prefs.favorites);
        setDemoted(prefs.demoted);
        try {
          localStorage.setItem(favKey, JSON.stringify(prefs.favorites));
        } catch {}
      } else {
        setFavorites((prev) => (prev.length ? prev : readLocalFavs(favKey)));
      }
      const chId = String(state.queue?.values?.channel ?? state.values?.channel ?? '');
      if (chId) setActiveChannelId(chId);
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
      options?: { switchStream?: boolean; label?: string },
    ) => {
      operation.current?.abort();
      const abort = new AbortController();
      operation.current = abort;
      if (options?.label) setBusy(options.label);
      setError('');
      try {
        const state = await client.action(form, abort.signal);
        if (abort.signal.aborted || !alive.current) return;
        applyWorkspace(state, options?.switchStream ?? form.id === 'live-play');
      } catch (e) {
        if (!abort.signal.aborted && alive.current) {
          setError(e instanceof Error ? e.message : '操作失败，请重试');
        }
      } finally {
        if (alive.current && operation.current === abort) setBusy('');
      }
    },
    [client, applyWorkspace],
  );

  // Load channel list in background immediately while initial video is already starting.
  useEffect(() => {
    alive.current = true;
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
    };
  }, [client, applyWorkspace]);

  const stepChannel = useCallback(
    (delta: number) => {
      const list = queueItems.length ? queueItems : items;
      if (!list.length) return;
      const idx = list.findIndex((item) => sameChannel(video, item));
      const next = list[(idx + delta + list.length) % list.length];
      if (next?.forms?.[0]) {
        flashNotice(next.title);
        void runAction(next.forms[0], { switchStream: true });
      }
    },
    [queueItems, items, video, runAction, flashNotice],
  );

  const selectLine = useCallback(
    (entry: ExtensionForm, idx: number) => {
      flashNotice(`切换到线路 ${idx + 1}`);
      setLinesOpen(false);
      void runAction(
        { id: 'live-play', values: { ...(entry.values ?? {}), prefer: true } },
        { switchStream: true },
      );
    },
    [runAction, flashNotice],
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
        const fallback = lines.find((l) => {
          const id = String(l.values?.channel ?? '');
          return id && id !== lineId && !nextDemoted.includes(id);
        });
        if (fallback) {
          // Single atomic live-play request with demote avoids /workspace generation races.
          flashNotice('已标错沉底，切换到下一条线路');
          void runAction(
            {
              id: 'live-play',
              values: { ...(fallback.values ?? {}), prefer: true, demote: lineId, demoteTitle: video.title },
            },
            { switchStream: true },
          );
          return;
        }
      }
      flashNotice('已标错并沉底');
      void runAction(
        { id: 'live-pref', values: { op: 'demote', title: video.title, channel: lineId, source: activeSource, group: activeGroup } },
        { switchStream: false },
      );
    },
    [activeChannelId, demoted, lines, video.title, activeSource, activeGroup, runAction, flashNotice],
  );

  const toggleFavorite = useCallback(
    (title: string) => {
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

  const togglePlayPause = useCallback(() => {
    const el = media.current;
    if (!el) return;
    if (el.paused) {
      setAutoplayBlocked(false);
      void el.play().catch(() => setAutoplayBlocked(true));
    } else {
      el.pause();
    }
  }, []);

  // Single persistent <video> element; NO silent auto-failover — user controls line selection.
  useEffect(() => {
    const element = media.current;
    if (!element || !video.url) return;
    let disposed = false;
    let failed = false;
    let stallTimer: number | undefined;
    setError('');
    setAutoplayBlocked(false);
    setLoadingStream(true);
    setEngine('');

    const failure = (msg?: string) => {
      if (disposed || failed) return;
      failed = true;
      setLoadingStream(false);
      setAutoplayBlocked(false);
      setError(msg || '当前线路暂时无法播放，可重试或手动切换其他线路');
    };
    const armStall = (msg: string) => {
      window.clearTimeout(stallTimer);
      if (!element.paused) stallTimer = window.setTimeout(() => failure(msg), 15_000);
    };
    const onWaiting = () => {
      setLoadingStream(true);
      armStall('当前线路缓冲超时，可重试或手动切换线路');
    };
    const onPlaying = () => {
      setLoadingStream(false);
      setAutoplayBlocked(false);
      setPaused(false);
      window.clearTimeout(stallTimer);
    };
    const onPause = () => {
      setPaused(true);
      window.clearTimeout(stallTimer);
    };
    const onCanPlay = () => {
      setLoadingStream(false);
      if (!element.paused) window.clearTimeout(stallTimer);
    };

    element.addEventListener('waiting', onWaiting);
    element.addEventListener('playing', onPlaying);
    element.addEventListener('canplay', onCanPlay);
    element.addEventListener('pause', onPause);

    const stop = playSourceVideo(
      element,
      video.url,
      video.kind,
      true,
      failure,
      (text) => {
        if (!disposed) setEngine(text);
      },
    );
    const playAttempt = element.play();
    if (playAttempt && typeof playAttempt.then === 'function') {
      void playAttempt.then(
        () => {
          if (!disposed) armStall('当前线路连接超时，可重试或手动切换线路');
        },
        () => {
          if (disposed) return;
          window.clearTimeout(stallTimer);
          setLoadingStream(false);
          setPaused(true);
          setAutoplayBlocked(true);
        },
      );
    } else {
      armStall('当前线路连接超时，可重试或手动切换线路');
    }

    return () => {
      disposed = true;
      window.clearTimeout(stallTimer);
      element.removeEventListener('waiting', onWaiting);
      element.removeEventListener('playing', onPlaying);
      element.removeEventListener('canplay', onCanPlay);
      element.removeEventListener('pause', onPause);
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
        togglePlayPause();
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
    setFit(next);
    try {
      localStorage.setItem(FIT_KEY, next);
    } catch {}
    flashNotice(FIT_LABELS[next]);
  }

  function enterFullscreen() {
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

  function onStageClick(event: React.MouseEvent<HTMLDivElement>) {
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
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = (event.clientX - rect.left) / Math.max(1, rect.width);
    if (tapTimer.current) {
      window.clearTimeout(tapTimer.current);
      tapTimer.current = undefined;
      togglePlayPause();
      return;
    }
    // TVBox convention: tap center or left opens channel drawer; tap right toggles HUD.
    tapTimer.current = window.setTimeout(() => {
      tapTimer.current = undefined;
      if (relX < 0.72) {
        openChannelDrawer();
      } else {
        setHudVisible((v) => !v);
        if (!hudVisible) bumpHud(false);
      }
    }, 210);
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
  const stageClass =
    'live-stage' +
    (hudVisible && !anySheetOpen ? ' is-hud' : '') +
    (drawerOpen ? ' is-drawer' : '') +
    (linesOpen ? ' is-lines' : '');

  return (
    <main ref={root} data-theme="gray" data-mode="dark" className={stageClass}>
      <div
        className="live-canvas"
        onClick={onStageClick}
        onTouchStart={(event) => {
          if (event.touches.length !== 1) return;
          touch.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY };
        }}
        onTouchEnd={(event) => {
          const start = touch.current;
          const end = event.changedTouches[0];
          touch.current = null;
          if (!start || !end) return;
          const dx = end.clientX - start.x;
          const dy = end.clientY - start.y;
          if (anySheetOpen) {
            if (dx < -65 && Math.abs(dx) > Math.abs(dy) * 1.4) {
              setDrawerOpen(false);
              setLinesOpen(false);
            }
            return;
          }
          if (Math.abs(dy) > 75 && Math.abs(dy) > Math.abs(dx) * 1.6) {
            stepChannel(dy < 0 ? 1 : -1);
          } else if (dx > 75 && Math.abs(dx) > Math.abs(dy) * 1.6) {
            openChannelDrawer();
          }
        }}
      >
        <video
          ref={media}
          className={`live-video fit-${fit}`}
          aria-label={video.title}
          autoPlay
          playsInline
          muted={muted}
        />

        {autoplayBlocked && !error && !anySheetOpen && (
          <div className="live-center-overlay" role="status">
            <button type="button" className="live-play-prompt" onClick={startFromPrompt}>
              <Icon name="play" size={20} filled />
              <span>点击播放 {video.title}</span>
            </button>
          </div>
        )}

        {!autoplayBlocked && !error && !anySheetOpen && (loadingStream || busy) && (
          <div className="live-loading-pill" role="status">
            <Icon name="refresh" size={16} className="is-spinning" />
            <span>{busy || `正在缓冲 ${video.title}…`}</span>
          </div>
        )}

        {!autoplayBlocked && error && !anySheetOpen && (
          <div className="live-center-overlay" role="alert">
            <div className="live-error-card" onClick={(e) => e.stopPropagation()}>
              <Icon name="warning" size={24} />
              <p>{error}</p>
              <div className="live-feedback-actions">
                <button
                  type="button"
                  className="is-primary"
                  onClick={() => {
                    setError('');
                    setRetry((r) => r + 1);
                  }}
                >
                  重试
                </button>
                {lines.length > 1 && (
                  <button type="button" onClick={openLinesSheet}>
                    切换线路 ({lines.length})
                  </button>
                )}
                <button type="button" onClick={openChannelDrawer}>
                  选其他频道
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Minimal Top HUD */}
      <header className="live-hud-top" onClick={(e) => e.stopPropagation()}>
        <div className="live-hud-left">
          {back && (
            <a className="live-icon-btn" href={back} aria-label="返回频道列表">
              <Icon name="chevron-left" size={20} />
            </a>
          )}
          <span className="live-dot" aria-hidden="true" />
          <h1 className="live-title">{video.title}</h1>
        </div>
        <div className="live-hud-right">
          <button
            type="button"
            className={'live-icon-btn' + (isFav ? ' is-active' : '')}
            aria-label={isFav ? '取消收藏' : '收藏频道'}
            aria-pressed={isFav}
            onClick={() => toggleFavorite(video.title)}
          >
            <Icon name="star" size={18} filled={isFav} />
          </button>
          <button
            type="button"
            className="live-icon-btn"
            aria-label="更多选项"
            aria-expanded={moreOpen}
            onClick={() => {
              setDrawerOpen(false);
              setLinesOpen(false);
              setMoreOpen((v) => !v);
            }}
          >
            <Icon name="more" size={18} />
          </button>
        </div>
      </header>

      {/* Clean Bottom HUD */}
      <footer className="live-hud-bottom" onClick={(e) => e.stopPropagation()}>
        <div className="live-controls-bar">
          <div className="live-controls-group">
            <button type="button" className="live-pill-btn is-accent" onClick={openChannelDrawer}>
              <Icon name="menu" size={16} />
              <span>频道</span>
            </button>
            {lines.length > 0 && (
              <button type="button" className="live-pill-btn" onClick={openLinesSheet}>
                <Icon name="versions" size={16} />
                <span>
                  线路 {Math.max(1, currentLineIdx + 1)}/{lines.length}
                </span>
              </button>
            )}
          </div>
          <div className="live-controls-group">
            <button
              type="button"
              className="live-icon-btn"
              aria-label={paused ? '播放' : '暂停'}
              onClick={togglePlayPause}
            >
              <Icon name={paused ? 'play' : 'pause'} size={18} />
            </button>
            <button
              type="button"
              className={'live-icon-btn' + (muted ? ' is-active' : '')}
              aria-label={muted ? '取消静音' : '静音'}
              onClick={() => setMuted((m) => !m)}
            >
              <Icon name="speaker" size={18} />
            </button>
            <button type="button" className="live-icon-btn" aria-label="全屏" onClick={enterFullscreen}>
              <Icon name="fullscreen" size={18} />
            </button>
          </div>
        </div>
      </footer>

      {/* Adaptive Channel Drawer: bottom sheet on mobile portrait, classic left dual-column on landscape/desktop */}
      <aside
        className="live-drawer"
        aria-label="频道菜单"
        aria-hidden={!drawerOpen}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="live-sheet-grip" aria-hidden="true" />
        <div className="live-drawer-top">
          {sourceOptions.length > 0 ? (
            <div className="live-drawer-source">
              <Select
                aria-label="直播来源"
                value={activeSource}
                onChange={(event) => {
                  setOnlyFavorites(false);
                  setQuery('');
                  void runAction(
                    { id: 'live', values: { source: event.target.value, saveSource: true, page: 1 } },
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
          <button type="button" className="live-icon-btn" aria-label="关闭频道菜单" onClick={() => setDrawerOpen(false)}>
            <Icon name="close" size={18} />
          </button>
        </div>

        <div className="live-drawer-body">
          <nav className="live-drawer-groups" aria-label="频道分组">
            <button
              type="button"
              className={'live-drawer-tab' + (onlyFavorites ? ' is-active' : '')}
              onClick={() => {
                setOnlyFavorites(true);
                setQuery('');
                void runAction(
                  { id: 'live', values: { source: activeSource, favoritesOnly: true, limit: 200, page: 1 } },
                  { switchStream: false },
                );
              }}
            >
              ★ 收藏{favorites.length ? ` (${favorites.length})` : ''}
            </button>
            {(groupOptions.length ? groupOptions : [{ value: '', label: '全部分组' }]).map((opt) => (
              <button
                key={opt.value || 'all'}
                type="button"
                className={'live-drawer-tab' + (!onlyFavorites && activeGroup === opt.value ? ' is-active' : '')}
                onClick={() => {
                  setOnlyFavorites(false);
                  setQuery('');
                  void runAction(
                    {
                      id: 'live',
                      values: { source: activeSource, group: opt.value, limit: opt.value ? 200 : 50, page: 1 },
                    },
                    { switchStream: false },
                  );
                }}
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
              {filteredItems.map((item) => {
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
                        if (item.forms?.[0]) {
                          void runAction(item.forms[0], { switchStream: true });
                          setDrawerOpen(false);
                        }
                      }}
                    >
                      <strong>{item.title}</strong>
                      <small>{current ? '播放中' : count > 1 ? `${count} 线` : ''}</small>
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
                    onClick={() => void runAction(entry, { switchStream: false })}
                  >
                    {entry.submit}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Dedicated Manual Line Selector Sheet */}
      <aside
        className="live-lines-sheet"
        aria-label="切换线路"
        aria-hidden={!linesOpen}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="live-sheet-grip" aria-hidden="true" />
        <div className="live-drawer-top">
          <div className="live-lines-head-meta">
            <strong>切换线路</strong>
            <span>{video.title}</span>
          </div>
          <button type="button" className="live-icon-btn" aria-label="关闭线路菜单" onClick={() => setLinesOpen(false)}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="live-lines-list" role="list">
          {lines.map((entry, idx) => {
            const id = String(entry.values?.channel ?? idx);
            const isCurrent = idx === currentLineIdx;
            const parsed = parseLineLabel(entry.submit, idx);
            const isBad = demoted.includes(id) || parsed.bad;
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
                  disabled={Boolean(busy)}
                  onClick={() => selectLine(entry, idx)}
                >
                  <span className="live-line-info">
                    <strong>
                      {parsed.name}
                      {isBad ? ' · 已标错' : ''}
                    </strong>
                    {parsed.meta && <small>{parsed.meta}</small>}
                  </span>
                  {isCurrent && <Icon name="check" size={16} />}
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

      {/* Compact Dark Glass "More" Sheet */}
      {moreOpen && (
        <section className="live-more-sheet" aria-label="更多操作" onClick={(e) => e.stopPropagation()}>
          <div className="live-more-head">
            <strong>更多</strong>
            <button type="button" className="live-icon-btn" aria-label="关闭" onClick={() => setMoreOpen(false)}>
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="live-more-grid">
            <button type="button" onClick={cycleFit}>
              {FIT_LABELS[fit]}
            </button>
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                setError('');
                setRetry((r) => r + 1);
              }}
            >
              重新加载
            </button>
            {document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={() => {
                  void media.current?.requestPictureInPicture?.().catch(() => flashNotice('暂不支持画中画'));
                  setMoreOpen(false);
                }}
              >
                画中画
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
                AirPlay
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
                去点播
              </button>
            )}
            <a href={video.url} target="_blank" rel="noopener noreferrer">
              打开源地址
            </a>
            <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC 播放</a>
            <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse 播放</a>
          </div>
          {engine && <p className="live-more-meta">内核：{engine}</p>}
          {video && !media.current?.disableRemotePlayback && (
            <SourceCastControls media={media} url={video.url} kind={video.kind} title={video.title} relaying={false} />
          )}
        </section>
      )}

      {notice && (
        <p className="live-toast" role="status">
          {notice}
        </p>
      )}
    </main>
  );
}
