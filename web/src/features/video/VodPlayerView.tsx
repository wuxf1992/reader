import type { LiveText } from '../media/services/localized-text.ts';
import { usePlaybackMessage, liveText } from './use-playback-message.ts';
import { t, useI18n } from '../../shared/i18n/index.ts';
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
  buildPlayerHash,
  returnToReader,
  resolveHttpsFallback,
  workspaceItems,
  type Video,
  type VideoItem,
  type Workspace,
  type Subtitle,
} from './player-client.ts';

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

/** Clean on-demand & media library video player (decoupled from Live TV). */
export function VodPlayerView({
  client,
  onSwitchToLive,
}: {
  client: SourcePlayerClient | LibraryPlayerClient;
  onSwitchToLive?: () => void;
}) {
  useI18n();
  const sourceClient = client instanceof SourcePlayerClient ? client : undefined;
  const library = client instanceof LibraryPlayerClient ? client : undefined;

  const [workspace, setWorkspace] = useState<Workspace>();
  // Start source VOD immediately from fragment URL while episode list loads in parallel.
  const [video, setVideo] = useState<Video | undefined>(() =>
    sourceClient && sourceClient.initial.mode !== 'live' ? sourceClient.initialVideo() : undefined,
  );
  const [items, setItems] = useState<VideoItem[]>([]);
  const [pageInfo, setPageInfo] = useState<{ offset: number; total: number; scope?: string }>({ offset: 0, total: 0 });
  const [busy, setBusy] = usePlaybackMessage(liveText(() => (library ? t('customMedia.loadingPlaybackDetails') : '')));
  const [error, setError] = usePlaybackMessage('');
  const [notice, setNotice] = usePlaybackMessage('');
  const [panel, setPanel] = useState(true);
  const [full, setFull] = useState(false);
  const [settings, setSettings] = useState(false);
  const [sourceTracks, setSourceTracks] = useState<SourceTracks>();
  const [engine, setEngine] = useState('');
  const [retry, setRetry] = useState(0);
  const [autoNext, setAutoNext] = useState(() => read('reader.video.autoNext', true));
  const [line, setLine] = useState('');
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);
  const [subtitle, setSubtitle] = useState('');
  const [rate, setRate] = useState(readRate);
  const [vodFit, setVodFit] = useState<'contain' | 'cover' | 'fill'>('contain');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [trackNames, setTrackNames] = useState<string[]>([]);

  const fullState = useRef(full);
  fullState.current = full;
  const vodFitRef = useRef(vodFit);
  vodFitRef.current = vodFit;
  const resolvedRedirectRef = useRef('');
  const root = useRef<HTMLElement>(null),
    stage = useRef<HTMLDivElement>(null),
    media = useRef<HTMLVideoElement | null>(null);
  const active = useRef<Video | undefined>(undefined),
    alive = useRef(true),
    operation = useRef<AbortController | null>(null);
  const nextRef = useRef<() => void>(() => {});
  const queue = useRef({
    items: [] as VideoItem[],
    pager: [] as ExtensionForm[],
    offset: 0,
    total: 0,
    values: {} as Record<string, unknown>,
  });
  const subtitleUrl = useRef('');

  const base = client.base;
  const back = library ? library.back : base ? base + '/#/tv' : '';
  const lineNames = [...new Set(items.map((item) => item.description).filter((v): v is string => Boolean(v)))];
  const filtered = items.filter((item) => !line || item.description === line);
  const pager = [
    ...(workspace?.page.forms ?? []),
    ...(workspace?.page.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.forms ?? [])),
  ].filter((entry) => entry.id === 'episodes' && /\u4e0a\u4e00\u9875|\u4e0b\u4e00\u9875/.test(entry.submit));

  function persist(completed = false) {
    const current = active.current,
      element = media.current;
    if (!current || !element) return Promise.resolve();
    const position = Math.max(current.start ?? 0, Math.min(element.currentTime, current.end ?? Infinity));
    if (library)
      return library.session?.partId === current.key
        ? library.save(position, completed).catch((e: unknown) => {
            if (alive.current)
              setNotice(liveText(() => (e instanceof Error ? e.message : t('customMedia.couldNotSaveProgress'))));
          })
        : Promise.resolve();
    write(resumeKey(current.key), { position: completed ? 0 : position, updatedAt: Date.now() });
    return Promise.resolve();
  }

  async function run(task: (signal: AbortSignal) => Promise<void>, label: LiveText) {
    operation.current?.abort();
    const abort = new AbortController();
    operation.current = abort;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await task(abort.signal);
    } catch (e) {
      if (!abort.signal.aborted && alive.current)
        setError(liveText(() => (e instanceof Error ? e.message : t('customMedia.couldNotLoadPlaybackDetails'))));
    } finally {
      if (alive.current && operation.current === abort) setBusy('');
    }
  }

  async function accept(state: Workspace, signal: AbortSignal, changed: boolean) {
    if (signal.aborted) return;
    setWorkspace(state);
    setItems(workspaceItems(state.page));
    setLine('');
    if (changed || !active.current) {
      const next = await sourceClient!.video(state, signal);
      if (signal.aborted) return;
      const nextHash = buildPlayerHash(next.title, next.url, next.kind, 'vod');
      if (next.url.startsWith('http:') && location.protocol === 'https:') {
        const target = playerEndpoint(next.url, sourceClient!.base);
        if (!target) throw new Error(t('customMedia.httpPlaybackNotConfiguredUpdateReaderTry'));
        location.replace(target + nextHash);
        return;
      }
      try {
        if (location.hash !== nextHash) history.replaceState(null, '', nextHash);
      } catch {}
      const preserve = active.current?.title === next.title ? media.current?.currentTime : undefined;
      const queuePage = state.queue?.page ?? state.page;
      const queueValues = state.queue?.values ?? state.values;
      const entries = workspaceItems(queuePage);
      const selected = entries.find((item) =>
        item.forms?.some((entry) => JSON.stringify(entry.values ?? {}) === JSON.stringify(queueValues)),
      );
      const description = selected?.description;
      if (description) setLine(description);
      queue.current = {
        items: description ? entries.filter((item) => item.description === description) : entries,
        pager: [
          ...(queuePage.forms ?? []),
          ...(queuePage.sections ?? []).flatMap((s) => s.items.flatMap((i) => i.forms ?? [])),
        ].filter((entry) => entry.id === 'episodes' && /\u4e0a\u4e00\u9875|\u4e0b\u4e00\u9875/.test(entry.submit)),
        offset: 0,
        total: 0,
        values: queueValues,
      };
      setVideo((prev) =>
        prev && prev.url === next.url && prev.key === next.key
          ? prev
          : { ...next, ...(preserve ? { position: preserve } : {}) },
      );
    }
  }

  function action(entry: Pick<ExtensionForm, 'id' | 'values'>) {
    if (!sourceClient) return;
    void run(
      async (signal) => {
        await persist();
        const state = await sourceClient.action(entry, signal);
        await accept(state, signal, entry.id === 'play');
      },
      liveText(() => (entry.id === 'play' ? t('customMedia.switchingEpisodes') : t('customMedia.loadingEpisodes'))),
    );
  }

  function select(item: VideoItem, fromQueue = false) {
    const nextQueue = fromQueue
      ? queue.current
      : { items, pager: [], offset: pageInfo.offset, total: pageInfo.total, values: {} };
    if (library)
      void run(
        async (signal) => {
          await persist();
          const next = await library.select(item, signal);
          if (!signal.aborted) {
            queue.current = nextQueue;
            setVideo(next);
            setSubtitle('');
          }
        },
        liveText(() => t('customMedia.connectingVideoSource')),
      );
    else if (item.forms?.[0]) action(item.forms[0]);
  }

  function move(delta: number) {
    const list = queue.current.items,
      index = list.findIndex((item) => sameItem(active.current, item));
    if (list[index + delta]) select(list[index + delta]!, true);
    else if (library) {
      const offset = queue.current.offset + delta * 100;
      if (offset >= 0 && offset < queue.current.total)
        void run(
          async (signal) => {
            await persist();
            const page = await library.playlist(offset, signal);
            setItems(page.items);
            setPageInfo(page);
            queue.current = { items: page.items, pager: [], offset: page.offset, total: page.total, values: {} };
            const next = await library.select(delta > 0 ? page.items[0]! : page.items.at(-1)!, signal);
            if (!signal.aborted) setVideo(next);
          },
          liveText(() => t('customMedia.loadingNextPage')),
        );
    } else {
      const next = queue.current.pager.find((entry) =>
        (delta > 0 ? /\u4e0b\u4e00\u9875|next/i : /\u4e0a\u4e00\u9875|prev/i).test(entry.submit),
      );
      if (next)
        void run(
          async (signal) => {
            await persist();
            const page = await sourceClient!.action(next, signal);
            await accept(page, signal, false);
            const list = workspaceItems(page.page);
            const item = delta > 0 ? list[0] : list.at(-1);
            if (item?.forms?.[0]) await accept(await sourceClient!.action(item.forms[0], signal), signal, true);
          },
          liveText(() => t('customMedia.loadingNextPage')),
        );
    }
  }

  nextRef.current = () => {
    void persist(true).then(() => {
      if (autoNext) move(1);
    });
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
    else
      void element
        ?.requestFullscreen?.()
        .catch(() => setNotice(liveText(() => t('customMedia.systemFullscreenUnavailableUseBrowserFullscreen'))));
  }

  useEffect(() => {
    alive.current = true;
    const abort = new AbortController();
    if (sourceClient) {
      operation.current?.abort();
      operation.current = abort;
      void sourceClient
        .load(abort.signal)
        .then((state) => accept(state, abort.signal, !video))
        .catch(() => {});
    } else if (library) {
      void run(
        async (signal) => {
          const page = await library.playlist(0, signal, library.selected);
          if (signal.aborted) return;
          setItems(page.items);
          setPageInfo(page);
          queue.current = { items: page.items, pager: [], offset: page.offset, total: page.total, values: {} };
          const item = page.items.find((entry) => entry.id === library.selected);
          if (!item) throw new Error(t('customMedia.videoOutsidePlaybackGrantSelectAgainReader'));
          const next = await library.select(item, signal);
          if (!signal.aborted) setVideo(next);
        },
        liveText(() => t('customMedia.loadingPlaybackDetails')),
      );
    }
    return () => {
      alive.current = false;
      abort.abort();
      operation.current?.abort();
    };
  }, [client]);

  useEffect(() => {
    write('reader.video.autoNext', autoNext);
  }, [autoNext]);

  useEffect(() => {
    const changed = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.target as HTMLElement).closest('input,textarea,select,[contenteditable]'))
        return;
      if (event.key === 'Escape') {
        if (settings) setSettings(false);
        else if (full) setFull(false);
      }
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('keydown', key);
    };
  }, [full, settings]);

  useEffect(() => {
    if (!video || !stage.current) return;
    active.current = video;
    let disposed = false,
      close = () => {},
      destroy = () => {},
      started = false,
      failed = false;
    setError('');
    setAutoplayBlocked(false);
    setEngine('');
    setSourceTracks(undefined);

    const element = document.createElement('video');
    media.current = element;
    element.playsInline = true;
    element.autoplay = true;
    element.setAttribute('x-webkit-airplay', 'allow');
    element.style.objectFit = vodFitRef.current;
    const preferredRate = readRate();
    element.defaultPlaybackRate = preferredRate;
    element.playbackRate = preferredRate;
    const saved = video.position ?? read<{ position: number } | null>(resumeKey(video.key), null)?.position ?? 0;
    let restored = false;
    const restore = () => {
      if (restored || element.readyState < 1) return;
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
          if (position > (video.start ?? 0)) setNotice(liveText(() => t('customMedia.resumedYourLastPosition')));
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
              (_, index) =>
                audio[index]?.label || audio[index]?.language || t('customMedia.audioTrack', { p0: index + 1 }),
            )
          : [],
      );
    };
    let completed = false;
    const ended = () => {
      if (!completed) {
        completed = true;
        nextRef.current();
      }
    };
    const boundary = () => {
      if (video.end != null && element.currentTime >= video.end && !completed) {
        element.pause();
        ended();
      }
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const infoAbort = new AbortController();
    const commitFailure = (message?: string) => {
      if (disposed || failed) return;
      failed = true;
      setAutoplayBlocked(false);
      setError(liveText(() => message || t('customMedia.lineCannotPlaySwitchLinesUseDevice')));
    };
    const failure = (message?: string) => {
      if (disposed || failed) return;
      if (
        sourceClient &&
        location.protocol === 'https:' &&
        video.url.startsWith('https:') &&
        typeof sourceClient.resolveInfo === 'function' &&
        resolvedRedirectRef.current !== video.url
      ) {
        resolvedRedirectRef.current = video.url;
        void resolveHttpsFallback(sourceClient, video, infoAbort.signal).then((result) => {
          if (disposed || failed) return;
          if (result.handled) {
            if (result.next) setVideo((prev) => (prev ? { ...prev, ...result.next } : prev));
            return;
          }
          commitFailure(message);
        });
        return;
      }
      commitFailure(message);
    };
    const wait = (force = false) => {
      clearTimeout(timeout);
      if (force || !element.paused)
        timeout = setTimeout(() => {
          if (!force && element.paused) return;
          failure(t('customMedia.bufferingTimedOutRetrySwitchLines'));
        }, 15_000);
    };
    const playing = () => {
      started = true;
      setAutoplayBlocked(false);
      clearTimeout(timeout);
    };
    const onBlocked = () => {
      if (disposed || failed) return;
      clearTimeout(timeout);
      setAutoplayBlocked(true);
    };
    const onPlayEvent = () => wait(false);
    const onCanPlay = () => {
      restore();
      if (!element.paused) clearTimeout(timeout);
    };
    element.addEventListener('loadedmetadata', restore);
    element.addEventListener('canplay', onCanPlay);
    element.addEventListener('loadedmetadata', tracks);
    element.addEventListener('timeupdate', boundary);
    element.addEventListener('ended', ended);
    element.addEventListener('play', onPlayEvent);
    element.addEventListener('waiting', onPlayEvent);
    element.addEventListener('playing', playing);

    void import('artplayer')
      .then(({ default: Artplayer }) => {
        if (disposed || !stage.current) return;
        Artplayer.RECONNECT_TIME_MAX = 0;
        const art = new Artplayer({
          container: stage.current,
          proxy: () => element,
          url: '',
          lang: 'zh-cn',
          theme: 'var(--color-brand)',
          isLive: false,
          setting: false,
          playbackRate: false,
          aspectRatio: false,
          lock: true,
          gesture: true,
          fastForward: true,
          fullscreen: false,
          fullscreenWeb: false,
          pip: Boolean(document.pictureInPictureEnabled),
          hotkey: true,
          mutex: true,
          autoplay: false,
          controls: [
            {
              name: 'full',
              position: 'right',
              html: (() => {
                const node = document.createElement('button');
                node.type = 'button';
                node.textContent = t('customMedia.fullscreen');
                node.setAttribute('aria-label', t('customMedia.fullscreen'));
                node.addEventListener('click', () => void toggleFullscreen());
                return node;
              })(),
            },
          ],
        });
        element.controls = false;
        element.playbackRate = preferredRate;
        destroy = () => art.destroy();
        wait(true);
        close = playSourceVideo(
          element,
          video.url,
          video.kind,
          false,
          failure,
          (mode) => {
            if (!disposed) setEngine(mode);
          },
          (value) => {
            if (!disposed) setSourceTracks(value);
          },
          undefined,
          onBlocked,
        );
      })
      .catch(() => failure(t('customMedia.couldNotLoadPlayerRefreshTryAgain')));

    const timer = setInterval(() => {
      if (started && !element.paused) void persist();
      if (library)
        void library
          .renew()
          .catch(() => setNotice(liveText(() => t('customMedia.couldNotRenewPlaybackAccessReopenFrom'))));
    }, 10_000);
    const leave = () => void persist();
    const onPause = () => {
      clearTimeout(timeout);
      void persist();
    };
    window.addEventListener('pagehide', leave);
    element.addEventListener('pause', onPause);
    return () => {
      if (active.current === video) void persist();
      disposed = true;
      infoAbort.abort();
      clearTimeout(timeout);
      clearInterval(timer);
      window.removeEventListener('pagehide', leave);
      element.removeEventListener('pause', onPause);
      element.removeEventListener('ended', ended);
      element.removeEventListener('timeupdate', boundary);
      element.removeEventListener('play', onPlayEvent);
      element.removeEventListener('waiting', onPlayEvent);
      element.removeEventListener('playing', playing);
      element.removeEventListener('loadedmetadata', restore);
      element.removeEventListener('canplay', onCanPlay);
      element.removeEventListener('loadedmetadata', tracks);
      close();
      element.pause();
      destroy();
      element.removeAttribute('src');
      element.load();
      if (media.current === element) media.current = null;
    };
  }, [video?.url, video?.key, retry]);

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
        track.label = subtitles.find((e) => e.id === subtitle)?.label ?? t('customMedia.subtitles');
        track.src = subtitleUrl.current;
        track.default = true;
        element.append(track);
        track.track.mode = 'showing';
      })
      .catch(() => {
        if (!abort.signal.aborted) setNotice(liveText(() => t('customMedia.couldNotReadSubtitlesTryAgain')));
      });
    return () => {
      abort.abort();
      track?.remove();
      if (subtitleUrl.current) URL.revokeObjectURL(subtitleUrl.current);
      subtitleUrl.current = '';
    };
  }, [subtitle, video?.url, retry]);

  const currentIndex = queue.current.items.findIndex((item) => sameItem(video, item));
  const canPrevious =
    currentIndex > 0 ||
    queue.current.offset > 0 ||
    queue.current.pager.some((e) => /\u4e0a\u4e00\u9875|prev/i.test(e.submit));
  const canNext =
    (currentIndex >= 0 && currentIndex + 1 < queue.current.items.length) ||
    queue.current.offset + 100 < queue.current.total ||
    queue.current.pager.some((e) => /\u4e0b\u4e00\u9875|next/i.test(e.submit));
  const selectedSubtitle = subtitles.find((s) => s.id === subtitle);
  const castSubtitleUrl = library && selectedSubtitle ? library.subtitleCastUrl(selectedSubtitle.id) : undefined;

  return (
    <main ref={root} className={'vod-workspace' + (full ? ' is-fullscreen' : '') + (panel ? ' has-panel' : '')}>
      <header className="vod-header">
        {back && (
          <a
            className="vod-back"
            href={back}
            aria-label={t('customMedia.backReader')}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              if (!library) {
                returnToReader(client, back);
                return;
              }
              void persist()
                .then(() => library.close())
                .catch(() => {})
                .finally(() => returnToReader(client, back));
            }}
          >
            <Icon name="chevron-left" size={20} />
            <span>Reader</span>
          </a>
        )}
        <h1 className="vod-title">{video?.title || t('customMedia.demandPlayback')}</h1>
        <div className="vod-header-actions">
          {onSwitchToLive && workspace?.tv && (
            <button type="button" className="vod-chip-btn" onClick={onSwitchToLive}>
              {t('customMedia.browseLiveTv')}
            </button>
          )}
          <button
            className="vod-icon-btn"
            type="button"
            aria-label={panel ? t('customMedia.hideEpisodes') : t('customMedia.showEpisodes')}
            aria-expanded={panel}
            onClick={() => setPanel(!panel)}
          >
            <Icon name="episodes" size={20} />
          </button>
        </div>
      </header>

      <div className="vod-layout">
        <div className="vod-main">
          <section className="vod-screen" aria-label={t('customMedia.videoPlayer')}>
            <div ref={stage} className="vod-art-stage" />
            {(busy || error || autoplayBlocked || !video) && (
              <div className={'vod-feedback' + (error ? ' is-error' : '')} role={error ? 'alert' : 'status'}>
                {busy && <Icon name="refresh" size={24} className="is-spinning" />}
                <p>
                  {error ||
                    busy ||
                    (autoplayBlocked
                      ? t('customMedia.autoplayWasBlockedTapStart')
                      : t('customMedia.selectEpisodeStart'))}
                </p>
                {autoplayBlocked && !error && video && (
                  <div className="vod-feedback-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setAutoplayBlocked(false);
                        void media.current?.play().catch(() => setAutoplayBlocked(true));
                      }}
                    >
                      {t('customMedia.tapPlay')}
                    </button>
                  </div>
                )}
                {error && video && (
                  <div className="vod-feedback-actions">
                    <button
                      type="button"
                      onClick={() => {
                        setError('');
                        const position = media.current?.currentTime;
                        if (position !== undefined) setVideo({ ...video, position });
                        setRetry((v) => v + 1);
                      }}
                    >
                      {t('customMedia.retryPlayback')}
                    </button>
                    {!library && (
                      <>
                        <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>VLC</a>
                        <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>Infuse</a>
                        <a href={video.url} target="_blank" rel="noopener noreferrer">
                          {t('customMedia.sourceUrl')}
                        </a>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            {full && (
              <button
                className="vod-icon-btn vod-exit-full"
                type="button"
                aria-label={t('customMedia.exitFullscreen')}
                onClick={() => void toggleFullscreen()}
              >
                <Icon name="fullscreen-exit" size={20} />
              </button>
            )}
          </section>

          <section className="vod-playbar" aria-label={t('customMedia.playbackControls')}>
            <button type="button" disabled={Boolean(busy) || !canPrevious} onClick={() => move(-1)}>
              {t('customMedia.previousEpisode')}
            </button>
            <button type="button" disabled={Boolean(busy) || !canNext} onClick={() => move(1)}>
              {t('customMedia.nextEpisode')}
            </button>
            <button
              type="button"
              className="vod-seek-btn"
              onClick={() => {
                const el = media.current;
                if (el) el.currentTime = Math.max(video?.start ?? 0, el.currentTime - 10);
              }}
            >
              −10s
            </button>
            <button
              type="button"
              className="vod-seek-btn"
              onClick={() => {
                const el = media.current;
                if (el) {
                  const cap = video?.end ?? (Number.isFinite(el.duration) ? el.duration : Infinity);
                  el.currentTime = Math.min(cap, el.currentTime + 10);
                }
              }}
            >
              +10s
            </button>
            <label className="vod-check">
              <input type="checkbox" checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)} />
              {t('customMedia.autoplayNext')}
            </label>
            <button
              type="button"
              className="vod-settings-btn"
              aria-expanded={settings}
              onClick={() => setSettings(!settings)}
            >
              <Icon name="sliders" size={16} />
              <span>{t('customMedia.settings')}</span>
            </button>
          </section>
        </div>

        <aside className="vod-catalog" aria-label={t('customMedia.episodeList')} aria-hidden={!panel}>
          <div className="vod-catalog-head">
            <h2>
              {t('customMedia.episodeCountPrefix')}
              {filtered.length}
              {t('customMedia.episodeCountSuffix')}
            </h2>
            {lineNames.length > 1 && (
              <Select aria-label={t('customMedia.demandLine')} value={line} onChange={(e) => setLine(e.target.value)}>
                <option value="">{t('customMedia.allLines')}</option>
                {lineNames.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </Select>
            )}
          </div>
          <div className="vod-episode-grid">
            {filtered.map((item) => {
              const current = sameItem(video, item);
              return (
                <button
                  key={item.id}
                  type="button"
                  className={'vod-episode-btn' + (current ? ' is-current' : '')}
                  aria-current={current ? 'true' : undefined}
                  disabled={Boolean(busy)}
                  onClick={() => select(item)}
                >
                  {item.title}
                </button>
              );
            })}
            {!filtered.length && (
              <p className="vod-empty">{busy ? t('customMedia.loadingEpisodes') : t('customMedia.noOtherEpisodes')}</p>
            )}
          </div>
          {(library || pager.length > 0) && (
            <div className="vod-pager">
              {library ? (
                <>
                  <button
                    type="button"
                    disabled={Boolean(busy) || pageInfo.offset === 0}
                    onClick={() =>
                      void run(
                        async (signal) => {
                          const page = await library.playlist(Math.max(0, pageInfo.offset - 100), signal);
                          setItems(page.items);
                          setPageInfo(page);
                        },
                        liveText(() => t('customMedia.loading')),
                      )
                    }
                  >
                    {t('customMedia.previousPage')}
                  </button>
                  <span>
                    {pageInfo.total}
                    {t('customMedia.episodesUnit')}
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(busy) || pageInfo.offset + 100 >= pageInfo.total}
                    onClick={() =>
                      void run(
                        async (signal) => {
                          const page = await library.playlist(pageInfo.offset + 100, signal);
                          setItems(page.items);
                          setPageInfo(page);
                        },
                        liveText(() => t('customMedia.loading')),
                      )
                    }
                  >
                    {t('customMedia.nextPage')}
                  </button>
                </>
              ) : (
                pager.map((entry, idx) => (
                  <button key={entry.id + idx} type="button" disabled={Boolean(busy)} onClick={() => action(entry)}>
                    {entry.submit}
                  </button>
                ))
              )}
            </div>
          )}
        </aside>
      </div>

      {settings && (
        <section className="vod-settings-sheet" aria-label={t('customMedia.playbackSettings')}>
          <div className="vod-catalog-head">
            <h2>{t('customMedia.playbackSettings')}</h2>
            <button
              type="button"
              className="vod-icon-btn"
              aria-label={t('customMedia.closeSettings')}
              onClick={() => setSettings(false)}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          <div className="vod-settings-grid">
            <button type="button" onClick={systemFullscreen}>
              {t('customMedia.systemFullscreen')}
            </button>
            <button type="button" onClick={() => void toggleFullscreen()}>
              {t('customMedia.browserFullscreen')}
            </button>
            {document.pictureInPictureEnabled && (
              <button
                type="button"
                onClick={() =>
                  void media.current
                    ?.requestPictureInPicture?.()
                    .catch(() => setNotice(liveText(() => t('customMedia.picturePictureUnavailable'))))
                }
              >
                {t('customMedia.picturePicture')}
              </button>
            )}
            <label>
              {t('customMedia.speed')}
              <Select
                aria-label={t('customMedia.playbackSpeed')}
                value={rate}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setRate(v);
                  write('reader.video.rate', v);
                  if (media.current) media.current.playbackRate = v;
                }}
              >
                {playbackRates.map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </Select>
            </label>
            <label>
              {t('customMedia.aspectRatio')}
              <Select
                aria-label={t('customMedia.aspectRatio')}
                value={vodFit}
                onChange={(e) => {
                  const nextFit = e.target.value as 'contain' | 'cover' | 'fill';
                  setVodFit(nextFit);
                  if (media.current) media.current.style.objectFit = nextFit;
                }}
              >
                <option value="contain">{t('customMedia.fit')}</option>
                <option value="cover">{t('customMedia.fill')}</option>
                <option value="fill">{t('customMedia.stretch')}</option>
              </Select>
            </label>
            {sourceTracks && sourceTracks.qualities.length > 1 && (
              <label>
                {t('customMedia.quality')}
                <Select
                  aria-label={t('customMedia.quality')}
                  defaultValue={-1}
                  onChange={(e) => sourceTracks.quality(Number(e.target.value))}
                >
                  <option value={-1}>{t('customMedia.auto')}</option>
                  {sourceTracks.qualities.map((q) => (
                    <option key={q.value} value={q.value}>
                      {q.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {sourceTracks && sourceTracks.audio.length > 1 && (
              <label>
                {t('customMedia.audioTrack2')}
                <Select
                  aria-label={t('customMedia.streamAudioTrack')}
                  onChange={(e) => sourceTracks.audioTrack(Number(e.target.value))}
                >
                  {sourceTracks.audio.map((a) => (
                    <option key={a.value} value={a.value}>
                      {a.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {subtitles.length > 0 && (
              <label>
                {t('customMedia.subtitles')}
                <Select
                  aria-label={t('customMedia.subtitles')}
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                >
                  <option value="">{t('customMedia.off2')}</option>
                  {subtitles.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
            {trackNames.length > 1 && (
              <label>
                {t('customMedia.audioTrack2')}
                <Select
                  aria-label={t('customMedia.audioTrack2')}
                  onChange={(e) => {
                    const tracks = (
                      media.current as HTMLVideoElement & {
                        audioTracks?: { length: number; [index: number]: { enabled: boolean } };
                      }
                    ).audioTracks;
                    if (tracks)
                      for (let i = 0; i < tracks.length; i++) tracks[i]!.enabled = i === Number(e.target.value);
                  }}
                >
                  {trackNames.map((label, i) => (
                    <option key={i} value={i}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
            )}
          </div>
          {video && (
            <SourceCastControls
              media={media}
              url={video.url}
              kind={video.kind}
              title={video.title}
              subtitleUrl={castSubtitleUrl}
              subtitleLabel={selectedSubtitle?.label}
              subtitleLanguage={selectedSubtitle?.language}
              remoteDisabled={Boolean(media.current?.disableRemotePlayback)}
            />
          )}
          {video && (
            <div className="vod-external">
              <a href={video.url} target="_blank" rel="noopener noreferrer">
                {t('customMedia.openSourceUrl')}
              </a>
              <a href={'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(video.url)}>
                {t('customMedia.playVlc')}
              </a>
              <a href={'infuse://x-callback-url/play?url=' + encodeURIComponent(video.url)}>
                {t('customMedia.playInfuse')}
              </a>
            </div>
          )}
        </section>
      )}

      {notice && (
        <p className="vod-notice" role="status">
          {notice}
        </p>
      )}
      <footer className="vod-footer">
        <span>
          {t('customMedia.demand')}
          {engine ? ' · ' + engine : ''}
        </span>
        <span>{t('customMedia.directPlayback')}</span>
      </footer>
    </main>
  );
}
