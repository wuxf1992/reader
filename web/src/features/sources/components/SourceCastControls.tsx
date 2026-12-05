import { useEffect, useState, type RefObject } from 'react';
import { Button } from '../../../ui/toolkit.tsx';

type CastSession = { loadMedia(request: unknown): Promise<void>; endSession(stop: boolean): void };
type CastContext = {
  setOptions(options: unknown): void;
  requestSession(): Promise<void>;
  getCurrentSession(): CastSession | null;
};
interface CastWindow extends Window {
  __onGCastApiAvailable?: (available: boolean) => void;
  cast?: { framework: { CastContext: { getInstance(): CastContext } } };
  chrome?: {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: string };
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: string;
        MediaInfo: new (url: string, mime: string) => { metadata?: unknown };
        LoadRequest: new (info: unknown) => { currentTime?: number; autoplay?: boolean };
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
  relaying,
}: {
  media: RefObject<HTMLVideoElement | null>;
  url: string;
  kind: string;
  title: string;
  relaying: boolean;
}) {
  const [airplay, setAirplay] = useState(false);
  const [remote, setRemote] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [connected, setConnected] = useState(false);
  const ios =
    /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const google = !ios && /Chrome|Chromium|CriOS/.test(navigator.userAgent) && window.isSecureContext;
  useEffect(() => {
    const video = media.current as RemoteVideo | null;
    setAirplay(typeof video?.webkitShowPlaybackTargetPicker === 'function');
    setRemote(typeof video?.remote?.prompt === 'function');
    setMessage('');
    setConnected(false);
  }, [media, url, relaying]);
  const failed = () => setMessage('未能连接电视。请确认手机和电视在同一局域网，且电视支持对应协议。');
  return (
    <div className="source-cast-controls">
      {!relaying && airplay && (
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
      {!relaying && !airplay && google && (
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
                if (!session) throw new Error('no session');
                const sdk = castWindow().chrome!.cast.media;
                // Always send the original URL, never hls.js's blob URL or a Reader relay ticket.
                const info = new sdk.MediaInfo(url, kind === 'hls' ? 'application/x-mpegURL' : 'video/mp4');
                info.metadata = { metadataType: 0, title };
                const request = new sdk.LoadRequest(info);
                request.currentTime = media.current?.currentTime ?? 0;
                request.autoplay = true;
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
      {!relaying && !airplay && !google && remote && (
        <Button
          onClick={() => {
            const video = media.current as RemoteVideo | null;
            if (!video || video.currentSrc.startsWith('blob:')) {
              setMessage('此浏览器无法投屏当前 HLS，请使用支持 AirPlay 的 Safari 或支持 Google Cast 的 Chrome。');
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
      {message && <p role="status">{message}</p>}
      <details>
        <summary>投屏说明</summary>
        <p>
          iPhone 请用 Safari 和支持 AirPlay 的电视；安卓请用 Chrome 和支持 Google Cast
          的电视。手机与电视需在同一局域网。仅支持 DLNA 的电视需要本地投屏应用。
        </p>
        <p>
          {relaying
            ? '当前已确认使用服务器转发，网页投屏入口暂不可用。可恢复直连后再投屏。'
            : '投屏向电视发送视频源地址，由电视连接视频源。源站限制或格式不兼容仍可能导致电视无法播放。'}
        </p>
      </details>
    </div>
  );
}
