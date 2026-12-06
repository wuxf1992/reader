import { useEffect, useRef, useState } from 'react';
import type { ExtensionForm } from '../../api/sources.ts';
import { Icon } from '../../ui/icon.tsx';
import { Select } from '../../ui/select.tsx';
import { SourceCastControls } from '../sources/components/SourceCastControls.tsx';
import { playSourceVideo, type SourceTracks } from '../sources/source-video.ts';
import { playerEndpoint } from '../sources/device-playback.ts';
import {
  LibraryPlayerClient,
  SourcePlayerClient,
  workspaceItems,
  type Video,
  type VideoItem,
  type Workspace,
  type Subtitle,
} from './player-client.ts';
import './video-player.css';

const read = <T,>(key: string, fallback: T): T => {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null') as T;
    if (
      value == null ||
      (Array.isArray(fallback) ? !Array.isArray(value) : fallback !== null && typeof value !== typeof fallback)
    )
      return fallback;
    return value;
  } catch {
    return fallback;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};
const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 3];
const readRate = () => {
  const value = read('reader.video.rate', 1);
  return playbackRates.includes(value) ? value : 1;
};
const resumeKey = (key: string) => 'reader.video.resume:' + key;
const sameItem = (video: Video | undefined, item: VideoItem) =>
  Boolean(
    video &&
    (!item.forms ? video.key === item.id : video.title === item.title || video.title.endsWith(' · ' + item.title)),
  );
function initialClient() {
  return new URLSearchParams(location.hash.slice(1)).has('library')
    ? new LibraryPlayerClient(location.hash)
    : new SourcePlayerClient(location.hash);
}

