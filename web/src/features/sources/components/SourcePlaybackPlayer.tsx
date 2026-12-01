import { useEffect, useRef, useState } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';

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
  const validPath = /^\/api\/v1\/sources\/playback\/[\w-]{24}\/[\w-]{24}$/.test(playback.path);
  const url = validPath ? baseUrl + playback.path : '';
  const kind = compactAudio ? 'audio' : playback.kind;
  useEffect(() => {
    setError('');
    if (kind === 'audio') return;
    const video = media.current;
    if (!video || !url) return;
    video.scrollIntoView?.({ block: 'nearest' });
    let close = () => {};
    let disposed = false;
    const failed = () => setError('视频加载失败。请换一集，或重新选择这一集。');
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
  }, [kind, url]);
  if (!url) return null;
  const Title = compactAudio ? 'strong' : 'h2';
  return (
    <section
      className={compactAudio ? 'source-bridge-panel' : 'sources-card'}
      aria-label={compactAudio ? playback.title : undefined}
    >
      <Title>{playback.title}</Title>
      {kind === 'audio' ? (
        <audio
          className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
          aria-label={playback.title}
          src={url}
          autoPlay
          controls
          onError={() => setError('音频加载失败。请换一集，或重新选择这一集。')}
        />
      ) : (
        <video ref={media} className="source-video" aria-label={playback.title} autoPlay controls playsInline />
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
