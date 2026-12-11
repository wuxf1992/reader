import { useEffect, useRef, useState } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';
import { devicePlaybackUrl, navigateToVideo } from '../device-playback.ts';
import { playSourceVideo } from '../source-video.ts';
import '../styles/playback.css';

/** Video entries all hand off to the shared player; audio keeps its compact inline controls. */
export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
  onClose,
  liveMode = false,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
  liveMode?: boolean;
  onClose?: () => void;
}) {
  const audio = compactAudio || playback.kind === 'audio';
  const element = useRef<HTMLAudioElement>(null);
  const [audioError, setAudioError] = useState('');
  const url = safeHttpUrl(playback.url, 8192);
  const target = audio
    ? ''
    : devicePlaybackUrl({ ...playback, mode: playback.mode ?? (liveMode ? 'live' : 'vod') }, baseUrl);
  useEffect(() => {
    if (target) navigateToVideo(target);
  }, [target]);
  useEffect(() => {
    setAudioError('');
    if (audio && url && playback.kind === 'hls' && element.current)
      return playSourceVideo(element.current as unknown as HTMLVideoElement, url, 'hls', false, () =>
        setAudioError('无法直连音频源，请换线路或打开源地址。'),
      );
  }, [audio, url, playback.kind]);
  if (audio && url) {
    return (
      <section className="sources-card source-player-card">
        <div className="source-playback-head">
          <h2>{playback.title}</h2>
          {onClose && (
            <button type="button" onClick={onClose}>
              关闭
            </button>
          )}
        </div>
        <audio
          ref={element}
          className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
          aria-label={playback.title}
          src={playback.kind === 'hls' ? undefined : url}
          autoPlay
          controls
          onPlaying={() => setAudioError('')}
          onError={playback.kind === 'hls' ? undefined : () => setAudioError('无法直连音频源，请换线路或打开源地址。')}
        />
        {audioError && <p role="alert">{audioError}</p>}
      </section>
    );
  }
  return (
    <section className="source-handoff-bar" aria-label={playback.title}>
      {target ? (
        <>
          <div className="source-handoff-meta">
            <strong>{playback.title}</strong>
            <span role="status">正在打开{liveMode || playback.mode === 'live' ? '直播' : '点播'}播放器…</span>
          </div>
          <div className="source-handoff-actions">
            <a className="button primary" href={target}>
              进入播放
            </a>
            {onClose && (
              <button type="button" className="button" onClick={onClose}>
                关闭
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p role="alert">当前未配置 HTTP 播放入口，请更新 Reader 后重试。</p>
          {onClose && (
            <button type="button" className="button" onClick={onClose}>
              关闭
            </button>
          )}
        </>
      )}
    </section>
  );
}
