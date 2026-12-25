import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button } from '../../../ui/toolkit.tsx';
import '../styles/playback.css';

type CastSession = {
  loadMedia(request: unknown): Promise<void>;
  endSession(stop: boolean): void;
  getMediaSession?(): { media?: { contentId?: string } } | null;
};
type CastContext = {
  setOptions(options: unknown): void;
  requestSession(): Promise<void>;
  getCurrentSession(): CastSession | null;
};
type CastTrack = {
  trackId?: number;
  type?: string;
  trackContentId?: string;
  trackContentType?: string;
  subtype?: string;
  name?: string;
  language?: string;
};
interface CastWindow extends Window {
  __onGCastApiAvailable?: (available: boolean) => void;
  cast?: { framework: { CastContext: { getInstance(): CastContext } } };
  chrome?: {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: string };
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: string;
        MediaInfo: new (url: string, mime: string) => { metadata?: unknown; streamType?: string; tracks?: unknown[] };
        LoadRequest: new (info: unknown) => {
          currentTime?: number;
          autoplay?: boolean;
          activeTrackIds?: number[];
        };
        Track?: new (trackId: number, trackType: string) => CastTrack;
        TrackType?: { TEXT: string };
        TextTrackType?: { SUBTITLES: string };
        StreamType?: { LIVE: string; BUFFERED: string };
      };
    };
  };
}
type RemoteVideo = HTMLVideoElement & {
  webkitShowPlaybackTargetPicker?: () => void;
  remote?: { prompt(): Promise<void> };
};
const castWindow = () => window as CastWindow;
let loading: Promise<void> | undefined;
let configuredCast: CastContext | undefined;
let nextAttempt = 0;
const activeAttempts = new WeakMap<HTMLVideoElement, { id: number; url: string }>();
const isCastConfigured = () =>
  Boolean(configuredCast && castWindow().cast?.framework?.CastContext?.getInstance?.() === configuredCast);

function httpUrl(value?: string): string | undefined {
  if (!value || !/^https?:\/\//i.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

export function loadCastSdk(): Promise<void> {
  if (castWindow().cast && castWindow().chrome?.cast) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const timer = window.setTimeout(() => finish(false), 12000);
    const previous = castWindow().__onGCastApiAvailable;
    function finish(available: boolean) {
      clearTimeout(timer);
      if (previous) castWindow().__onGCastApiAvailable = previous;
      else delete castWindow().__onGCastApiAvailable;
      script.onerror = null;
      if (available) resolve();
      else {
        script.remove();
        loading = undefined;
        reject(new Error(t('customSources.cast.loadGoogleFailed')));
      }
    }
    castWindow().__onGCastApiAvailable = (available) => {
      previous?.(available);
      finish(available);
    };
    script.src = 'https://www.gstatic.com/cv/js/sender/v1/cast_sender.js?loadCastFramework=1';
    script.async = true;
    script.onerror = () => finish(false);
    document.head.append(script);
  });
  return loading;
}

