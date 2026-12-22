import { useEffect, useState, type RefObject } from 'react';
import { Button } from '../../../ui/toolkit.tsx';
import '../styles/playback.css';

type CastSession = { loadMedia(request: unknown): Promise<void>; endSession(stop: boolean): void };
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
        reject(new Error('无法加载 Google Cast，请检查浏览器或网络。'));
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
  const [airplay, setAirplay] = useState(false);
  const [remote, setRemote] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [connected, setConnected] = useState(false);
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

  useEffect(() => {
    const video = media.current as RemoteVideo | null;
    if (video && !remoteDisabled && !video.disableRemotePlayback && !video.hasAttribute('x-webkit-airplay')) {
      video.setAttribute('x-webkit-airplay', 'allow');
    }
    setAirplay(typeof video?.webkitShowPlaybackTargetPicker === 'function');
    setRemote(typeof video?.remote?.prompt === 'function');
    setMessage('');
    setConnected(false);
  }, [media, url, remoteDisabled]);

  const failed = () => setMessage('未能连接电视。请确认手机和电视在同一局域网，且电视支持对应协议。');

  async function copyUrl() {
    if (!castUrl) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(castUrl);
        setMessage('已复制直链，可粘贴到投屏应用或播放器。');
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
      setMessage(copied ? '已复制直链，可粘贴到投屏应用或播放器。' : '复制失败，请手动复制视频地址。');
    } catch {
      setMessage('复制失败，请手动复制视频地址。');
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
          AirPlay 投屏
        </Button>
      )}
      {canGoogle && (
        <Button
          disabled={busy}
          onClick={() => {
            if (!ready) {
              setBusy(true);
              setMessage('正在准备 Google Cast…');
              void loadCastSdk()
                .then(() => {
                  const w = castWindow();
                  w.cast!.framework.CastContext.getInstance().setOptions({
                    receiverApplicationId: w.chrome!.cast.media.DEFAULT_MEDIA_RECEIVER_APP_ID,
                    autoJoinPolicy: w.chrome!.cast.AutoJoinPolicy.ORIGIN_SCOPED,
                  });
                  setReady(true);
                  setMessage('已准备好，请点击 Google Cast 投屏选择电视。');
                })
                .catch(failed)
                .finally(() => setBusy(false));
              return;
            }
            const context = castWindow().cast!.framework.CastContext.getInstance();
            setBusy(true);
            setMessage('');
            void context
              .requestSession()
              .then(async () => {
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
                  track.name = subtitleLabel || '字幕';
                  if (subtitleLanguage) track.language = subtitleLanguage;
                  info.tracks = [track];
                }
                const request = new sdk.LoadRequest(info);
                if (!isLive) request.currentTime = media.current?.currentTime ?? 0;
                request.autoplay = true;
                if (castSubtitleUrl) request.activeTrackIds = [1];
                await session.loadMedia(request);
                media.current?.pause();
                setConnected(true);
                setMessage('已将视频源地址发送到电视。');
              })
              .catch(failed)
              .finally(() => setBusy(false));
          }}
        >
          {busy ? '正在连接…' : ready ? 'Google Cast 投屏' : '准备 Google Cast'}
        </Button>
      )}
      {canRemote && (
        <Button
          onClick={() => {
            const video = media.current as RemoteVideo | null;
            if (!video || video.currentSrc.startsWith('blob:')) {
              setMessage('此浏览器无法直接投屏当前流，请使用 Web Video Caster 或复制直链。');
              return;
            }
            void video.remote?.prompt().catch(failed);
          }}
        >
          选择投屏设备
        </Button>
      )}
      {connected && (
        <Button
          onClick={() => {
            castWindow().cast?.framework.CastContext.getInstance().getCurrentSession()?.endSession(true);
            setConnected(false);
            setMessage('已停止电视播放。');
          }}
        >
          停止投屏
        </Button>
      )}
      {wvcUrl && (
        <a className="button source-cast-link" href={wvcUrl}>
          Web Video Caster
        </a>
      )}
      {castUrl && <Button onClick={() => void copyUrl()}>复制直链</Button>}
      {httpCastHint && !message && (
        <p className="source-cast-hint">当前为 HTTP 页面，无法直接调用 Google Cast，可使用 Web Video Caster 或复制直链。</p>
      )}
      {message && <p role="status">{message}</p>}
      <details>
        <summary>投屏说明</summary>
        <p>
          Safari 支持 AirPlay，HTTPS 下的 Chrome 支持 Google Cast；HTTP 页面或 DLNA/Roku/三星/LG 电视可通过 Web Video
          Caster 或复制直链投屏。手机与电视需在同一局域网。
        </p>
        <p>投屏向电视发送视频源地址，由电视连接视频源。源站限制或格式不兼容仍可能导致电视无法播放。</p>
      </details>
    </div>
  );
}