export function VideoPlayerPage() {
  const [clientState] = useState(() => {
    try {
      return { client: initialClient() };
    } catch (e) {
      return { error: e instanceof Error ? e.message : '播放地址无效' };
    }
  });
  const client = clientState.client;
  const [workspace, setWorkspace] = useState<Workspace>();
  const [video, setVideo] = useState<Video>();
  const [items, setItems] = useState<VideoItem[]>([]);
  const [pageInfo, setPageInfo] = useState<{ offset: number; total: number; scope?: string }>({ offset: 0, total: 0 });
  const [browserMode, setBrowserMode] = useState<'live' | 'vod'>('vod');
  const [busy, setBusy] = useState('正在加载播放信息…');
  const [error, setError] = useState(clientState.error ?? '');
  const [notice, setNotice] = useState('');
  const [panel, setPanel] = useState(true);
  const [full, setFull] = useState(false);
  const [settings, setSettings] = useState(false);
  const [controls, setControls] = useState(true);
  const [sourceTracks, setSourceTracks] = useState<SourceTracks>();
  const [canSeek, setCanSeek] = useState(false);
  const [engine, setEngine] = useState('');
  const [retry, setRetry] = useState(0);
  const [autoNext, setAutoNext] = useState(() => read('reader.video.autoNext', true));
  const [autoLine, setAutoLine] = useState(true);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [query, setQuery] = useState('');
  const [line, setLine] = useState('');
  const [fields, setFields] = useState<Record<string, unknown>>({});
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);
  const [subtitle, setSubtitle] = useState('');
  const [rate, setRate] = useState(readRate);
  const [trackNames, setTrackNames] = useState<string[]>([]);
  const settingsPanel = useRef<HTMLElement>(null),
    settingsTrigger = useRef<HTMLButtonElement>(null),
    wasSettingsOpen = useRef(false);
  useEffect(() => {
    if (settings) settingsPanel.current?.querySelector<HTMLElement>('button')?.focus();
    else if (wasSettingsOpen.current) settingsTrigger.current?.focus();
    wasSettingsOpen.current = settings;
  }, [settings]);
  const fullState = useRef(full);
  fullState.current = full;
  const touch = useRef<{ x: number; y: number } | null>(null),
    locked = useRef(false);
  const root = useRef<HTMLElement>(null),
    stage = useRef<HTMLDivElement>(null),
    media = useRef<HTMLVideoElement | null>(null);
  const active = useRef<Video | undefined>(undefined),
    alive = useRef(true),
    operation = useRef<AbortController | null>(null);
  const nextRef = useRef<() => void>(() => {}),
    failoverRef = useRef<() => boolean>(() => false);
  const queue = useRef({
    items: [] as VideoItem[],
    pager: [] as ExtensionForm[],
    offset: 0,
    total: 0,
    values: {} as Record<string, unknown>,
  });
  const attempted = useRef(new Set<string>()),
    subtitleUrl = useRef('');
  const scope = workspace?.scope ?? pageInfo.scope ?? (client instanceof LibraryPlayerClient ? client.base : 'source');
  const favoriteKey = 'reader.video.favorites:' + scope;
  const base = client?.base ?? '';
  const back = client instanceof LibraryPlayerClient ? client.back : base ? base + '/#/tv' : '';
  const live = video?.mode === 'live';
  const sourceClient = client instanceof SourcePlayerClient ? client : undefined;
  const library = client instanceof LibraryPlayerClient ? client : undefined;
  const channel = queue.current.items.find((item) => sameItem(video, item));
  const lines = live ? (channel?.forms?.filter((form) => form.id === 'live-play') ?? []) : [];
  const lineNames = !live
    ? [...new Set(items.map((item) => item.description).filter((value): value is string => Boolean(value)))]
    : [];
  const filtered = items.filter(
    (item) =>
      (!onlyFavorites || favorites.includes(item.title)) &&
      (!query || item.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())) &&
      (!line || item.description === line),
  );
  const form = workspace?.page.tabs?.find((tab) => (browserMode === 'live' ? tab.id === 'live' : tab.id === 'search'))
    ?.forms?.[0];
  const pager = [
    ...(workspace?.page.forms ?? []),
    ...(workspace?.page.sections ?? []).flatMap((section) => section.items.flatMap((item) => item.forms ?? [])),
  ].filter((entry) => ['live', 'episodes'].includes(entry.id) && /上一页|下一页/.test(entry.submit));

  function persist(completed = false) {
    const current = active.current,
      element = media.current;
    if (!current || !element || current.mode === 'live') return Promise.resolve();
    const position = Math.max(current.start ?? 0, Math.min(element.currentTime, current.end ?? Infinity));
    if (library)
      return library.session?.partId === current.key
        ? library.save(position, completed).catch((e: unknown) => {
            if (alive.current) setNotice(e instanceof Error ? e.message : '进度保存失败');
          })
        : Promise.resolve();
    write(resumeKey(current.key), { position: completed ? 0 : position, updatedAt: Date.now() });
    return Promise.resolve();
  }
  async function run(task: (signal: AbortSignal) => Promise<void>, label: string) {
    operation.current?.abort();
    const abort = new AbortController();
    operation.current = abort;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await task(abort.signal);
    } catch (e) {
      if (!abort.signal.aborted && alive.current) setError(e instanceof Error ? e.message : '播放信息加载失败');
    } finally {
      if (alive.current && operation.current === abort) setBusy('');
    }
  }
  async function accept(state: Workspace, signal: AbortSignal, changed: boolean) {
    if (signal.aborted) return;
    setWorkspace(state);
    setItems(workspaceItems(state.page));
    setFields({
      ...state.values,
      ...state.page.tabs?.find((tab) => tab.id === (state.page.activeTab === 'live' ? 'live' : 'search'))?.forms?.[0]
        ?.values,
    });
    setQuery('');
    setLine('');
    setBrowserMode(state.page.activeTab === 'live' ? 'live' : 'vod');
    if (changed || !active.current) {
      const next = await sourceClient!.video(state, signal);
      if (signal.aborted) return;
      if (next.url.startsWith('http:') && location.protocol === 'https:') {
        const target = playerEndpoint(next.url, sourceClient!.base);
        if (!target) throw new Error('尚未配置 HTTP 播放入口，请从 Reader 更新后重试。');
        location.replace(target + location.hash);
        return;
      }
      const preserve =
        active.current?.mode === 'vod' && active.current.title === next.title ? media.current?.currentTime : undefined;
      const queuePage = state.queue?.page ?? state.page;
      const queueValues = state.queue?.values ?? state.values;
      const entries = workspaceItems(queuePage);
      const selected = entries.find((item) =>
        item.forms?.some((entry) => JSON.stringify(entry.values ?? {}) === JSON.stringify(queueValues)),
      );
      const description = next.mode === 'vod' ? selected?.description : undefined;
      if (description) setLine(description);
      queue.current = {
        items: description ? entries.filter((item) => item.description === description) : entries,
        pager: [
          ...(queuePage.forms ?? []),
          ...(queuePage.sections ?? []).flatMap((section) => section.items.flatMap((item) => item.forms ?? [])),
        ].filter((entry) => ['live', 'episodes'].includes(entry.id) && /上一页|下一页/.test(entry.submit)),
        offset: 0,
        total: 0,
        values: queueValues,
      };
      setVideo({ ...next, ...(preserve ? { position: preserve } : {}) });
    }
  }
  function action(entry: Pick<ExtensionForm, 'id' | 'values'>, automatic = false) {
    if (!sourceClient) return;
    if (!automatic) attempted.current.clear();
    attempted.current.add(JSON.stringify(entry.values ?? {}));
    void run(
      async (signal) => {
        await persist();
        const state = await sourceClient.action(entry, signal);
        await accept(state, signal, ['play', 'live-play'].includes(entry.id));
      },
      automatic ? '正在切换备用线路…' : /play/.test(entry.id) ? '正在连接视频源…' : '正在加载列表…',
    );
  }
  function select(item: VideoItem, fromQueue = false) {
    const nextQueue = fromQueue
      ? queue.current
      : { items, pager: [], offset: pageInfo.offset, total: pageInfo.total, values: {} };
    if (library)
      void run(async (signal) => {
        await persist();
        const next = await library.select(item, signal);
        if (!signal.aborted) {
          queue.current = nextQueue;
          setVideo(next);
          setSubtitle('');
        }
      }, '正在连接视频源…');
    else if (item.forms?.[0]) action(item.forms[0]);
  }
  function move(delta: number) {
    const list = queue.current.items,
      index = list.findIndex((item) => sameItem(active.current, item));
    if (list[index + delta]) select(list[index + delta]!, true);
    else if (library) {
      const offset = queue.current.offset + delta * 100;
      if (offset >= 0 && offset < queue.current.total)
        void run(async (signal) => {
          await persist();
          const page = await library.playlist(offset, signal);
          setItems(page.items);
          setPageInfo(page);
          queue.current = { items: page.items, pager: [], offset: page.offset, total: page.total, values: {} };
          const next = await library.select(delta > 0 ? page.items[0]! : page.items.at(-1)!, signal);
          if (!signal.aborted) setVideo(next);
        }, '正在加载下一页…');
    } else {
      const next = queue.current.pager.find((entry) => entry.submit.includes(delta > 0 ? '下一页' : '上一页'));
      if (next)
        void run(async (signal) => {
          await persist();
          const page = await sourceClient!.action(next, signal);
          await accept(page, signal, false);
          const list = workspaceItems(page.page);
          const item = delta > 0 ? list[0] : list.at(-1);
          if (item?.forms?.[0]) await accept(await sourceClient!.action(item.forms[0], signal), signal, true);
        }, '正在加载下一页…');
    }
  }
  nextRef.current = () => {
    void persist(true).then(() => {
      if (autoNext) move(1);
    });
  };
  failoverRef.current = () => {
    if (!live || !autoLine || busy) return false;
    const next = lines.find(
      (entry) =>
        !attempted.current.has(JSON.stringify(entry.values ?? {})) &&
        entry.values?.channel !== queue.current.values.channel,
    );
    if (!next) return false;
    action(next, true);
    return true;
  };
  async function toggleFullscreen() {
    if (fullState.current) {
      setFull(false);
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    setFull(true);
    setPanel(false);
    setSettings(false);
    if (!/iPhone|iPod/.test(navigator.userAgent)) await root.current?.requestFullscreen?.().catch(() => {});
  }
  function systemFullscreen() {
    const element = media.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (element?.webkitEnterFullscreen) element.webkitEnterFullscreen();
    else void element?.requestFullscreen?.().catch(() => setNotice('当前浏览器不支持系统全屏，请使用网页全屏。'));
  }
  useEffect(() => {
    alive.current = true;
    if (!client) {
      setBusy('');
      return;
    }
    void run(async (signal) => {
      if (sourceClient) await accept(await sourceClient.load(signal), signal, true);
      else if (library) {
        const page = await library.playlist(0, signal, library.selected);
        if (signal.aborted) return;
        setItems(page.items);
        setPageInfo(page);
        queue.current = { items: page.items, pager: [], offset: page.offset, total: page.total, values: {} };
        const item = page.items.find((entry) => entry.id === library.selected);
        if (!item) throw new Error('此视频不在播放授权范围内，请返回 Reader 重新选择。');
        const next = await library.select(item, signal);
        if (!signal.aborted) setVideo(next);
      }
    }, '正在加载播放信息…');
    return () => {
      alive.current = false;
      operation.current?.abort();
    };
  }, [client]);
  useEffect(() => {
    setFavorites(read<string[]>(favoriteKey, []));
  }, [favoriteKey]);
  useEffect(() => {
    write('reader.video.autoNext', autoNext);
  }, [autoNext]);
  useEffect(() => {
    const changed = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        (event.target as HTMLElement).closest('input,textarea,select,[contenteditable],[role=combobox],[role=option]')
      )
        return;
      if (event.key === 'Escape') {
        if (settings) setSettings(false);
        else if (panel && full) setPanel(false);
        else setFull(false);
      }
      if (event.key.toLowerCase() === 'm') {
        event.preventDefault();
        setPanel((value) => !value);
      }
      if (active.current?.mode === 'live' && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
        event.preventDefault();
        move(event.key === 'ArrowUp' ? -1 : 1);
      }
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('keydown', key);
    const overflow = document.body.style.overflow;
    if (full) document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('keydown', key);
      document.body.style.overflow = overflow;
    };
  }, [full, panel, settings, items, filtered]);
  useEffect(() => {
    if (!video || !stage.current) return;
    active.current = video;
    let disposed = false,
      close = () => {},
      destroy = () => {},
      started = false,
      failed = false;
    setError('');
    setCanSeek(false);
    setEngine('');
    setSourceTracks(undefined);
    locked.current = false;
    const element = document.createElement('video');
    media.current = element;
    element.playsInline = true;
    element.autoplay = true;
    const preferredRate = video.mode === 'vod' ? readRate() : 1;
    element.defaultPlaybackRate = preferredRate;
    element.playbackRate = preferredRate;
    const saved = video.position ?? read<{ position: number } | null>(resumeKey(video.key), null)?.position ?? 0;
    let restored = false;
    const restore = () => {
      if (restored || video.mode === 'live' || element.readyState < 1) return;
      const end = Number.isFinite(element.duration)
        ? element.duration
        : element.seekable.length
          ? element.seekable.end(element.seekable.length - 1)
          : undefined;
      if (end === undefined) return;
      restored = true;
      const position = Math.max(video.start ?? 0, Number.isFinite(saved) ? saved : 0);
      if (position > 0 && position < Math.min(end, video.end ?? Infinity) - 1) {
        try {
          element.currentTime = position;
          if (position > (video.start ?? 0)) setNotice('已恢复到上次观看位置');
        } catch {
          restored = false;
        }
      }
    };
    const tracks = () => {
      const audio = (
        element as HTMLVideoElement & {
          audioTracks?: { length: number; [index: number]: { label?: string; language?: string } };
        }
      ).audioTracks;
      setTrackNames(
        audio
          ? Array.from(
              { length: audio.length },
              (_, index) => audio[index]?.label || audio[index]?.language || `音轨 ${index + 1}`,
            )
          : [],
      );
    };
    element.addEventListener('loadedmetadata', restore);
    element.addEventListener('canplay', restore);
    element.addEventListener('loadedmetadata', tracks);
    let completed = false;
    const ended = () => {
      if (!completed && video.mode === 'vod') {
        completed = true;
        nextRef.current();
      }
    };
    const boundary = () => {
      setCanSeek(element.seekable.length > 0);
      if (video.end != null && element.currentTime >= video.end && !completed) {
        element.pause();
        ended();
      }
    };
    element.addEventListener('timeupdate', boundary);
    element.addEventListener('progress', boundary);
    element.addEventListener('ended', ended);
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const failure = (message?: string) => {
      if (disposed || failed) return;
      failed = true;
      if (!failoverRef.current()) setError(message || '此线路无法播放，请换线路或使用本机播放器。');
    };
    const wait = () => {
      clearTimeout(timeout);
      if (!element.paused) timeout = setTimeout(() => failure('缓冲超时，请重试或切换线路。'), 15_000);
    };
    const playing = () => {
      started = true;
      clearTimeout(timeout);
    };
    element.addEventListener('play', wait);
    element.addEventListener('waiting', wait);
    element.addEventListener('playing', playing);
    void import('artplayer')
      .then(({ default: Artplayer }) => {
        if (disposed || !stage.current) return;
        Artplayer.RECONNECT_TIME_MAX = 0;
        const button = (label: string, click: () => void) => {
          const node = document.createElement('button');
          node.type = 'button';
          node.textContent = label;
          node.setAttribute('aria-label', label);
          node.addEventListener('click', click);
          return node;
        };
        const art = new Artplayer({
          container: stage.current,
          proxy: () => element,
          url: '',
          lang: 'zh-cn',
          theme: 'var(--color-brand)',
          isLive: video.mode === 'live',
          setting: true,
          playbackRate: video.mode === 'vod',
          aspectRatio: true,
          lock: true,
          gesture: true,
          fastForward: video.mode === 'vod',
          fullscreen: false,
          fullscreenWeb: false,
          pip: Boolean(document.pictureInPictureEnabled),
          hotkey: true,
          mutex: true,
          autoplay: false,
          controls: [
            {
              name: 'catalog',
              position: 'right',
              html: button(video.mode === 'live' ? '频道' : '选集', () => setPanel((value) => !value)),
            },
            {
              name: 'full',
              position: 'right',
              html: button('全屏', () => {
                void toggleFullscreen();
              }),
            },
          ],
        });
        element.controls = false;
        element.playbackRate = preferredRate;
        art.on('lock', (value) => {
          locked.current = value;
        });
        art.on('control', (visible) => {
          if (!disposed) setControls(visible);
        });
        destroy = () => art.destroy();
        close = playSourceVideo(
          element,
          video.url,
          video.kind,
          video.mode === 'live',
          failure,
          (mode) => {
            if (!disposed) setEngine(mode);
          },
          (value) => {
            if (!disposed) setSourceTracks(value);
          },
        );
      })
      .catch(() => failure('播放器加载失败，请刷新页面重试。'));
    const timer = setInterval(() => {
      if (started && !element.paused) void persist();
      if (library) void library.renew().catch(() => setNotice('播放授权续期失败，请返回 Reader 重新打开。'));
    }, 10_000);
    const leave = () => {
      void persist();
    };
    window.addEventListener('pagehide', leave);
    element.addEventListener('pause', leave);
    return () => {
      if (active.current === video) void persist();
      disposed = true;
      clearTimeout(timeout);
      clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      element.removeEventListener('pause', leave);
      element.removeEventListener('ended', ended);
      element.removeEventListener('timeupdate', boundary);
      element.removeEventListener('progress', boundary);
      element.removeEventListener('play', wait);
      element.removeEventListener('waiting', wait);
      element.removeEventListener('playing', playing);
      element.removeEventListener('loadedmetadata', restore);
      element.removeEventListener('canplay', restore);
      element.removeEventListener('loadedmetadata', tracks);
      close();
      element.pause();
      destroy();
      element.removeAttribute('src');
      element.load();
      if (media.current === element) media.current = null;
    };
  }, [video?.url, video?.key, video?.mode, retry]);
  useEffect(() => {
    setSubtitles([]);
    setSubtitle('');
    if (!library || !video) return;
    const abort = new AbortController();
    void library
      .subtitles(abort.signal)
      .then((value) => {
        if (!abort.signal.aborted) setSubtitles(value.items);
      })
      .catch(() => {});
    return () => abort.abort();
  }, [video?.key, library]);
  useEffect(() => {
    const element = media.current;
    if (!element || !subtitle || !library) return;
    const abort = new AbortController();
    let track: HTMLTrackElement | undefined;
    void library
      .subtitle(subtitle, abort.signal)
      .then((value) => {
        if (abort.signal.aborted) return;
        subtitleUrl.current = URL.createObjectURL(new Blob([value.webvtt], { type: 'text/vtt' }));
        track = document.createElement('track');
        track.kind = 'subtitles';
        track.label = subtitles.find((entry) => entry.id === subtitle)?.label ?? '字幕';
        track.src = subtitleUrl.current;
        track.default = true;
        element.append(track);
        track.track.mode = 'showing';
      })
      .catch(() => {
        if (!abort.signal.aborted) setNotice('字幕读取失败，请重试。');
      });
    return () => {
      abort.abort();
      track?.remove();
      if (subtitleUrl.current) URL.revokeObjectURL(subtitleUrl.current);
      subtitleUrl.current = '';
    };
  }, [subtitle, video?.url, retry]);

  function toggleFavorite(title: string) {
    const next = favorites.includes(title)
      ? favorites.filter((entry) => entry !== title)
      : [...favorites, title].slice(-500);
    setFavorites(next);
    write(favoriteKey, next);
  }
  const currentIndex = queue.current.items.findIndex((item) => sameItem(video, item));
  const canPrevious =
    currentIndex > 0 ||
    queue.current.offset > 0 ||
    queue.current.pager.some((entry) => entry.submit.includes('上一页'));
  const canNext =
    (currentIndex >= 0 && currentIndex + 1 < queue.current.items.length) ||
    queue.current.offset + 100 < queue.current.total ||
    queue.current.pager.some((entry) => entry.submit.includes('下一页'));
  const videoRef = media.current;
  const canPip = Boolean(document.pictureInPictureEnabled);
  return (
    <main
      ref={root}
      className={
        'video-workspace' +
        (full ? ' is-fullscreen' : '') +
        (panel ? ' has-panel' : '') +
        (controls || panel || settings ? ' controls-visible' : '')
      }
    >
      <header className="video-workspace-header">
        {back && (
          <a
            className="video-back"
            href={back}
            aria-label="返回 Reader"
            onClick={(event) => {
              if (!library) return;
              event.preventDefault();
              void persist()
                .then(() => library.close())
                .catch(() => {})
                .finally(() => location.assign(back));
            }}
          >
            <Icon name="chevron-left" size={20} />
            <span>Reader</span>
          </a>
        )}
        <nav className="video-mode-tabs" aria-label="播放模式">
          {(['live', 'vod'] as const).map((mode) =>
            sourceClient && workspace?.tv ? (
              <button
                key={mode}
                type="button"
                aria-pressed={browserMode === mode}
                disabled={Boolean(busy)}
                onClick={() => {
                  setPanel(true);
                  setOnlyFavorites(false);
                  action({ id: mode === 'live' ? 'live' : 'search-page', values: mode === 'live' ? {} : {} });
                }}
              >
                {mode === 'live' ? '直播' : '点播'}
              </button>
            ) : mode === 'vod' ? (
              <button key={mode} type="button" aria-pressed>
                点播
              </button>
            ) : base ? (
              <a key={mode} href={base + '/#/tv'}>
                直播
              </a>
            ) : null,
          )}
        </nav>
        <button
          className="video-icon-button video-panel-toggle"
          type="button"
          aria-label={panel ? '收起列表' : '打开列表'}
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
          <Icon name="episodes" size={20} />
        </button>
      </header>
      <div className="video-workspace-layout">
        <div className="video-viewing">
          <section
            className="video-screen"
            aria-label="视频播放器"
            onTouchStart={(event) => {
              if (!full || !live || locked.current || event.touches.length !== 1) return;
              touch.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY };
            }}
            onTouchEnd={(event) => {
              const start = touch.current,
                end = event.changedTouches[0];
              touch.current = null;
              if (!start || !end || locked.current) return;
              const dx = end.clientX - start.x,
                dy = end.clientY - start.y;
              if (Math.abs(dy) > 65 && Math.abs(dy) > Math.abs(dx) * 1.5) move(dy < 0 ? 1 : -1);
              else if (dx > 65 && Math.abs(dx) > Math.abs(dy) * 1.5) setPanel(true);
            }}
          >
            <div ref={stage} className="video-art-stage" />
            {video && (
              <div className="video-screen-title">
                <span className="video-live-indicator">{live ? '直播' : '正在播放'}</span>
                <h1>{video.title}</h1>
              </div>
            )}
            {(busy || error || !video) && (
              <div className={'video-feedback' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
                {busy && <Icon name="refresh" size={24} className="is-spinning" />}
                <p>{error || busy || '选择节目开始播放'}</p>
                {error && video && (
                  <div>
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        const position = media.current?.currentTime;
                        if (video.mode === 'vod' && position !== undefined) setVideo({ ...video, position });
                        setRetry((value) => value + 1);
                      }}
                    >
                      重试播放
                    </button>
                    <button type="button" onClick={() => setPanel(true)}>
                      选择其他线路
                    </button>
                  </div>
                )}
              </div>
            )}
            {full && (
              <button
                className="video-icon-button video-exit-fullscreen"
                type="button"
                aria-label="退出全屏"
                onClick={() => {
                  void toggleFullscreen();
                }}
              >
                <Icon name="fullscreen-exit" size={20} />
              </button>
            )}
          </section>
          <section className="video-playbar" aria-label="播放控制">
            <div className="video-step-controls">
              <button type="button" disabled={Boolean(busy) || !canPrevious} onClick={() => move(-1)}>
                <Icon name="step-backward" size={18} />
                {live ? '上一台' : '上一集'}
              </button>
              <button type="button" disabled={Boolean(busy) || !canNext} onClick={() => move(1)}>
                {live ? '下一台' : '下一集'}
                <Icon name="step-forward" size={18} />
              </button>
            </div>
            {live ? (
              <button
                type="button"
                disabled={!canSeek || Boolean(busy)}
                onClick={() => {
                  const element = media.current;
                  if (element?.seekable.length) {
                    element.currentTime = Math.max(
                      element.seekable.start(element.seekable.length - 1),
                      element.seekable.end(element.seekable.length - 1) - 0.2,
                    );
                    void element.play().catch(() => {});
                  }
                }}
              >
                回到直播
              </button>
            ) : (
              <label className="video-check">
                <input type="checkbox" checked={autoNext} onChange={(event) => setAutoNext(event.target.checked)} />
                自动连播
              </label>
            )}
            {!live && (
              <div className="video-seek-controls">
                <button
                  type="button"
                  aria-label="后退 10 秒"
                  onClick={() => {
                    const element = media.current;
                    if (element) element.currentTime = Math.max(video?.start ?? 0, element.currentTime - 10);
                  }}
                >
                  −10 秒
                </button>
                <button
                  type="button"
                  aria-label="前进 10 秒"
                  onClick={() => {
                    const element = media.current;
                    if (element)
                      element.currentTime = Math.min(
                        video?.end ?? element.duration ?? Infinity,
                        element.currentTime + 10,
                      );
                  }}
                >
                  +10 秒
                </button>
              </div>
            )}
            <button
              ref={settingsTrigger}
              className="video-settings-toggle"
              type="button"
              aria-expanded={settings}
              onClick={() => setSettings(!settings)}
            >
              <Icon name="sliders" size={18} />
              播放设置
            </button>
          </section>
          {lines.length > 1 && (
            <div className="video-line-buttons" aria-label="直播线路">
              {lines.map((entry, index) => (
                <button
                  type="button"
                  key={String(entry.values?.channel ?? index)}
                  aria-pressed={entry.values?.channel === queue.current.values.channel}
                  disabled={Boolean(busy)}
                  onClick={() => action(entry)}
                >
                  {entry.submit || `线路 ${index + 1}`}
                </button>
              ))}
              <label className="video-check">
                <input type="checkbox" checked={autoLine} onChange={(event) => setAutoLine(event.target.checked)} />
                失败自动换线
              </label>
            </div>
          )}
        </div>
        <aside
          className="video-catalog"
          aria-label={browserMode === 'live' ? '直播频道面板' : '点播选集面板'}
          aria-hidden={!panel}
        >
          <div className="video-catalog-heading">
            <h2>{browserMode === 'live' ? '直播频道' : '点播节目'}</h2>
            <button className="video-icon-button" type="button" aria-label="关闭列表" onClick={() => setPanel(false)}>
              <Icon name="close" size={18} />
            </button>
          </div>
          {form && (
            <form
              className="video-source-filters"
              onSubmit={(event) => {
                event.preventDefault();
                setOnlyFavorites(false);
                action({ id: form.id, values: { ...form.values, ...fields, page: 1 } });
              }}
            >
              {form.fields
                .filter((field) => ['text', 'select', 'number'].includes(field.type))
                .map((field) => (
                  <label key={field.key}>
                    <span>{field.label}</span>
                    {field.type === 'select' ? (
                      <Select
                        aria-label={field.label}
                        value={String(fields[field.key] ?? field.value ?? field.options?.[0]?.value ?? '')}
                        onChange={(event) => {
                          const next = { ...form.values, ...fields, [field.key]: event.target.value, page: 1 };
                          setFields(next);
                          setOnlyFavorites(false);
                          action({ id: form.id, values: next });
                        }}
                      >
                        {field.options?.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <input
                        aria-label={field.label}
                        value={String(fields[field.key] ?? field.value ?? '')}
                        placeholder={field.placeholder}
                        onChange={(event) => setFields({ ...fields, [field.key]: event.target.value })}
                      />
                    )}
                  </label>
                ))}
              <button type="submit" disabled={Boolean(busy)}>
                <Icon name="search" size={16} />
                {browserMode === 'live' ? '查找频道' : '搜索影片'}
              </button>
            </form>
          )}
          <div className="video-catalog-tools">
            <input
              aria-label="筛选当前列表"
              type="search"
              placeholder={browserMode === 'live' ? '筛选当前频道' : '筛选当前选集'}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <button
              className="video-icon-button"
              type="button"
              aria-label="只看收藏"
              aria-pressed={onlyFavorites}
              onClick={() => setOnlyFavorites(!onlyFavorites)}
            >
              <Icon name="star" size={18} />
            </button>
          </div>
          {lineNames.length > 1 && (
            <label className="video-line-filter">
              播放线路
              <Select aria-label="点播线路" value={line} onChange={(event) => setLine(event.target.value)}>
                <option value="">全部线路</option>
                {lineNames.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </Select>
            </label>
          )}
          <div
            className={
              'video-item-list' +
              (browserMode === 'vod' && items.every((item) => item.forms?.[0]?.id === 'play') ? ' is-episodes' : '')
            }
          >
            {filtered.map((item) => (
              <div key={item.id} className={'video-list-row' + (sameItem(video, item) ? ' is-current' : '')}>
                <button
                  className="video-item"
                  type="button"
                  aria-current={sameItem(video, item) ? 'true' : undefined}
                  disabled={Boolean(busy)}
                  onClick={() => select(item)}
                >
                  <strong>{item.title}</strong>
                  {item.description && <small>{item.description}</small>}
                  {sameItem(video, item) && <span>播放中</span>}
                </button>
                <button
                  className="video-favorite video-icon-button"
                  type="button"
                  aria-label={(favorites.includes(item.title) ? '取消收藏 ' : '收藏 ') + item.title}
                  aria-pressed={favorites.includes(item.title)}
                  onClick={() => toggleFavorite(item.title)}
                >
                  <Icon name="star" size={16} />
                </button>
              </div>
            ))}
            {!filtered.length && (
              <p className="video-empty">
                {busy
                  ? '正在加载列表…'
                  : onlyFavorites
                    ? '还没有收藏，点击节目旁的星标添加。'
                    : '没有匹配节目，请换关键词、分组或来源。'}
              </p>
            )}
          </div>
          <div className="video-list-pagination">
            {library ? (
              <>
                <button
                  type="button"
                  disabled={Boolean(busy) || pageInfo.offset === 0}
                  onClick={() => {
                    void run(async (signal) => {
                      const page = await library.playlist(Math.max(0, pageInfo.offset - 100), signal);
                      setItems(page.items);
                      setPageInfo(page);
                    }, '正在加载列表…');
                  }}
                >
                  上一页
                </button>
                <span>{pageInfo.total} 个视频</span>
                <button
                  type="button"
                  disabled={Boolean(busy) || pageInfo.offset + 100 >= pageInfo.total}
                  onClick={() => {
                    void run(async (signal) => {
                      const page = await library.playlist(pageInfo.offset + 100, signal);
                      setItems(page.items);
                      setPageInfo(page);
                    }, '正在加载列表…');
                  }}
                >
                  下一页
                </button>
              </>
            ) : (
              pager.map((entry, index) => (
                <button key={entry.id + index} type="button" disabled={Boolean(busy)} onClick={() => action(entry)}>
                  {entry.submit}
                </button>
              ))
            )}
          </div>
        </aside>
      </div>
      {settings && (
        <section ref={settingsPanel} className="video-settings-panel" aria-label="播放设置面板">
          <div className="video-catalog-heading">
            <h2>播放设置</h2>
            <button
              className="video-icon-button"
              type="button"
              aria-label="关闭播放设置"
              onClick={() => setSettings(false)}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="video-settings-options">
            <button type="button" onClick={systemFullscreen}>
              系统全屏
            </button>
            <button
              type="button"
              onClick={() => {
                void toggleFullscreen();
              }}
            >
              网页全屏
            </button>
            {canPip && (
              <button
                type="button"
                onClick={() => {
                  void media.current?.requestPictureInPicture?.().catch(() => setNotice('此视频暂不支持画中画。'));
                }}
              >
                画中画
              </button>
            )}
            {videoRef && 'webkitShowPlaybackTargetPicker' in videoRef && !videoRef.disableRemotePlayback && (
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
            {!live && (
              <label>
                播放速度
                <Select
                  aria-label="播放速度"
                  value={rate}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    setRate(value);
                    write('reader.video.rate', value);
                    if (media.current) media.current.playbackRate = value;
                  }}
                >
                  {playbackRates.map((value) => (
                    <option key={value} value={value}>
                      {value}×
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {sourceTracks && sourceTracks.qualities.length > 1 && (
              <label>
                清晰度
                <Select
                  aria-label="清晰度"
                  defaultValue={-1}
                  onChange={(event) => sourceTracks.quality(Number(event.target.value))}
                >
                  <option value={-1}>自动</option>
                  {sourceTracks.qualities.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {sourceTracks && sourceTracks.audio.length > 1 && (
              <label>
                音轨
                <Select
                  aria-label="流媒体音轨"
                  onChange={(event) => sourceTracks.audioTrack(Number(event.target.value))}
                >
                  {sourceTracks.audio.map((entry) => (
                    <option key={entry.value} value={entry.value}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            <label>
              画面比例
              <Select
                aria-label="画面比例"
                defaultValue="contain"
                onChange={(event) => {
                  if (media.current) media.current.style.objectFit = event.target.value as 'contain' | 'cover' | 'fill';
                }}
              >
                <option value="contain">适应</option>
                <option value="cover">铺满</option>
                <option value="fill">拉伸</option>
              </Select>
            </label>
            {subtitles.length > 0 && (
              <label>
                字幕
                <Select aria-label="字幕" value={subtitle} onChange={(event) => setSubtitle(event.target.value)}>
                  <option value="">关闭字幕</option>
                  {subtitles.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {trackNames.length > 1 && (
              <label>
                音轨
                <Select
                  aria-label="音轨"
                  onChange={(event) => {
                    const tracks = (
                      media.current as HTMLVideoElement & {
                        audioTracks?: { length: number; [index: number]: { enabled: boolean } };
                      }
                    ).audioTracks;
                    if (tracks)
                      for (let index = 0; index < tracks.length; index++)
                        tracks[index]!.enabled = index === Number(event.target.value);
                  }}
                >
                  {trackNames.map((label, index) => (
                    <option key={index} value={index}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </div>
          {video && !media.current?.disableRemotePlayback && (
            <SourceCastControls media={media} url={video.url} kind={video.kind} title={video.title} relaying={false} />
          )}
          {video && (
            <div className="video-external">
              <a href={video.url} target="_blank" rel="noopener noreferrer">
                打开源地址
              </a>
              <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC 播放</a>
              <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse 播放</a>
            </div>
          )}
        </section>
      )}
      {(notice || workspace?.page.noticeKind === 'error') && (
        <p className="video-notice" role="status">
          {notice || workspace?.page.notice}
        </p>
      )}
      <footer className="video-workspace-footer">
        <span>
          {live ? '直播' : '点播'}
          {engine ? ' · ' + engine : ''}
        </span>
        <span>设备直接读取视频</span>
      </footer>
    </main>
  );
}
