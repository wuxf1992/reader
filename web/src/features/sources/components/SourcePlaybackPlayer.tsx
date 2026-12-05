import { useEffect, useRef, useState } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';

export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState('');
  const candidate = safeHttpUrl(playback.url, 8192);
  const serverOrigin = new URL(baseUrl || '/', window.location.href).origin;
  const url = candidate && new URL(candidate).origin !== serverOrigin ? candidate : '';
  const insecure = window.location.protocol === 'https:' && url.startsWith('http:');
  const kind = compactAudio ? 'audio' : playback.kind;
  useEffect(() => {
    setError('');
    if (kind === 'audio' || insecure) return;
    const video = media.current;
    if (!video || !url) return;
    video.scrollIntoView?.({ block: 'nearest' });
    let close = () => {};
    let disposed = false;
    const failed = () => setError('无法直连视频源，可能受跨域或源站限制。请换一集或打开源地址播放。');
    if (kind === 'file' || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = url;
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
          player.loadSource(url);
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
  }, [kind, url, insecure]);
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
      {url &&
        !insecure &&
        (kind === 'audio' ? (
          <audio
            className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
            aria-label={playback.title}
            src={url}
            autoPlay
            controls
            onError={() => setError('无法直连音频源。请换一集或打开源地址播放。')}
          />
        ) : (
          <video ref={media} className="source-video" aria-label={playback.title} autoPlay controls playsInline />
        ))}
      {problem && <p role="alert">{problem}</p>}
      {url && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          打开源地址播放
        </a>
      )}
    </section>
  );
}
