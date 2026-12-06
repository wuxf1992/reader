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
const FIT_LABELS: Record<VideoFit, string> = { contain: '适应', cover: '铺满', fill: '拉伸' };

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

const sameChannel = (video: Video | undefined, item: VideoItem) => Boolean(video && video.title === item.title);

/** TVBox / FongMi-style immersive live TV player: tap center/left for dual-column channel drawer. */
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
  const alive = useRef(true);
  const operation = useRef<AbortController | null>(null);
  const hudTimer = useRef<number | undefined>(undefined);
  const noticeTimer = useRef<number | undefined>(undefined);
  const searchTimer = useRef<number | undefined>(undefined);
  const attempted = useRef(new Set<string>());
  const touch = useRef<{ x: number; y: number } | null>(null);
  const failoverRef = useRef<() => boolean>(() => false);

  const base = client.base;
  const back = base ? base + '/#/tv?tab=live' : '';
  const scope = workspace?.scope ?? 'source';
  const favKey = 'reader.video.favorites:' + scope;

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2800);
  }, []);

  const bumpHud = useCallback((keepOpen = false) => {
    setHudVisible(true);
    window.clearTimeout(hudTimer.current);
    if (!keepOpen) {
      hudTimer.current = window.setTimeout(() => setHudVisible(false), 4000);
    }
  }, []);

  useEffect(() => {
    if (drawerOpen || moreOpen || error || paused || autoplayBlocked) {
      window.clearTimeout(hudTimer.current);
      setHudVisible(true);
    } else {
      bumpHud(false);
    }
  }, [drawerOpen, moreOpen, error, paused, autoplayBlocked, bumpHud]);

  useEffect(
    () => () => {
      window.clearTimeout(hudTimer.current);
      window.clearTimeout(noticeTimer.current);
      window.clearTimeout(searchTimer.current);
    },
    [],
  );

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
      options?: { switchStream?: boolean; label?: string; automatic?: boolean },
    ) => {
      operation.current?.abort();
      const abort = new AbortController();
      operation.current = abort;
      if (!options?.automatic) attempted.current.clear();
      if (form.id === 'live-play') attempted.current.add(String(form.values?.channel ?? ''));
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

  // Load channel list in background immediately while initial video is already starting!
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

  const stepLine = useCallback(
    (delta: number) => {
      if (lines.length < 2) return;
      const idx = lines.findIndex((l) => String(l.values?.channel ?? '') === activeChannelId);
      const nextIdx = (Math.max(0, idx) + delta + lines.length) % lines.length;
      const target = lines[nextIdx];
      if (target) {
        flashNotice(`切换到线路 ${nextIdx + 1}`);
        void runAction(
          { id: 'live-play', values: { ...(target.values ?? {}), prefer: true } },
          { switchStream: true },
        );
      }
    },
    [lines, activeChannelId, runAction, flashNotice],
  );

  const demoteCurrentLine = useCallback(() => {
    if (!activeChannelId) return;
    const demotedSet = new Set([...demoted, activeChannelId]);
    setDemoted([...demotedSet]);
    const nextLine = lines.find((l) => {
      const id = String(l.values?.channel ?? '');
      return id && !demotedSet.has(id);
    });
    if (nextLine) {
      // Single atomic live-play request with demote avoids /workspace generation races.
      flashNotice('已标错此线路，正在切换下一条…');
      void runAction(
        {
          id: 'live-play',
          values: {
            ...(nextLine.values ?? {}),
            prefer: true,
            demote: activeChannelId,
            demoteTitle: video.title,
          },
        },
        { switchStream: true },
      );
    } else {
      flashNotice('已将此线路标记为错台并沉底');
      void runAction(
        {
          id: 'live-pref',
          values: { op: 'demote', title: video.title, channel: activeChannelId, source: activeSource, group: activeGroup },
        },
        { switchStream: false },
      );
    }
  }, [activeChannelId, demoted, lines, video.title, activeSource, activeGroup, runAction, flashNotice]);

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

  failoverRef.current = () => {
    if (busy || lines.length < 2) return false;
    const demotedSet = new Set(demoted);
    const next = lines.find((entry) => {
      const id = String(entry.values?.channel ?? '');
      return id && id !== activeChannelId && !attempted.current.has(id) && !demotedSet.has(id);
    });
    if (!next) return false;
    flashNotice('当前线路失败，自动切换下一条…');
    void runAction(next, { switchStream: true, automatic: true });
    return true;
  };

  // Single persistent <video> element: switch stream cleanly without destroying DOM or ArtPlayer!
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
      if (!failoverRef.current()) {
        setError(msg || '当前线路无法播放，请切换线路或用本机播放器打开。');
      }
    };
    const armStall = (msg: string) => {
      window.clearTimeout(stallTimer);
      if (!element.paused) stallTimer = window.setTimeout(() => failure(msg), 15_000);
    };
    const onWaiting = () => {
      setLoadingStream(true);
      armStall('缓冲超时，请切换线路。');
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
          if (!disposed) armStall('连接超时，请切换线路。');
        },
        () => {
          if (disposed) return;
          // Browser blocked unmuted autoplay (common on cross-origin iOS Safari); prompt user to tap instead of timing out.
          window.clearTimeout(stallTimer);
          setLoadingStream(false);
          setPaused(true);
          setAutoplayBlocked(true);
        },
      );
    } else {
      armStall('连接超时，请切换线路。');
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
        else if (drawerOpen) setDrawerOpen(false);
        else setHudVisible(false);
      } else if (event.key === 'Enter' || event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setDrawerOpen((v) => !v);
      } else if (event.key === 'ArrowUp' && !drawerOpen) {
        event.preventDefault();
        stepChannel(-1);
      } else if (event.key === 'ArrowDown' && !drawerOpen) {
        event.preventDefault();
        stepChannel(1);
      } else if (event.key === 'ArrowLeft' && !drawerOpen) {
        event.preventDefault();
        stepLine(-1);
      } else if (event.key === 'ArrowRight' && !drawerOpen) {
        event.preventDefault();
        stepLine(1);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, moreOpen, stepChannel, stepLine]);

  function cycleFit() {
    const next = FIT_ORDER[(FIT_ORDER.indexOf(fit) + 1) % FIT_ORDER.length]!;
    setFit(next);
    try {
      localStorage.setItem(FIT_KEY, next);
    } catch {}
    flashNotice('画面：' + FIT_LABELS[next]);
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

  function onStageClick(event: React.MouseEvent<HTMLDivElement>) {
    if (moreOpen) {
      setMoreOpen(false);
      return;
    }
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const relX = (event.clientX - rect.left) / Math.max(1, rect.width);
    // TVBox convention: tap center or left opens the left channel drawer; tap right toggles HUD.
    if (relX < 0.7) {
      setDrawerOpen(true);
    } else {
      setHudVisible((v) => !v);
      if (!hudVisible) bumpHud(false);
    }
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

  return (
    <main ref={root} className={'live-stage' + (hudVisible ? ' is-hud' : '') + (drawerOpen ? ' is-drawer' : '')}>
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
          if (drawerOpen) {
            if (dx < -60 && Math.abs(dx) > Math.abs(dy) * 1.4) setDrawerOpen(false);
            return;
          }
          if (Math.abs(dy) > 65 && Math.abs(dy) > Math.abs(dx) * 1.5) {
            stepChannel(dy < 0 ? 1 : -1);
          } else if (dx > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            setDrawerOpen(true);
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

        {autoplayBlocked && !error && (
          <div className="live-feedback" role="status">
            <button type="button" className="live-play-prompt" onClick={startFromPrompt}>
              <Icon name="play" size={24} />
              <span>点击播放 {video.title}</span>
            </button>
          </div>
        )}

        {!autoplayBlocked && (loadingStream || busy || error) && (
          <div className={'live-feedback' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
            {!error && <Icon name="refresh" size={24} className="is-spinning" />}
            <p>{error || busy || `正在连接 ${video.title}…`}</p>
            {error && (
              <div className="live-feedback-actions" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setRetry((r) => r + 1);
                  }}
                >
                  重试
                </button>
                {lines.length > 1 && (
                  <button type="button" onClick={() => stepLine(1)}>
                    切换下一条线路
                  </button>
                )}
                <button type="button" onClick={() => setDrawerOpen(true)}>
                  打开频道菜单
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Floating top HUD */}
      <header className="live-hud-top" onClick={(e) => e.stopPropagation()}>
        <div className="live-hud-left">
          {back && (
            <a className="live-hud-btn" href={back} aria-label="返回 Reader">
              <Icon name="chevron-left" size={20} />
              <span>返回</span>
            </a>
          )}
          <span className="live-badge">直播</span>
          <h1 className="live-title">{video.title}</h1>
          <button
            type="button"
            className={'live-icon-btn' + (isFav ? ' is-active' : '')}
            aria-label={isFav ? '取消收藏' : '收藏频道'}
            aria-pressed={isFav}
            onClick={() => toggleFavorite(video.title)}
          >
            <Icon name="star" size={18} filled={isFav} />
          </button>
        </div>
        <div className="live-hud-right">
          <button type="button" className="live-hud-btn" onClick={cycleFit}>
            {FIT_LABELS[fit]}
          </button>
          <button type="button" className="live-icon-btn" aria-label="全屏" onClick={enterFullscreen}>
            <Icon name="fullscreen" size={18} />
          </button>
          <button
            type="button"
            className="live-icon-btn"
            aria-label="更多选项"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <Icon name="more" size={18} />
          </button>
        </div>
      </header>

      {/* Floating bottom HUD: prev/next + lines + mark bad */}
      <footer className="live-hud-bottom" onClick={(e) => e.stopPropagation()}>
        <div className="live-controls-row">
          <button
            type="button"
            className="live-hud-btn is-primary"
            onClick={() => setDrawerOpen((v) => !v)}
          >
            <Icon name="menu" size={16} />
            <span>频道</span>
          </button>
          <button
            type="button"
            className="live-icon-btn"
            aria-label={paused ? '播放' : '暂停'}
            onClick={() => {
              const el = media.current;
              if (!el) return;
              if (el.paused) {
                setAutoplayBlocked(false);
                void el.play().catch(() => {});
              } else {
                el.pause();
              }
            }}
          >
            <Icon name={paused ? 'play' : 'pause'} size={18} />
          </button>
          <button
            type="button"
            className="live-icon-btn"
            aria-label={muted ? '取消静音' : '静音'}
            onClick={() => setMuted((m) => !m)}
          >
            <Icon name="speaker" size={18} />
          </button>
          <button type="button" className="live-hud-btn" disabled={Boolean(busy)} onClick={() => stepChannel(-1)}>
            上一台
          </button>
          <button type="button" className="live-hud-btn" disabled={Boolean(busy)} onClick={() => stepChannel(1)}>
            下一台
          </button>
          {activeChannelId && (
            <button
              type="button"
              className="live-hud-btn is-warn"
              disabled={Boolean(busy)}
              title="将当前线路标为错台并沉底，自动换下一条"
              onClick={demoteCurrentLine}
            >
              标错换线
            </button>
          )}
        </div>
        {lines.length > 1 && (
          <div className="live-lines-strip" role="group" aria-label="切换线路">
            {lines.map((entry, idx) => {
              const id = String(entry.values?.channel ?? idx);
              const isCurrent = id === activeChannelId;
              const isBad = demoted.includes(id) || /标错/.test(entry.submit);
              return (
                <button
                  key={id}
                  type="button"
                  className={'live-line-pill' + (isCurrent ? ' is-current' : '') + (isBad ? ' is-bad' : '')}
                  aria-pressed={isCurrent}
                  disabled={Boolean(busy)}
                  onClick={() =>
                    void runAction(
                      { id: 'live-play', values: { ...(entry.values ?? {}), prefer: true } },
                      { switchStream: true },
                    )
                  }
                >
                  线路 {idx + 1}
                  {isBad ? ' · 错' : ''}
                </button>
              );
            })}
          </div>
        )}
        <div className="live-meta-bar">
          <span>点屏幕左侧/中间选台 · 上下滑换台</span>
          <span>{engine || '设备直连'}</span>
        </div>
      </footer>

      {/* TVBox Classic Left Dual-Column Channel Drawer */}
      <aside className="live-drawer" aria-label="频道菜单" aria-hidden={!drawerOpen} onClick={(e) => e.stopPropagation()}>
        <div className="live-drawer-top">
          {sourceOptions.length > 0 ? (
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
          ) : (
            <strong>直播频道</strong>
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
              <input
                type="search"
                aria-label="筛选频道"
                placeholder="搜台名…"
                value={query}
                onChange={(e) => {
                  const val = e.target.value;
                  setQuery(val);
                  window.clearTimeout(searchTimer.current);
                  searchTimer.current = window.setTimeout(() => submitDrawerSearch(val), 350);
                }}
              />
            </form>
            <div className="live-drawer-list" role="list">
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

      {/* Compact "More" sheet for infrequent actions */}
      {moreOpen && (
        <section className="live-more-sheet" aria-label="更多操作" onClick={(e) => e.stopPropagation()}>
          <div className="live-more-head">
            <strong>更多操作</strong>
            <button type="button" className="live-icon-btn" aria-label="关闭" onClick={() => setMoreOpen(false)}>
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="live-more-grid">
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