export function SourceCastControls({
  media,
  url,
  kind,
  title,
  subtitleUrl,
  subtitleLabel,
  subtitleLanguage,
  remoteDisabled = false,
  isLive = false,
}: {
  media: RefObject<HTMLVideoElement | null>;
  url: string;
  kind: string;
  title: string;
  subtitleUrl?: string | undefined;
  subtitleLabel?: string | undefined;
  subtitleLanguage?: string | undefined;
  remoteDisabled?: boolean | undefined;
  isLive?: boolean | undefined;
}) {
  useI18n();
  const [airplay, setAirplay] = useState(false);
  const [remote, setRemote] = useState(false);
  const [ready, setReady] = useState(isCastConfigured);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [connected, setConnected] = useState<CastSession | null>(null);
  const mounted = useRef(true);
  const currentUrl = useRef<string | undefined>(undefined);
  const currentAttempt = useRef(0);
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const chromeBrowser = !ios && /Chrome|Chromium|CriOS/.test(navigator.userAgent);
  const google = chromeBrowser && window.isSecureContext;
  const httpCastHint = chromeBrowser && !window.isSecureContext;
  const castUrl = httpUrl(url);
  const castSubtitleUrl = httpUrl(subtitleUrl);
  const effectiveRemoteDisabled = remoteDisabled || Boolean(media.current?.disableRemotePlayback);
  const canAirplay = !effectiveRemoteDisabled && airplay;
  const canGoogle = !canAirplay && !effectiveRemoteDisabled && google && Boolean(castUrl);
  const canRemote = !canAirplay && !canGoogle && !effectiveRemoteDisabled && remote;
  const wvcUrl = castUrl
    ? `wvc-x-callback://open?url=${encodeURIComponent(castUrl)}&title=${encodeURIComponent(title)}` +
      (castSubtitleUrl ? `&subtitle=${encodeURIComponent(castSubtitleUrl)}` : '')
    : '';

  currentUrl.current = castUrl;

  useLayoutEffect(() => {
    mounted.current = true;
    const video = media.current as RemoteVideo | null;
    if (video && activeAttempts.get(video)?.url !== castUrl) {
      activeAttempts.delete(video);
    }
    if (video && !remoteDisabled && !video.disableRemotePlayback && !video.hasAttribute('x-webkit-airplay')) {
      video.setAttribute('x-webkit-airplay', 'allow');
    }
    setAirplay(typeof video?.webkitShowPlaybackTargetPicker === 'function');
    setRemote(typeof video?.remote?.prompt === 'function');
    setReady(isCastConfigured());
    setMessage('');
    setBusy(false);
    const session = isCastConfigured() ? configuredCast?.getCurrentSession() : null;
    setConnected(castUrl && session?.getMediaSession?.()?.media?.contentId === castUrl ? session : null);
    return () => {
      mounted.current = false;
    };
  }, [media, castUrl, remoteDisabled]);

  const failed = () => setMessage(t('customSources.cast.connectionFailed'));

  async function copyUrl() {
    if (!castUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(castUrl);
        setMessage(t('customSources.cast.directUrlCopied'));
        return;
      }
      const textarea = document.createElement('textarea');
      textarea.value = castUrl;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      const copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      textarea.remove();
      setMessage(copied ? t('customSources.cast.directUrlCopied') : t('customSources.cast.copyFailed'));
    } catch {
      setMessage(t('customSources.cast.copyFailed'));
    }
  }

  return (
    <div className="source-cast-controls">
      {canAirplay && (
        <Button
          onClick={() => {
            try {
              (media.current as RemoteVideo | null)?.webkitShowPlaybackTargetPicker?.();
            } catch {
              failed();
            }
          }}
        >
          {t('customSources.cast.airplay')}
        </Button>
      )}
      {canGoogle && (
        <Button
          disabled={busy}
          onClick={() => {
            const attempt = ++nextAttempt;
            currentAttempt.current = attempt;
            const video = media.current;
            if (video && castUrl) activeAttempts.set(video, { id: attempt, url: castUrl });
            const stillTarget = () =>
              media.current === video &&
              (!video || activeAttempts.get(video)?.id === attempt) &&
              (!mounted.current || currentUrl.current === castUrl);
            const stillMounted = () => mounted.current && currentAttempt.current === attempt && stillTarget();
            const onFailure = () => {
              if (stillMounted()) failed();
            };
            const finish = () => {
              if (mounted.current && currentAttempt.current === attempt) setBusy(false);
            };
            if (!ready) {
              setBusy(true);
              setMessage(t('customSources.cast.preparingGoogle'));
              void loadCastSdk()
                .then(() => {
                  if (!stillTarget()) return;
                  const w = castWindow();
                  const context = w.cast!.framework.CastContext.getInstance();
                  context.setOptions({
                    receiverApplicationId: w.chrome!.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
                    autoJoinPolicy: w.chrome!.cast.AutoJoinPolicy.ORIGIN_SCOPED,
                  });
                  configuredCast = context;
                  if (!stillMounted()) return;
                  setReady(true);
                  setMessage(t('customSources.cast.googleReady'));
                })
                .catch(onFailure)
                .finally(finish);
              return;
            }
            const context = castWindow().cast!.framework.CastContext.getInstance();
            setBusy(true);
            setMessage('');
            void context
              .requestSession()
              .then(async () => {
                if (!stillTarget()) return;
                const session = context.getCurrentSession();
                if (!session || !castUrl) throw new Error('no session');
                const sdk = castWindow().chrome!.cast.media;
                // Always send the real http(s) URL, never hls.js's blob URL.
                const info = new sdk.MediaInfo(castUrl, kind === 'hls' ? 'application/x-mpegURL' : 'video/mp4');
                info.metadata = { metadataType: 0, title };
                if (isLive) info.streamType = sdk.StreamType?.LIVE ?? 'LIVE';
                if (castSubtitleUrl) {
                  const track: CastTrack = sdk.Track
                    ? new sdk.Track(1, sdk.TrackType?.TEXT ?? 'TEXT')
                    : { trackId: 1, type: sdk.TrackType?.TEXT ?? 'TEXT' };
                  track.trackContentId = castSubtitleUrl;
                  track.trackContentType = 'text/vtt';
                  track.subtype = sdk.TextTrackType?.SUBTITLES ?? 'SUBTITLES';
                  track.name = subtitleLabel || t('media.subtitle.label');
                  if (subtitleLanguage) track.language = subtitleLanguage;
                  info.tracks = [track];
                }
                const request = new sdk.LoadRequest(info);
                if (!isLive) request.currentTime = media.current?.currentTime ?? 0;
                request.autoplay = true;
                if (castSubtitleUrl) request.activeTrackIds = [1];
                await session.loadMedia(request);
                if (!stillTarget() || context.getCurrentSession() !== session) return;
                video?.pause();
                if (!stillMounted()) return;
                setConnected(session);
                setMessage(t('customSources.cast.sentToTv'));
              })
              .catch(onFailure)
              .finally(finish);
          }}
        >
          {busy
            ? t('customSources.cast.connecting')
            : ready
              ? t('customSources.cast.google')
              : t('customSources.cast.prepareGoogle')}
        </Button>
      )}
      {canRemote && (
        <Button
          onClick={() => {
            const video = media.current as RemoteVideo | null;
            if (!video || video.currentSrc.startsWith('blob:')) {
              setMessage(t('customSources.cast.streamUnsupported'));
              return;
            }
            void video.remote?.prompt().catch(failed);
          }}
        >
          {t('customSources.cast.selectDevice')}
        </Button>
      )}
      {connected && (
        <Button
          onClick={() => {
            const session = isCastConfigured() ? configuredCast?.getCurrentSession() : null;
            const content = session?.getMediaSession?.()?.media?.contentId;
            setConnected(null);
            if (session !== connected || (content && content !== castUrl)) return failed();
            connected.endSession(true);
            setMessage(t('customSources.cast.stopped'));
          }}
        >
          {t('customSources.cast.stop')}
        </Button>
      )}
      {wvcUrl && (
        <a className="button source-cast-link" href={wvcUrl}>
          Web Video Caster
        </a>
      )}
      {castUrl && <Button onClick={() => void copyUrl()}>{t('customSources.cast.copyDirectUrl')}</Button>}
      {httpCastHint && !message && <p className="source-cast-hint">{t('customSources.cast.httpHint')}</p>}
      {message && <p role="status">{message}</p>}
      <details>
        <summary>{t('customSources.cast.about')}</summary>
        <p>{t('customSources.cast.supportedDevices')}</p>
        <p>{t('customSources.cast.sourceRestrictions')}</p>
      </details>
    </div>
  );
}
