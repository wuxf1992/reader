import { useEffect, useRef, useState } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';
import type { ReaderApi } from '../../../api/client.ts';
import { ConfirmSheet } from '../../../ui/sheet.tsx';
import { Button } from '../../../ui/toolkit.tsx';
import { SourceCastControls } from './SourceCastControls.tsx';
import '../styles/playback.css';

export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
  api,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
  api?: Pick<ReaderApi, 'confirmSourceRelay' | 'stopSourceRelay'>;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const [relayPath, setRelayPath] = useState('');
  const [confirmRelay, setConfirmRelay] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const candidate = safeHttpUrl(playback.url, 8192);
  const serverOrigin = new URL(baseUrl || '/', window.location.href).origin;
  const url = candidate && new URL(candidate).origin !== serverOrigin ? candidate : '';
  const sourceUrl = relayPath ? baseUrl.replace(/\/$/, '') + relayPath : url;
  const insecure = window.location.protocol === 'https:' && sourceUrl.startsWith('http:');
  const kind = compactAudio ? 'audio' : playback.kind;
  useEffect(() => {
    setRelayPath('');
    setConfirmRelay(false);
    setDismissed(false);
    setBusy(false);
    return () => {
      generation.current++;
    };
  }, [url, playback.path]);
  useEffect(
    () => () => {
      if (relayPath) void api?.stopSourceRelay(relayPath).catch(() => {});
    },
    [api, relayPath],
  );
  useEffect(() => {
    if ((error || insecure) && url && api && !relayPath && !dismissed) setConfirmRelay(true);
  }, [error, insecure, url, api, relayPath, dismissed]);
  useEffect(() => {
    setError('');
    if (kind === 'audio' || insecure) return;
    const video = media.current;
    if (!video || !url) return;
    video.scrollIntoView?.({ block: 'nearest' });
    let close = () => {};
    let disposed = false;
    const failed = () =>
      setError(
        relayPath
          ? '服务器转发也未能播放，请换一集或来源。'
          : '无法直连视频源，可能受跨域或源站限制。请换一集或打开源地址播放。',
      );
    if (kind === 'file' || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = sourceUrl;
    } else {
      void import('hls.js')
        .then(({ default: Hls }) => {
          if (disposed) return;
          if (!Hls.isSupported()) {
            setError('当前浏览器不支持 HLS 播放。');
            return;
          }
          const player = new Hls();
          close = () => player.destroy();
          player.on(Hls.Events.ERROR, (_event, data) => {
            if (!disposed && data.fatal) failed();
          });
          player.loadSource(sourceUrl);
          player.attachMedia(video);
        })
        .catch(() => {
          if (!disposed) failed();
        });
    }
    video.addEventListener('error', failed);
    return () => {
      disposed = true;
      close();
      video.removeEventListener('error', failed);
      video.removeAttribute('src');
      video.load();
    };
  }, [kind, sourceUrl, url, insecure, relayPath]);
  const problem = !url
    ? '播放地址不可用，请重新选择这一集。'
    : insecure
      ? '此来源使用 HTTP，当前安全页面无法直接播放。请打开源地址播放。'
      : error;
  const Title = compactAudio ? 'strong' : 'h2';
  return (
    <section
      className={compactAudio ? 'source-bridge-panel' : 'sources-card'}
      aria-label={compactAudio ? playback.title : undefined}
    >
      <Title>{playback.title}</Title>
      {relayPath && (
        <p role="status">
          服务器转发中（已确认），播放会消耗 Reader 服务器流量。
          <Button
            onClick={() => {
              setRelayPath('');
              setDismissed(false);
            }}
          >
            恢复直连
          </Button>
        </p>
      )}
      {url &&
        !insecure &&
        (kind === 'audio' ? (
          <audio
            className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
            aria-label={playback.title}
            src={sourceUrl}
            autoPlay
            controls
            onError={() => setError('无法直连音频源。请换一集或打开源地址播放。')}
          />
        ) : (
          <video ref={media} className="source-video" aria-label={playback.title} autoPlay controls playsInline />
        ))}
      {problem && <p role="alert">{problem}</p>}
      {api && url && !relayPath && (error || insecure) && (
        <Button disabled={busy} onClick={() => setConfirmRelay(true)}>
          尝试服务器转发
        </Button>
      )}
      {confirmRelay && api && (
        <ConfirmSheet
          title="是否通过服务器转发播放？"
          text="当前无法直连此视频源。继续将通过 Reader 服务器传输媒体，消耗服务器流量；转发也可能无法解决视频格式不兼容的问题。仅对本次播放生效。"
          confirmText={busy ? '正在连接…' : '继续转发播放'}
          cancelText="取消，保持直连"
          busy={busy}
          onCancel={() => {
            setConfirmRelay(false);
            setDismissed(true);
          }}
          onConfirm={() => {
            if (busy) return;
            setBusy(true);
            const current = generation.current;
            void api
              .confirmSourceRelay(playback.path)
              .then((result) => {
                if (generation.current !== current) {
                  void api.stopSourceRelay(result.path).catch(() => {});
                  return;
                }
                if (!/^\/api\/v1\/sources\/relay\/[\w-]{24}\/[\w-]{24}$/.test(result.path))
                  throw new Error('转发链接无效');
                setRelayPath(result.path);
                setError('');
                setConfirmRelay(false);
              })
              .catch((reason: unknown) => {
                if (generation.current === current) {
                  setError(reason instanceof Error ? reason.message : '转发失败，请重试');
                  setConfirmRelay(false);
                  setDismissed(true);
                }
              })
              .finally(() => {
                if (generation.current === current) setBusy(false);
              });
          }}
        />
      )}
      {url && !insecure && kind !== 'audio' && (
        <SourceCastControls media={media} url={url} kind={kind} title={playback.title} relaying={Boolean(relayPath)} />
      )}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          打开源地址播放
        </a>
      )}
    </section>
  );
}
